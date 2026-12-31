import fs from 'node:fs';
import path from 'node:path';
import { AppError, BACKUP_MANIFEST_FILE, BACKUP_TARGET_MISSING, BUNDLE_NAME_PATTERN } from '@devdeck/shared';

/** Kennzeichnet einen Backup-Ordner. Fehlt die Datei, ist das Laufwerk vermutlich nicht eingebunden (der leere Ordner darunter ist sichtbar). */
export const TARGET_MARKER = '.devdeck-backup.json';

/** Ziel muss ein absoluter, nicht-trivialer Pfad sein (nie das Wurzelverzeichnis). */
export function checkTargetDir(targetDir: string): string {
  if (!path.isAbsolute(targetDir)) throw new AppError('VALIDATION', 'Der Backup-Ordner muss ein absoluter Pfad sein');
  const resolved = path.resolve(targetDir);
  if (path.dirname(resolved) === resolved) throw new AppError('VALIDATION', 'Das Wurzelverzeichnis ist als Backup-Ordner nicht zulässig');
  return resolved;
}

export const targetMissing = (dir: string): AppError =>
  new AppError('NOT_FOUND', `${BACKUP_TARGET_MISSING}: In ${dir} fehlen die bisherigen Backups. Ist das Laufwerk oder die Netzwerkfreigabe eingebunden? Es wurde nichts geschrieben.`);

function hasBundles(dir: string): boolean {
  return fs.readdirSync(dir, { withFileTypes: true }).some((e) => e.isDirectory() && BUNDLE_NAME_PATTERN.test(e.name) && fs.existsSync(path.join(dir, e.name, BACKUP_MANIFEST_FILE)));
}

/** Ein schon benutztes Ziel muss wiederzuerkennen sein: an der Markierung oder (Ordner älterer Agents) an vorhandenen Backups. */
export function assertKnownTarget(dir: string): void {
  if (!fs.existsSync(dir) || !(fs.existsSync(path.join(dir, TARGET_MARKER)) || hasBundles(dir))) throw targetMissing(dir);
}

/**
 * Backup-Ordner für Versionen vorbereiten. `known`: Laut Server liegen hier schon Backups – dann wird nie ein neuer Ordner angelegt,
 * sonst landeten sie bei nicht eingebundenem Laufwerk unbemerkt auf der Systemplatte.
 */
export function openBackupTarget(targetDir: string, known: boolean): string {
  const dir = checkTargetDir(targetDir);
  if (known) assertKnownTarget(dir);
  else fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Nach einem gelungenen Backup: Ordner als benutzt kennzeichnen. */
export function markBackupTarget(dir: string, jobId: string): void {
  const marker = path.join(dir, TARGET_MARKER);
  if (!fs.existsSync(marker)) {
    fs.writeFileSync(marker, JSON.stringify({ job_id: jobId, created_at: new Date().toISOString(), note: 'Backup-Ordner von DevDeck. Diese Datei bitte nicht löschen: Daran erkennt DevDeck, dass das Laufwerk eingebunden ist.' }, null, 2), { mode: 0o600 });
  }
}
