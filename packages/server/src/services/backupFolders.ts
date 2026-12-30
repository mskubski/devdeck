import path from 'node:path';
import { AppError } from '@devdeck/shared';
import type { AppContext } from '../context.js';

/** Wer einen Backup-Ordner auf einer Maschine benutzt: die Replik eines Jobs bzw. der System-Backups oder ein Job selbst (Primär-Ordner). */
export interface FolderUser {
  type: 'replica' | 'job';
  /** `backup_replicas.job_key` (Job-ID oder „system“) bzw. Job-ID. */
  key: string;
}

/** Vergleichbare Schreibweise eines Ordners (Trennzeichen, `..`, Schrägstrich am Ende; unter Windows ohne Groß-/Kleinschreibung). */
export function folderKey(platform: string, dir: string): string {
  return platform === 'win32' ? path.win32.resolve(dir).toLowerCase() : path.posix.resolve(dir);
}

/** Alle Nutzer dieses Ordners auf der Maschine – auch pausierte: Deren Backups liegen weiterhin dort. */
export function folderUsers(ctx: AppContext, machineId: string, platform: string, dir: string, except: FolderUser): FolderUser[] {
  const wanted = folderKey(platform, dir);
  const rows = ctx.db.all<{ type: 'replica' | 'job'; key: string; target_dir: string }>(
    `SELECT 'replica' AS type, job_key AS key, target_dir FROM backup_replicas WHERE machine_id = ?
     UNION ALL SELECT 'job', id, target_dir FROM backup_jobs WHERE COALESCE(target_machine_id, machine_id) = ?`,
    machineId, machineId,
  );
  return rows
    .filter((r) => !(r.type === except.type && r.key === except.key) && folderKey(platform, r.target_dir) === wanted)
    .map(({ type, key }) => ({ type, key }));
}

/** Ein Ordner gehört genau einem Backup: Aufbewahrung und Abgleich verwalten den ganzen Ordner und kämen sich sonst in die Quere. */
export function assertFolderFree(ctx: AppContext, machine: { id: string; name: string; platform: string }, dir: string, self: FolderUser): void {
  if (folderUsers(ctx, machine.id, machine.platform, dir, self).length > 0) {
    throw new AppError('VALIDATION', `Der Ordner wird auf „${machine.name}“ bereits von einem anderen Backup benutzt – bitte einen eigenen Ordner angeben, damit sich die Backups nicht gegenseitig löschen`);
  }
}
