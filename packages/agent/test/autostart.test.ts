import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildLaunchdPlist, buildSystemdUnit, buildWindowsRunValue, buildWindowsTaskXml, getAutostart, refreshKeepAlive, setAutostart, type AutostartEnv } from '../src/autostart.js';

describe('Autostart (Agent)', () => {
  let home: string;
  let calls: string[][];
  let enabledNow: boolean;
  const env = (platform: NodeJS.Platform, root = '/opt/devdeck'): AutostartEnv => ({
    platform, home, root, node: '/usr/bin/node',
    run: async (file, args) => {
      calls.push([file, ...args]);
      if (args.includes('is-enabled')) return { code: enabledNow ? 0 : 1, stdout: enabledNow ? 'enabled\n' : 'disabled\n' };
      if (args.includes('enable')) enabledNow = true;
      if (args.includes('disable')) enabledNow = false;
      return { code: 0, stdout: '' };
    },
  });

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-autostart-'));
    process.env.XDG_CONFIG_HOME = path.join(home, '.config');
    calls = [];
    enabledNow = false;
  });
  afterEach(() => {
    delete process.env.XDG_CONFIG_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('Unit, Plist und Windows-Eintrag enthalten Start-Befehl und Arbeitsverzeichnis', () => {
    expect(buildSystemdUnit('/opt/devdeck')).toContain('WorkingDirectory=/opt/devdeck');
    expect(buildSystemdUnit('/opt/devdeck')).toContain('ExecStart=/usr/bin/env node packages/agent/dist/index.js start');
    const plist = buildLaunchdPlist('/usr/local/bin/node', '/opt/a&b/index.js', '/opt/a&b');
    expect(plist).toContain('<string>/opt/a&amp;b/index.js</string>');
    expect(plist).toContain('<key>RunAtLoad</key><true/>');
    expect(buildWindowsRunValue('C:\\n\\node.exe', 'C:\\d\\index.js', 'C:\\d')).toContain(String.raw`-FilePath 'C:\n\node.exe' -ArgumentList '\"C:\d\index.js\"','start'`);
  });

  it('Linux: einschalten legt die Unit an und aktiviert sie ohne den Agent zu starten, ausschalten deaktiviert', async () => {
    const on = await setAutostart(true, env('linux'));
    expect(on.enabled).toBe(true);
    expect(fs.existsSync(path.join(home, '.config', 'systemd', 'user', 'devdeck-agent.service'))).toBe(true);
    expect(calls.some((c) => c.includes('enable') && !c.includes('--now'))).toBe(true);
    expect((await getAutostart(env('linux'))).enabled).toBe(true);
    const off = await setAutostart(false, env('linux'));
    expect(off.enabled).toBe(false);
  });

  it('macOS: Plist wird angelegt und wieder entfernt, ohne launchctl', async () => {
    const file = path.join(home, 'Library', 'LaunchAgents', 'de.devdeck.agent.plist');
    expect((await setAutostart(true, env('darwin'))).enabled).toBe(true);
    expect(fs.existsSync(file)).toBe(true);
    expect((await setAutostart(false, env('darwin'))).enabled).toBe(false);
    expect(fs.existsSync(file)).toBe(false);
    expect(calls).toEqual([]);
  });

  it('lehnt Pfade mit Sonderzeichen und unbekannte Plattformen ab', async () => {
    await expect(setAutostart(true, env('darwin', "/opt/it's"))).rejects.toThrow(/Sonderzeichen/);
    await expect(setAutostart(true, env('freebsd' as NodeJS.Platform))).rejects.toThrow(/nicht unterstützt/);
  });

  it('Windows: setzt, liest und entfernt den Eintrag in der Registrierung', async () => {
    const e = env('win32', 'C:\\Max M\\DevDeck');
    let value: string | null = null;
    e.run = async (_file, args) => {
      if (args[0] === 'add') value = args[args.indexOf('/d') + 1]!;
      if (args[0] === 'delete' && value !== null) value = null;
      else if (args[0] === 'delete') return { code: 1, stdout: '' };
      return { code: value === null ? 1 : 0, stdout: '' };
    };
    expect((await setAutostart(true, e)).enabled).toBe(true);
    expect(value).toContain('C:\\Max M\\DevDeck');
    expect((await setAutostart(false, e)).enabled).toBe(false);
    expect((await setAutostart(false, e)).enabled).toBe(false); // ohne Eintrag kein Fehler
    e.run = async (_file, args) => ({ code: args[0] === 'query' ? 0 : 1, stdout: '' });
    await expect(setAutostart(true, e)).rejects.toThrow('Registrierung');
    await expect(setAutostart(false, e)).rejects.toThrow('Registrierung');
  });

  it('Windows: Mit dem Autostart entsteht und verschwindet die geplante Aufgabe; fehlt sie, sagt es der Zustand', async () => {
    const e = env('win32', 'C:\\Max & M\\DevDeck');
    expect(buildWindowsTaskXml('C:\\n\\node.exe', 'C:\\a&b\\index.js', 'C:\\a&b')).toContain('--headless "C:\\n\\node.exe" "C:\\a&amp;b\\index.js" ensure-running');
    e.root = 'C:\\Max M\\DevDeck';
    let run = false;
    let task = false;
    let allowed = true;
    let xml = '';
    e.run = async (file, args) => {
      const ok = (b: boolean) => ({ code: b ? 0 : 1, stdout: '' });
      if (file.endsWith('reg.exe')) {
        if (args[0] === 'query') return ok(run);
        run = args[0] === 'add';
        return ok(true);
      }
      expect(args[args.indexOf('/tn') + 1]).toMatch(/^DevDeckAgent-[A-Za-z0-9._-]+$/);
      if (args[0] === '/query') return ok(task);
      if (args[0] === '/delete') { task = false; return ok(true); }
      xml = fs.readFileSync(args[args.indexOf('/xml') + 1]!, 'utf16le');
      task = allowed;
      return ok(allowed);
    };
    await refreshKeepAlive(e); // ohne Autostart keine Aufgabe
    expect(task).toBe(false);
    expect(await setAutostart(true, e)).toMatchObject({ enabled: true, detail: null });
    expect(xml).toContain('C:\\Max M\\DevDeck');
    task = false; // Installation von vor 0.24.2
    expect((await getAutostart(e)).detail).toContain('Aufgabe fehlt');
    await refreshKeepAlive(e);
    expect(task).toBe(true);
    await setAutostart(false, e);
    expect(task).toBe(false);
    allowed = false; // z. B. Firmenrichtlinie: Der Autostart selbst klappt trotzdem
    expect(await setAutostart(true, e)).toMatchObject({ enabled: true, detail: expect.stringContaining('Aufgabe fehlt') });
    await expect(refreshKeepAlive(e)).rejects.toThrow('geplante Aufgabe');
  });

  it.runIf(process.platform === 'win32')('Windows: der eingetragene Befehl startet auch aus einem Ordner mit Leerzeichen', async () => {
    const root = path.join(home, 'Max Müller');
    fs.mkdirSync(root);
    const entry = path.join(root, 'index.js');
    const out = path.join(root, 'args.txt');
    fs.writeFileSync(entry, `require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify([process.argv.slice(2), process.cwd()]))`);
    const value = buildWindowsRunValue(process.execPath, entry, root);
    spawnSync('powershell.exe', [value.replace(/^powershell\.exe /, '')], { windowsVerbatimArguments: true, windowsHide: true });
    for (let i = 0; i < 40 && !fs.existsSync(out); i += 1) await new Promise((r) => setTimeout(r, 250));
    await new Promise((r) => setTimeout(r, 200));
    expect(JSON.parse(fs.readFileSync(out, 'utf8'))[0]).toEqual(['start']);
  });
});
