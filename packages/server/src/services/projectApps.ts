import { randomUUID } from 'node:crypto';
import { AppError } from '@devdeck/shared';
import type { AppContext } from '../context.js';
import { fetchAppStore, fetchGooglePlay, type StoreFetchResult } from './appStores.js';

/** Apps eines Projekts (Android/iOS) mit Versionen/Builds – manuell gepflegt oder aus den Stores abgerufen. */

export const PLATFORMS = ['android', 'ios'] as const;
export const CHANNELS = ['production', 'beta', 'internal', 'alpha', 'testflight', 'dev'] as const;
export const RELEASE_STATUSES = ['development', 'internal', 'beta', 'review', 'rollout', 'released', 'rejected', 'removed'] as const;

export interface AppRow {
  id: string;
  project_id: string;
  platform: string;
  name: string;
  bundle_id: string;
  store_url: string | null;
  store_config_json: string;
  store_secret_id: string | null;
  store_last_sync_at: string | null;
  store_last_ok: number | null;
  store_last_message: string | null;
  store_auto_sync: number;
  created_by: string | null;
  created_at: string;
}

export interface ReleaseRow {
  id: string;
  app_id: string;
  version: string;
  build_number: string | null;
  channel: string;
  status: string;
  rollout_percent: number | null;
  build_location: string | null;
  store_url: string | null;
  notes: string | null;
  changelog_entry_id: string | null;
  released_at: string | null;
  source: string;
  external_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReleaseDto {
  id: string;
  version: string;
  build_number: string | null;
  channel: string;
  status: string;
  rollout_percent: number | null;
  build_location: string | null;
  store_url: string | null;
  notes: string | null;
  changelog: { id: string; version: string | null; summary: string } | null;
  released_at: string | null;
  source: string;
  created_at: string;
}

export interface AppVersionRef {
  version: string;
  build_number: string | null;
  status: string;
  channel: string;
  rollout_percent: number | null;
}

export interface AppSummary {
  id: string;
  platform: string;
  name: string;
  /** Aktuell ausgelieferte Version (Status „veröffentlicht“, sonst Rollout). */
  current: AppVersionRef | null;
  /** Neuere Version in Arbeit/Test/Prüfung (z. B. Beta oder In Prüfung). */
  latest: AppVersionRef | null;
  /** Fehlermeldung des letzten (automatischen) Store-Abgleichs, sonst null. */
  store_failed: string | null;
}

export interface AppDto extends AppSummary {
  bundle_id: string;
  store_url: string | null;
  store: { configured: boolean; auto_sync: boolean; issuer_id: string | null; key_id: string | null; secret_id: string | null; last_sync_at: string | null; last_ok: boolean | null; last_message: string | null };
  releases: ReleaseDto[];
}

const toRef = (r: ReleaseRow): AppVersionRef => ({
  version: r.version,
  build_number: r.build_number,
  status: r.status,
  channel: r.channel,
  rollout_percent: r.rollout_percent,
});

/** Versionsnummern segmentweise vergleichen (1.10.0 > 1.9.2); Nicht-Zahlen gelten als 0. */
export function compareVersions(a: string, b: string): number {
  const seg = (v: string): number[] => v.split(/[.\-+_ ]/).map((x) => (/^\d+$/.test(x) ? Number(x) : 0));
  const sa = seg(a);
  const sb = seg(b);
  for (let i = 0; i < Math.max(sa.length, sb.length); i += 1) {
    const d = (sa[i] ?? 0) - (sb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function newer(a: ReleaseRow, b: ReleaseRow): number {
  const v = compareVersions(b.version, a.version);
  if (v !== 0) return v;
  const bn = Number(b.build_number ?? 0) - Number(a.build_number ?? 0);
  if (Number.isFinite(bn) && bn !== 0) return bn;
  return (b.released_at ?? b.created_at).localeCompare(a.released_at ?? a.created_at);
}

/** Aktuelle und neueste Version aus den Releases einer App bestimmen. */
export function pickVersions(releases: ReleaseRow[]): { current: AppVersionRef | null; latest: AppVersionRef | null } {
  const sorted = [...releases].sort(newer);
  const live = sorted.find((r) => r.status === 'released') ?? sorted.find((r) => r.status === 'rollout');
  const inProgress = sorted.find((r) => ['development', 'internal', 'beta', 'review', 'rollout', 'rejected'].includes(r.status) && (!live || r.id !== live.id) && (!live || compareVersions(r.version, live.version) >= 0));
  return { current: live ? toRef(live) : null, latest: inProgress ? toRef(inProgress) : null };
}

function releasesOf(ctx: AppContext, appId: string): ReleaseRow[] {
  return ctx.db.all<ReleaseRow>('SELECT * FROM app_releases WHERE app_id = ?', appId);
}

export function releaseDto(ctx: AppContext, r: ReleaseRow, projectId: string): ReleaseDto {
  const entry = r.changelog_entry_id
    ? ctx.db.get<{ id: string; version: string | null; summary: string }>(
        'SELECT id, version, summary FROM changelog_entries WHERE id = ? AND project_id = ?',
        r.changelog_entry_id,
        projectId,
      )
    : undefined;
  return {
    id: r.id,
    version: r.version,
    build_number: r.build_number,
    channel: r.channel,
    status: r.status,
    rollout_percent: r.rollout_percent,
    build_location: r.build_location,
    store_url: r.store_url,
    notes: r.notes,
    changelog: entry ?? null,
    released_at: r.released_at,
    source: r.source,
    created_at: r.created_at,
  };
}

function storeConfig(row: AppRow): { issuer_id?: string; key_id?: string } {
  try {
    return JSON.parse(row.store_config_json) as { issuer_id?: string; key_id?: string };
  } catch {
    return {};
  }
}

export function appDto(ctx: AppContext, row: AppRow): AppDto {
  const rels = releasesOf(ctx, row.id).sort(newer);
  const cfg = storeConfig(row);
  return {
    id: row.id,
    platform: row.platform,
    name: row.name,
    bundle_id: row.bundle_id,
    store_url: row.store_url,
    ...pickVersions(rels),
    store_failed: row.store_secret_id && row.store_last_ok === 0 ? row.store_last_message ?? 'Fehler' : null,
    store: {
      configured: !!row.store_secret_id,
      auto_sync: row.store_auto_sync === 1,
      issuer_id: cfg.issuer_id ?? null,
      key_id: cfg.key_id ?? null,
      secret_id: row.store_secret_id,
      last_sync_at: row.store_last_sync_at,
      last_ok: row.store_last_ok === null ? null : row.store_last_ok === 1,
      last_message: row.store_last_message,
    },
    releases: rels.map((r) => releaseDto(ctx, r, row.project_id)),
  };
}

/** Kurzfassung (aktuelle/neueste Version je App) für Projektliste und Dashboard. */
export function appSummaries(ctx: AppContext, projectIds: string[]): Map<string, AppSummary[]> {
  const out = new Map<string, AppSummary[]>();
  if (!projectIds.length) return out;
  const marks = projectIds.map(() => '?').join(',');
  const apps = ctx.db.all<AppRow>(`SELECT * FROM project_apps WHERE project_id IN (${marks}) ORDER BY platform, name`, ...projectIds);
  if (!apps.length) return out;
  const appMarks = apps.map(() => '?').join(',');
  const rels = ctx.db.all<ReleaseRow>(`SELECT * FROM app_releases WHERE app_id IN (${appMarks})`, ...apps.map((a) => a.id));
  const byApp = new Map<string, ReleaseRow[]>();
  for (const r of rels) byApp.set(r.app_id, [...(byApp.get(r.app_id) ?? []), r]);
  for (const a of apps) {
    const list = out.get(a.project_id) ?? [];
    list.push({ id: a.id, platform: a.platform, name: a.name, ...pickVersions(byApp.get(a.id) ?? []), store_failed: a.store_secret_id && a.store_last_ok === 0 ? a.store_last_message ?? 'Fehler' : null });
    out.set(a.project_id, list);
  }
  return out;
}

export function getApp(ctx: AppContext, projectId: string, appId: string): AppRow {
  const row = ctx.db.get<AppRow>('SELECT * FROM project_apps WHERE id = ? AND project_id = ?', appId, projectId);
  if (!row) throw new AppError('NOT_FOUND', 'App nicht gefunden');
  return row;
}

export function getRelease(ctx: AppContext, appId: string, releaseId: string): ReleaseRow {
  const row = ctx.db.get<ReleaseRow>('SELECT * FROM app_releases WHERE id = ? AND app_id = ?', releaseId, appId);
  if (!row) throw new AppError('NOT_FOUND', 'Release nicht gefunden');
  return row;
}

export interface StoreSyncResult {
  ok: boolean;
  message: string;
  added: number;
  updated: number;
}

function saveSyncState(ctx: AppContext, appId: string, ok: boolean, message: string): void {
  ctx.db.run('UPDATE project_apps SET store_last_sync_at = ?, store_last_ok = ?, store_last_message = ? WHERE id = ?', new Date().toISOString(), ok ? 1 : 0, message.slice(0, 500), appId);
}

/** Release-Stand aus dem Store holen und in app_releases einarbeiten (manuell gepflegte Felder bleiben erhalten). */
export async function syncAppFromStore(ctx: AppContext, row: AppRow): Promise<StoreSyncResult> {
  if (!row.store_secret_id) throw new AppError('VALIDATION', 'Für diese App ist kein Store-Zugang (Secret) hinterlegt');
  if (!ctx.vault) throw new AppError('VAULT_ERROR', 'Vault ist nicht initialisiert');
  const secret = ctx.db.get<{ vault_reference: string }>('SELECT vault_reference FROM secrets WHERE id = ? AND project_id = ?', row.store_secret_id, row.project_id);
  if (!secret || !ctx.vault.has(secret.vault_reference)) throw new AppError('SECRET_UNAVAILABLE', 'Im Vault ist für den Store-Zugang kein Wert hinterlegt');
  const credential = ctx.vault.getString(secret.vault_reference);
  const fetchImpl = ctx.fetch ?? fetch;
  let result: StoreFetchResult;
  try {
    if (row.platform === 'android') {
      result = await fetchGooglePlay({ packageName: row.bundle_id, credential, fetch: fetchImpl });
    } else {
      const cfg = storeConfig(row);
      if (!cfg.issuer_id || !cfg.key_id) throw new Error('Issuer-ID und Key-ID für App Store Connect fehlen');
      result = await fetchAppStore({ bundleId: row.bundle_id, issuerId: cfg.issuer_id, keyId: cfg.key_id, credential, fetch: fetchImpl });
    }
  } catch (err) {
    const message = (err as Error).message.replace(/-----BEGIN[\s\S]*?-----END[^-]*-----/g, '[Schlüssel entfernt]');
    saveSyncState(ctx, row.id, false, message);
    return { ok: false, message, added: 0, updated: 0 };
  }
  const now = new Date().toISOString();
  let added = 0;
  let updated = 0;
  for (const r of result.releases) {
    if (!r.version) continue;
    const existing = ctx.db.get<ReleaseRow>('SELECT * FROM app_releases WHERE app_id = ? AND source = ? AND external_id = ?', row.id, 'store', r.external_id);
    if (existing) {
      ctx.db.run(
        'UPDATE app_releases SET version = ?, build_number = ?, channel = ?, status = ?, rollout_percent = ?, released_at = COALESCE(?, released_at), notes = COALESCE(?, notes), updated_at = ? WHERE id = ?',
        r.version, r.build_number, r.channel, r.status, r.rollout_percent, r.released_at, r.notes, now, existing.id,
      );
      updated += 1;
    } else {
      ctx.db.run(
        `INSERT INTO app_releases (id, app_id, version, build_number, channel, status, rollout_percent, released_at, notes, source, external_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'store', ?, ?, ?)`,
        randomUUID(), row.id, r.version, r.build_number, r.channel, r.status, r.rollout_percent, r.released_at, r.notes, r.external_id, now, now,
      );
      added += 1;
    }
  }
  if (result.store_url && !row.store_url) ctx.db.run('UPDATE project_apps SET store_url = ? WHERE id = ?', result.store_url, row.id);
  const message = `${result.releases.length} Einträge abgerufen (${added} neu, ${updated} aktualisiert)`;
  saveSyncState(ctx, row.id, true, message);
  return { ok: true, message, added, updated };
}

/** Wie oft der automatische Store-Abgleich je App läuft. */
export const APP_SYNC_INTERVAL_MS = 6 * 3_600_000;

/**
 * Automatischer Store-Abgleich: ruft alle Apps mit Store-Zugang und eingeschaltetem Abgleich ab, deren letzter Abruf
 * länger als das Intervall zurückliegt (auch nach Fehlern – kein Dauerfeuer gegen die Store-APIs). Läuft nacheinander.
 * Gibt die Zahl der abgerufenen Apps zurück.
 */
export async function runAppAutoSync(ctx: AppContext, now = Date.now()): Promise<number> {
  const due = ctx.db
    .all<AppRow>(
      `SELECT a.* FROM project_apps a JOIN projects p ON p.id = a.project_id
       WHERE a.store_secret_id IS NOT NULL AND a.store_auto_sync = 1 AND p.deleted_at IS NULL`,
    )
    .filter((a) => !a.store_last_sync_at || now - new Date(a.store_last_sync_at).getTime() >= APP_SYNC_INTERVAL_MS);
  let done = 0;
  for (const app of due) {
    try {
      await syncAppFromStore(ctx, app);
    } catch (err) {
      // z. B. Secret ohne Wert: als Fehlschlag vermerken, damit es sichtbar wird und nicht bei jedem Takt neu versucht wird
      saveSyncState(ctx, app.id, false, (err as Error).message);
    }
    done += 1;
  }
  return done;
}
