import path from 'node:path';
import { AppError, isLockedPath, isPathWithin } from '@devdeck/shared';
import type { AppContext } from '../context.js';
import { assertMachineUsable } from '../auth/middleware.js';

/** Wer bindet eine Maschine? `id === null`: System/Zeitplan/automatische Vorschläge (keine Prüfung, die Bindung besteht bereits). */
export interface BindingActor {
  id: string | null;
  isAdmin?: boolean;
}

/**
 * Darf der Handelnde diese Maschine in diesem Projekt binden (Monitor, Backup-Job, Replik)?
 * Gleiche Regel wie beim Anlegen von Workspaces (P0-3): eigene Maschine, Maschine eines Projektmitglieds, Admin überall.
 * Widerrufene Maschinen sind nie bindbar.
 */
export function assertMachineBindable(ctx: AppContext, machineId: string, projectId: string | null, actor: BindingActor): void {
  if (actor.id === null) return;
  const row = ctx.db.get<{ revoked_at: string | null }>('SELECT revoked_at FROM machines WHERE id = ?', machineId);
  if (!row || row.revoked_at) throw new AppError('NOT_FOUND', 'Maschine nicht gefunden oder widerrufen');
  let admin = actor.isAdmin;
  if (admin === undefined) admin = ctx.db.get<{ system_role: string }>('SELECT system_role FROM users WHERE id = ?', actor.id)?.system_role === 'admin';
  assertMachineUsable(ctx.db, machineId, projectId ?? '', { id: actor.id, system_role: admin ? 'admin' : 'developer' });
}

const pathFor = (platform: string): typeof path.posix => (platform === 'win32' ? path.win32 : path.posix);

/**
 * „Nur Backup“-Projekte lesen und schreiben beliebige Ordner. Deshalb reicht die Projektmitgliedschaft des Besitzers hier nicht:
 * Einrichten darf nur, wem die Maschine gehört, oder ein Admin.
 */
export function assertMachineOwned(ctx: AppContext, machineId: string, actor: BindingActor): void {
  if (actor.id === null) return;
  const row = ctx.db.get<{ owner_user_id: string; revoked_at: string | null }>('SELECT owner_user_id, revoked_at FROM machines WHERE id = ?', machineId);
  const admin = ctx.db.get<{ system_role: string }>('SELECT system_role FROM users WHERE id = ?', actor.id)?.system_role === 'admin';
  if (!row || row.revoked_at || (row.owner_user_id !== actor.id && !admin)) {
    throw new AppError('NOT_FOUND', 'Maschine nicht gefunden – in „Nur Backup“-Projekten sind nur eigene Maschinen erlaubt');
  }
}

/** Sicherer Ordner für Sicherungen? Wirft bei Systempfaden, Schlüsselordnern und Pfaden mit „..“-Tricks. */
export function assertSafeBackupDir(platform: string, resolvedDir: string, what = 'Backup-Ordner'): void {
  if (isLockedPath(platform, resolvedDir)) {
    throw new AppError('VALIDATION', `${what} liegt in einem geschützten Systemverzeichnis und ist nicht zulässig`);
  }
}

/**
 * Quellpfade eines Backup-Jobs: Hat das Projekt auf dieser Maschine Workspaces, müssen Datei-/SQLite-Quellen darin liegen.
 * Ohne Workspace auf der Maschine ist die Grenze nicht bestimmbar (Pfad bleibt zulässig, ist aber absolut zu schreiben).
 */
export function assertSourcePathsAllowed(ctx: AppContext, projectId: string, machine: { id: string; platform: string }, sources: Array<{ kind: string; config: Record<string, unknown> }>): void {
  const p = pathFor(machine.platform);
  const roots = ctx.db.all<{ local_path: string }>('SELECT local_path FROM workspaces WHERE project_id = ? AND machine_id = ?', projectId, machine.id).map((w) => w.local_path);
  for (const s of sources) {
    const raw = s.config?.path;
    if (typeof raw !== 'string') continue;
    if (!p.isAbsolute(raw)) throw new AppError('VALIDATION', 'Quellpfade müssen absolut sein');
    const resolved = p.resolve(raw);
    if (roots.length > 0 && !roots.some((r) => isPathWithin(machine.platform, r, resolved))) {
      throw new AppError('VALIDATION', `Quelle „${raw}“ liegt außerhalb der Workspaces dieses Projekts auf dieser Maschine`);
    }
    if (roots.length === 0) assertSafeBackupDir(machine.platform, resolved, 'Quellpfad');
  }
}
