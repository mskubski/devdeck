import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { completeCommand } from '../src/services/provisioning.js';
import { rolloutTuning } from '../src/services/rollout.js';
import { startTestServer, TEST_ADMIN, type TestServer } from './helpers.js';

/** Minimaler Fake für die genutzten GitHub-Endpunkte (Pull Requests). */
class FakeGitHub {
  calls: string[] = [];
  aheadBy = 2;
  openPr: { number: number; html_url: string; state: string; merged: boolean; mergeable: boolean | null; mergeable_state: string; title: string } | null = null;
  /** Antworten des Merge-Endpunkts der Reihe nach (danach 200) */
  mergeReplies: Array<{ status: number; message: string }> = [];
  merged = false;

  fetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const u = new URL(String(url));
    const method = init?.method ?? 'GET';
    this.calls.push(`${method} ${u.pathname}${u.search}`);
    const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (u.pathname.includes('/compare/')) return json(200, { ahead_by: this.aheadBy });
    if (method === 'GET' && u.pathname.endsWith('/pulls')) return json(200, this.openPr && !this.merged ? [this.openPr] : []);
    if (method === 'POST' && u.pathname.endsWith('/pulls')) {
      this.openPr = { number: 7, html_url: 'https://github.com/acme/app/pull/7', state: 'open', merged: false, mergeable: true, mergeable_state: 'clean', title: 'x' };
      return json(201, this.openPr);
    }
    const m = /\/pulls\/(\d+)(\/merge|\/update-branch)?$/.exec(u.pathname);
    if (m && method === 'GET') return json(200, { ...this.openPr, merged: this.merged, state: this.merged ? 'closed' : 'open' });
    if (m && m[2] === '/merge') {
      const reply = this.mergeReplies.shift();
      if (reply) return json(reply.status, { message: reply.message });
      this.merged = true;
      return json(200, { merged: true });
    }
    if (m && m[2] === '/update-branch') return json(202, {});
    return json(404, { message: 'Not Found' });
  };
}

