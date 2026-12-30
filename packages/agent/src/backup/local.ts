import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '@devdeck/shared';
import { managedSecretFilesIn } from '../secretFiles.js';
import { ALWAYS_EXCLUDED, run } from './fsutil.js';
import { tarProgram } from '../tar.js';

/** SQLite-Datei konsistent sichern (VACUUM INTO, auch bei laufender Anwendung); ohne node:sqlite als Dateikopie. */
export async function backupSqlite(source: string, dest: string): Promise<number> {
  if (!fs.existsSync(source) || !fs.statSync(source).isFile()) {
    throw new AppError('NOT_FOUND', `SQLite-Datei nicht gefunden: ${source}`);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  let sqlite: typeof import('node:sqlite') | null = null;
  try {
    sqlite = await import('node:sqlite');
  } catch {
    sqlite = null;
  }
  if (sqlite) {
    const db = new sqlite.DatabaseSync(source, { readOnly: true });
    try {
      db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    } finally {
      db.close();
    }
  } else {
    fs.copyFileSync(source, dest);
  }
  return fs.statSync(dest).size;
}

/** Ordner als .tar.gz sichern (System-`tar`, auch unter Windows 10+ vorhanden). Abhängigkeiten, .git und Zugangsdaten bleiben außen vor. */
export async function backupDirectory(source: string, dest: string, extraExclude: string[]): Promise<number> {
  if (!fs.existsSync(source) || !fs.statSync(source).isDirectory()) {
    throw new AppError('NOT_FOUND', `Ordner nicht gefunden: ${source}`);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  // Von DevDeck geschriebene Secret-Dateien liegen im Vault und gehören nicht im Klartext ins Backup
  const managed = managedSecretFilesIn(source).map((rel) => path.join(path.basename(source), rel).replace(/\\/g, '/'));
  const excludes = [...ALWAYS_EXCLUDED, ...managed, ...extraExclude].flatMap((p) => ['--exclude', p]);
  await run(tarProgram(), ['-czf', dest, ...excludes, '-C', path.dirname(source), path.basename(source)]);
  return fs.statSync(dest).size;
}

/**
 * Datei oder Ordner (Quelle `path`) als .tar.gz. Gleiches Format wie `backupDirectory`; eine einzelne Datei liegt allein im Archiv.
 * Ändert sich eine Datei während des Lesens, meldet GNU-tar das mit Code 1 – das Archiv ist trotzdem vollständig.
 */
export async function backupPath(source: string, dest: string, exclude: { names: string[]; paths: string[] }): Promise<number> {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const base = path.basename(source);
  const excludes = [...exclude.names, ...exclude.paths.map((rel) => `${base}/${rel}`)].flatMap((p) => ['--exclude', p]);
  try {
    await run(tarProgram(), ['-czf', dest, ...excludes, '-C', path.dirname(source), '--', base.startsWith('@') ? `./${base}` : base]); // „@name“ hieße für bsdtar: Inhalt eines Archivs übernehmen
  } catch (err) {
    const text = err instanceof Error ? err.message : '';
    if (process.platform !== 'linux' || !/file changed as we read it/.test(text) || /Cannot|Exiting with failure/.test(text)) throw err;
  }
  return fs.statSync(dest).size;
}

/** Verbindungsdaten für pg_dump/pg_restore: nur über Umgebungsvariablen (nie als Argument, sonst in der Prozessliste sichtbar). */
export function pgEnv(connection: string): { env: Record<string, string>; database: string } {
  let u: URL;
  try {
    u = new URL(connection);
  } catch {
    throw new AppError('VALIDATION', 'Die Datenbank-URL ist ungültig (erwartet: postgresql://benutzer:passwort@host:port/datenbank)');
  }
  if (u.protocol !== 'postgresql:' && u.protocol !== 'postgres:') {
    throw new AppError('VALIDATION', 'Die Datenbank-URL muss mit postgresql:// beginnen');
  }
  const database = decodeURIComponent(u.pathname.replace(/^\//, '')) || 'postgres';
  const env: Record<string, string> = {
    PGHOST: u.hostname,
    PGPORT: u.port || '5432',
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: database,
  };
  const ssl = u.searchParams.get('sslmode');
  if (ssl) env.PGSSLMODE = ssl;
  return { env, database };
}

export async function backupPostgres(connection: string, dest: string): Promise<number> {
  const { env } = pgEnv(connection);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await run('pg_dump', ['--format=custom', '--no-owner', '--file', dest], { env });
  return fs.statSync(dest).size;
}

// ── Wiederherstellung (nur über die bestätigte Restore-Aktion) ──

/** Bestehende Dateien zur Seite legen, damit ein Restore sie nicht unwiederbringlich überschreibt. */
function setAside(preDir: string, label: string, files: string[]): void {
  fs.mkdirSync(path.join(preDir, label), { recursive: true });
  for (const f of files) {
    if (fs.existsSync(f)) fs.renameSync(f, path.join(preDir, label, path.basename(f)));
  }
}

export function restoreSqlite(bundleFile: string, target: string, preDir: string, id: string): void {
  if (!fs.existsSync(bundleFile)) throw new AppError('NOT_FOUND', `Im Backup fehlt ${path.basename(bundleFile)}`);
  setAside(preDir, id, [target, `${target}-wal`, `${target}-shm`]);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(bundleFile, target);
}

/**
 * Prüft die Mitgliederliste eines tar-Archivs vor dem Entpacken: alle Einträge müssen `<base>` oder `<base>/…` sein;
 * keine absoluten Pfade, keine `..`-Segmente, keine Symlinks/Hardlinks/Geräte. `types` enthält je Eintrag das
 * erste Zeichen der ausführlichen Auflistung (`-`, `d`, `l`, `h`, …).
 */
export function validateTarMembers(names: string[], types: string[], base: string): void {
  if (names.length !== types.length) throw new AppError('VALIDATION', 'Archiv-Auflistung ist nicht eindeutig lesbar – Restore abgelehnt');
  if (names.length === 0) throw new AppError('VALIDATION', 'Archiv ist leer – Restore abgelehnt');
  for (let i = 0; i < names.length; i++) {
    const raw = names[i]!;
    const name = raw.replace(/\\/g, '/');
    if (name.startsWith('/') || /^[A-Za-z]:/.test(name) || raw.includes('\0')) {
      throw new AppError('FORBIDDEN', `Archiv enthält absoluten Pfad: ${raw.slice(0, 120)}`);
    }
    const parts = name.replace(/^(\.\/)+/, '').split('/').filter((p) => p !== '' && p !== '.');
    if (parts.includes('..')) throw new AppError('FORBIDDEN', `Archiv enthält „..“ im Pfad: ${raw.slice(0, 120)}`);
    if (parts[0] !== base) throw new AppError('FORBIDDEN', `Archiv-Eintrag außerhalb von „${base}/“: ${raw.slice(0, 120)}`);
    const t = types[i]!;
    if (t !== '-' && t !== 'd') throw new AppError('FORBIDDEN', `Archiv enthält Link/Sonderdatei (Typ „${t}“): ${raw.slice(0, 120)}`);
  }
}

async function listTarMembers(bundleFile: string): Promise<{ names: string[]; types: string[] }> {
  const big = 512 * 1024 * 1024;
  const names = (await run(tarProgram(), ['-tzf', bundleFile], { maxBuffer: big, timeoutMs: 600_000 })).stdout.split(/\r?\n/).filter((l) => l !== '');
  const types = (await run(tarProgram(), ['-tvzf', bundleFile], { maxBuffer: big, timeoutMs: 600_000 })).stdout
    .split(/\r?\n/)
    .filter((l) => l !== '')
    .map((l) => l[0]!);
  return { names, types };
}

export async function restoreDirectory(bundleFile: string, target: string, preDir: string, id: string): Promise<void> {
  if (!fs.existsSync(bundleFile)) throw new AppError('NOT_FOUND', `Im Backup fehlt ${path.basename(bundleFile)}`);
  // Archiv vor jedem Eingriff prüfen (Mitglieder nur unter `<basename>/`, keine Links)
  const listing = await listTarMembers(bundleFile);
  validateTarMembers(listing.names, listing.types, path.basename(target));
  const aside = path.join(preDir, id, path.basename(target));
  fs.mkdirSync(path.dirname(aside), { recursive: true });
  const hadTarget = fs.existsSync(target);
  if (hadTarget) fs.renameSync(target, aside);
  try {
    await run(tarProgram(), ['-xzf', bundleFile, '--no-same-owner', '-C', path.dirname(target)]);
  } catch (err) {
    // Zustand vor dem Restore wiederherstellen
    fs.rmSync(target, { recursive: true, force: true });
    if (hadTarget) fs.renameSync(aside, target);
    throw err;
  }
}

export async function restorePostgres(bundleFile: string, connection: string): Promise<void> {
  if (!fs.existsSync(bundleFile)) throw new AppError('NOT_FOUND', `Im Backup fehlt ${path.basename(bundleFile)}`);
  const { env, database } = pgEnv(connection);
  await run('pg_restore', ['--clean', '--if-exists', '--no-owner', '--no-privileges', '--dbname', database, bundleFile], { env });
}
