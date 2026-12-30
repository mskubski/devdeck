import { describe, expect, it } from 'vitest';
import { backupSourceProblem, isLockedPath, isPathWithin, isSafeSyncPath, normalizeBackupSources, syncTargetProblem } from '../src/index.js';

describe('Backup-Pfade', () => {
  it('sperrt System- und Schlüsselordner, erlaubt alles andere', () => {
    for (const p of ['C:\\Windows', 'c:/windows/System32', 'D:\\Program Files\\x', 'C:\\Users\\a\\.SSH', 'C:\\Users\\a\\..\\..\\Windows', '\\\\?\\C:\\Windows']) expect(isLockedPath('win32', p), p).toBe(true);
    for (const p of ['C:\\Users\\a\\Dokumente', 'D:\\windows-backup', 'E:\\Daten\\windows']) expect(isLockedPath('win32', p), p).toBe(false);
    for (const p of ['/etc/passwd', '/usr/lib', '/home/a/.ssh/id_rsa', '/home/../etc']) expect(isLockedPath('linux', p), p).toBe(true);
    for (const p of ['/home/a/docs', '/etcetera', '/var/www']) expect(isLockedPath('linux', p), p).toBe(false);
  });

  it('lehnt als Quelle relative Pfade, ganze Laufwerke und Ordner mit Systemordnern darin ab', () => {
    for (const p of ['docs', 'C:\\', 'C:docs', '\\docs']) expect(backupSourceProblem('win32', p), p).toBeTruthy();
    for (const p of ['docs', '/', '/var']) expect(backupSourceProblem('linux', p), p).toBeTruthy();
    expect(backupSourceProblem('win32', 'D:\\Fotos\\2026')).toBeNull();
    expect(backupSourceProblem('linux', '/home/a/notiz.txt')).toBeNull();
  });

  it('Sync-Ziel: keine versteckten Ordner und keine Programmdaten', () => {
    for (const p of ['C:\\Users\\a\\AppData\\Roaming\\x', 'C:\\Users\\a\\Documents\\PowerShell\\Scripts', 'C:\\Users\\a\\.config']) expect(syncTargetProblem('win32', p), p).toBeTruthy();
    expect(syncTargetProblem('linux', '/home/a/.config/autostart')).toBeTruthy();
    expect(syncTargetProblem('linux', '/srv/backups/docs')).toBeNull();
    expect(syncTargetProblem('win32', 'D:\\Backups\\Dokumente')).toBeNull();
  });

  it('erkennt Verschachtelung und unsichere Dateipfade', () => {
    expect(isPathWithin('win32', 'C:\\Daten', 'c:\\daten\\x')).toBe(true);
    expect(isPathWithin('linux', '/data', '/data-2')).toBe(false);
    expect(isPathWithin('linux', '/data', '/data/..x')).toBe(true);
    for (const p of ['', '/a', 'a/../b', 'a//b', 'a\\b', './a']) expect(isSafeSyncPath(p), p).toBe(false);
    expect(isSafeSyncPath('docs/ä b.txt')).toBe(true);
  });

  it('Quelle „path“: Ausnahmen nur als Namen oder Muster', () => {
    const src = (exclude: string[]) => normalizeBackupSources([{ id: 'a', kind: 'path', label: 'A', config: { path: '/x', exclude, evil: 1 } }]);
    expect(src([' *.tmp ', 'cache'])[0]!.config).toEqual({ path: '/x', include_all: false, exclude: ['*.tmp', 'cache'] });
    for (const bad of ['a/b', '..\\x', '*', '**']) expect(() => src([bad]), bad).toThrow();
  });
});
