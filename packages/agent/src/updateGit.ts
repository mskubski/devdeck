import { AppError } from '@devdeck/shared';
import { git } from './git.js';

/** Branch, auf den Agent-Updates aktualisieren (wie beim Server-Update; per Umgebungsvariable änderbar). */
export function updateBranch(): string {
  return process.env.DEVDECK_UPDATE_BRANCH || 'main';
}

/**
 * Geänderte versionierte Dateien der Installation. Unversionierte Dateien (Notizen, lokale Dokumente) zählen nicht:
 * Checkout und Fast-Forward lassen sie liegen, und Git bricht ab, statt eine davon zu überschreiben.
 */
export async function changedTrackedFiles(root: string): Promise<string[]> {
  const res = await git(root, ['status', '--porcelain', '--untracked-files=no']);
  if (res.code !== 0) throw new AppError('INTERNAL', `git status fehlgeschlagen: ${res.stderr.trim().slice(0, 300)}`);
  return res.stdout.split('\n').filter(Boolean).map((line) => line.slice(3).trim());
}

export interface GitMove {
  beforeBranch: string;
  beforeHash: string;
  before: string;
  after: string;
  switched: boolean;
}

/**
 * Holt `origin/<target>` und führt den Checkout per Fast-Forward darauf. Steht der Ordner auf einem anderen Branch
 * (z. B. einem längst gemergten Feature-Branch, dessen Remote gelöscht wurde), wird auf `<target>` gewechselt –
 * statt an „no such ref was fetched“ zu scheitern. Vorausgesetzt: keine geänderten versionierten Dateien (vom Aufrufer geprüft).
 * Nie reset/stash; ein Update, das nicht per Fast-Forward möglich ist, bricht ab.
 */
export interface SwitchGuard {
  /** Vor einem Branch-Wechsel prüfen, ob der bisherige Branch Commits hat, die auf dem Ziel fehlen (Deploy). */
  guard: boolean;
  /** Ausdrücklich bestätigt: gepushte, aber nicht im Ziel enthaltene Commits dürfen aus dem laufenden Stand verschwinden. */
  allowSwitch?: boolean;
}

/** Fehlertext, wenn ein Wechsel Commits aus dem laufenden Stand entfernen würde; beginnt immer mit „Branch-Wechsel“ (die Oberfläche bietet dann „Trotzdem wechseln“ an). */
export function switchMessage(from: string, target: string, commits: string[]): string {
  const shown = commits.slice(0, 5).map((l) => `„${l}“`).join(', ');
  return `Branch-Wechsel von „${from}“ auf „${target}“ würde ${commits.length} Commit(s) aus dem laufenden Stand entfernen, die nicht in origin/${target} enthalten sind: `
    + `${shown}${commits.length > 5 ? ' …' : ''}. Es wurde nichts verändert. `
    + `Lösung: „${from}“ per Pull Request nach „${target}“ mergen und erneut deployen – oder „Trotzdem wechseln“ (die Commits bleiben auf dem Remote-Branch erhalten).`;
}

async function commitLines(root: string, args: string[]): Promise<string[]> {
  const res = await git(root, ['log', '--format=%h %s', '--max-count=50', ...args]);
  return res.code === 0 ? res.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : [];
}

export async function fastForwardToTarget(root: string, target = updateBranch(), opts: SwitchGuard = { guard: false }): Promise<GitMove> {
  const beforeBranch = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
  const beforeHash = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim();
  const before = (await git(root, ['rev-parse', '--short', 'HEAD'])).stdout.trim();

  const fetch = await git(root, ['fetch', 'origin', target], 5 * 60_000);
  if (fetch.code !== 0) {
    throw new AppError('GIT_UNREACHABLE', `git fetch origin ${target} fehlgeschlagen: ${fetch.stderr.trim().slice(0, 300)}`);
  }
  let switched = false;
  if (opts.guard && beforeBranch !== target && beforeBranch !== 'HEAD') {
    // Nie Arbeit verlieren: Commits, die auf keinem Remote liegen, blockieren den Wechsel immer
    const unpushed = await commitLines(root, [beforeBranch, '--not', '--remotes']);
    if (unpushed.length > 0) {
      const shown = unpushed.slice(0, 5).map((l) => `„${l}“`).join(', ');
      throw new AppError(
        'GIT_CONFLICT',
        `Wechsel von „${beforeBranch}“ auf „${target}“ gestoppt: ${unpushed.length} Commit(s) sind nur auf dieser Maschine und auf keinem Remote: ${shown}${unpushed.length > 5 ? ' …' : ''}. `
          + 'Es wurde nichts verändert. Bitte zuerst pushen („Pushen“) und per Pull Request zusammenführen.',
      );
    }
    if (!opts.allowSwitch) {
      const missing = await commitLines(root, [beforeBranch, '--not', `origin/${target}`]);
      if (missing.length > 0) throw new AppError('GIT_CONFLICT', switchMessage(beforeBranch, target, missing));
    }
  }
  if (beforeBranch !== target) {
    const co = await git(root, ['checkout', target]);
    if (co.code !== 0) {
      throw new AppError('GIT_CONFLICT', `Wechsel von „${beforeBranch}“ auf „${target}“ fehlgeschlagen: ${co.stderr.trim().slice(0, 300)}`);
    }
    switched = true;
  }
  const merge = await git(root, ['merge', '--ff-only', `origin/${target}`], 5 * 60_000);
  if (merge.code !== 0) {
    // Beim Branch-Wechsel zurück, damit nichts halb umgestellt bleibt
    if (switched) await git(root, ['checkout', beforeBranch === 'HEAD' ? beforeHash : beforeBranch]);
    throw new AppError('GIT_CONFLICT', `Kein Fast-Forward auf origin/${target} möglich: ${merge.stderr.trim().slice(0, 300)}`);
  }
  const after = (await git(root, ['rev-parse', '--short', 'HEAD'])).stdout.trim();
  return { beforeBranch, beforeHash, before, after, switched };
}

/** Nach einem Fehlschlag zurück auf den vorherigen Stand (versionierte Dateien waren vorher unverändert). */
export async function rollbackMove(root: string, move: GitMove): Promise<void> {
  if (move.beforeBranch && move.beforeBranch !== 'HEAD') await git(root, ['checkout', '-f', move.beforeBranch]);
  await git(root, ['reset', '--hard', move.beforeHash]);
}
