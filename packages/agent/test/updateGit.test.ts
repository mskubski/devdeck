import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changedTrackedFiles, fastForwardToTarget, rollbackMove } from '../src/updateGit.js';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

describe('Agent-Update: Git-Zielbranch (fast-forward auf origin/main)', () => {
  let tmp: string;
  let bare: string;
  let dev: string;
  let prod: string;

  const commit = (dir: string, file: string, msg: string): void => {
    fs.writeFileSync(path.join(dir, file), msg);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-m', msg);
  };

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'devdeck-ug-'));
    bare = path.join(tmp, 'origin.git');
    dev = path.join(tmp, 'dev');
    prod = path.join(tmp, 'prod');
    execFileSync('git', ['init', '--bare', '-b', 'main', bare]);
    execFileSync('git', ['clone', bare, dev], { stdio: 'ignore' });
    for (const d of [dev]) {
      git(d, 'config', 'user.email', 't@t.de');
      git(d, 'config', 'user.name', 'T');
    }
    git(dev, 'checkout', '-b', 'main');
    commit(dev, 'a.txt', 'v1');
    git(dev, 'push', 'origin', 'main');
    execFileSync('git', ['clone', bare, prod], { stdio: 'ignore' });
    git(prod, 'config', 'user.email', 't@t.de');
    git(prod, 'config', 'user.name', 'T');
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('zieht neuen Stand von main per Fast-Forward', async () => {
    commit(dev, 'a.txt', 'v2');
    git(dev, 'push', 'origin', 'main');
    const move = await fastForwardToTarget(prod, 'main');
    expect(move).toMatchObject({ beforeBranch: 'main', switched: false });
    expect(move.before).not.toBe(move.after);
    expect(git(prod, 'log', '-1', '--format=%s')).toBe('v2');
  });

  it('wechselt von einem gemergten Feature-Branch, dessen Remote gelöscht wurde, auf main (der gemeldete Fehler)', async () => {
    // prod steht auf feature/x mit Upstream; der Remote-Branch wird nach dem Merge gelöscht
    git(dev, 'checkout', '-b', 'feature/x');
    commit(dev, 'b.txt', 'feature');
    git(dev, 'push', '-u', 'origin', 'feature/x');
    git(prod, 'fetch', 'origin');
    git(prod, 'checkout', 'feature/x');
    git(dev, 'checkout', 'main');
    git(dev, 'merge', '--no-ff', 'feature/x', '-m', 'merge feature');
    commit(dev, 'c.txt', 'nach dem Merge');
    git(dev, 'push', 'origin', 'main');
    git(dev, 'push', 'origin', '--delete', 'feature/x');

    // „git pull --ff-only“ scheitert hier mit „no such ref was fetched“ – genau das passierte auf debian01
    expect(() => git(prod, 'pull', '--ff-only')).toThrow(/no such ref was fetched|no tracking information/);

    const move = await fastForwardToTarget(prod, 'main');
    expect(move).toMatchObject({ beforeBranch: 'feature/x', switched: true });
    expect(git(prod, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(git(prod, 'log', '-1', '--format=%s')).toBe('nach dem Merge');
  });

  it('bricht ohne Fast-Forward ab und lässt den Ordner auf dem ursprünglichen Branch', async () => {
    git(prod, 'checkout', '-b', 'lokal');
    commit(prod, 'lokal.txt', 'nur lokal');
    git(prod, 'checkout', 'main');
    commit(prod, 'divergiert.txt', 'lokaler Commit auf main');
    commit(dev, 'a.txt', 'v2');
    git(dev, 'push', 'origin', 'main');
    git(prod, 'checkout', 'lokal');
    await expect(fastForwardToTarget(prod, 'main')).rejects.toMatchObject({ code: 'GIT_CONFLICT' });
    expect(git(prod, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('lokal');
  });

  it('unversionierte Dateien blockieren nicht und bleiben bei Branch-Wechsel, Update und Rücknahme erhalten', async () => {
    git(prod, 'checkout', '-b', 'alt');
    fs.writeFileSync(path.join(prod, 'notiz.md'), 'meine Notiz');
    expect(await changedTrackedFiles(prod)).toEqual([]);
    commit(dev, 'a.txt', 'v2');
    git(dev, 'push', 'origin', 'main');
    const move = await fastForwardToTarget(prod, 'main');
    expect(git(prod, 'log', '-1', '--format=%s')).toBe('v2');
    expect(fs.readFileSync(path.join(prod, 'notiz.md'), 'utf8')).toBe('meine Notiz');
    await rollbackMove(prod, move);
    expect(fs.readFileSync(path.join(prod, 'notiz.md'), 'utf8')).toBe('meine Notiz');
  });

  it('überschreibt eine unversionierte Datei nie, auch wenn das Update dieselbe Datei mitbringt', async () => {
    git(prod, 'checkout', '-b', 'alt');
    fs.writeFileSync(path.join(prod, 'notiz.md'), 'meine Notiz');
    commit(dev, 'notiz.md', 'aus dem Repo');
    git(dev, 'push', 'origin', 'main');
    await expect(fastForwardToTarget(prod, 'main')).rejects.toMatchObject({ code: 'GIT_CONFLICT' });
    expect(fs.readFileSync(path.join(prod, 'notiz.md'), 'utf8')).toBe('meine Notiz');
    expect(git(prod, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('alt');
  });

  it('meldet geänderte versionierte Dateien, auch vorgemerkte', async () => {
    commit(prod, 'b.txt', 'b');
    fs.writeFileSync(path.join(prod, 'a.txt'), 'lokal geändert');
    fs.writeFileSync(path.join(prod, 'b.txt'), 'vorgemerkt');
    git(prod, 'add', 'b.txt');
    expect((await changedTrackedFiles(prod)).sort()).toEqual(['a.txt', 'b.txt']);
  });

  it('meldet unerreichbares Remote verständlich', async () => {
    git(prod, 'remote', 'set-url', 'origin', path.join(tmp, 'gibt-es-nicht.git'));
    await expect(fastForwardToTarget(prod, 'main')).rejects.toMatchObject({ code: 'GIT_UNREACHABLE' });
  });

  describe('Deploy-Schutz beim Branch-Wechsel', () => {
    beforeEach(() => {
      // Server steht auf einem eigenen, gepushten Feature-Branch mit Commits, die (noch) nicht in main sind
      git(prod, 'checkout', '-b', 'feature/server');
      commit(prod, 's.txt', 'Paket A');
      git(prod, 'push', '-u', 'origin', 'feature/server');
      commit(dev, 'a.txt', 'v2 vom PC');
      git(dev, 'push', 'origin', 'main');
    });

    it('stoppt, wenn Commits des bisherigen Branches im Ziel fehlen – nichts wird verändert', async () => {
      await expect(fastForwardToTarget(prod, 'main', { guard: true })).rejects.toThrowError(/^Branch-Wechsel .*Paket A/);
      expect(git(prod, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feature/server');
    });

    it('wechselt nach ausdrücklicher Bestätigung (Commits bleiben auf dem Remote-Branch)', async () => {
      const move = await fastForwardToTarget(prod, 'main', { guard: true, allowSwitch: true });
      expect(move).toMatchObject({ beforeBranch: 'feature/server', switched: true });
      expect(git(prod, 'log', '-1', '--format=%s')).toBe('v2 vom PC');
      expect(git(prod, 'ls-remote', 'origin', 'feature/server')).toContain('feature/server');
    });

    it('wechselt nie, wenn Commits nur lokal sind – auch nicht mit Bestätigung', async () => {
      commit(prod, 'n.txt', 'nicht gepusht');
      await expect(fastForwardToTarget(prod, 'main', { guard: true, allowSwitch: true })).rejects.toThrowError(/nicht gepusht|auf keinem Remote/);
      expect(git(prod, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feature/server');
    });

    it('wechselt ohne Rückfrage, wenn der Feature-Branch schon in main gemergt ist', async () => {
      git(dev, 'fetch', 'origin');
      git(dev, 'merge', '--no-ff', 'origin/feature/server', '-m', 'merge server');
      git(dev, 'push', 'origin', 'main');
      const move = await fastForwardToTarget(prod, 'main', { guard: true });
      expect(move.switched).toBe(true);
      expect(git(prod, 'log', '-1', '--format=%s')).toBe('merge server');
    });
  });

  it('rollbackMove stellt Branch und Stand wieder her', async () => {
    git(prod, 'checkout', '-b', 'alt');
    const head = git(prod, 'rev-parse', 'HEAD');
    commit(dev, 'a.txt', 'v2');
    git(dev, 'push', 'origin', 'main');
    const move = await fastForwardToTarget(prod, 'main');
    expect(git(prod, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    await rollbackMove(prod, move);
    expect(git(prod, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('alt');
    expect(git(prod, 'rev-parse', 'HEAD')).toBe(head);
  });
});
