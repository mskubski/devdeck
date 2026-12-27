import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { AppError, type GitState } from '@devdeck/shared';
import { resolveExecutable, spawnEnv } from './executables.js';

const exec = promisify(execFile);

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Git ohne Shell ausführen (keine Interpreter-Injection). */
export async function git(
  cwd: string,
  args: string[],
  timeoutMs = 60_000,
  env?: Record<string, string>,
): Promise<GitResult> {
  try {
    const { stdout, stderr } = await exec(resolveExecutable('git') ?? 'git', args, {
      cwd,
      timeout: timeoutMs,
      // Meldungen immer englisch, damit die Fehlererkennung auf deutschen/anderssprachigen Systemen greift
      // und nie nach Zugangsdaten fragen (der Agent hat kein Terminal, der Aufruf würde bis zum Zeitlimit hängen)
      env: spawnEnv({ LC_ALL: 'C', LANGUAGE: 'C', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', ...(env ?? {}) }),
      windowsHide: true,
      maxBuffer: 10 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
    if (typeof e.code === 'number') {
      return { code: e.code, stdout: e.stdout ?? '', stderr: e.stderr ?? e.message ?? '' };
    }
    throw err;
  }
}

/**
 * Den Stand des Remotes holen (nur lesend: `git fetch`, ändert weder Arbeitsverzeichnis noch Branches), damit „ahead/behind“
 * den echten GitHub-Stand zeigt und nicht den des letzten manuellen Fetch. Nie nach Zugangsdaten fragen. Liefert false, wenn der Remote nicht erreichbar war.
 */
export async function fetchRemote(cwd: string): Promise<boolean> {
  try {
    const res = await git(cwd, ['fetch', '--quiet', '--prune', 'origin'], 30_000, { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' });
    return res.code === 0;
  } catch {
    return false;
  }
}

/** Strukturierten Fehler aus einem fehlgeschlagenen Git-Lauf ableiten. */
export function gitError(result: GitResult, operation: string): AppError {
  const err = `${result.stderr}\n${result.stdout}`.toLowerCase();
  if (
    err.includes('could not resolve host') ||
    err.includes('unable to access') ||
    err.includes('connection refused') ||
    err.includes('network is unreachable') ||
    err.includes('repository not found')
  ) {
    return new AppError('GIT_UNREACHABLE', `Git-Remote nicht erreichbar bei ${operation}`);
  }
  if (err.includes('conflict') || err.includes('merge conflict')) {
    return new AppError('GIT_CONFLICT', `Git-Konflikt bei ${operation}`);
  }
  if (err.includes('not possible to fast-forward') || err.includes('divergent branches')) {
    return new AppError('GIT_CONFLICT', `Kein Fast-Forward möglich bei ${operation} – manuelle Lösung nötig`);
  }
  if (err.includes('would be overwritten')) {
    const files = `${result.stderr}`.split('\n').filter((l) => /^\s+\S/.test(l)).map((l) => l.trim()).slice(0, 10);
    return new AppError('GIT_DIRTY', `STOP bei ${operation}: lokale Änderungen würden überschrieben${files.length ? ` (${files.join(', ')})` : ''}. Es wurde nichts verändert – diese Dateien committen oder zurücksetzen und erneut syncen.`);
  }
  if (err.includes('not a git repository')) {
    return new AppError('GIT_UNREACHABLE', 'Verzeichnis ist kein Git-Repository');
  }
  return new AppError('GIT_UNREACHABLE', `Git-Fehler bei ${operation}: ${result.stderr.trim().slice(0, 300)}`);
}

export async function isGitRepo(cwd: string): Promise<boolean> {
  const res = await git(cwd, ['rev-parse', '--is-inside-work-tree'], 10_000);
  return res.code === 0 && res.stdout.trim() === 'true';
}

/**
 * Vollständigen Git-Zustand erfassen.
 * `dirty` = es gibt lokale Änderungen – der Sync darf dann NIEMALS überschreiben.
 */
export async function gitStatus(cwd: string): Promise<GitState> {
  const branchRes = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const branch = branchRes.code === 0 ? branchRes.stdout.trim() : null;
  const commitRes = await git(cwd, ['rev-parse', 'HEAD']);
  const commit = commitRes.code === 0 ? commitRes.stdout.trim() : null;
  const porcelain = await git(cwd, ['status', '--porcelain']);
  const files =
    porcelain.code === 0
      ? porcelain.stdout
          .split('\n')
          .filter(Boolean)
          .map((line) => line.slice(3))
      : [];
  let ahead = 0;
  let behind = 0;
  if (branch && branch !== 'HEAD') {
    const count = await git(cwd, ['rev-list', '--left-right', '--count', `@{u}...HEAD`]);
    if (count.code === 0) {
      const [b, a] = count.stdout.trim().split(/\s+/);
      behind = Number(b ?? 0) || 0;
      ahead = Number(a ?? 0) || 0;
    }
  }
  const authorRes = await git(cwd, ['log', '-1', '--format=%an|%aI|%s']);
  const state: GitState = { branch, commit, dirty: files.length > 0, ahead, behind, files: files.slice(0, 200) };
  if (authorRes.code === 0) {
    const parts = authorRes.stdout.trim().split('|');
    state.author = parts[0] ?? null;
    state.committed_at = parts[1] ?? null;
    state.message = parts.slice(2).join('|') || null;
  }
  return state;
}

export async function clone(url: string, targetDir: string, branch?: string | null, config: Array<[string, string]> = []): Promise<void> {
  // Optionen müssen VOR `--` stehen, sonst interpretiert Git sie als Pfade.
  // `clone -c` trägt die Einstellungen vor dem ersten Abruf in das neue Repository ein.
  const args = ['clone', ...config.flatMap(([k, v]) => ['-c', `${k}=${v}`]), ...(branch ? ['--branch', branch] : []), '--', url, targetDir];
  const res = await git(process.cwd(), args, 10 * 60_000);
  if (res.code !== 0) throw gitError(res, 'clone');

  // Robustheit 1: Bare-Remotes ohne HEAD (leere, später befüllte Repos) liefern
  // einen Klon ohne ausgecheckte Dateien – dann explizit initialisieren.
  if (!(await isGitRepo(targetDir)) && branch) {
    fs.mkdirSync(targetDir, { recursive: true });
    const init = await git(targetDir, ['init', '-b', branch], 30_000);
    if (init.code !== 0) throw gitError(init, 'init (leeres Remote)');
    const add = await git(targetDir, ['remote', 'add', 'origin', url], 30_000);
    if (add.code !== 0) throw gitError(add, 'remote add (leeres Remote)');
    const fetchRes = await git(targetDir, ['fetch', 'origin'], 60_000);
    if (fetchRes.code !== 0) throw gitError(fetchRes, 'fetch (leeres Remote)');
    const checkout = await git(targetDir, ['checkout', branch, '--'], 60_000);
    if (checkout.code !== 0) throw gitError(checkout, 'checkout (leeres Remote)');
    return;
  }

  // Robustheit 2: Remote-HEAD zeigt ins Leere (der Klon hängt dann an einem
  // nicht existenten lokalen Branch, z. B. master statt main). Falls der lokale
  // HEAD kein Branch ist, gewünschten (oder ersten verfügbaren) Remote-Branch
  // auschecken.
  const head = await git(targetDir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const headName = head.code === 0 ? head.stdout.trim() : null;
  if (head.code !== 0 || headName === 'HEAD') {
    const branches = await git(targetDir, ['branch', '-r', '--format=%(refname:short)']);
    const remoteBranches = branches.code === 0 ? branches.stdout.split('\n').filter(Boolean) : [];
    const wanted = branch ? `origin/${branch}` : (remoteBranches.find((b) => b === 'origin/main') ?? remoteBranches[0]);
    if (wanted && remoteBranches.includes(wanted)) {
      const localName = wanted.replace(/^origin\//, '');
      const checkout = await git(targetDir, ['checkout', '-B', localName, '--track', wanted, '--'], 60_000);
      if (checkout.code !== 0) throw gitError(checkout, 'checkout (Remote-HEAD)');
    }
  }
}

export type SyncStrategy = 'ff' | 'merge';

/** Pfade aus `git status --porcelain` (Umbenennungen „alt -> neu“ zählen mit beiden Namen, Anführungszeichen entfernt). */
export function dirtyPaths(files: string[]): string[] {
  return files.flatMap((f) => f.split(' -> ')).map((f) => f.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
}

/**
 * Dateien, die ein Update vom Upstream ändern würde (seit der gemeinsamen Basis). Holt dafür den Remote-Stand.
 * Ohne Upstream: leere Menge (es gibt nichts zu holen).
 */
export async function incomingChangedFiles(cwd: string): Promise<Set<string>> {
  const upstream = await git(cwd, ['rev-parse', '--abbrev-ref', '@{u}']);
  if (upstream.code !== 0) return new Set();
  const fetchRes = await git(cwd, ['fetch', '--all', '--prune']);
  if (fetchRes.code !== 0) throw gitError(fetchRes, 'fetch');
  const diff = await git(cwd, ['diff', '--name-only', `HEAD...${upstream.stdout.trim()}`]);
  if (diff.code !== 0) throw gitError(diff, 'diff');
  return new Set(diff.stdout.split('\n').map((l) => l.trim()).filter(Boolean));
}

/** Fehlertext für abgewichene Branches; beginnt immer mit „Branch abgewichen“ (die Oberfläche bietet dann das Zusammenführen an). */
export function divergedMessage(ahead: number, behind: number, localOnly: string[]): string {
  const shown = localOnly.slice(0, 5).map((l) => `„${l}“`).join(', ');
  return `Branch abgewichen: ${ahead} lokale Commit(s), die nicht auf dem Remote sind, und ${behind} neue Commit(s) auf dem Remote – ein reines Vorspulen (Fast-Forward) ist nicht möglich. `
    + `Lokal nur: ${shown}${localOnly.length > 5 ? ' …' : ''}. Es wurde nichts verändert. `
    + 'Lösung: „Zusammenführen & syncen“ (Merge, nie ein Überschreiben) oder die lokalen Commits auf der Maschine pushen/rebasen.';
}

/**
 * Remote-Stand holen und den Workspace aktualisieren – niemals reset/stash/clean (Spezifikation §10).
 * 'ff': nur Fast-Forward; weichen lokaler und Remote-Branch ab, gibt es einen klaren Fehler samt den lokalen Commits.
 * 'merge': nur auf ausdrücklichen Wunsch – führt den Remote-Stand per Merge-Commit hinein; bei Konflikten wird abgebrochen und nichts verändert.
 */
export async function pullFFOnly(cwd: string, strategy: SyncStrategy = 'ff'): Promise<{ updated: boolean; merged?: boolean }> {
  // Ohne Tracking-Branch gibt es nichts zu holen – kein Fehler.
  const upstream = await git(cwd, ['rev-parse', '--abbrev-ref', '@{u}']);
  if (upstream.code !== 0) return { updated: false };
  const upstreamRef = upstream.stdout.trim();

  const fetchRes = await git(cwd, ['fetch', '--all', '--prune']);
  if (fetchRes.code !== 0) throw gitError(fetchRes, 'fetch');

  const counts = await git(cwd, ['rev-list', '--left-right', '--count', `HEAD...${upstreamRef}`]);
  const [aheadStr, behindStr] = counts.code === 0 ? counts.stdout.trim().split(/\s+/) : [];
  const ahead = Number.parseInt(aheadStr ?? '', 10);
  const behind = Number.parseInt(behindStr ?? '', 10);

  if (Number.isFinite(ahead) && Number.isFinite(behind)) {
    if (behind === 0) return { updated: false }; // nichts Neues (lokal höchstens voraus)
    if (ahead > 0) {
      if (strategy !== 'merge') {
        const log = await git(cwd, ['log', '--format=%h %s', '--max-count=10', `${upstreamRef}..HEAD`]);
        throw new AppError('GIT_CONFLICT', divergedMessage(ahead, behind, log.stdout.split('\n').filter(Boolean)));
      }
      return mergeUpstream(cwd, upstreamRef);
    }
  }
  const pullRes = await git(cwd, ['pull', '--ff-only']);
  if (pullRes.code === 0) return { updated: true };
  throw gitError(pullRes, 'pull --ff-only');
}

/** Merge des Upstreams; fehlt eine Git-Identität, wird nur für diesen Commit eine neutrale gesetzt. Bei Konflikten: abbrechen. */
async function mergeUpstream(cwd: string, upstreamRef: string): Promise<{ updated: boolean; merged: boolean }> {
  const name = await git(cwd, ['config', 'user.name']);
  const email = await git(cwd, ['config', 'user.email']);
  const identity: Record<string, string> = {};
  if (!name.stdout.trim()) Object.assign(identity, { GIT_AUTHOR_NAME: 'DevDeck', GIT_COMMITTER_NAME: 'DevDeck' });
  if (!email.stdout.trim()) Object.assign(identity, { GIT_AUTHOR_EMAIL: 'devdeck@localhost', GIT_COMMITTER_EMAIL: 'devdeck@localhost' });
  const res = await git(cwd, ['merge', '--no-ff', '--no-edit', upstreamRef], 120_000, identity);
  if (res.code === 0) return { updated: true, merged: true };
  const conflicts = await git(cwd, ['diff', '--name-only', '--diff-filter=U']);
  await git(cwd, ['merge', '--abort']);
  const files = conflicts.stdout.split('\n').filter(Boolean).slice(0, 10);
  throw new AppError('GIT_CONFLICT', `Zusammenführen abgebrochen – Konflikte in: ${files.join(', ') || '(unbekannt)'}. Es wurde nichts verändert; bitte auf der Maschine von Hand lösen.`);
}

/** Fehler eines abgelehnten/fehlgeschlagenen Pushs verständlich machen. */
export function pushError(result: GitResult): AppError {
  const err = `${result.stderr}\n${result.stdout}`;
  const low = err.toLowerCase();
  if (low.includes('gh006') || low.includes('protected branch')) {
    return new AppError('GIT_CONFLICT', 'Push abgelehnt: Der Branch ist auf GitHub geschützt – direkt pushen ist nicht erlaubt (Pull Request nötig).');
  }
  if (low.includes('non-fast-forward') || low.includes('fetch first') || low.includes('[rejected]') || low.includes('failed to push some refs')) {
    return new AppError('GIT_CONFLICT', 'Push abgelehnt: Auf GitHub gibt es neuere Commits. Bitte zuerst „Sync“ (bei abgewichenem Branch „Zusammenführen & syncen“) und danach erneut pushen.');
  }
  if (low.includes('authentication failed') || low.includes('could not read username') || low.includes('permission denied') || low.includes('publickey') || low.includes('403') || low.includes('denied to')) {
    return new AppError('GIT_UNREACHABLE', 'Push nicht erlaubt: Auf dieser Maschine fehlen Zugangsdaten mit Schreibrecht für GitHub (Deploy-Key mit Schreibrecht oder Token einrichten).');
  }
  if (low.includes('could not resolve host') || low.includes('unable to access') || low.includes('connection refused') || low.includes('network is unreachable')) {
    return new AppError('GIT_UNREACHABLE', 'GitHub nicht erreichbar beim Push.');
  }
  return new AppError('GIT_UNREACHABLE', `Git-Fehler bei push: ${result.stderr.trim().slice(0, 300)}`);
}

/**
 * Pusht den aktuellen Branch nach origin – nie Force. Mit Tracking-Branch ein einfaches `git push`,
 * sonst wird der Tracking-Branch mit `-u origin HEAD` angelegt. Fragt nie interaktiv nach Zugangsdaten.
 */
export async function pushCurrentBranch(cwd: string): Promise<void> {
  const noPrompt = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes' };
  const upstream = await git(cwd, ['rev-parse', '--abbrev-ref', '@{u}']);
  const args = upstream.code === 0 ? ['push'] : ['push', '-u', 'origin', 'HEAD'];
  const res = await git(cwd, args, 90_000, noPrompt);
  if (res.code !== 0) throw pushError(res);
}
