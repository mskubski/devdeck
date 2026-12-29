import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { activeConfigFile, type AgentConfig } from './config.js';
import { log } from './logger.js';

/**
 * Wiederanlauf unter Windows: Der Autostart greift nur bei der Anmeldung. Beendet danach etwas den Agent (z. B. ein Node.js-Update, das alle
 * node.exe schließt), bliebe die Maschine bis zur nächsten Anmeldung offline. Eine geplante Aufgabe ruft deshalb regelmäßig `ensure-running` auf.
 */

/** Gesetzt, wenn die Aufgabe den Agent startet: Er beendet sich dann, falls sein lokaler Port nicht frei ist (nie zwei Agents). */
export const KEEP_ALIVE_ENV = 'DEVDECK_KEEP_ALIVE_START';

/** Merker neben agent.json: Der Agent wurde absichtlich beendet (Befehl `stop`, Installationsprogramm) und soll aus bleiben. */
export const stoppedFile = (configPath = activeConfigFile()): string => path.join(path.dirname(configPath), 'agent.stopped');

export function markStopped(configPath?: string): void {
  try {
    fs.writeFileSync(stoppedFile(configPath), `${new Date().toISOString()}\n`);
  } catch {
    /* ohne Konfigurationsordner gibt es auch keinen Agent */
  }
}

export function clearStopped(configPath?: string): void {
  fs.rmSync(stoppedFile(configPath), { force: true });
}

/** Antwortet auf dem lokalen Port etwas? Bewusst ohne Token: Auch ein fremder Agent dort heißt, dass keiner dazukommen darf. */
export function portInUse(port: number, timeoutMs = 3_000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const done = (inUse: boolean): void => {
      socket.destroy();
      resolve(inUse);
    };
    socket.setTimeout(timeoutMs, () => done(true)); // hängt, aber es gibt einen Prozess
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

export interface EnsureOptions {
  configPath: string;
  start?: () => void;
  /** So lange darf der Agent weg sein (Neustart nach einem Update, gerade laufende Anmeldung). */
  graceMs?: number;
  pollMs?: number;
}

function startAgent(): void {
  spawn(process.execPath, [process.argv[1]!, 'start'], {
    detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, [KEEP_ALIVE_ENV]: '1' },
  }).unref();
}

/** `ensure-running`: startet den Agent, wenn er weder läuft noch absichtlich beendet wurde. */
export async function ensureRunning(config: AgentConfig | null, options: EnsureOptions): Promise<'running' | 'stopped' | 'not-enrolled' | 'started'> {
  const { configPath, start = startAgent, graceMs = 20_000, pollMs = 1_000 } = options;
  if (!config?.machineToken) return 'not-enrolled';
  const until = Date.now() + graceMs;
  for (;;) {
    if (fs.existsSync(stoppedFile(configPath))) return 'stopped';
    if (await portInUse(config.localPort)) return 'running';
    if (Date.now() >= until) break;
    await new Promise((r) => setTimeout(r, pollMs));
  }
  log.warn('Agent lief nicht mehr – er wird automatisch neu gestartet');
  start();
  return 'started';
}
