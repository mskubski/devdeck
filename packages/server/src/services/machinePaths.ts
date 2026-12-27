import path from 'node:path';
import { AppError } from '@devdeck/shared';
import type { Database } from '../db/database.js';

/** Pfadlogik der Maschine (nicht die des Servers). */
export const pathFor = (platform: string): path.PlatformPath => (platform === 'win32' ? path.win32 : path.posix);

/** Vergleichsform eines Pfads; Windows unterscheidet keine Groß-/Kleinschreibung. */
export function comparablePath(platform: string, p: string): string {
  const resolved = pathFor(platform).resolve(p);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Liegt `child` in `parent` (oder ist es selbst)? */
export function pathContains(platform: string, parent: string, child: string): boolean {
  const p = pathFor(platform);
  const rel = p.relative(comparablePath(platform, parent), comparablePath(platform, child));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel));
}

/**
 * Der Agent darf nur unterhalb seines Workspace-Roots arbeiten (Sicherheitsregel). Das prüfen wir schon beim
 * Registrieren/Ändern, damit der Fehler nicht erst beim Sync auftaucht. Pfadlogik je nach Plattform der Maschine.
 */
export function assertInsideMachineRoot(db: Database, machineId: string | null, localPath: string): void {
  if (!machineId) return;
  const m = db.get<{ name: string; platform: string; workspace_root: string | null }>(
    'SELECT name, platform, workspace_root FROM machines WHERE id = ?',
    machineId,
  );
  if (!m?.workspace_root) return; // Root (noch) unbekannt – der Agent prüft selbst
  const p = pathFor(m.platform);
  if (!p.isAbsolute(localPath) || !pathContains(m.platform, m.workspace_root, localPath)) {
    throw new AppError(
      'VALIDATION',
      `Der Pfad muss unterhalb des Workspace-Roots von „${m.name}“ liegen: ${m.workspace_root} ` +
        `(z. B. ${p.join(m.workspace_root, 'projektname')}). Den Root kannst du unter Maschinen ändern.`,
    );
  }
}
