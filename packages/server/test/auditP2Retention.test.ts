import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startTestServer, TEST_ADMIN, type TestServer } from './helpers.js';
import { completeCommand, enqueueCommand, sweepExpiredCommands, syncLogForProject, SWEPT_COMMAND_ERROR } from '../src/services/provisioning.js';
import { runRetention } from '../src/services/retention.js';
import { runMonitorTick } from '../src/services/monitoring.js';

/** Regressionstests Audit P2-1/2/3/6/7 (Retention, Indizes, Monitor-Überlappung, Sweep). */
describe('Audit P2: Retention, Indizes, Sweep', () => {
  let srv: TestServer;
  let machineId: string;
  const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
  const DAY = 86_400_000;

  beforeEach(async () => {
    srv = await startTestServer();
    const admin = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    machineId = (await srv.enroll(admin, 'm1')).machineId;
  });
  afterEach(async () => {
    await srv.close();
  });

  it('Migration legt Indizes und workspace_id an', () => {
    const idx = srv.ctx.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index'").map((r) => r.name);
    for (const n of ['idx_workspaces_machine', 'idx_handovers_project', 'idx_known_issues_project', 'idx_commands_workspace']) expect(idx).toContain(n);
    const id = enqueueCommand(srv.ctx.db, { machineId, action: 'workspace.status', payload: { workspace_id: 'ws-1' } });
    expect(srv.ctx.db.get<{ workspace_id: string }>('SELECT workspace_id FROM agent_commands WHERE id = ?', id)?.workspace_id).toBe('ws-1');
  });

  it('Retention löscht alte fertige Befehle und alte Audit-Zeilen, nicht aber laufende oder junge', () => {
    const db = srv.ctx.db;
    const mk = (status: string, created: string, finished: string | null) => {
      const id = enqueueCommand(db, { machineId, action: 'workspace.sync' });
      db.run('UPDATE agent_commands SET status = ?, created_at = ?, finished_at = ? WHERE id = ?', status, created, finished, id);
      return id;
    };
    const oldDone = mk('done', iso(20 * DAY), iso(20 * DAY));
    const oldRunning = mk('running', iso(20 * DAY), null);
    const freshDone = mk('done', iso(1 * DAY), iso(1 * DAY));
    const oldAudit = 'a-old';
    db.run("INSERT INTO audit_log (id, actor_type, action, result, created_at) VALUES (?, 'system', 'x', 'success', ?)", oldAudit, iso(400 * DAY));
    db.run("INSERT INTO audit_log (id, actor_type, action, result, created_at) VALUES ('a-new', 'system', 'x', 'success', ?)", iso(2 * DAY));
    const res = runRetention(db);
    expect(res.commands).toBe(1);
    expect(res.audit).toBe(1);
    const ids = db.all<{ id: string }>('SELECT id FROM agent_commands').map((r) => r.id);
    expect(ids).not.toContain(oldDone);
    expect(ids).toContain(oldRunning);
    expect(ids).toContain(freshDone);
    expect(db.get('SELECT 1 FROM audit_log WHERE id = ?', oldAudit)).toBeUndefined();
    expect(db.get("SELECT 1 FROM audit_log WHERE id = 'a-new'")).toBeTruthy();
  });

  async function mkProject(): Promise<string> {
    const admin = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    return (await srv.request('POST', '/api/projects', { cookie: admin, body: { name: 'P' } })).body.data.id;
  }

  it('Retention dedupliziert git_metadata je (Projekt, Workspace, Commit)', async () => {
    const db = srv.ctx.db;
    const p1 = await mkProject();
    const owner = db.get<{ id: string }>('SELECT id FROM users LIMIT 1')!.id;
    void owner;
    const ins = (id: string, sha: string, at: string) =>
      db.run("INSERT INTO git_metadata (id, project_id, workspace_id, commit_sha, created_at) VALUES (?, ?, NULL, ?, ?)", id, p1, sha, at);
    ins('g1', 'abc', iso(3000));
    ins('g2', 'abc', iso(2000));
    ins('g3', 'abc', iso(1000));
    ins('g4', 'def', iso(1000));
    expect(runRetention(db).git_metadata).toBe(2);
    expect(db.all<{ id: string }>('SELECT id FROM git_metadata ORDER BY id').map((r) => r.id)).toEqual(['g3', 'g4']);
  });

  it('Sweep: laufender Auftrag bei lebendem Agenten bleibt, bei schweigendem Agenten wird er failed; späte Erfolgsmeldung wird übernommen', () => {
    const db = srv.ctx.db;
    const id = enqueueCommand(db, { machineId, action: 'workspace.sync' });
    db.run("UPDATE agent_commands SET status = 'running', started_at = ? WHERE id = ?", iso(45 * 60_000), id);
    db.run('UPDATE machines SET last_seen_at = ? WHERE id = ?', iso(10_000), machineId);
    sweepExpiredCommands(db);
    expect(db.get<{ status: string }>('SELECT status FROM agent_commands WHERE id = ?', id)?.status).toBe('running');

    db.run('UPDATE machines SET last_seen_at = ? WHERE id = ?', iso(20 * 60_000), machineId);
    sweepExpiredCommands(db);
    const swept = db.get<{ status: string; error: string }>('SELECT status, error FROM agent_commands WHERE id = ?', id)!;
    expect(swept.status).toBe('failed');
    expect(swept.error).toBe(SWEPT_COMMAND_ERROR);

    const out = completeCommand(db, id, machineId, { status: 'done', data: { ok: true } });
    expect(out.first).toBe(true);
    expect(db.get<{ status: string }>('SELECT status FROM agent_commands WHERE id = ?', id)?.status).toBe('done');
    expect(completeCommand(db, id, machineId, { status: 'done' }).first).toBe(false);
  });

  it('ein vom Agenten selbst gemeldeter Fehler wird nicht durch eine spätere Erfolgsmeldung überschrieben', () => {
    const db = srv.ctx.db;
    const id = enqueueCommand(db, { machineId, action: 'workspace.sync' });
    db.run("UPDATE agent_commands SET status = 'running', started_at = ? WHERE id = ?", iso(1000), id);
    expect(completeCommand(db, id, machineId, { status: 'failed', error: { code: 'X', message: 'kaputt' } }).first).toBe(true);
    expect(completeCommand(db, id, machineId, { status: 'done' }).first).toBe(false);
  });

  it('syncLogForProject findet Befehle über die indizierte workspace_id', async () => {
    const db = srv.ctx.db;
    const p1 = await mkProject();
    const owner = db.get<{ id: string }>('SELECT id FROM users LIMIT 1')!.id;
    db.run("INSERT INTO workspaces (id, project_id, machine_id, owner_user_id, local_path, created_at, updated_at) VALUES ('w1', ?, ?, ?, '/x', ?, ?)", p1, machineId, owner, iso(0), iso(0));
    enqueueCommand(db, { machineId, action: 'workspace.sync', payload: { workspace_id: 'w1', local_path: '/x' } });
    enqueueCommand(db, { machineId, action: 'workspace.sync', payload: { workspace_id: 'other' } });
    const log = syncLogForProject(db, p1);
    expect(log).toHaveLength(1);
    expect(log[0]?.workspace_id).toBe('w1');
  });

  it('Monitor-Tick überlappt nicht: ein zweiter paralleler Aufruf tut nichts', async () => {
    const a = runMonitorTick(srv.ctx);
    const b = await runMonitorTick(srv.ctx);
    expect(b).toBe(0);
    await a;
  });
});
