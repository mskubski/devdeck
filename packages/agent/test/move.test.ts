import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { move } from '../src/move.js';

afterEach(() => vi.restoreAllMocks());

it('wiederholt das Umbenennen, solange ein Virenscanner die Datei festhält', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devdeck-move-'));
  fs.writeFileSync(path.join(dir, 'a'), 'x');
  const real = fs.renameSync;
  let calls = 0;
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    calls += 1;
    if (calls < 3) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    real(from, to);
  });
  await move(path.join(dir, 'a'), path.join(dir, 'b'));
  expect(calls).toBe(3);
  expect(fs.existsSync(path.join(dir, 'b'))).toBe(true);
  fs.rmSync(dir, { recursive: true, force: true });
});