describe('Ausrollen (PC → Pull Request → Merge → Server-Deploy)', () => {
  let srv: TestServer;
  let cookie: string;
  let projectId: string;
  let pcWs: string;
  let serverWs: string;
  let pcMachine: string;
  let serverMachine: string;
  let gh: FakeGitHub;
  let agent: NodeJS.Timeout;
  let seenCommands: Array<{ action: string; payload: Record<string, unknown> }>;
  let pcBranch = 'feature/x';
  let deployFails: string | null = null;
  const saved = { ...rolloutTuning };

  beforeEach(async () => {
    Object.assign(rolloutTuning, { pollMs: 15, checksPollMs: 15, checksTimeoutMs: 1500, pickupTimeoutMs: 2000, commandTimeoutMs: 4000 });
    srv = await startTestServer();
    gh = new FakeGitHub();
    srv.ctx.fetch = gh.fetch as typeof fetch;
    cookie = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    projectId = (await srv.request('POST', '/api/projects', { cookie, body: { name: 'Helferle', default_branch: 'main' } })).body.data.id;
    const secretId = (await srv.request('POST', `/api/projects/${projectId}/secrets`, { cookie, body: { name: 'GITHUB_TOKEN', kind: 'env', environment: 'production' } })).body.data.id;
    await srv.request('POST', `/api/projects/${projectId}/secrets/${secretId}/values`, { cookie, body: { value: 'ghp_x' } });
    await srv.request('POST', `/api/projects/${projectId}/connectors`, { cookie, body: { type: 'github', name: 'Repo', secret_id: secretId, config: { repo: 'acme/app' } } });

    pcMachine = (await srv.enroll(cookie, 'pc')).machineId;
    serverMachine = (await srv.enroll(cookie, 'server')).machineId;
    srv.ctx.db.run(`UPDATE machines SET agent_version = '0.19.7', agent_status = 'online'`);
    pcWs = (await srv.request('POST', `/api/projects/${projectId}/workspaces`, { cookie, body: { local_path: '/home/pc/helferle', machine_id: pcMachine } })).body.data.id;
    serverWs = (await srv.request('POST', `/api/projects/${projectId}/workspaces`, { cookie, body: { local_path: '/home/k/helferle', machine_id: serverMachine } })).body.data.id;

    seenCommands = [];
    pcBranch = 'feature/x';
    deployFails = null;
    // „Agent“: beantwortet wartende Aufträge
    agent = setInterval(() => {
      const queued = srv.ctx.db.all<{ id: string; machine_id: string; action: string; payload_json: string }>(
        `SELECT id, machine_id, action, payload_json FROM agent_commands WHERE status = 'queued' AND action IN ('workspace.push', 'workspace.sync', 'workspace.deploy')`,
      );
      for (const c of queued) {
        const payload = JSON.parse(c.payload_json) as Record<string, unknown>;
        seenCommands.push({ action: c.action, payload });
        if (c.action === 'workspace.push') completeCommand(srv.ctx.db, c.id, c.machine_id, { status: 'done', data: { branch: pcBranch, pushed: 2, git: { files: [] } } });
        else if (c.action === 'workspace.deploy' && deployFails) completeCommand(srv.ctx.db, c.id, c.machine_id, { status: 'failed', error: { code: 'GIT_CONFLICT', message: deployFails } });
        else if (c.action === 'workspace.deploy') completeCommand(srv.ctx.db, c.id, c.machine_id, { status: 'done', data: { from: 'abc', to: 'def', steps: [] } });
        else completeCommand(srv.ctx.db, c.id, c.machine_id, { status: 'done', data: {} });
      }
    }, 10);
  });
  afterEach(async () => {
    clearInterval(agent);
    Object.assign(rolloutTuning, saved);
    await srv.close();
  });

  const start = (body: Record<string, unknown> = {}) =>
    srv.request('POST', `/api/projects/${projectId}/rollouts`, {
      cookie, body: { confirm: true, source_workspace_id: pcWs, target_workspace_id: serverWs, ...body },
    });

  const finish = async (id: string) => {
    for (let i = 0; i < 300; i += 1) {
      const r = await srv.request('GET', `/api/projects/${projectId}/rollouts/${id}`, { cookie });
      if (r.body.data.status !== 'running') return r.body.data;
      await new Promise((res) => setTimeout(res, 20));
    }
    throw new Error('Ausrollen wurde nicht fertig');
  };

  it('läuft komplett durch: push → Pull Request → Merge → Deploy auf dem Ziel-Branch', async () => {
    const res = await start({ title: 'Meine Änderung' });
    expect(res.status).toBe(202);
    const run = await finish(res.body.data.id);
    expect(run.status).toBe('done');
    expect(run.steps.map((s: any) => `${s.key}:${s.status}`)).toEqual(['push:done', 'pr:done', 'merge:done', 'deploy:done']);
    expect(run).toMatchObject({ branch: 'feature/x', base_branch: 'main', pr_number: 7, pr_url: 'https://github.com/acme/app/pull/7' });
    expect(gh.calls.some((c) => c.startsWith('POST') && c.endsWith('/pulls'))).toBe(true);
    expect(gh.calls.some((c) => c.includes('/pulls/7/merge'))).toBe(true);
    expect(seenCommands.map((c) => c.action)).toEqual(['workspace.push', 'workspace.deploy']);
    expect(seenCommands[1]!.payload).toMatchObject({ branch: 'main', local_path: '/home/k/helferle' });
    expect(srv.ctx.db.get(`SELECT 1 FROM audit_log WHERE action = 'rollout.finish' AND result = 'success'`)).toBeTruthy();
  });

  it('nutzt den Deploy-Branch des Server-Workspaces als Ziel', async () => {
    await srv.request('PATCH', `/api/workspaces/${serverWs}`, { cookie, body: { deploy_branch: 'release' } });
    const run = await finish((await start()).body.data.id);
    expect(run.base_branch).toBe('release');
    expect(seenCommands.find((c) => c.action === 'workspace.deploy')!.payload).toMatchObject({ branch: 'release' });
  });

  it('verwendet einen offenen Pull Request wieder und wartet auf Pflicht-Prüfungen', async () => {
    gh.openPr = { number: 7, html_url: 'https://github.com/acme/app/pull/7', state: 'open', merged: false, mergeable: true, mergeable_state: 'blocked', title: 'x' };
    gh.mergeReplies = [
      { status: 405, message: 'Required status check "build-and-test" is expected.' },
      { status: 405, message: 'Required status check "build-and-test" is expected.' },
    ];
    const run = await finish((await start()).body.data.id);
    expect(run.status).toBe('done');
    expect(run.steps[1].detail).toContain('wiederverwendet');
    expect(gh.calls.filter((c) => c.startsWith('POST') && c.endsWith('/pulls'))).toHaveLength(0);
    expect(gh.calls.filter((c) => c.includes('/merge'))).toHaveLength(3);
  });

  it('bricht ohne Warten ab, wenn „Auf grüne Prüfungen warten“ aus ist', async () => {
    gh.mergeReplies = [{ status: 405, message: 'Required status check "build-and-test" is expected.' }];
    const run = await finish((await start({ wait_for_checks: false })).body.data.id);
    expect(run.status).toBe('failed');
    expect(run.steps[2].status).toBe('failed');
    expect(run.error).toContain('noch nicht mergebar');
    expect(seenCommands.map((c) => c.action)).toEqual(['workspace.push']); // kein Deploy
  });

  it('meldet Merge-Konflikte verständlich und deployt nicht', async () => {
    gh.mergeReplies = [{ status: 405, message: 'Pull Request is not mergeable: merge conflict' }];
    const run = await finish((await start()).body.data.id);
    expect(run.status).toBe('failed');
    expect(run.error).toContain('Merge-Konflikte');
    expect(seenCommands.some((c) => c.action === 'workspace.deploy')).toBe(false);
  });

  it('überspringt den Pull Request, wenn der PC schon auf dem Ziel-Branch steht', async () => {
    pcBranch = 'main';
    const run = await finish((await start()).body.data.id);
    expect(run.status).toBe('done');
    expect(run.steps.map((s: any) => s.status)).toEqual(['done', 'skipped', 'skipped', 'done']);
    expect(gh.calls).toHaveLength(0);
  });

  it('überspringt, wenn der Branch schon im Ziel enthalten ist', async () => {
    gh.aheadBy = 0;
    const run = await finish((await start()).body.data.id);
    expect(run.steps.map((s: any) => s.status)).toEqual(['done', 'skipped', 'skipped', 'done']);
    expect(gh.calls.some((c) => c.includes('/pulls') && !c.includes('/compare/'))).toBe(false);
  });

  it('nur Sync statt Deploy, wenn gewünscht', async () => {
    const run = await finish((await start({ deploy: false })).body.data.id);
    expect(run.status).toBe('done');
    expect(run.steps[3].label).toContain('Sync');
    expect(seenCommands.map((c) => c.action)).toEqual(['workspace.push', 'workspace.sync']);
  });

  it('meldet einen abgelehnten Branch-Wechsel des Deploys mit dem Hinweistext', async () => {
    deployFails = 'Branch-Wechsel von „feature/alt“ auf „main“ würde 15 Commit(s) aus dem laufenden Stand entfernen';
    const run = await finish((await start()).body.data.id);
    expect(run.status).toBe('failed');
    expect(run.steps[2].status).toBe('done'); // Merge war schon erfolgreich
    expect(run.steps[3].status).toBe('failed');
    expect(run.error).toContain('Branch-Wechsel');
  });

  it('verlangt Bestätigung, Maintainer-Rechte, einen GitHub-Konnektor und verschiedene Workspaces', async () => {
    expect((await srv.request('POST', `/api/projects/${projectId}/rollouts`, { cookie, body: { source_workspace_id: pcWs, target_workspace_id: serverWs } })).status).toBe(428);
    expect((await start({ target_workspace_id: pcWs })).status).toBe(400);

    await srv.request('POST', '/api/users', { cookie, body: { email: 'dev@devdeck.test', password: 'dev-pass-123456' } });
    const u = srv.ctx.db.get<{ id: string }>(`SELECT id FROM users WHERE email = 'dev@devdeck.test'`)!;
    srv.ctx.db.run(`INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'developer', ?)`, projectId, u.id, new Date().toISOString());
    const devCookie = await srv.login('dev@devdeck.test', 'dev-pass-123456');
    const denied = await srv.request('POST', `/api/projects/${projectId}/rollouts`, { cookie: devCookie, body: { confirm: true, source_workspace_id: pcWs, target_workspace_id: serverWs } });
    expect(denied.status).toBe(403);

    srv.ctx.db.run(`DELETE FROM project_connectors`);
    const noGh = await start();
    expect(noGh.status).toBe(400);
    expect(noGh.body.error.message).toContain('Helferle');
    expect(noGh.body.error.message).toContain('keinen GitHub-Konnektor');
  });

  it('lehnt ein zweites paralleles Ausrollen ab und kennzeichnet verwaiste Läufe als abgebrochen', async () => {
    srv.ctx.db.run(
      `INSERT INTO rollouts (id, project_id, status, steps_json, created_at) VALUES ('verwaist', ?, 'running', '[]', ?)`,
      projectId, new Date().toISOString(),
    );
    const list = await srv.request('GET', `/api/projects/${projectId}/rollouts`, { cookie });
    expect(list.body.data[0]).toMatchObject({ id: 'verwaist', status: 'failed' });
    expect(list.body.data[0].error).toContain('neu gestartet');
  });
});
