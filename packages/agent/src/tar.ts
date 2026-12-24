import fs from 'node:fs';
import path from 'node:path';

/**
 * Unter Windows immer das mitgelieferte tar: Ein GNU-tar aus Git Bash im PATH hält „C:\…“ für einen Rechnernamen.
 */
export function tarProgram(platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return 'tar';
  const own = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
  return fs.existsSync(own) ? own : 'tar';
}
