import { randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import { AppError } from '@devdeck/shared';
import type { AppContext } from '../context.js';
import { asyncHandler, clientIp, optionalString, param, requireConfirmation, requireString } from '../http.js';
import { requireProjectRole, requireUser, secretCapabilitiesFor } from '../auth/middleware.js';
import { audit } from '../services/audit.js';
import {
  appDto,
  CHANNELS,
  getApp,
  getRelease,
  PLATFORMS,
  RELEASE_STATUSES,
  releaseDto,
  syncAppFromStore,
  type AppRow,
  type ReleaseRow,
} from '../services/projectApps.js';

/** Apps (Google Play / App Store) eines Projekts: Versionen, Builds, Status – manuell oder per Store-Abruf. */
export function projectAppRoutes(ctx: AppContext): Router {
  const { db } = ctx;
  const router = Router();
  router.use(requireUser(db));
  const base = '/projects/:projectId/apps';

  const log = (req: Request, action: string, targetId: string | null, detail: Record<string, unknown>, result: 'success' | 'failure' = 'success') =>
    audit(db, {
      actor_type: 'user', actor_id: req.user!.id, actor_label: req.user!.email,
      action, project_id: req.project!.id, target_type: 'app', target_id: targetId, result, detail, ip: clientIp(req),
    });

  const oneOf = <T extends string>(value: string, allowed: readonly T[], label: string): T => {
    if (!(allowed as readonly string[]).includes(value)) throw new AppError('VALIDATION', `${label} muss einer von ${allowed.join(', ')} sein`);
    return value as T;
  };
  const httpUrl = (value: string | null, label: string): string | null => {
    if (!value) return null;
    let u: URL;
    try {
      u = new URL(value);
    } catch {
      throw new AppError('VALIDATION', `${label} ist keine gültige Adresse`);
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new AppError('VALIDATION', `${label} muss mit http:// oder https:// beginnen`);
    return u.toString();
  };
  const secretFor = (req: Request, secretId: string | null): string | null => {
    if (!secretId) return null;
    const secret = db.get<{ id: string }>('SELECT id FROM secrets WHERE id = ? AND project_id = ?', secretId, req.project!.id);
    if (!secret) throw new AppError('NOT_FOUND', 'Secret nicht gefunden');
    if (!secretCapabilitiesFor(db, secretId, req.user!.id, req.projectRole!).has('secret.use')) {
      throw new AppError('FORBIDDEN', 'Capability secret.use für dieses Secret fehlt');
    }
    return secretId;
  };
  const changelogFor = (req: Request, id: string | null): string | null => {
    if (!id) return null;
    if (!db.get('SELECT id FROM changelog_entries WHERE id = ? AND project_id = ?', id, req.project!.id)) throw new AppError('NOT_FOUND', 'Changelog-Eintrag nicht gefunden');
    return id;
  };
  const appOf = (req: Request): AppRow => getApp(ctx, req.project!.id, param(req, 'appId')!);
  const clip = (v: string | null, max: number): string | null => (v ? v.slice(0, max) : null);

  router.get(
    base,
    requireProjectRole(db, 'viewer'),
    asyncHandler(async (req, res) => {
      const rows = db.all<AppRow>('SELECT * FROM project_apps WHERE project_id = ? ORDER BY platform, name', req.project!.id);
      res.json({ data: rows.map((r) => appDto(ctx, r)) });
    }),
  );

  router.post(
    base,
    requireProjectRole(db, 'maintainer'),
    asyncHandler(async (req, res) => {
      const platform = oneOf(requireString(req.body, 'platform'), PLATFORMS, 'platform');
      const name = requireString(req.body, 'name').trim().slice(0, 200);
      const bundleId = requireString(req.body, 'bundle_id').trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,199}$/.test(bundleId)) throw new AppError('VALIDATION', 'Bundle-ID/Paketname hat ein ungültiges Format (z. B. de.firma.app)');
      const storeUrl = httpUrl(optionalString(req.body, 'store_url', 500), 'Store-Link');
      const secretId = secretFor(req, optionalString(req.body, 'store_secret_id', 100));
      const cfg = { issuer_id: clip(optionalString(req.body, 'issuer_id', 100), 100), key_id: clip(optionalString(req.body, 'key_id', 100), 100) };
      const autoSync = (req.body as Record<string, unknown>).auto_sync === false ? 0 : 1;
      const id = randomUUID();
      db.run(
        `INSERT INTO project_apps (id, project_id, platform, name, bundle_id, store_url, store_config_json, store_secret_id, store_auto_sync, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, req.project!.id, platform, name, bundleId, storeUrl, JSON.stringify(cfg), secretId, autoSync, req.user!.id, new Date().toISOString(),
      );
      log(req, 'app.create', id, { platform, name, bundle_id: bundleId });
      res.status(201).json({ data: appDto(ctx, getApp(ctx, req.project!.id, id)) });
    }),
  );

  router.patch(
    `${base}/:appId`,
    requireProjectRole(db, 'maintainer'),
    asyncHandler(async (req, res) => {
      const row = appOf(req);
      const body = req.body as Record<string, unknown>;
      const name = 'name' in body ? requireString(body, 'name').trim().slice(0, 200) : row.name;
      let bundleId = row.bundle_id;
      if ('bundle_id' in body) {
        bundleId = requireString(body, 'bundle_id').trim();
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,199}$/.test(bundleId)) throw new AppError('VALIDATION', 'Bundle-ID/Paketname hat ein ungültiges Format');
      }
      const storeUrl = 'store_url' in body ? httpUrl(optionalString(body, 'store_url', 500), 'Store-Link') : row.store_url;
      const secretId = 'store_secret_id' in body ? secretFor(req, optionalString(body, 'store_secret_id', 100)) : row.store_secret_id;
      const autoSync = 'auto_sync' in body ? (body.auto_sync === true ? 1 : 0) : row.store_auto_sync;
      const old = JSON.parse(row.store_config_json || '{}') as Record<string, string | null>;
      const cfg = {
        issuer_id: 'issuer_id' in body ? clip(optionalString(body, 'issuer_id', 100), 100) : old.issuer_id ?? null,
        key_id: 'key_id' in body ? clip(optionalString(body, 'key_id', 100), 100) : old.key_id ?? null,
      };
      db.run('UPDATE project_apps SET name = ?, bundle_id = ?, store_url = ?, store_secret_id = ?, store_config_json = ?, store_auto_sync = ? WHERE id = ?', name, bundleId, storeUrl, secretId, JSON.stringify(cfg), autoSync, row.id);
      log(req, 'app.update', row.id, { name, bundle_id: bundleId });
      res.json({ data: appDto(ctx, getApp(ctx, req.project!.id, row.id)) });
    }),
  );

  router.delete(
    `${base}/:appId`,
    requireProjectRole(db, 'maintainer'),
    asyncHandler(async (req, res) => {
      requireConfirmation(req.body);
      const row = appOf(req);
      db.run('DELETE FROM project_apps WHERE id = ?', row.id);
      log(req, 'app.delete', row.id, { name: row.name });
      res.json({ data: { deleted: true } });
    }),
  );

  router.post(
    `${base}/:appId/sync`,
    requireProjectRole(db, 'maintainer'),
    asyncHandler(async (req, res) => {
      const row = appOf(req);
      if (row.store_secret_id && !secretCapabilitiesFor(db, row.store_secret_id, req.user!.id, req.projectRole!).has('secret.use')) {
        throw new AppError('FORBIDDEN', 'Capability secret.use für den Store-Zugang fehlt');
      }
      const result = await syncAppFromStore(ctx, row);
      log(req, 'app.sync', row.id, { message: result.message }, result.ok ? 'success' : 'failure');
      res.json({ data: { ...result, app: appDto(ctx, getApp(ctx, req.project!.id, row.id)) } });
    }),
  );

  // ----- Releases -----
  const releaseFields = (req: Request, body: Record<string, unknown>, current?: ReleaseRow) => {
    const has = (k: string) => k in body;
    const version = has('version') ? requireString(body, 'version').trim().slice(0, 100) : current!.version;
    return {
      version,
      build_number: has('build_number') ? clip(optionalString(body, 'build_number', 100)?.trim() ?? null, 100) : current?.build_number ?? null,
      channel: has('channel') ? oneOf(requireString(body, 'channel'), CHANNELS, 'channel') : current?.channel ?? 'production',
      status: has('status') ? oneOf(requireString(body, 'status'), RELEASE_STATUSES, 'status') : current?.status ?? 'development',
      rollout_percent: has('rollout_percent')
        ? (() => {
            const raw = body.rollout_percent;
            if (raw === null || raw === '') return null;
            const n = Number(raw);
            if (!Number.isFinite(n) || n < 0 || n > 100) throw new AppError('VALIDATION', 'Rollout muss zwischen 0 und 100 Prozent liegen');
            return n;
          })()
        : current?.rollout_percent ?? null,
      build_location: has('build_location') ? clip(optionalString(body, 'build_location', 1000), 1000) : current?.build_location ?? null,
      store_url: has('store_url') ? httpUrl(optionalString(body, 'store_url', 500), 'Store-Link') : current?.store_url ?? null,
      notes: has('notes') ? clip(optionalString(body, 'notes', 4000), 4000) : current?.notes ?? null,
      changelog_entry_id: has('changelog_entry_id') ? changelogFor(req, optionalString(body, 'changelog_entry_id', 100)) : current?.changelog_entry_id ?? null,
      released_at: has('released_at')
        ? (() => {
            const v = optionalString(body, 'released_at', 40);
            if (!v) return null;
            const d = new Date(v);
            if (Number.isNaN(d.getTime())) throw new AppError('VALIDATION', 'Veröffentlichungsdatum ist ungültig');
            return d.toISOString();
          })()
        : current?.released_at ?? null,
    };
  };

  router.post(
    `${base}/:appId/releases`,
    requireProjectRole(db, 'maintainer'),
    asyncHandler(async (req, res) => {
      const app = appOf(req);
      const f = releaseFields(req, req.body as Record<string, unknown>);
      const id = randomUUID();
      const now = new Date().toISOString();
      db.run(
        `INSERT INTO app_releases (id, app_id, version, build_number, channel, status, rollout_percent, build_location, store_url, notes, changelog_entry_id, released_at, source, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?)`,
        id, app.id, f.version, f.build_number, f.channel, f.status, f.rollout_percent, f.build_location, f.store_url, f.notes, f.changelog_entry_id, f.released_at, req.user!.id, now, now,
      );
      log(req, 'app.release.create', app.id, { release_id: id, version: f.version, status: f.status });
      res.status(201).json({ data: releaseDto(ctx, getRelease(ctx, app.id, id), req.project!.id) });
    }),
  );

  router.patch(
    `${base}/:appId/releases/:releaseId`,
    requireProjectRole(db, 'maintainer'),
    asyncHandler(async (req, res) => {
      const app = appOf(req);
      const cur = getRelease(ctx, app.id, param(req, 'releaseId')!);
      const f = releaseFields(req, req.body as Record<string, unknown>, cur);
      db.run(
        `UPDATE app_releases SET version = ?, build_number = ?, channel = ?, status = ?, rollout_percent = ?, build_location = ?, store_url = ?, notes = ?,
           changelog_entry_id = ?, released_at = ?, updated_at = ? WHERE id = ? AND app_id = ?`,
        f.version, f.build_number, f.channel, f.status, f.rollout_percent, f.build_location, f.store_url, f.notes, f.changelog_entry_id, f.released_at, new Date().toISOString(), cur.id, app.id,
      );
      log(req, 'app.release.update', app.id, { release_id: cur.id, version: f.version, status: f.status });
      res.json({ data: releaseDto(ctx, getRelease(ctx, app.id, cur.id), req.project!.id) });
    }),
  );

  router.delete(
    `${base}/:appId/releases/:releaseId`,
    requireProjectRole(db, 'maintainer'),
    asyncHandler(async (req, res) => {
      const app = appOf(req);
      const cur = getRelease(ctx, app.id, param(req, 'releaseId')!);
      db.run('DELETE FROM app_releases WHERE id = ? AND app_id = ?', cur.id, app.id);
      log(req, 'app.release.delete', app.id, { release_id: cur.id, version: cur.version });
      res.json({ data: { deleted: true } });
    }),
  );

  return router;
}
