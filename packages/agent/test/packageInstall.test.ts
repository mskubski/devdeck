import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../src/actions/all.js';
import type { AgentConfig } from '../src/config.js';
import { trackJob } from '../src/jobs.js';
import { startLocalApi } from '../src/localApi.js';
import { cleanupPackageUpdate, readInstallInfo, updatePackage } from '../src/packageInstall.js';
import { parseAnswers, parseSetupCode, runSetup, stopRunningAgent } from '../src/setup.js';
import { tarProgram } from '../src/tar.js';

const exe = process.platform === 'win32' ? 'node.exe' : 'node';

describe('Update einer Paket-Installation', () => {
  let dir: string;
  let root: string;
  let srv: http.Server;
  let baseUrl: string;
  let served: Record<string, Buffer>;

  /** Kleines Paket mit echtem node, dessen „Agent“ nur seine Version meldet. */
  const build = (reported: string, version = reported) => {
    const stage = fs.mkdtempSync(path.join(dir, 'stage-'));
    fs.mkdirSync(path.join(stage, 'packages', 'agent', 'dist'), { recursive: true });
    fs.copyFileSync(process.execPath, path.join(stage, exe));
    fs.writeFileSync(path.join(stage, 'packages', 'agent', 'dist', 'index.js'), `console.log(JSON.stringify({ agent_version: '${reported}' }))`);
    fs.writeFileSync(path.join(stage, 'install.json'), JSON.stringify({ kind: 'package', version, commit: 'neu' }));
    const file = path.join(dir, 'p.tar.gz');
    execFileSync(tarProgram(), ['-czf', file, '-C', stage, ...fs.readdirSync(stage)]);
    const data = fs.readFileSync(file);
    served = {
      '/p.tar.gz': data,
      '/agent-manifest.json': Buffer.from(JSON.stringify({ version, files: { test: { name: 'p.tar.gz', sha256: createHash('sha256').update(data).digest('hex') } } })),
    };
  };
  const update = (current = '1.0.0', target = 'test') => updatePackage({ root, current, baseUrl, target });
  const agentFile = () => fs.readFileSync(path.join(root, 'packages', 'agent', 'dist', 'index.js'), 'utf8');

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devdeck-pkg-'));
    root = path.join(dir, 'app');
    fs.mkdirSync(path.join(root, 'packages', 'agent', 'dist'), { recursive: true });
    fs.writeFileSync(path.join(root, 'packages', 'agent', 'dist', 'index.js'), 'alt');
    fs.writeFileSync(path.join(root, exe), 'alt');
    fs.writeFileSync(path.join(root, 'unins000.exe'), 'bleibt');
    fs.writeFileSync(path.join(root, 'install.json'), JSON.stringify({ kind: 'package', version: '1.0.0', commit: 'alt' }));
    served = {};
    srv = http.createServer((req, res) => { const b = served[req.url ?? '']; res.writeHead(b ? 200 : 404, { Connection: 'close' }); res.end(b); });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  });
  afterEach(() => { srv.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });

  it('ersetzt nur die eigenen Dateien und räumt beim nächsten Start auf', async () => {
    build('1.1.0');
    expect(await update()).toEqual({ version: '1.1.0' });
    expect(agentFile()).toContain('1.1.0');
    expect(readInstallInfo(root)).toEqual({ kind: 'package', version: '1.1.0', commit: 'neu' });
    expect(fs.readFileSync(path.join(root, 'unins000.exe'), 'utf8')).toBe('bleibt');
    cleanupPackageUpdate(root);
    expect(fs.existsSync(path.join(root, '.update'))).toBe(false);
    expect(await update('1.1.0')).toBeNull();
  }, 30_000);

  it('verwirft falsche Prüfsummen, nicht startende und fremde Pakete; der alte Stand bleibt', async () => {
    build('1.1.0');
    const good = served['/p.tar.gz']!;
    served['/p.tar.gz'] = Buffer.concat([good, Buffer.from('x')]);
    await expect(update()).rejects.toThrow('Prüfsumme');
    build('1.0.9', '1.1.0');
    await expect(update()).rejects.toThrow('enthält Version 1.0.9');
    await expect(update('1.0.0', 'anderes-system')).rejects.toThrow('kein Agent-Paket');
    served['/agent-manifest.json'] = Buffer.from(JSON.stringify({ version: '1.1.0', files: { test: { name: '../x', sha256: 'a'.repeat(64) } } }));
    await expect(update()).rejects.toThrow('ungültig');
    served = {};
    await expect(update()).rejects.toThrow('noch kein Agent-Paket');
    expect(agentFile()).toBe('alt');
    expect(readInstallInfo(root)?.version).toBe('1.0.0');
  }, 30_000);
});

describe('Einrichtung durch das Installationsprogramm', () => {
  it('liest Antwortdatei und Einrichtungscode', async () => {
    const a = parseAnswers('\uFEFFcode=http://192.168.1.5:8080/#abcDEF_123-456\r\nname=Büro PC\r\nworkspace=C:\\Dev=x\r\nautostart=1\r\n');
    expect(a).toEqual({ code: 'http://192.168.1.5:8080/#abcDEF_123-456', name: 'Büro PC', workspace: 'C:\\Dev=x', autostart: true });
    expect(parseSetupCode(a.code)).toEqual({ serverUrl: 'http://192.168.1.5:8080', token: 'abcDEF_123-456' });
    expect(parseAnswers('').autostart).toBeUndefined();
    for (const bad of ['', 'abc', 'http://x', 'ftp://x#abcdefghijkl', 'http://x#kurz', 'http://x"y#abcdefghijkl']) expect(() => parseSetupCode(bad)).toThrow('Einrichtungscode');
    await expect(runSetup(parseAnswers(''), path.join(os.tmpdir(), 'gibt-es-nicht.json'))).rejects.toThrow('Einrichtungscode');
  });

  it('beendet einen laufenden Agent geordnet, aber nicht mitten in der Arbeit', async () => {
    let api!: ReturnType<typeof startLocalApi>;
    api = startLocalApi({ serverUrl: 'http://127.0.0.1:9', localToken: 'geheim', localPort: 0 } as AgentConfig, () => void api.close());
    await api.listen();
    const localPort = (api.server.address() as AddressInfo).port;
    expect(await stopRunningAgent({ localPort, localToken: 'falsch' })).toBe(false);
    const done = trackJob('Backup „Shop“');
    await expect(stopRunningAgent({ localPort, localToken: 'geheim' })).rejects.toThrow('Backup „Shop“');
    done();
    expect(await stopRunningAgent({ localPort, localToken: 'geheim' })).toBe(true);
    expect(await stopRunningAgent({ localPort, localToken: 'geheim' })).toBe(false);
  });
});
