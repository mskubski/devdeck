import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../src/actions/all.js';
import { envLine } from '../src/actions/envRefresh.js';
import type { AgentConfig } from '../src/config.js';
import { startLocalApi } from '../src/localApi.js';
import { setProbeRetryDelayForTests, runProbe } from '../src/probes.js';
import { pollRetryDelay } from '../src/worker.js';

const config = { serverUrl: 'http://127.0.0.1:1', machineId: 'm', machineToken: 't', localToken: 'geheim', workspaceRoot: '.', localPort: 0, agentVersion: '0' } as AgentConfig;

describe('Lokale Agent-API', () => {
  let api: ReturnType<typeof startLocalApi>;
  let port: number;
  const call = (method: string, path: string, headers: Record<string, string> = {}, body = ''): Promise<{ status: number; body: any }> =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(raw) }));
      });
      req.on('error', reject);
      req.end(body);
    });
  const auth = { 'X-DevDeck-Local-Token': 'geheim' };

  beforeEach(async () => {
    api = startLocalApi({ ...config });
    expect(await api.listen()).toBe(true);
    port = (api.server.address() as AddressInfo).port;
  });
  afterEach(() => api.close());

  it('ist nur auf 127.0.0.1 erreichbar und verlangt überall den Token', async () => {
    expect((api.server.address() as AddressInfo).address).toBe('127.0.0.1');
    expect((await call('GET', '/status')).status).toBe(401);
    expect((await call('GET', '/status', { 'X-DevDeck-Local-Token': 'geheiM' })).status).toBe(401);
    expect((await call('GET', '/status', auth)).body).toMatchObject({ enrolled: true });
  });

  it('weist Webseiten und fremde Hostnamen ab', async () => {
    expect((await call('GET', '/status', { ...auth, Host: 'evil.example:7420' })).status).toBe(403);
    expect((await call('GET', '/status', { ...auth, Origin: 'http://127.0.0.1' })).status).toBe(403);
  });

  it('erlaubt nur die Aktionen der CLI und begrenzt die Anfragegröße', async () => {
    expect((await call('POST', '/actions/command.run', auth, '{}')).status).toBe(403);
    expect((await call('POST', '/actions/backup.restore', auth, '{}')).status).toBe(403);
    expect((await call('POST', '/actions/workspace.sync', auth, 'kein json')).status).toBe(400);
    expect((await call('POST', '/actions/workspace.sync', auth, `"${'x'.repeat(1024 * 1024 + 10)}"`)).status).toBe(400);
  });

  it('ein belegter Port verhindert den Agent-Start nicht', async () => {
    const second = startLocalApi({ ...config, localPort: port });
    expect(await second.listen()).toBe(false);
    await second.close();
  });
});

describe('Kleine Agent-Fehler', () => {
  it('fasst .env-Werte nur ein, wenn sie sonst zerfallen', () => {
    expect(envLine('A', 'postgres://u:p@h/db?x=1')).toBe('A=postgres://u:p@h/db?x=1');
    expect(envLine('A', 'a b "c"')).toBe('A=a b "c"');
    expect(envLine('A', 'pass#wort')).toBe(`A='pass#wort'`);
    expect(envLine('A', '-----BEGIN\nx\n-----END')).toBe(`A='-----BEGIN\nx\n-----END'`);
    expect(envLine('A', `it's #1`)).toBe(`A="it's #1"`);
    expect(envLine('A', `it's "#1"`)).toBe('A=`it\'s "#1"`');
  });

  it('wartet beim Abruf nach Fehlern immer länger, höchstens eine Minute', () => {
    expect([1, 2, 3, 50].map((n) => pollRetryDelay(n))).toEqual([3000, 6000, 12_000, 60_000]);
    expect(pollRetryDelay(1, 'UNAUTHORIZED')).toBe(60_000);
  });

  it('gibt eigene Header bei Weiterleitungen nicht an andere Ursprünge weiter', async () => {
    setProbeRetryDelayForTests(0);
    const seen: Array<string | undefined> = [];
    const target = http.createServer((req, res) => { seen.push(req.headers['x-key'] as string | undefined); res.end('ok'); });
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
    const targetUrl = `http://127.0.0.1:${(target.address() as AddressInfo).port}/`;
    const first = http.createServer((req, res) => {
      seen.push(req.headers['x-key'] as string | undefined);
      res.writeHead(302, { Location: req.url === '/a' ? '/b' : targetUrl }).end();
    });
    await new Promise<void>((r) => first.listen(0, '127.0.0.1', r));
    const r = await runProbe({ id: 'p', kind: 'http', interval_seconds: 60, config: { url: `http://127.0.0.1:${(first.address() as AddressInfo).port}/a`, headers: [{ name: 'X-Key', value: 'k' }] } } as never);
    expect(r.status).toBe('ok');
    expect(seen).toEqual(['k', 'k', undefined]);
    first.close();
    target.close();
  });
});
