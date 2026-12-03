import path from 'node:path';
import { AppError } from '@devdeck/shared';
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

/** Systemverzeichnisse und Schlüsselordner, in die DevDeck nie schreiben soll (Backup-Ziel/Replik-Ziel). */
const FORBIDDEN_POSIX = ['/etc', '/bin', '/sbin', '/boot', '/dev', '/proc', '/sys', '/usr', '/lib', '/lib32', '/lib64', '/run', '/var/lib', '/snap'];
const FORBIDDEN_WIN = ['c:\windows', 'c:\program files', 'c:\program files (x86)', 'c:\programdata', 'c:\$recycle.bin', 'c:\system volume information'];
const SENSITIVE_SEGMENTS = new Set(['.ssh', '.gnupg', '.aws']);

const within = (p: typeof path.posix, parent: string, child: string): boolean => {
  const rel = p.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel));
};

/** Sicherer Ordner für Sicherungen? Wirft bei Systempfaden, Schlüsselordnern und Pfaden mit „..“-Tricks. */
export function assertSafeBackupDir(platform: string, resolvedDir: string, what = 'Backup-Ordner'): void {
  const p = pathFor(platform);
  const lower = resolvedDir.toLowerCase();
  const forbidden = platform === 'win32' ? FORBIDDEN_WIN : FORBIDDEN_POSIX;
  const norm = platform === 'win32' ? lower.replace(/\//g, '\\') : resolvedDir;
  const hit = forbidden.some((f) => within(p, f, norm));
  const segments = lower.split(/[\\/]+/);
  if (hit || segments.some((s) => SENSITIVE_SEGMENTS.has(s)) || (platform === 'win32' && /start menu\\programs\\startup/.test(norm))) {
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
    const ci = (x: string): string => (machine.platform === 'win32' ? x.toLowerCase() : x);
    if (roots.length > 0 && !roots.some((r) => within(p, ci(p.resolve(r)), ci(resolved)))) {
      throw new AppError('VALIDATION', `Quelle „${raw}“ liegt außerhalb der Workspaces dieses Projekts auf dieser Maschine`);
    }
    if (roots.length === 0) assertSafeBackupDir(machine.platform, resolved, 'Quellpfad');
  }
}
