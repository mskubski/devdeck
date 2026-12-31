import fs from 'node:fs';
import path from 'node:path';
import type { BackupReport } from '@devdeck/shared';
import type { ServerClient } from '../client.js';
import { log } from '../logger.js';
import { agentDir } from './paths.js';

/**
 * Ergebnisse von Backup-Läufen gehen nicht verloren, wenn der Server gerade nicht erreichbar ist (z. B. während seines Updates):
 * Sie liegen bis zur Bestätigung als Datei im Ordner des Agents und werden weiter gesendet, auch nach einem Neustart.
 */
const KEEP_MS = 7 * 86_400_000;

export const outboxDir = (): string => path.join(agentDir(), 'backup-outbox');

const fileFor = (r: Partial<BackupReport>): string =>
  path.join(outboxDir(), `${r.kind ?? 'run'}-${String(r.run_id ?? r.restore_id ?? r.job_id).replace(/[^A-Za-z0-9-]/g, '')}.json`);

/** true = der Server hat die Meldung angenommen oder endgültig abgelehnt. */
async function trySend(client: ServerClient, body: Partial<BackupReport>): Promise<boolean> {
  try {
    const res = await client.request('POST', '/api/agent/backups/report', { body, timeoutMs: 30_000 });
    if (res.status < 400) return true;
    log.warn(`Backup-Meldung abgelehnt (${res.status}): ${res.error?.message ?? ''}`);
    return res.status < 500 && ![401, 408, 429].includes(res.status);
  } catch (err) {
    log.warn(`Backup-Meldung fehlgeschlagen, wird wiederholt: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/** Endergebnis melden; klappt es nicht, übernimmt `flushOutbox` die Wiederholung. */
export async function deliver(client: ServerClient, body: Partial<BackupReport>): Promise<void> {
  const file = fileFor(body);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(body), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  } catch (err) {
    log.warn(`Ergebnis des Backups lässt sich nicht zwischenspeichern: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (await trySend(client, body)) fs.rmSync(file, { force: true });
}

let flushing = false;

/** Offene Ergebnisse erneut senden. Liefert, wie viele noch offen sind. */
export async function flushOutbox(client: ServerClient, now = Date.now()): Promise<number> {
  if (flushing) return 0;
  flushing = true;
  let left = 0;
  try {
    const dir = outboxDir();
    const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.json')) : [];
    for (const name of names) {
      const file = path.join(dir, name);
      let body: Partial<BackupReport> | null = null;
      try {
        if (now - fs.statSync(file).mtimeMs < KEEP_MS) body = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<BackupReport>;
      } catch {
        /* unlesbar: unten entfernen */
      }
      if (!body || (await trySend(client, body))) fs.rmSync(file, { force: true });
      else left += 1;
    }
    return left;
  } finally {
    flushing = false;
  }
}

export function startOutbox(client: ServerClient, everyMs = 30_000): { stop(): void } {
  const tick = (): void => void flushOutbox(client).catch((err) => log.warn(`Backup-Meldungen: ${err instanceof Error ? err.message : String(err)}`));
  tick();
  const timer = setInterval(tick, everyMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
