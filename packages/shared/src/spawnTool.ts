import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Programm im PATH suchen. Unter Windows heißt die Variable oft `Path`, und Programme liegen als .exe oder (npm) als .cmd vor. */
export function findProgram(name: string, env: NodeJS.ProcessEnv): string | null {
  const windows = process.platform === 'win32';
  const exts = windows ? ['.exe', '.cmd', '.bat', ''] : [''];
  const key = windows ? Object.keys(env).find((k) => k.toUpperCase() === 'PATH') : 'PATH';
  for (const dir of ((key && env[key]) || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, `${name}${ext}`);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        /* nicht vorhanden */
      }
    }
  }
  return null;
}

const META = /([()\][%!^"`<>&|;, *?])/g;

/** Argument für cmd.exe maskieren. Doppelt, weil die .cmd-Dateien von npm es mit %* ein zweites Mal auswerten. */
function cmdArgument(arg: string): string {
  const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return quoted.replace(META, '^$1').replace(META, '^$1');
}

/** Programm mit der Konsole des Benutzers starten; .cmd/.bat lassen sich unter Windows nur über cmd.exe starten. */
export function spawnTool(program: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }): ChildProcess {
  let file = program;
  if (process.platform === 'win32' && !/[\\/]/.test(program)) file = findProgram(program, options.env) ?? program;
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(file)) {
    const line = [path.normalize(file).replace(META, '^$1'), ...args.map(cmdArgument)].join(' ');
    return spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], { ...options, stdio: 'inherit', windowsVerbatimArguments: true });
  }
  return spawn(file, args, { ...options, stdio: 'inherit' });
}
