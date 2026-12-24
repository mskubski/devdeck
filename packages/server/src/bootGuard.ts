import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

/**
 * Startwächter: läuft vor allen anderen Modulen des Servers (erster Import in index.ts) und benutzt bewusst nur Node-Bordmittel,
 * damit er auch dann arbeitet, wenn der neue Stand beim Laden abstürzt.
 *
 * Nach einem Update liegt im Datenordner ein Merker. Startet der neue Stand mehrmals nicht bis zur Bestätigung durch,
 * geht der Startwächter auf den vorherigen Code zurück. Die Datenbank fasst er nie an: Hat der neue Stand sie bereits umgebaut,
 * bleibt der Code stehen und ein Mensch entscheidet (Restore nur im Terminal, siehe README).
 */
export interface PendingUpdate {
  from_hash: string;
  from_branch: string;
  target_branch: string;
  to_hash: string;
  schema_before: number;
  attempts: number;
  agents: boolean;
  actor: { id: string | null; label: string; type: 'user' | 'system' };
}

export interface GuardReport {
  to_hash: string;
  error: string;
  rolled_back: boolean;
}

export const MAX_START_ATTEMPTS = 3;
export const pendingFile = (dataDir: string): string => path.join(dataDir, 'update-pending.json');
export const reportFile = (dataDir: string): string => path.join(dataDir, 'update-report.json');

export function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function writeJson(file: string, value: unknown): void {
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

function schemaVersion(dataDir: string): number | null {
  try {
    const db = new DatabaseSync(path.join(dataDir, 'devdeck.db'), { readOnly: true });
    try {
      return Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export type GuardOutcome = 'none' | 'counted' | 'rolled_back' | 'stuck';

export function runBootGuard(dataDir: string, repoRoot: string, run: (cmd: string, args: string[]) => string): GuardOutcome {
  const file = pendingFile(dataDir);
  const pending = readJson<PendingUpdate>(file);
  if (!pending) return 'none';
  if (pending.attempts < MAX_START_ATTEMPTS) {
    writeJson(file, { ...pending, attempts: pending.attempts + 1 });
    return 'counted';
  }
  const giveUp = (error: string): GuardOutcome => {
    console.error(`[DevDeck] ${error}`);
    writeJson(reportFile(dataDir), { to_hash: pending.to_hash, error, rolled_back: false } satisfies GuardReport);
    fs.rmSync(file, { force: true });
    return 'stuck';
  };
  // Jemand hat inzwischen von Hand einen anderen Stand ausgecheckt: den nicht überschreiben
  try {
    if (run('git', ['rev-parse', 'HEAD']).trim() !== pending.to_hash) {
      fs.rmSync(file, { force: true });
      return 'none';
    }
  } catch {
    /* unten scheitert git dann mit einer verständlichen Meldung */
  }
  if (!/^[0-9a-f]{40}$/.test(pending.from_hash)) return giveUp('Der neue Stand startet nicht, der vorherige ist unbekannt – bitte manuell prüfen.');
  if (schemaVersion(dataDir) !== pending.schema_before) {
    return giveUp(
      'Der neue Stand startet nicht, hat die Datenbank aber schon umgebaut. Der alte Code kann sie nicht lesen, deshalb wird nichts automatisch zurückgesetzt. ' +
        'Bitte das Protokoll prüfen (journalctl --user -u devdeck-server); die Datensicherung von vor dem Update liegt im Backup-Ordner.',
    );
  }
  try {
    if (run('git', ['status', '--porcelain', '--untracked-files=no']).trim()) return giveUp('Der neue Stand startet nicht; wegen lokaler Änderungen im Server-Ordner wird nicht zurückgesetzt.');
    console.error(`[DevDeck] Der neue Stand ist ${pending.attempts}-mal nicht richtig gestartet – zurück auf ${pending.from_hash.slice(0, 7)} …`);
    if (pending.from_branch === pending.target_branch) run('git', ['reset', '--hard', pending.from_hash]);
    else run('git', ['checkout', pending.from_branch === 'HEAD' ? pending.from_hash : pending.from_branch]);
    run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund']);
    run('npm', ['run', 'build']);
  } catch (err) {
    return giveUp(`Der neue Stand startet nicht, und das Zurücksetzen ist fehlgeschlagen: ${(err instanceof Error ? err.message : String(err)).split('\n')[0]!.slice(0, 300)}`);
  }
  writeJson(reportFile(dataDir), {
    to_hash: pending.to_hash, rolled_back: true,
    error: `Der neue Stand (${pending.to_hash.slice(0, 7)}) ist nach dem Update nicht gestartet. DevDeck läuft wieder mit dem vorherigen Stand ${pending.from_hash.slice(0, 7)}.`,
  } satisfies GuardReport);
  fs.rmSync(file, { force: true });
  return 'rolled_back';
}

/** Umgebung für git/npm ohne DevDeck-Konfiguration und Zugangsdaten (wie im Update selbst, hier ohne Import). */
function childEnv(): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { GIT_TERMINAL_PROMPT: '0' };
  for (const [k, v] of Object.entries(process.env)) if (!/^DEVDECK_|PASSWORD|SECRET|TOKEN|KEY|CREDENTIAL|PRIVATE/i.test(k)) out[k] = v;
  return out;
}

const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.js');
if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === pathToFileURL(entry).href && process.env.DEVDECK_TRIAL !== '1') {
  const repoRoot = path.resolve(process.env.DEVDECK_REPO_ROOT ?? path.join(path.dirname(entry), '..', '..', '..'));
  let outcome: GuardOutcome = 'none';
  try {
    outcome = runBootGuard(path.resolve(process.env.DEVDECK_DATA_DIR ?? './data'), repoRoot, (cmd, args) =>
      execFileSync(cmd, args, { cwd: repoRoot, encoding: 'utf8', timeout: 10 * 60_000, maxBuffer: 20 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv(), shell: process.platform === 'win32' && cmd === 'npm' }));
  } catch (err) {
    console.error('[DevDeck] Startwächter fehlgeschlagen:', err); // nie den Start verhindern
  }
  if (outcome === 'rolled_back') process.exit(75); // systemd startet mit dem vorherigen Stand neu
}
