import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { validateTarMembers } from '../src/backup/local.js';
import { assertRealInside, writeFileSafe } from '../src/safeWrite.js';
import { needsShell, resolveExecutable, shellQuote, spawnEnv } from '../src/executables.js';
import { writeContextFiles } from '../src/contextFiles.js';
import { MAX_CONCURRENT_TUNNELS, MAX_LIFETIME_MS } from '../src/remoteTunnel.js';
import { installVnc, windowsPasswordScript, type Runner } from '../src/remote.js';

const dirs: string[] = [];
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'devdeck-p2-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

/** Symlinks können unter Windows ohne Rechte scheitern – Test dann überspringen. */
function trySymlink(target: string, link: string, type: 'file' | 'dir' = 'file'): boolean {
  try {
    fs.symlinkSync(target, link, type);
    return true;
  } catch {
    return false;
  }
}

describe('P2-13 validateTarMembers', () => {
  it('akzeptiert Einträge unter <basename>/', () => {
    expect(() => validateTarMembers(['uploads/', 'uploads/a.txt', './uploads/b/c.txt'], ['d', '-', '-'], 'uploads')).not.toThrow();
  });
  it('lehnt fremde Präfixe, absolute Pfade und .. ab', () => {
    expect(() => validateTarMembers(['other/x'], ['-'], 'uploads')).toThrow(/außerhalb/);
    expect(() => validateTarMembers(['/etc/passwd'], ['-'], 'uploads')).toThrow(/absolut/);
    expect(() => validateTarMembers(['C:/x'], ['-'], 'uploads')).toThrow(/absolut/);
    expect(() => validateTarMembers(['uploads/../../x'], ['-'], 'uploads')).toThrow(/\.\./);
    expect(() => validateTarMembers(['uploads-evil/x'], ['-'], 'uploads')).toThrow(/außerhalb/);
  });
  it('lehnt Symlinks, Hardlinks und Sonderdateien ab', () => {
    expect(() => validateTarMembers(['uploads/l'], ['l'], 'uploads')).toThrow(/Link/);
    expect(() => validateTarMembers(['uploads/h'], ['h'], 'uploads')).toThrow(/Link/);
    expect(() => validateTarMembers(['uploads/dev'], ['c'], 'uploads')).toThrow(/Link|Sonder/);
  });
  it('lehnt leere oder uneindeutige Auflistungen ab', () => {
    expect(() => validateTarMembers([], [], 'uploads')).toThrow();
    expect(() => validateTarMembers(['uploads/a'], [], 'uploads')).toThrow();
  });
});

describe('P2-14 sicheres Schreiben', () => {
  it('schreibt per Temp-Datei + rename und hinterlässt keine Temp-Dateien', () => {
    const root = tmp();
    writeFileSafe(root, '.env', 'A=1\n', { mode: 0o600 });
    writeFileSafe(root, '.env', 'A=2\n', { mode: 0o600 });
    expect(fs.readFileSync(path.join(root, '.env'), 'utf8')).toBe('A=2\n');
    expect(fs.readdirSync(root)).toEqual(['.env']);
  });
  it('lehnt Pfade außerhalb des Ordners ab', () => {
    const root = tmp();
    expect(() => writeFileSafe(root, '../x', 'a')).toThrow(/außerhalb/);
  });
  it('lehnt ein Symlink-Ziel ab und lässt die Zieldatei unberührt', () => {
    const root = tmp();
    const outside = path.join(tmp(), 'bashrc');
    fs.writeFileSync(outside, 'original');
    if (!trySymlink(outside, path.join(root, '.env'))) return;
    expect(() => writeFileSafe(root, '.env', 'KEY=secret\n', { mode: 0o600 })).toThrow(/Symlink/);
    expect(fs.readFileSync(outside, 'utf8')).toBe('original');
  });
  it('lehnt einen Symlink-Ordner ab, der aus dem Workspace hinausführt', () => {
    const root = tmp();
    const outsideDir = tmp();
    if (!trySymlink(outsideDir, path.join(root, '.devdeck'), 'dir')) return;
    expect(() => assertRealInside(root, path.join(root, '.devdeck'))).toThrow(/außerhalb/);
    expect(() => writeContextFiles(root, { 'CONTEXT.md': 'x' })).toThrow(/außerhalb/);
    expect(fs.readdirSync(outsideDir)).toEqual([]);
  });
  it('schreibt Kontextdateien normal in einen echten Workspace', () => {
    const root = tmp();
    expect(writeContextFiles(root, { 'CONTEXT.md': 'hallo' })).toEqual(['CONTEXT.md']);
    expect(fs.readFileSync(path.join(root, '.devdeck', 'CONTEXT.md'), 'utf8')).toBe('hallo');
  });
});

