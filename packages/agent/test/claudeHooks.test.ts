import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../src/actions/all.js';
import { applyClaudeHooks } from '../src/claudeHooks.js';
import type { AgentConfig } from '../src/config.js';
import { LiveSessions } from '../src/liveSessions.js';
import { startLocalApi } from '../src/localApi.js';

const target = { node: '/usr/bin/node', script: '/opt/dev deck/claudeHook.js', configFile: '/home/k/.devdeck/agent.json' };

describe('Claude-Hooks im Workspace', () => {
  let dir: string;
  let file: string;
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devdeck-hooks-'));
    file = path.join(dir, '.claude', 'settings.local.json');
    execFileSync('git', ['init', '-q'], { cwd: dir });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('trägt sich ein, ohne die Datei im Git-Status zu zeigen, und räumt wieder auf', async () => {
    expect(await applyClaudeHooks(dir, 'w1', true, target)).toBe('installed');
    expect(Object.keys(read().hooks)).toEqual(['SessionStart', 'UserPromptSubmit', 'Notification', 'Stop', 'SessionEnd']);
    expect(read().hooks.Stop[0].hooks[0]).toEqual({ type: 'command', command: target.node, args: [target.script, target.configFile, 'w1'], timeout: 5, async: true });
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' })).toBe('');
    expect(await applyClaudeHooks(dir, 'w1', true, target)).toBe('unchanged');
    expect(await applyClaudeHooks(dir, 'w1', false, target)).toBe('removed');
    expect(fs.existsSync(file)).toBe(false);
    expect(await applyClaudeHooks(dir, 'w1', false, target)).toBe('unchanged');
  });

  it('lässt fremde Einträge stehen und ersetzt nur die eigenen (z. B. nach einem Umzug des Agents)', async () => {
    const own = { permissions: { allow: ['Bash(npm test)'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say fertig' }] }] } };
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, JSON.stringify(own));
    await applyClaudeHooks(dir, 'w1', true, target);
    await applyClaudeHooks(dir, 'w1', true, { ...target, script: '/neu/claudeHook.js' });
    expect(read().permissions).toEqual(own.permissions);
    expect(read().hooks.Stop).toHaveLength(2);
    expect(read().hooks.Stop[1].hooks[0].args[0]).toBe('/neu/claudeHook.js');
    await applyClaudeHooks(dir, null, false, target);
    expect(read()).toEqual(own);
  });

  it('rührt versionierte oder kaputte Dateien nicht an', async () => {
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, '{ kaputt');
    expect(await applyClaudeHooks(dir, 'w1', true, target)).toBe('skipped');
    expect(fs.readFileSync(file, 'utf8')).toBe('{ kaputt');
    fs.writeFileSync(file, '{}');
    execFileSync('git', ['add', '-f', '.'], { cwd: dir, stdio: 'ignore' });
    expect(await applyClaudeHooks(dir, 'w1', true, target)).toBe('skipped');
    expect(fs.readFileSync(file, 'utf8')).toBe('{}');
  });
});

describe('Live-Status', () => {
  it('Hook-Skript → lokaler Agent → Server: nur Kennung und Zustand, keine Ausgabe', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devdeck-hook-'));
    const got: unknown[] = [];
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => { got.push(JSON.parse(raw)); res.end('{"data":{}}'); });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const api = startLocalApi({ serverUrl: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, machineId: 'm', machineToken: 't', localToken: 'x', workspaceRoot: '.', localPort: 0, agentVersion: '0' } as AgentConfig);
    await api.listen();
    const config = path.join(dir, 'agent.json');
    fs.writeFileSync(config, JSON.stringify({ localPort: (api.server.address() as AddressInfo).port, localToken: 'x' }));
    const hook = (input: string, cfg = config): Promise<{ code: number | null; out: string }> =>
      new Promise((resolve) => {
        const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'claudeHook.js');
        const p = spawn(process.execPath, [script, cfg, 'w1']);
        let out = '';
        p.stdout.on('data', (c) => { out += c; });
        p.stderr.on('data', (c) => { out += c; });
        p.on('exit', (code) => resolve({ code, out }));
        p.stdin.end(input);
      });
    try {
      expect(await hook(JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: 'geheimer Prompt' }))).toEqual({ code: 0, out: '' });
      expect(await hook('kein json')).toEqual({ code: 0, out: '' });
      expect(await hook('{}', path.join(dir, 'fehlt.json'))).toEqual({ code: 0, out: '' });
      for (let i = 0; i < 50 && !got.length; i++) await new Promise((r) => setTimeout(r, 20));
      expect(got).toEqual([{ workspace_id: 'w1', external_id: 's1', state: 'working' }]);
    } finally {
      await api.close();
      srv.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('erkennt am wachsenden Transcript, dass es nach einer Freigabe weitergeht', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devdeck-live-'));
    const transcript = path.join(dir, 'projects', 'p', 's1.jsonl');
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.writeFileSync(transcript, 'a');
    const states: string[] = [];
    const live = new LiveSessions({ request: (async (_m: string, _p: string, o: any) => { states.push(o.body.state); return { status: 200 }; }) as never }, dir);
    live.handle({ event: 'Notification', workspace_id: 'w1', session_id: 's1', transcript_path: transcript });
    live.check();
    live.check();
    await live.idle();
    expect(states).toEqual(['waiting']);
    fs.appendFileSync(transcript, 'b');
    live.check();
    live.check();
    live.handle({ event: 'SessionEnd', workspace_id: 'w1', session_id: 's1' });
    await live.idle();
    expect(states).toEqual(['waiting', 'working', 'ended']);
    expect(live.handle({ event: 'Anderes', workspace_id: 'w1', session_id: 's1' })).toBe(false);
    expect(live.handle({ event: 'Stop', workspace_id: '../x', session_id: 's1' })).toBe(false);
    live.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
