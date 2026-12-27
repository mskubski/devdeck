import { randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { AppError } from '@devdeck/shared';
import type { AgentConfig } from './config.js';
import { getAction } from './actions/index.js';
import { ServerClient } from './client.js';
import { activeJobLabels, markRestarting } from './jobs.js';
import { LiveSessions } from './liveSessions.js';
import { log } from './logger.js';
import { fetchRunSecrets } from './secretRun.js';

/** Nur was die DevDeck CLI braucht – alles andere (Backups, Befehle, Updates …) läuft ausschließlich über den Server mit dessen Rechteprüfung. */
export const LOCAL_ACTIONS = ['workspace.sync', 'context.refresh'] as const;
const MAX_BODY = 1024 * 1024;

const sameToken = (given: unknown, expected: string): boolean => {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** Nur direkte Aufrufe dieses Rechners; ein fremder Host-Header deutet auf DNS-Rebinding aus dem Browser hin, ein Origin auf eine Webseite. */
const isLocalCall = (req: http.IncomingMessage): boolean =>
  /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(req.headers.host ?? '') && req.headers.origin === undefined;

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new AppError('BAD_REQUEST', 'Anfrage zu groß');
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new AppError('BAD_REQUEST', 'Ungültiges JSON');
  }
}

/**
 * Lokale API des Agenten (nur 127.0.0.1) – dient der DevDeck CLI.
 * Authentifizierung über lokalen Token aus agent.json (Modus 0600).
 */
export function startLocalApi(config: AgentConfig, onStop?: () => void): { server: http.Server; listen(): Promise<boolean>; close(): Promise<void> } {
  if (!config.localToken) {
    config.localToken = randomBytes(24).toString('base64url');
  }
  const client = new ServerClient(config);
  const live = new LiveSessions(client);

  const handle = async (req: http.IncomingMessage): Promise<{ status: number; body: unknown }> => {
    const fail = (status: number, code: string, message: string) => ({ status, body: { error: { code, message } } });
    if (!isLocalCall(req)) return fail(403, 'FORBIDDEN', 'Nur lokale Aufrufe');
    if (!sameToken(req.headers['x-devdeck-local-token'], config.localToken)) return fail(401, 'UNAUTHORIZED', 'Lokaler Token ungültig');
    const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (pathname === '/status' && req.method === 'GET') {
      return {
        status: 200,
        body: { enrolled: Boolean(config.machineToken), machine_id: config.machineId, server_url: config.serverUrl, workspace_root: config.workspaceRoot, actions: LOCAL_ACTIONS },
      };
    }
    if (pathname === '/hooks/claude' && req.method === 'POST') {
      return live.handle(await readBody(req)) ? { status: 200, body: { data: { ok: true } } } : fail(400, 'VALIDATION', 'Ereignis ungültig');
    }
    // Für Setup.exe/.pkg und Deinstallation: geordnet beenden, aber nie mitten in einem Backup oder Befehl
    if (pathname === '/stop' && req.method === 'POST') {
      const busy = activeJobLabels();
      if (busy.length) return fail(409, 'CONFLICT', `Der Agent arbeitet gerade (${busy.join(', ')}) – bitte später erneut versuchen.`);
      if (!onStop) return fail(501, 'INTERNAL', 'Beenden nicht möglich');
      markRestarting();
      setTimeout(onStop, 200);
      return { status: 200, body: { data: { ok: true } } };
    }
    // Für `devdeck env run`: Werte nur für diesen Prozessstart. Bewusst keine Agent-Aktion – deren Ergebnis würde der Server speichern.
    if (pathname === '/secrets/run' && req.method === 'POST') {
      const { dir } = await readBody(req);
      if (typeof dir !== 'string') return fail(400, 'VALIDATION', 'dir ist erforderlich');
      return { status: 200, body: { data: await fetchRunSecrets(client, dir) } };
    }
    const match = /^\/actions\/([a-z_.]+)$/.exec(pathname);
    if (!match || req.method !== 'POST') return fail(404, 'NOT_FOUND', 'Unbekannter lokaler Endpunkt');
    const action = LOCAL_ACTIONS.find((a) => a === match[1]);
    if (!action) return fail(403, 'FORBIDDEN', `Aktion nicht erlaubt: ${match[1]}`);
    const handler = getAction(action);
    if (!handler) return fail(501, 'INTERNAL', `Aktion nicht implementiert: ${action}`);
    const { payload } = await readBody(req);
    const data = await handler({ client, payload: payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}, config });
    return { status: 200, body: { data } };
  };

  const server = http.createServer((req, res) => {
    handle(req)
      .catch((err: unknown) => ({
        status: err instanceof AppError ? err.status : 500,
        body: { error: { code: (err as AppError).code ?? 'INTERNAL', message: err instanceof Error ? err.message : String(err) } },
      }))
      .then(({ status, body }) => {
        if (!req.complete) res.setHeader('Connection', 'close');
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      })
      .catch(() => res.destroy());
  });

  return {
    server,
    /** Ein belegter Port darf den Agent nie am Start hindern (z. B. zweiter Agent eines anderen Benutzers). */
    listen: () =>
      new Promise<boolean>((resolve) => {
        server.once('error', (err) => {
          log.warn(`Lokale Schnittstelle für die DevDeck CLI nicht verfügbar (127.0.0.1:${config.localPort}): ${err.message}`);
          resolve(false);
        });
        server.listen(config.localPort, '127.0.0.1', () => {
          server.on('error', (err) => log.warn(`Lokale Schnittstelle: ${err.message}`));
          resolve(true);
        });
      }),
    close: () =>
      new Promise<void>((resolve) => {
        live.stop();
        if (!server.listening) return resolve();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
