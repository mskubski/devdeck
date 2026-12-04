import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startTestServer, TEST_ADMIN, type TestServer } from './helpers.js';
import { APP_SYNC_INTERVAL_MS, runAppAutoSync } from '../src/services/projectApps.js';

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('Automatischer Store-Abgleich der Apps', () => {
  let srv: TestServer;
  let admin: string;
  let project: string;
  let secretId: string;
  let tokenCalls = 0;
  let broken = false;

  const addApp = async (extra: Record<string, unknown> = {}) =>
    (await srv.request('POST', `/api/projects/${project}/apps`, { cookie: admin, body: { platform: 'android', name: 'App', bundle_id: 'de.test.auto', store_secret_id: secretId, ...extra } })).body.data.id as string;

  beforeEach(async () => {
    srv = await startTestServer();
    tokenCalls = 0;
    broken = false;
    admin = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    project = (await srv.request('POST', '/api/projects', { cookie: admin, body: { name: 'Auto' } })).body.data.id;
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const sa = JSON.stringify({ client_email: 'svc@x.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });
    secretId = (await srv.request('POST', `/api/projects/${project}/secrets`, { cookie: admin, body: { name: 'PLAY', kind: 'env', environment: 'production' } })).body.data.id;
    await srv.request('POST', `/api/projects/${project}/secrets/${secretId}/values`, { cookie: admin, body: { value: sa } });
    srv.ctx.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('https://oauth2.googleapis.com/token')) {
        tokenCalls += 1;
        return broken ? json(400, { error: 'invalid_grant' }) : json(200, { access_token: 't' });
      }
      if (url.endsWith('/edits') && init?.method === 'POST') return json(200, { id: 'e' });
      if (url.endsWith('/tracks')) return json(200, { tracks: [{ track: 'production', releases: [{ name: '1.0.0', versionCodes: ['1'], status: 'completed' }] }] });
      return json(204, {});
    }) as typeof fetch;
  });
  afterEach(async () => {
    await srv.close();
  });

  it('ruft fällige Apps ab, danach erst wieder nach dem Intervall', async () => {
    const id = await addApp();
    expect(await runAppAutoSync(srv.ctx)).toBe(1);
    expect(tokenCalls).toBe(1);
    const app = (await srv.request('GET', `/api/projects/${project}/apps`, { cookie: admin })).body.data.find((a: { id: string }) => a.id === id);
    expect(app.current.version).toBe('1.0.0');
    expect(app.store.auto_sync).toBe(true);

    expect(await runAppAutoSync(srv.ctx)).toBe(0); // noch nicht fällig
    expect(await runAppAutoSync(srv.ctx, Date.now() + APP_SYNC_INTERVAL_MS + 1000)).toBe(1);
    expect(tokenCalls).toBe(2);
  });

  it('überspringt Apps mit ausgeschalteter Automatik und ohne Store-Zugang', async () => {
    await addApp({ auto_sync: false });
    await srv.request('POST', `/api/projects/${project}/apps`, { cookie: admin, body: { platform: 'ios', name: 'Manuell', bundle_id: 'de.test.manual' } });
    expect(await runAppAutoSync(srv.ctx)).toBe(0);
    expect(tokenCalls).toBe(0);
  });

  it('meldet Fehlschläge am Dashboard und versucht es erst nach dem Intervall erneut', async () => {
    const id = await addApp();
    broken = true;
    expect(await runAppAutoSync(srv.ctx)).toBe(1);
    expect(await runAppAutoSync(srv.ctx)).toBe(0);
    const dash = (await srv.request('GET', '/api/dashboard', { cookie: admin })).body.data;
    expect(dash.attention.some((a: { kind: string; title: string }) => a.kind === 'app' && a.title.includes('Store-Abgleich fehlgeschlagen'))).toBe(true);
    // Automatik per PATCH ausschalten
    const patched = await srv.request('PATCH', `/api/projects/${project}/apps/${id}`, { cookie: admin, body: { auto_sync: false } });
    expect(patched.body.data.store.auto_sync).toBe(false);
    expect(await runAppAutoSync(srv.ctx, Date.now() + APP_SYNC_INTERVAL_MS + 1000)).toBe(0);
  });
});
