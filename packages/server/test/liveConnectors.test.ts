import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { refreshConnectors } from '../src/services/connectorCheck.js';
import { supabaseConnector } from '../src/services/connectors/supabase.js';
import { vercelConnector } from '../src/services/connectors/vercel.js';
import { startTestServer, TEST_ADMIN, type TestServer } from './helpers.js';

const REF = 'abcdefghijklmnopqrst';

describe('Konnektoren Vercel und Supabase (nur lesend)', () => {
  let srv: TestServer;
  let cookie: string;
  let projectId: string;
  let secretId: string;
  let calls: Array<{ url: URL; method: string; auth: string | null; redirect?: string }>;
  let answers: Record<string, [number, unknown]>;

  beforeEach(async () => {
    calls = [];
    answers = {
      '/v9/projects/shop': [200, { id: 'prj_1', name: 'shop', framework: 'nextjs' }],
      '/v7/deployments?production': [200, { deployments: [{ uid: 'd1', readyState: 'READY', createdAt: 1_790_000_000_000, meta: { githubCommitRef: 'main' } }] }],
      '/v7/deployments': [200, { deployments: [{ uid: 'd2', readyState: 'BUILDING', createdAt: 1_790_000_100_000 }] }],
      '/v9/projects/shop/domains': [200, { domains: [{ name: 'shop.de', verified: true }, { name: 'www.shop.de', verified: true, redirect: 'shop.de' }] }],
      [`/v1/projects/${REF}`]: [200, { name: 'Shop-DB', status: 'ACTIVE_HEALTHY', region: 'eu-central-1', database: { version: '17.4' } }],
      [`/v1/projects/${REF}/database/query/read-only`]: [201, [{ bytes: '52428800' }]],
    };
    srv = await startTestServer();
    srv.ctx.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push({ url, method: init?.method ?? 'GET', auth: new Headers(init?.headers).get('Authorization'), redirect: init?.redirect });
      const [status, body] = answers[url.pathname + (url.searchParams.get('target') ? `?${url.searchParams.get('target')}` : '')] ?? [404, {}];
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;
    cookie = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    projectId = (await srv.request('POST', '/api/projects', { cookie, body: { name: 'Shop' } })).body.data.id;
    secretId = (await srv.request('POST', `/api/projects/${projectId}/secrets`, { cookie, body: { name: 'API', kind: 'env', environment: 'production' } })).body.data.id;
    await srv.request('POST', `/api/projects/${projectId}/secrets/${secretId}/values`, { cookie, body: { value: 'tok-geheim' } });
  });
  afterEach(() => srv.close());

  const create = async (type: string, config: Record<string, string>, name = type) =>
    (await srv.request('POST', `/api/projects/${projectId}/connectors`, { cookie, body: { type, name, secret_id: secretId, config } })).body.data;
  const check = async (id: string) => (await srv.request('POST', `/api/projects/${projectId}/connectors/${id}/check`, { cookie })).body.data;
  const arch = async (key: string) =>
    (await srv.request('GET', `/api/projects/${projectId}/architecture`, { cookie })).body.data.components.find((c: { key: string }) => c.key === key);

  it('Vercel: Deployment, Vorschau und Domains, auch in der Architektur-Karte', async () => {
    const c = await create('vercel', { project: 'shop', team: 'mein-team' });
    const r = await check(c.id);
    expect(r.ok).toBe(true);
    expect(r.connector.live.state).toBe('ok');
    const facts = Object.fromEntries(r.connector.live.facts.map((f: { label: string; value: string }) => [f.label, f.value]));
    expect(facts.Produktion).toMatch(/^bereit · .* · main$/);
    expect(facts.Domains).toBe('shop.de');
    expect(facts['Letzte Vorschau']).toContain('wird gebaut');
    expect(calls.every((x) => x.url.origin === 'https://api.vercel.com' && x.method === 'GET' && x.redirect === 'manual' && x.auth === 'Bearer tok-geheim' && x.url.searchParams.get('slug') === 'mein-team')).toBe(true);
    expect(await arch('hosting:vercel')).toMatchObject({ status: 'ok', details: expect.arrayContaining([{ label: 'Domains', value: 'shop.de' }]) });

    answers['/v7/deployments?production'] = [200, { deployments: [{ uid: 'd3', readyState: 'ERROR', createdAt: 1 }] }];
    expect((await check(c.id)).connector.live.state).toBe('warn');
    expect((await arch('hosting:vercel')).status).toBe('warn');
  });

  it('Supabase: Status, Größe und Region; pausiert gilt als Problem', async () => {
    const c = await create('supabase', { ref: `https://${REF}.supabase.co` });
    expect(c.config).toEqual({ ref: REF });
    const facts = (await check(c.id)).connector.live.facts;
    expect(facts.slice(0, 3)).toEqual([{ label: 'Status', value: 'aktiv' }, { label: 'Größe', value: '50.0 MB' }, { label: 'Region', value: 'eu-central-1 (Frankfurt)' }]);
    expect((await arch('db:supabase')).details.filter((d: { label: string }) => d.label === 'Region')).toHaveLength(1);

    answers[`/v1/projects/${REF}/database/query/read-only`] = [403, {}];
    expect((await check(c.id)).connector.live.facts[1].value).toContain('Datenbank lesen');
    answers[`/v1/projects/${REF}`] = [200, { name: 'Shop-DB', status: 'INACTIVE' }];
    calls = [];
    expect(await check(c.id)).toMatchObject({ ok: false, message: 'Shop-DB: pausiert' });
    expect(calls).toHaveLength(1); // keine Abfrage an eine pausierte Datenbank
    expect((await arch('db:supabase')).status).toBe('bad');
  });

  it('frischt nur Fälliges auf und zeigt Fehler statt alter Werte', async () => {
    const v = await create('vercel', { project: 'shop' });
    await create('github', { repo: 'a/b' });
    expect(await refreshConnectors(srv.ctx)).toBe(1);
    expect(await refreshConnectors(srv.ctx)).toBe(0);
    answers['/v9/projects/shop'] = [401, {}];
    expect(await refreshConnectors(srv.ctx, Date.now() + 16 * 60_000)).toBe(1);
    const item = (await srv.request('GET', `/api/projects/${projectId}/connectors`, { cookie })).body.data.find((x: { id: string }) => x.id === v.id);
    expect(item).toMatchObject({ last_check_ok: false, last_check_message: 'Token ungültig oder abgelaufen', live: null });
    expect(await arch('hosting:vercel')).toMatchObject({ status: 'unknown', details: [{ label: 'Konnektor', value: 'Token ungültig oder abgelaufen' }] });
    await srv.request('PATCH', `/api/projects/${projectId}`, { cookie, body: { archived: true, confirm: true } });
    expect(await refreshConnectors(srv.ctx, Date.now() + 60 * 60_000)).toBe(0);
  });

  it('prüft die Konfiguration und übersteht Ausfälle', async () => {
    for (const project of ['', '../x', 'a/b', 'a?b']) expect(() => vercelConnector.validateConfig({ project })).toThrow();
    for (const ref of ['', 'kurz', 'https://evil.example/abcdefghijklmnopqrst', '../../abcdefghijklmnop']) expect(() => supabaseConnector.validateConfig({ ref })).toThrow();
    const down = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    expect(await vercelConnector.check({ config: { project: 'x' }, credential: 't', fetch: down })).toEqual({ ok: false, message: 'Vercel nicht erreichbar' });
    expect(await supabaseConnector.check({ config: { ref: REF }, credential: 't', fetch: down })).toEqual({ ok: false, message: 'Supabase nicht erreichbar' });
  });
});
