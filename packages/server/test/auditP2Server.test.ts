import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startTestServer, TEST_ADMIN, type TestServer } from './helpers.js';
import { Database } from '../src/db/database.js';
import { VaultService } from '../src/vault/vault.js';
import { httpsUrl, hbText } from '../src/routes/agent.js';
import { importProjectData } from '../src/services/projectImport.js';
import { createRemoteSession, endRemoteSessionsForMachine, endRemoteSessionsForUser, activeSessionCount, MAX_LIFETIME_MS } from '../src/services/remoteRelay.js';

/** Regressionstests Code-Audit P2: Heartbeat, Vault, Header, PR-Links, Relay-Sitzungen. */
describe('Sicherheit P2 (Server)', () => {
  let srv: TestServer;
  let admin: string;
  let projectId: string;

  beforeEach(async () => {
    srv = await startTestServer();
    admin = await srv.login(TEST_ADMIN.email, TEST_ADMIN.password);
    projectId = (await srv.request('POST', '/api/projects', { cookie: admin, body: { name: 'P2 Projekt', slug: 'p2-projekt' } })).body.data.id;
  });
  afterEach(async () => {
    await srv.close();
  });

  describe('P2-4 Heartbeat', () => {
    it('validiert Feldtypen, ohne den Heartbeat zu zerlegen', async () => {
      const { machineId, token } = await srv.enroll(admin, 'hb-pc');
      const res = await srv.request('POST', '/api/agent/heartbeat', {
        token,
        body: {
          workspaces: [
            { local_path: '/w/a', project: 'p2-projekt', branch: { evil: true }, status: ['x'] },
            { local_path: { x: 1 }, project: 'p2-projekt' },
            { local_path: '/w/b', project: 'p2-projekt', branch: 'b'.repeat(500), status: 's'.repeat(500) },
          ],
        },
      });
      expect(res.status).toBe(200);
      const rows = srv.ctx.db.all<{ local_path: string; branch: string | null; status: string }>(
        'SELECT local_path, branch, status FROM workspaces WHERE machine_id = ? ORDER BY local_path',
        machineId,
      );
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ local_path: '/w/a', branch: null, status: 'unknown' });
      expect(rows[1]!.branch!.length).toBe(200);
      expect(rows[1]!.status.length).toBe(40);
      expect(hbText(5, 10)).toBeNull();
    });

    it('rollt bei einem Fehler mitten im Heartbeat alles zurück', async () => {
      const { machineId, token } = await srv.enroll(admin, 'hb-pc2');
      // Ein Trigger lässt das Anlegen eines Workspaces scheitern → der vorherige machines-UPDATE darf nicht bestehen bleiben
      srv.ctx.db.exec(`CREATE TRIGGER hb_fail BEFORE INSERT ON workspaces BEGIN SELECT RAISE(ABORT, 'boom'); END;`);
      const res = await srv.request('POST', '/api/agent/heartbeat', {
        token,
        body: { agent_version: '9.9.9', workspaces: [{ local_path: '/w/a', project: 'p2-projekt' }] },
      });
      expect(res.status).toBe(500);
      const m = srv.ctx.db.get<{ agent_version: string }>('SELECT agent_version FROM machines WHERE id = ?', machineId);
      expect(m!.agent_version).not.toBe('9.9.9');
    });

    it('schreibt ein unverändertes Inventar nicht erneut', async () => {
      const { machineId, token } = await srv.enroll(admin, 'hb-pc3');
      const apps = { collected_at: new Date().toISOString(), items: [] };
      const patches = { collected_at: '2026-01-01T00:00:00.000Z', pending: [] };
      await srv.request('POST', '/api/agent/heartbeat', { token, body: { patches } });
      const first = srv.ctx.db.get<{ patches_at: string | null; patches_json: string | null }>('SELECT patches_at, patches_json FROM machines WHERE id = ?', machineId);
      void apps;
      if (first?.patches_json) {
        srv.ctx.db.run('UPDATE machines SET patches_at = ? WHERE id = ?', new Date().toISOString(), machineId);
        const marker = srv.ctx.db.get<{ patches_at: string }>('SELECT patches_at FROM machines WHERE id = ?', machineId)!.patches_at;
        await srv.request('POST', '/api/agent/heartbeat', { token, body: { patches } });
        expect(srv.ctx.db.get<{ patches_at: string }>('SELECT patches_at FROM machines WHERE id = ?', machineId)!.patches_at).toBe(marker);
      }
    });
  });

  describe('P2-9/P2-10 Vault', () => {
    const vaultDb = () => new Database(path.join(path.dirname(srv.ctx.config.vaultKeyPath), 'vault.db'));
    async function secret(name: string, value: string): Promise<string> {
      const created = await srv.request('POST', `/api/projects/${projectId}/secrets`, { cookie: admin, body: { name, kind: 'env', environment: 'development' } });
      const id = created.body.data.id as string;
      expect((await srv.request('POST', `/api/projects/${projectId}/secrets/${id}/values`, { cookie: admin, body: { value } })).status).toBe(200);
      return id;
    }
    const reveal = (id: string) => srv.request('GET', `/api/projects/${projectId}/secrets/${id}/values`, { cookie: admin });

    it('lehnt einen in vault.db vertauschten Eintrag ab', async () => {
      const a = await secret('SECRET_A', 'wert-a');
      const b = await secret('SECRET_B', 'wert-b');
      expect((await reveal(a)).body.data.value).toBe('wert-a');
      const refA = srv.ctx.db.get<{ vault_reference: string }>('SELECT vault_reference FROM secrets WHERE id = ?', a)!.vault_reference;
      const refB = srv.ctx.db.get<{ vault_reference: string }>('SELECT vault_reference FROM secrets WHERE id = ?', b)!.vault_reference;
      const v = vaultDb();
      const rowB = v.get<any>('SELECT iv, auth_tag, ciphertext, aad FROM vault_values WHERE id = ?', refB.split(':')[2]!)!;
      v.run('UPDATE vault_values SET iv = ?, auth_tag = ?, ciphertext = ?, aad = ? WHERE id = ?', rowB.iv, rowB.auth_tag, rowB.ciphertext, rowB.aad, refA.split(':')[2]!);
      v.close();
      const res = await reveal(a);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(res.body)).not.toContain('wert-b');
      expect((await reveal(b)).body.data.value).toBe('wert-b');
    });

    it('liest Altbestand (AAD ohne Row-ID, Row-ID = Secret-ID) und verpackt beim nächsten Schreiben neu', async () => {
      const id = await secret('LEGACY', 'neu');
      const row = srv.ctx.db.get<{ version: number }>('SELECT version FROM secrets WHERE id = ?', id)!;
      const legacyRef = srv.ctx.vault!.put('alt-wert', VaultService.aad(projectId, 'LEGACY', 'development', row.version), id);
      srv.ctx.db.run('UPDATE secrets SET vault_reference = ? WHERE id = ?', legacyRef, id);
      expect((await reveal(id)).body.data.value).toBe('alt-wert');

      expect((await srv.request('POST', `/api/projects/${projectId}/secrets/${id}/values`, { cookie: admin, body: { value: 'rewrapped' } })).status).toBe(200);
      const now = srv.ctx.db.get<{ vault_reference: string; version: number }>('SELECT vault_reference, version FROM secrets WHERE id = ?', id)!;
      expect(now.vault_reference).toContain(`${id}.v${now.version}`);
      expect((await reveal(id)).body.data.value).toBe('rewrapped');
      expect(srv.ctx.vault!.has(legacyRef)).toBe(false); // abgelöste Zeile entfernt
    });

    it('lässt bei Rollback der DB-Transaktion den alten Vault-Wert unangetastet (Import)', async () => {
      const id = await secret('IMPORTED', 'original');
      const before = srv.ctx.db.get<{ vault_reference: string; version: number }>('SELECT vault_reference, version FROM secrets WHERE id = ?', id)!;
      // Abbruch NACH dem Vault-Schreiben, aber vor dem Commit
      srv.ctx.db.exec(`CREATE TRIGGER imp_fail BEFORE INSERT ON audit_log WHEN NEW.action = 'project.import' BEGIN SELECT RAISE(ABORT, 'boom'); END;`);
      expect(() =>
        importProjectData(srv.ctx, {
          projectId, userId: srv.ctx.db.get<{ id: string }>('SELECT id FROM users LIMIT 1')!.id, actorLabel: 't',
          changelog: [], tasks: [], secrets: [{ name: 'IMPORTED', value: 'ueberschrieben', environment: 'development' }],
          overwrite: true, dryRun: false,
        }),
      ).toThrow();
      const after = srv.ctx.db.get<{ vault_reference: string; version: number }>('SELECT vault_reference, version FROM secrets WHERE id = ?', id)!;
      expect(after).toEqual(before);
      expect((await reveal(id)).body.data.value).toBe('original');
    });
  });

  describe('P2-11 Header', () => {
    it('setzt CSP und no-store auf API-Antworten', async () => {
      const api = await srv.request('GET', '/api/health');
      const csp = api.headers.get('content-security-policy') ?? '';
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("script-src 'self'");
      expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain('ws:');
      expect(api.headers.get('cache-control')).toBe('no-store');
      const page = await fetch(`${srv.base}/`);
      expect(page.headers.get('content-security-policy')).toContain("default-src 'self'");
      expect(page.headers.get('cache-control')).not.toBe('no-store');
    });
  });

  describe('P2-12 PR-Links', () => {
    it('akzeptiert nur https-URLs', () => {
      expect(httpsUrl('https://github.com/a/b/pull/1')).toBe('https://github.com/a/b/pull/1');
      for (const bad of ['javascript:alert(1)', 'http://github.com/x', 'data:text/html,x', '//evil.com', 'https://', 'https://a.com/"onmouseover="x', 5, null, 'https://' + 'a'.repeat(600)]) {
        expect(httpsUrl(bad)).toBeNull();
      }
    });

    it('speichert beim Session-Import keine javascript:-Links', async () => {
      const { machineId, token } = await srv.enroll(admin, 'pr-pc');
      const wsId = 'ws-pr-1';
      srv.ctx.db.run(
        `INSERT INTO workspaces (id, project_id, machine_id, owner_user_id, local_path, status, created_at, updated_at)
         VALUES (?, ?, ?, (SELECT id FROM users LIMIT 1), '/w', 'ready', datetime('now'), datetime('now'))`,
        wsId, projectId, machineId,
      );
      const now = new Date().toISOString();
      const res = await srv.request('POST', '/api/agent/sessions/import', {
        token,
        body: { sessions: [
          { external_id: 'e1', workspace_id: wsId, started_at: now, last_activity_at: now, pr_url: 'javascript:alert(1)' },
          { external_id: 'e2', workspace_id: wsId, started_at: now, last_activity_at: now, pr_url: 'https://github.com/a/b/pull/2' },
        ] },
      });
      expect(res.status).toBe(200);
      const rows = srv.ctx.db.all<{ external_id: string; pr_url: string | null }>('SELECT external_id, pr_url FROM coding_sessions ORDER BY external_id');
      expect(rows).toEqual([{ external_id: 'e1', pr_url: null }, { external_id: 'e2', pr_url: 'https://github.com/a/b/pull/2' }]);
    });
  });

  describe('P2-16 Relay-Sitzungen', () => {
    it('beendet Sitzungen beim Deaktivieren des Benutzers; Helper je Benutzer/Maschine; Laufzeit begrenzt', async () => {
      expect(MAX_LIFETIME_MS).toBeLessThanOrEqual(4 * 60 * 60_000);
      const u = await srv.request('POST', '/api/users', { cookie: admin, body: { email: 'rel@devdeck.test', password: 'pass-12345678', system_role: 'developer' } });
      const userId = u.body.data.id as string;
      const mk = (machineId: string, uid: string) => createRemoteSession(srv.ctx, { machineId, userId: uid, userLabel: 'x', port: 5900, ip: null });
      mk('m1', userId);
      mk('m2', userId);
      const other = mk('m1', 'anderer');
      expect(activeSessionCount(srv.ctx)).toBe(3);
      expect(endRemoteSessionsForMachine(srv.ctx, 'm2')).toBe(1);
      const res = await srv.request('PATCH', `/api/users/${userId}`, { cookie: admin, body: { disabled: true } });
      expect(res.status).toBe(200);
      expect(activeSessionCount(srv.ctx)).toBe(1);
      expect(other.ended).toBe(false);
      expect(endRemoteSessionsForUser(srv.ctx, 'anderer')).toBe(1);
      expect(activeSessionCount(srv.ctx)).toBe(0);
    });
  });
});
