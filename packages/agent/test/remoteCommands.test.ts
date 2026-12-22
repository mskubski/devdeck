import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_COMMAND_OUTPUT } from '@devdeck/shared';
import { setActiveConfigPath } from '../src/config.js';
import { getAction } from '../src/actions/index.js';
import '../src/actions/commandRun.js';
import { cleanOutput, commandEnv, optInFile, readOptIn, runCommand, validateCommand, writeOptIn } from '../src/remoteCommands.js';

const node = (js: string): string => `${process.platform === 'win32' ? '& ' : ''}"${process.execPath}" -e "${js}"`;

describe('Freie Befehle (Agent)', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devdeck-cmd-'));
    setActiveConfigPath(path.join(dir, 'agent.json'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const run = (payload: Record<string, unknown>) => getAction('command.run')!({ payload, client: {} as never, config: {} as never });

  it('ist standardmäßig gesperrt und führt nichts aus', async () => {
    const marker = path.join(dir, 'marker');
    expect(readOptIn().enabled).toBe(false);
    await expect(run({ command: `echo x > "${marker}"`, timeout_seconds: 10 })).rejects.toThrow(/nicht freigeschaltet/);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('läuft nach lokaler Freischaltung; „off“ sperrt sofort wieder', async () => {
    writeOptIn(true);
    const r = await run({ command: 'echo hallo', timeout_seconds: 30 });
    expect(r).toMatchObject({ exit_code: 0, timed_out: false });
    expect(String(r.output).trim()).toBe('hallo');
    writeOptIn(false);
    await expect(run({ command: 'echo hallo', timeout_seconds: 30 })).rejects.toThrow(/nicht freigeschaltet/);
  }, 30_000);

  it('beachtet das Ende einer befristeten Freischaltung und defekte Dateien', () => {
    expect(writeOptIn(true, 1).enabled).toBe(true);
    expect(readOptIn(optInFile(), Date.now() + 2 * 3_600_000).enabled).toBe(false);
    for (const content of ['kaputt', '{"enabled":"true"}', '{"enabled":true,"expires_at":"nie"}', '{"enabled":true,"expires_at":5}']) {
      fs.writeFileSync(optInFile(), content);
      expect(readOptIn().enabled).toBe(false);
    }
  });

  it.skipIf(process.platform === 'win32')('lehnt eine für andere beschreibbare Datei und Symlinks ab', () => {
    writeOptIn(true);
    fs.chmodSync(optInFile(), 0o666);
    expect(readOptIn()).toMatchObject({ enabled: false });
    const real = path.join(dir, 'real.json');
    fs.writeFileSync(real, '{"enabled":true}', { mode: 0o600 });
    fs.rmSync(optInFile());
    fs.symlinkSync(real, optInFile());
    expect(readOptIn()).toMatchObject({ enabled: false });
  });

  it('liefert Exit-Code und Fehlerausgabe', async () => {
    const r = await runCommand(node("console.error('kaputt');process.exit(3)"), 30_000);
    expect(r.exit_code).toBe(3);
    expect(r.output).toContain('kaputt');
  }, 30_000);

  it('beendet den ganzen Prozessbaum nach dem Zeitlimit', async () => {
    const r = await runCommand(node('setTimeout(()=>{},60000)'), 1_500);
    expect(r.timed_out).toBe(true);
    expect(r.duration_ms).toBeLessThan(20_000);
  }, 30_000);

  it('begrenzt die Ausgabe auf das Ende', async () => {
    const r = await runCommand(node(`process.stdout.write('a'.repeat(${MAX_COMMAND_OUTPUT + 5000})+'ENDE')`), 30_000);
    expect(r.truncated).toBe(true);
    expect(r.output.length).toBeLessThanOrEqual(MAX_COMMAND_OUTPUT);
    expect(r.output).toContain('ENDE');
  }, 30_000);

  it('gibt keine DevDeck-Variablen oder Zugangsdaten weiter und bereinigt Steuerzeichen', () => {
    const env = commandEnv({ PATH: '/bin', DEVDECK_VAULT_KEY: 'x', GITHUB_TOKEN: 'x', ANTHROPIC_API_KEY: 'x', DB_PASSWORD: 'x' });
    expect(env.PATH).toBe('/bin');
    expect(Object.keys(env).sort()).toEqual(['GIT_TERMINAL_PROMPT', 'NO_COLOR', 'PATH', 'TERM']);
    expect(cleanOutput('\x1b[31mrot\x1b[0m\r\nneu\x07\tx')).toBe('rot\nneu\tx');
  });

  it('prüft Befehl und Zeitlimit selbst', () => {
    for (const p of [{}, { command: ' ', timeout_seconds: 5 }, { command: 'a\0b', timeout_seconds: 5 }, { command: 'a'.repeat(4001), timeout_seconds: 5 }, { command: 'ls', timeout_seconds: 0 }, { command: 'ls', timeout_seconds: 99999 }, { command: 'ls' }]) {
      expect(() => validateCommand(p)).toThrow();
    }
  });
});