describe('P2-15 Programmsuche', () => {
  it('ignoriert das aktuelle Verzeichnis, leere und relative PATH-Einträge', () => {
    const cwd = tmp();
    const good = tmp();
    const name = process.platform === 'win32' ? 'mytool.exe' : 'mytool';
    for (const d of [cwd, good]) {
      fs.writeFileSync(path.join(d, name), '', { mode: 0o755 });
    }
    const sep = process.platform === 'win32' ? ';' : ':';
    const pathEnv = ['', '.', 'bin', cwd, good].join(sep);
    expect(resolveExecutable('mytool', { pathEnv, cwd })).toBe(path.join(good, name));
    expect(resolveExecutable('mytool', { pathEnv: ['', '.', cwd].join(sep), cwd })).toBeNull();
  });
  it('Shell nur für .cmd/.bat unter Windows; NoDefaultCurrentDirectoryInExePath wird gesetzt', () => {
    expect(needsShell('C:\\x\\npm.cmd', 'win32')).toBe(true);
    expect(needsShell('C:\\x\\git.exe', 'win32')).toBe(false);
    expect(needsShell('/usr/bin/npm.cmd', 'linux')).toBe(false);
    expect(shellQuote('C:\\Program Files\\x\\a.cmd')).toBe('"C:\\Program Files\\x\\a.cmd"');
    expect(spawnEnv({}, 'win32').NoDefaultCurrentDirectoryInExePath).toBe('1');
    expect(spawnEnv({ A: 'b' }, 'linux').A).toBe('b');
  });
});

describe('P2-16 Tunnel-Grenzen', () => {
  it('begrenzt gleichzeitige Tunnel und die Laufzeit', () => {
    expect(MAX_CONCURRENT_TUNNELS).toBeLessThanOrEqual(2);
    expect(MAX_LIFETIME_MS).toBeLessThanOrEqual(4 * 60 * 60_000);
  });
});

describe('P2-17 VNC-Passwörter nie auf der Kommandozeile', () => {
  it('Linux: Passwort nur in Datei (0600), nie in einem Argument', async () => {
    if (process.platform === 'win32') return;
    const home = tmp();
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    const calls: Array<{ file: string; args: string[] }> = [];
    const runner: Runner = async (file, args) => {
      calls.push({ file, args });
      return { ok: true, stdout: '', stderr: '' };
    };
    try {
      // Port 5900 antwortet in der Testumgebung nicht – installVnc scheitert am Ende; relevant sind die Aufrufe davor
      await installVnc(runner, {
        env: { session: 'x11', package_manager: null, elevated: false, sudo: false, winget: null, x11vnc: true },
        install: { possible: true, method: 'x', reason: null },
      }).catch(() => undefined);
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
    }
    const pass = fs.readFileSync(path.join(home, '.devdeck', 'vnc.pass'), 'utf8').trim();
    expect(pass).toMatch(/^[A-Za-z0-9]{8}$/);
    for (const c of calls) {
      expect(c.args.join(' ')).not.toContain(pass);
      expect(c.args).not.toContain('-storepasswd');
    }
  });
  it('Windows-Skript liest Passwörter aus der Umgebung', () => {
    const s = windowsPasswordScript();
    expect(s).toContain('$env:DEVDECK_VNC_PASSWORD');
    expect(s).toContain('$env:DEVDECK_VNC_CONTROL_PASSWORD');
    expect(s).toContain('tvnserver');
  });
});
