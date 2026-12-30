/** Gesperrte Ordner für Backups – Server und Agent prüfen mit derselben Liste. */
import path from 'node:path';

const SYSTEM_POSIX = ['/etc', '/bin', '/sbin', '/boot', '/dev', '/proc', '/sys', '/usr', '/lib', '/lib32', '/lib64', '/run', '/var/lib', '/snap', '/System', '/private/etc'];
/** Ordner direkt unter einem Laufwerk */
const SYSTEM_WIN = new Set(['windows', 'program files', 'program files (x86)', 'programdata', '$recycle.bin', 'system volume information']);

/** Schlüsselordner: werden nie gesichert und nie als Ziel benutzt, auch nicht mit „wirklich alles sichern“. */
export const KEY_DIRS = ['.ssh', '.gnupg', '.aws'] as const;

export const pathsOf = (platform: string): typeof path.posix => (platform === 'win32' ? path.win32 : path.posix);

/** Liegt `child` in `parent` oder ist derselbe Ordner? Unter Windows ohne Groß-/Kleinschreibung. */
export function isPathWithin(platform: string, parent: string, child: string): boolean {
  const p = pathsOf(platform);
  const ci = (x: string): string => (platform === 'win32' ? x.toLowerCase() : x);
  const rel = p.relative(ci(p.resolve(parent)), ci(p.resolve(child)));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel));
}

/** Bestandteile unterhalb der Wurzel, unter Windows kleingeschrieben. */
function segments(platform: string, resolved: string): string[] {
  const root = pathsOf(platform).parse(resolved).root;
  const parts = resolved.slice(root.length).split(platform === 'win32' ? /[\\/]+/ : /\/+/).filter(Boolean);
  return platform === 'win32' ? parts.map((s) => s.toLowerCase()) : parts;
}

/** Liegt der Pfad in einem System- oder Schlüsselordner? */
export function isLockedPath(platform: string, dir: string): boolean {
  const resolved = pathsOf(platform).resolve(dir);
  const parts = segments(platform, resolved);
  if (parts.some((s) => (KEY_DIRS as readonly string[]).includes(s.toLowerCase()))) return true;
  if (platform !== 'win32') return SYSTEM_POSIX.some((d) => isPathWithin(platform, d, resolved));
  if (/^\\\\[?.]\\/.test(resolved)) return true; // Gerätepfade umgehen die normale Schreibweise
  return SYSTEM_WIN.has(parts[0] ?? '') || resolved.toLowerCase().includes('\\start menu\\programs\\startup');
}

/** Warum ein Pfad in einem „Nur Backup“-Projekt nicht gesichert werden darf; null = erlaubt. */
export function backupSourceProblem(platform: string, raw: string): string | null {
  const p = pathsOf(platform);
  if (raw.includes('\0') || !p.isAbsolute(raw) || (platform === 'win32' && p.parse(raw).root.length < 3)) {
    return `„${raw}“ ist kein vollständiger Pfad (z. B. ${platform === 'win32' ? 'D:\\Daten' : '/home/name/Daten'})`;
  }
  const resolved = p.resolve(raw);
  if (p.parse(resolved).root === resolved) return 'Ein ganzes Laufwerk lässt sich nicht sichern – bitte einzelne Ordner angeben';
  if (isLockedPath(platform, resolved)) return `„${resolved}“ liegt in einem gesperrten System- oder Schlüsselordner`;
  if (platform !== 'win32' && SYSTEM_POSIX.some((d) => isPathWithin(platform, resolved, d))) {
    return `„${resolved}“ enthält gesperrte Systemordner – bitte einen Unterordner angeben`;
  }
  return null;
}

/**
 * Warum ein Ordner kein Sync-Ziel sein darf; null = erlaubt. Strenger als bei Versionen, weil Sync Dateien unter ihrem eigenen Namen
 * ablegt: Versteckte Ordner und Programmdaten sind tabu, damit dort nichts landet, was von selbst gestartet oder eingelesen wird.
 */
export function syncTargetProblem(platform: string, dir: string): string | null {
  const resolved = pathsOf(platform).resolve(dir);
  const parts = segments(platform, resolved);
  const joined = `/${parts.join('/').toLowerCase()}/`;
  const autostart = platform === 'win32'
    ? /\/appdata\/(roaming|locallow|local\/(microsoft|programs|packages))\/|\/(windows)?powershell\//.test(joined)
    : /\/library\/(launch|application support)/.test(joined);
  if (isLockedPath(platform, resolved) || autostart || parts.some((s) => s.startsWith('.'))) {
    return `„${resolved}“ ist als Sync-Ziel gesperrt (System-, Programm- oder versteckter Ordner)`;
  }
  return null;
}

/** Name, unter dem eine Quelle im Sync-Ziel liegt (letzter Teil des Pfads). */
export const syncRootName = (platform: string, source: string): string => pathsOf(platform).basename(pathsOf(platform).resolve(source));

/** Relativer Pfad innerhalb eines Sync-Ziels (immer `/`, nie absolut, nie nach oben). */
export function isSafeSyncPath(rel: unknown): rel is string {
  if (typeof rel !== 'string' || rel === '' || rel.length > 4000) return false;
  if (rel.includes('\\') || rel.includes('\0')) return false;
  return rel.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}
