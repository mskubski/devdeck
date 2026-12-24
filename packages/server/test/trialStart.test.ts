import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate, SCHEMA_VERSION } from '../src/db/schema.js';
import { sanitizedEnv } from '../src/services/selfUpdate.js';
import { trialStart } from '../src/services/trialStart.js';
import { startTestServer, type TestServer } from './helpers.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('Probestart mit dem echten Build', () => {
  let srv: TestServer;
  beforeEach(async () => { srv = await startTestServer({ DEVDECK_REPO_ROOT: repoRoot }); });
  afterEach(() => srv.close());

  it('startet den gebauten Server mit einer Kopie der Datenbank und räumt auf', async () => {
    const before = srv.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM audit_log')!.n;
    await trialStart(srv.ctx, sanitizedEnv(), 45_000);
    expect(srv.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM audit_log')!.n).toBe(before);
    expect(fs.existsSync(path.join(srv.ctx.config.dataDir, 'update-trial'))).toBe(false);
  }, 60_000);

  it('verweigert eine Datenbank aus einer neueren Version', () => {
    srv.ctx.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    expect(() => migrate(srv.ctx.db)).toThrow('neueren DevDeck-Version');
    srv.ctx.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  });

  it('meldet im Zustandscheck eine nicht antwortende Datenbank', async () => {
    expect((await srv.request('GET', '/api/health')).body.data).toMatchObject({ status: 'ok', name: 'devdeck' });
    srv.ctx.db.exec('ALTER TABLE settings RENAME TO settings_weg');
    expect((await srv.request('GET', '/api/health')).status).toBe(503);
    srv.ctx.db.exec('ALTER TABLE settings_weg RENAME TO settings');
  });
});
