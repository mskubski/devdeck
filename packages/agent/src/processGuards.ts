import { log } from './logger.js';

const errText = (err: unknown): string => (err instanceof Error ? `${err.message}${err.stack ? `\n${err.stack.split('\n').slice(1, 4).join('\n')}` : ''}` : String(err));

/**
 * Globale Absicherung des laufenden Agenten: ein nicht abgefangener Fehler in einem Hintergrund-Task (Heartbeat, Scanner, Tunnel …)
 * wird geloggt, der Agent läuft weiter. Nur für den Dauerbetrieb (`start`) installieren; Start-Fehler beenden den Prozess weiterhin.
 */
export function installProcessGuards(proc: Pick<NodeJS.Process, 'on'> = process): void {
  proc.on('unhandledRejection', (reason: unknown) => {
    log.error(`Unbehandelter Promise-Fehler (Agent läuft weiter): ${errText(reason)}`);
  });
  proc.on('uncaughtException', (err: Error) => {
    log.error(`Unbehandelte Ausnahme (Agent läuft weiter): ${errText(err)}`);
  });
}

/**
 * Geordnetes Beenden bei SIGINT/SIGTERM: Aufräumer ausführen (Fehler werden nur geloggt), danach beenden – spätestens nach `forceAfterMs`.
 * Mehrfache Signale lösen nur einen Ablauf aus.
 */
export function installGracefulShutdown(
  stop: () => Promise<void> | void,
  proc: Pick<NodeJS.Process, 'on' | 'exit'> = process,
  forceAfterMs = 10_000,
): () => Promise<void> {
  let running: Promise<void> | null = null;
  const shutdown = (signal: string): Promise<void> => {
    if (running) return running;
    log.info(`${signal} empfangen – Agent wird beendet`);
    const force = setTimeout(() => proc.exit(1), forceAfterMs);
    force.unref?.();
    running = (async () => {
      try {
        await stop();
      } catch (err) {
        log.error(`Fehler beim Beenden: ${errText(err)}`);
      }
      clearTimeout(force);
      proc.exit(0);
    })();
    return running;
  };
  proc.on('SIGINT', () => void shutdown('SIGINT'));
  proc.on('SIGTERM', () => void shutdown('SIGTERM'));
  return () => shutdown('manuell');
}
