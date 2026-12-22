import os from 'node:os';
import { AppError } from '@devdeck/shared';
import { registerAction } from './index.js';
import { log } from '../logger.js';
import { readOptIn, runCommand, validateCommand } from '../remoteCommands.js';

let running = false;

/**
 * command.run – freier Befehl eines Administrators. Läuft nur, wenn diese Maschine lokal freigeschaltet wurde
 * (`commands on`), nie als root, einer nach dem anderen. Jeder Aufruf steht auch im lokalen Agent-Log, unabhängig vom Server.
 */
registerAction('command.run', async ({ payload }) => {
  const { command, timeoutMs } = validateCommand(payload);
  const optIn = readOptIn();
  if (!optIn.enabled) {
    log.warn(`Befehl aus DevDeck abgelehnt (Maschine nicht freigeschaltet): ${JSON.stringify(command.slice(0, 300))}`);
    throw new AppError('FORBIDDEN', `Befehle sind auf dieser Maschine nicht freigeschaltet${optIn.problem ? ` (${optIn.problem})` : ''} – nur lokal möglich mit „commands on“`);
  }
  if (process.getuid?.() === 0) throw new AppError('FORBIDDEN', 'Der Agent läuft als root – Befehle aus DevDeck sind dann gesperrt');
  if (running) throw new AppError('CONFLICT', 'Auf dieser Maschine läuft bereits ein Befehl');
  running = true;
  try {
    log.info(`Befehl aus DevDeck als ${os.userInfo().username}: ${JSON.stringify(command.slice(0, 300))}`);
    const result = await runCommand(command, timeoutMs);
    log.info(`Befehl beendet: Exit-Code ${result.exit_code ?? result.signal}${result.timed_out ? ' (Zeitlimit)' : ''}`);
    return { ...result } as Record<string, unknown>;
  } finally {
    running = false;
  }
});
