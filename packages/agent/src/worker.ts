import { isAgentAction, type AgentCommandPayload } from '@devdeck/shared';
import type { AgentConfig } from './config.js';
import { ServerClient } from './client.js';
import { getAction } from './actions/index.js';
import { isRestarting, trackJob } from './jobs.js';
import { log } from './logger.js';

/** Große Kopien (Backup-Replikation) und freie Befehle laufen nebenher, damit Status-Prüfungen und andere Aufträge nicht stundenlang warten. */
const PARALLEL_ACTIONS: Record<string, string> = {
  'backup.export': 'eine Backup-Kopie',
  'backup.import': 'eine Backup-Kopie',
  'command.run': 'ein Befehl',
};

type ResultPayload = Parameters<ServerClient['sendResult']>[1];

/** Ergebnis melden; schlägt das fehl (Server kurz weg), wird mehrfach versucht und dann nur geloggt – nie ein Absturz. */
export async function sendResultSafely(
  client: Pick<ServerClient, 'sendResult'>,
  commandId: string,
  payload: ResultPayload,
  retryDelaysMs: number[] = [1_000, 5_000, 15_000],
): Promise<boolean> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await client.sendResult(commandId, payload);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const delay = retryDelaysMs[attempt];
      if (delay === undefined) {
        log.error(`Ergebnis für Befehl ${commandId} konnte nicht gemeldet werden (aufgegeben nach ${attempt + 1} Versuchen): ${message}`);
        return false;
      }
      log.warn(`Ergebnis für Befehl ${commandId} nicht gemeldet (${message}) – neuer Versuch in ${Math.round(delay / 1000)} s`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

/** Wartezeit nach einem Abruf-Fehler: 3 s, dann verdoppelnd bis 1 Minute; bei abgelehntem Token (widerrufen) gleich 1 Minute. */
export function pollRetryDelay(failures: number, code?: string): number {
  if (code === 'UNAUTHORIZED') return 60_000;
  return Math.min(60_000, 3_000 * 2 ** Math.min(failures - 1, 10));
}

/**
 * Command-Worker: holt Aufträge per Long-Poll und führt ausschließlich
 * allowlistete Aktionen aus. Fehler werden strukturiert zurückgemeldet.
 */
export function startWorker(config: AgentConfig, options: { pollSeconds?: number } = {}): {
  stop(): void;
} {
  const client = new ServerClient(config);
  const pollSeconds = options.pollSeconds ?? 25;
  let stopped = false;
  let failures = 0;

  const execute = async (command: AgentCommandPayload): Promise<void> => {
    const target = typeof command.payload?.local_path === 'string' ? ` (${command.payload.local_path})` : '';
    log.info(`Befehl ${command.action}${target} empfangen [${command.id}]`);
    if (!isAgentAction(command.action)) {
      log.error(`Befehl ${command.id}: Aktion nicht erlaubt: ${command.action}`);
      await sendResultSafely(client, command.id, {
        status: 'failed',
        error: { code: 'VALIDATION', message: `Aktion nicht erlaubt: ${command.action}` },
      });
      return;
    }
    const handler = getAction(command.action);
    if (!handler) {
      log.error(`Befehl ${command.id}: Aktion nicht implementiert: ${command.action}`);
      await sendResultSafely(client, command.id, {
        status: 'failed',
        error: { code: 'INTERNAL', message: `Aktion nicht implementiert: ${command.action}` },
      });
      return;
    }
    try {
      const started = Date.now();
      const data = await handler({ client, payload: command.payload, config });
      log.info(`Befehl ${command.action} erfolgreich (${Date.now() - started} ms) [${command.id}]`);
      await sendResultSafely(client, command.id, { status: 'done', data });
    } catch (err) {
      const code = (err as { code?: string }).code ?? 'INTERNAL';
      const message = err instanceof Error ? err.message : String(err);
      log.error(`Befehl ${command.action} fehlgeschlagen [${command.id}]: ${code}: ${message}`);
      await sendResultSafely(client, command.id, {
        status: 'failed',
        error: { code, message },
      });
    }
  };

  const loop = async (): Promise<void> => {
    while (!stopped) {
      if (isRestarting()) return; // Update fertig, Neustart steht bevor: neue Aufträge holt der neue Prozess
      try {
        const commands = await client.pollCommands(pollSeconds);
        failures = 0;
        for (const command of commands) {
          if (stopped) break;
          if (isRestarting()) {
            // Mit dem Update zusammen abgeholt: klar ablehnen, statt den Auftrag beim Neustart mittendrin abzubrechen
            void sendResultSafely(client, command.id, { status: 'failed', error: { code: 'CONFLICT', message: 'Der Agent startet nach einem Update neu – bitte gleich noch einmal versuchen' } });
            continue;
          }
          const label = PARALLEL_ACTIONS[command.action];
          const done = label ? trackJob(label) : null;
          const run = execute(command).catch((err) => {
            log.error(`Befehl ${command.id} unerwartet abgebrochen: ${err instanceof Error ? err.message : String(err)}`);
          });
          if (done) void run.finally(done);
          else await run;
        }
      } catch (err) {
        if (stopped) break;
        const message = err instanceof Error ? err.message : String(err);
        log.error(`Command-Poll-Fehler: ${message}`);
        failures += 1;
        await new Promise((resolve) => setTimeout(resolve, pollRetryDelay(failures, (err as { code?: string }).code)));
      }
    }
  };

  void loop();
  return {
    stop() {
      stopped = true;
    },
  };
}
