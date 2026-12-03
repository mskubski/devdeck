import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startTestServer, TEST_ADMIN, type TestServer } from './helpers.js';

describe('Dashboard', () => {
  let srv: TestServer;
  let admin: string;
  let projectA: string;
  let projectB: string;
  let maint: string;

  beforeEach(async () => {
    srv = await startTestServer();
    admin = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    projectA = (await srv.request('POST', '/api/projects', { cookie: admin, body: { name: 'Projekt A' } })).body.data.id;
    projectB = (await srv.request('POST', '/api/projects', { cookie: admin, body: { name: 'Projekt B' } })).body.data.id;
    const u = await srv.request('POST', '/api/users', { cookie: admin, body: { email: 'dev@devdeck.test', password: 'pass-12345678', system_role: 'developer' } });
    expect(u.status).toBe(201);
    maint = await srv.login('dev@devdeck.test', 'pass-12345678');
    expect((await srv.request('POST', `/api/projects/${projectA}/members`, { cookie: admin, body: { email: 'dev@devdeck.test', role: 'maintainer' } })).status).toBe(201);
  });
  afterEach(async () => {
    await srv.close();
  });

  it('verlangt eine Anmeldung', async () => {
    expect((await srv.request('GET', '/api/dashboard')).status).toBe(401);
  });

  it('Admin sieht alle Projekte mit Links in die Bereiche und die Summen', async () => {
    const res = await srv.request('GET', '/api/dashboard', { cookie: admin });
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.totals.projects).toBe(2);
    expect(d.projects.map((p: { name: string }) => p.name).sort()).toEqual(['Projekt A', 'Projekt B']);
    const a = d.projects.find((p: { id: string }) => p.id === projectA);
    expect(a.href).toBe(`#/projects/${projectA}`);
    expect(a.monitoring.total).toBe(0);
    expect(a.backups.jobs).toBe(0);
    expect(a.workspaces.total).toBe(0);
    expect(d.monitoring.href).toBe('#/monitoring');
    expect(Array.isArray(d.attention)).toBe(true);
    expect(d.backups.system).not.toBeUndefined();
  });

  it('Nicht-Admins sehen nur ihre Projekte und keine System-Backups', async () => {
    const res = await srv.request('GET', '/api/dashboard', { cookie: maint });
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.projects.map((p: { id: string }) => p.id)).toEqual([projectA]);
    expect(d.projects.some((p: { id: string }) => p.id === projectB)).toBe(false);
    expect(d.totals.projects).toBe(1);
    expect(d.backups.system).toBeNull();
    expect(JSON.stringify(d)).not.toContain('Projekt B');
  });
});
