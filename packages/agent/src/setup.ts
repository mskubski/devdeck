import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { hostname } from 'node:os';
import path from 'node:path';
import { AppError } from '@devdeck/shared';
import { setAutostart, startInBackground } from './autostart.js';
import { ServerClient } from './client.js';
import { AGENT_VERSION, defaultWorkspaceRoot, insecureServerUrlProblem, loadAgentConfig, saveAgentConfig, workspaceRootProblem, type AgentConfig } from './config.js';

export interface SetupAnswers {
  code: string;
  name: string;
  workspace: string;
  /** undefined = unverändert lassen */
  autostart: boolean | undefined;
}

/** Antwortdatei der Installationsprogramme: eine Zeile je Angabe (`schlüssel=wert`), UTF-8. */
export function parseAnswers(text: string): SetupAnswers {
  const values = new Map<string, string>();
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const at = line.indexOf('=');
    if (at > 0) values.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  const autostart = values.get('autostart');
  return { code: values.get('code') ?? '', name: values.get('name') ?? '', workspace: values.get('workspace') ?? '', autostart: autostart ? autostart === '1' : undefined };
}

/** Einrichtungscode aus DevDeck: `<Server-Adresse>#<Enrollment-Token>`. */
export function parseSetupCode(code: string): { serverUrl: string; token: string } {
  const m = /^(https?:\/\/[^\s#'"`$\\]+)#([A-Za-z0-9_-]{10,200})$/.exec(code.trim());
  if (!m) throw new AppError('VALIDATION', 'Der Einrichtungscode ist unvollständig. In DevDeck unter „Maschinen“ → „Maschine hinzufügen“ kopieren.');
  return { serverUrl: m[1]!.replace(/\/+$/, ''), token: m[2]! };
}

function post(port: number, token: string, pathname: string): Promise<{ status: number; message: string }> {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method: 'POST', headers: { 'X-DevDeck-Local-Token': token }, timeout: 5_000 }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let message = '';
        try {
          message = (JSON.parse(raw) as { error?: { message?: string } }).error?.message ?? '';
        } catch {
          /* ohne Meldung */
        }
        resolve({ status: res.statusCode ?? 0, message });
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve({ status: 0, message: '' }));
    req.end();
  });
}

/** Laufenden Agent dieses Benutzers beenden. Lehnt ab, solange er arbeitet (z. B. ein Backup). */
export async function stopRunningAgent(config: Pick<AgentConfig, 'localPort' | 'localToken'> | null): Promise<boolean> {
  if (!config?.localToken) return false;
  const res = await post(config.localPort, config.localToken, '/stop');
  // Nichts erreichbar, oder auf dem Port läuft der Agent eines anderen Benutzers
  if (res.status === 0 || res.status === 401) return false;
  if (res.status === 409) throw new AppError('CONFLICT', res.message || 'Der Agent arbeitet gerade – bitte später erneut versuchen.');
  if (res.status !== 200) throw new AppError('CONFLICT', 'Es läuft bereits ein älterer Agent. Bitte ihn zuerst in DevDeck aktualisieren oder beenden.');
  for (let i = 0; i < 60; i += 1) {
    await new Promise((r) => setTimeout(r, 250));
    if ((await post(config.localPort, config.localToken, '/status')).status === 0) return true;
  }
  throw new AppError('CONFLICT', 'Der laufende Agent ließ sich nicht beenden.');
}

/** Einrichtung durch Setup.exe/.pkg: anmelden (mit Code), Autostart setzen, im Hintergrund starten. */
export async function runSetup(answers: SetupAnswers, configPath: string): Promise<string> {
  const existing = loadAgentConfig(configPath);
  if (!answers.code && !existing?.machineToken) throw new AppError('VALIDATION', 'Es fehlt der Einrichtungscode aus DevDeck.');
  if (answers.code) {
    const { serverUrl, token } = parseSetupCode(answers.code);
    const insecure = insecureServerUrlProblem(serverUrl);
    if (insecure?.refuse) throw new AppError('VALIDATION', insecure.message);
    const workspaceRoot = path.resolve(answers.workspace || existing?.workspaceRoot || defaultWorkspaceRoot());
    const problem = workspaceRootProblem(workspaceRoot);
    if (problem) throw new AppError('VALIDATION', problem);
    const config: AgentConfig = {
      serverUrl, workspaceRoot, machineId: null, machineToken: null,
      localToken: existing?.localToken || randomBytes(24).toString('base64url'),
      localPort: existing?.localPort ?? 7420,
      agentVersion: AGENT_VERSION,
    };
    await new ServerClient(config).enroll(token, answers.name || hostname());
    // Erst nach erfolgreicher Anmeldung den alten Agent beenden und seine Konfiguration ersetzen
    await stopRunningAgent(existing);
    fs.mkdirSync(workspaceRoot, { recursive: true });
    saveAgentConfig(config, configPath);
  } else {
    await stopRunningAgent(existing);
  }
  if (answers.autostart !== undefined) await setAutostart(answers.autostart);
  await startInBackground();
  return 'Der DevDeck Agent läuft. Die Maschine erscheint in DevDeck unter „Maschinen“.';
}
