import fs from 'node:fs';
import path from 'node:path';

/**
 * Programme einmalig zu absoluten Pfaden auflösen – ausschließlich über PATH-Einträge, die absolute Ordner sind und nicht
 * dem aktuellen Arbeitsverzeichnis entsprechen. Unter Windows sucht libuv/cmd.exe sonst zuerst im cwd: ein `git.exe`
 * im geklonten Repository würde ausgeführt.
 */

export interface ResolveOptions {
  pathEnv?: string;
  platform?: NodeJS.Platform;
  cwd?: string;
  pathExt?: string;
}

const cache = new Map<string, string | null>();

function isExecutable(file: string, platform: NodeJS.Platform): boolean {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return false;
    if (platform !== 'win32') fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveExecutable(bin: string, options: ResolveOptions = {}): string | null {
  const platform = options.platform ?? process.platform;
  const win = platform === 'win32';
  const pathEnv = options.pathEnv ?? process.env.PATH ?? process.env.Path ?? '';
  const cwd = options.cwd ?? process.cwd();
  const pathMod = win ? path.win32 : path.posix;
  const useCache = options.pathEnv === undefined && options.cwd === undefined && options.platform === undefined;
  const key = `${bin}\0${pathEnv}`;
  if (useCache && cache.has(key)) return cache.get(key) ?? null;

  const result = (() => {
    if (/[\\/]/.test(bin)) return pathMod.isAbsolute(bin) && isExecutable(bin, platform) ? bin : null; // Pfade nicht über PATH suchen
    const exts = win
      ? ['.exe', '.com', ...(options.pathExt ?? process.env.PATHEXT ?? '.CMD;.BAT').toLowerCase().split(';').filter((e) => e && e !== '.exe' && e !== '.com'), '']
      : [''];
    const cwdNorm = pathMod.resolve(cwd).toLowerCase();
    for (const raw of pathEnv.split(win ? ';' : ':')) {
      const dir = raw.trim().replace(/^"(.*)"$/, '$1');
      if (!dir || !pathMod.isAbsolute(dir)) continue; // leer/relativ = aktuelles Verzeichnis
      if (pathMod.resolve(dir).toLowerCase() === cwdNorm) continue;
      for (const ext of exts) {
        const candidate = pathMod.join(dir, `${bin}${ext}`);
        if (ext === '' && win && !/\.[a-z0-9]+$/i.test(bin)) continue; // ohne Endung unter Windows nicht ausführbar
        if (isExecutable(candidate, platform)) return candidate;
      }
    }
    return null;
  })();
  if (useCache) cache.set(key, result);
  return result;
}

/** Windows: .cmd/.bat brauchen cmd.exe (Shell), alles andere nicht. */
export function needsShell(file: string, platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' && /\.(cmd|bat)$/i.test(file);
}

/** Für `shell:true`: Pfad mit Leerzeichen quoten (die Befehle sind fest, nie Nutzereingaben). */
export function shellQuote(file: string): string {
  return /\s/.test(file) ? `"${file}"` : file;
}

/** Umgebung für Kindprozesse; unter Windows ohne implizite Suche im aktuellen Verzeichnis. */
export function spawnEnv(extra?: Record<string, string>, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...(extra ?? {}) };
  if (platform === 'win32') env.NoDefaultCurrentDirectoryInExePath = '1';
  return env;
}

/**
 * Zielprogramm + Optionen für execFile/spawn: absoluter Pfad aus PATH (ohne cwd), `shell` nur wenn nötig (.cmd/.bat unter Windows).
 * Nicht gefunden → Name unverändert (der Aufruf scheitert dann wie bisher mit ENOENT).
 */
export function prepareCommand(bin: string): { file: string; shell: boolean } {
  const abs = resolveExecutable(bin);
  if (!abs) return { file: bin, shell: false };
  return needsShell(abs) ? { file: shellQuote(abs), shell: true } : { file: abs, shell: false };
}
