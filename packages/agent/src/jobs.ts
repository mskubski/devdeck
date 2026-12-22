import { AppError } from '@devdeck/shared';

/**
 * Was der Agent gerade nebenher erledigt (Backups, Restores, Kopien, freie Befehle). Ein Agent-Update beendet den Prozess –
 * es wartet deshalb, bis nichts mehr läuft, und startet erst danach.
 */
const active = new Map<symbol, string>();
let restarting = false;

/** Arbeit anmelden; die zurückgegebene Funktion meldet sie wieder ab. */
export function trackJob(label: string): () => void {
  const id = Symbol(label);
  active.set(id, label);
  return () => {
    active.delete(id);
  };
}

export const activeJobLabels = (): string[] => [...new Set(active.values())];

/** Wartet, bis nichts mehr läuft; nach `maxMs` ein verständlicher Fehler (es wurde dann noch nichts verändert). */
export async function waitForIdle(maxMs: number, everyMs = 1_000): Promise<void> {
  const end = Date.now() + maxMs;
  while (active.size > 0) {
    if (Date.now() >= end) {
      throw new AppError('CONFLICT', `Update nicht gestartet: Auf der Maschine läuft noch ${activeJobLabels().join(', ')}. Bitte später erneut versuchen.`);
    }
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
}

/** Ab jetzt keine neuen Aufträge mehr annehmen: Der Prozess beendet sich gleich für den Neustart. */
export function markRestarting(): void {
  restarting = true;
}

export const isRestarting = (): boolean => restarting;
