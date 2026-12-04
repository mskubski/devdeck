import { createPrivateKey, createSign } from 'node:crypto';

/**
 * Abruf des Release-Stands aus Google Play (Android Publisher API) und App Store Connect.
 * Zugangsdaten (Service-Account-JSON bzw. .p8-Schlüssel) kommen aus dem Vault und verlassen den Server nie;
 * es werden nur feste Store-Hosts angesprochen (kein Nutzer-gesteuertes Ziel). Reiner Lesezugriff.
 */

export interface StoreRelease {
  external_id: string;
  version: string;
  build_number: string | null;
  channel: string;
  status: string;
  rollout_percent: number | null;
  released_at: string | null;
  notes: string | null;
}

export interface StoreFetchResult {
  releases: StoreRelease[];
  store_url: string | null;
}

type FetchFn = typeof fetch;

const b64url = (input: Buffer | string): string => Buffer.from(input).toString('base64url');

async function readJson(res: Response, what: string): Promise<Record<string, unknown>> {
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    /* kein JSON */
  }
  if (!res.ok) {
    const err = body.error as { message?: string } | string | undefined;
    const msg = typeof err === 'string' ? err : err?.message ?? text.slice(0, 200);
    throw new Error(`${what}: HTTP ${res.status}${msg ? ` – ${String(msg).slice(0, 200)}` : ''}`);
  }
  return body;
}

// ---------- Google Play ----------

interface GoogleServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export function parseGoogleServiceAccount(raw: string): GoogleServiceAccount {
  let json: Partial<GoogleServiceAccount>;
  try {
    json = JSON.parse(raw) as Partial<GoogleServiceAccount>;
  } catch {
    throw new Error('Das Secret ist kein gültiges Service-Account-JSON (Google Play)');
  }
  if (!json.client_email || !json.private_key) throw new Error('Service-Account-JSON braucht client_email und private_key');
  return { client_email: json.client_email, private_key: json.private_key };
}

async function googleToken(sa: GoogleServiceAccount, fetchImpl: FetchFn, now: number): Promise<string> {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/androidpublisher',
      aud: 'https://oauth2.googleapis.com/token',
      iat: Math.floor(now / 1000),
      exp: Math.floor(now / 1000) + 3000,
    }),
  );
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${claims}`);
  const jwt = `${header}.${claims}.${signer.sign(sa.private_key).toString('base64url')}`;
  const res = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }).toString(),
  });
  const body = await readJson(res, 'Google-Anmeldung');
  if (typeof body.access_token !== 'string') throw new Error('Google-Anmeldung lieferte kein Token');
  return body.access_token;
}

const GOOGLE_STATUS: Record<string, string> = { completed: 'released', inProgress: 'rollout', halted: 'rollout', draft: 'review' };

export async function fetchGooglePlay(args: { packageName: string; credential: string; fetch: FetchFn; now?: number }): Promise<StoreFetchResult> {
  const sa = parseGoogleServiceAccount(args.credential);
  const token = await googleToken(sa, args.fetch, args.now ?? Date.now());
  const auth = { authorization: `Bearer ${token}` };
  const pkg = encodeURIComponent(args.packageName);
  const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${pkg}`;
  // Lesender Zugriff läuft über eine temporäre „Edit“-Sitzung, die danach verworfen wird.
  const edit = await readJson(await args.fetch(`${base}/edits`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}' }), 'Google Play (Edit anlegen)');
  const editId = String(edit.id ?? '');
  if (!editId) throw new Error('Google Play lieferte keine Edit-ID');
  try {
    const tracks = await readJson(await args.fetch(`${base}/edits/${encodeURIComponent(editId)}/tracks`, { headers: auth }), 'Google Play (Tracks)');
    const out: StoreRelease[] = [];
    for (const t of (tracks.tracks as Array<Record<string, unknown>> | undefined) ?? []) {
      const track = String(t.track ?? 'production');
      for (const r of (t.releases as Array<Record<string, unknown>> | undefined) ?? []) {
        const codes = (r.versionCodes as string[] | undefined) ?? [];
        if (!codes.length && !r.name) continue;
        const status = String(r.status ?? 'completed');
        const fraction = typeof r.userFraction === 'number' ? Math.round(r.userFraction * 1000) / 10 : null;
        const notes = (r.releaseNotes as Array<{ text?: string }> | undefined)?.[0]?.text ?? null;
        const version = String(r.name ?? codes[0] ?? '');
        out.push({
          external_id: `${track}:${codes.join(',') || version}`,
          version,
          build_number: codes.length ? codes.join(', ') : null,
          channel: track === 'production' || track === 'beta' || track === 'internal' || track === 'alpha' ? track : 'beta',
          status: track !== 'production' && status === 'completed' ? (track === 'internal' ? 'internal' : 'beta') : GOOGLE_STATUS[status] ?? 'review',
          rollout_percent: status === 'inProgress' || status === 'halted' ? fraction : null,
          released_at: null,
          notes: notes ? String(notes).slice(0, 2000) : null,
        });
      }
    }
    return { releases: out, store_url: `https://play.google.com/store/apps/details?id=${pkg}` };
  } finally {
    await args.fetch(`${base}/edits/${encodeURIComponent(editId)}`, { method: 'DELETE', headers: auth }).catch(() => undefined);
  }
}

// ---------- App Store Connect ----------

export function appleToken(args: { issuerId: string; keyId: string; privateKeyPem: string; now?: number }): string {
  const now = Math.floor((args.now ?? Date.now()) / 1000);
  const header = b64url(JSON.stringify({ alg: 'ES256', kid: args.keyId, typ: 'JWT' }));
  const claims = b64url(JSON.stringify({ iss: args.issuerId, iat: now, exp: now + 1100, aud: 'appstoreconnect-v1' }));
  let key;
  try {
    key = createPrivateKey(args.privateKeyPem);
  } catch {
    throw new Error('Das Secret ist kein gültiger App-Store-Connect-Schlüssel (.p8, PEM-Text)');
  }
  const signer = createSign('SHA256');
  signer.update(`${header}.${claims}`);
  const sig = signer.sign({ key, dsaEncoding: 'ieee-p1363' });
  return `${header}.${claims}.${sig.toString('base64url')}`;
}

const APPLE_VERSION_STATUS: Record<string, string> = {
  PREPARE_FOR_SUBMISSION: 'development',
  DEVELOPER_REJECTED: 'development',
  METADATA_REJECTED: 'rejected',
  REJECTED: 'rejected',
  INVALID_BINARY: 'rejected',
  WAITING_FOR_REVIEW: 'review',
  IN_REVIEW: 'review',
  PENDING_CONTRACT: 'review',
  WAITING_FOR_EXPORT_COMPLIANCE: 'review',
  PENDING_APPLE_RELEASE: 'review',
  PENDING_DEVELOPER_RELEASE: 'review',
  PROCESSING_FOR_APP_STORE: 'review',
  PROCESSING_FOR_DISTRIBUTION: 'review',
  READY_FOR_SALE: 'released',
  READY_FOR_DISTRIBUTION: 'released',
  REPLACED_WITH_NEW_VERSION: 'released',
  REMOVED_FROM_SALE: 'removed',
  DEVELOPER_REMOVED_FROM_SALE: 'removed',
};

export async function fetchAppStore(args: {
  bundleId: string;
  issuerId: string;
  keyId: string;
  credential: string;
  fetch: FetchFn;
  now?: number;
}): Promise<StoreFetchResult> {
  const jwt = appleToken({ issuerId: args.issuerId, keyId: args.keyId, privateKeyPem: args.credential, now: args.now });
  const auth = { authorization: `Bearer ${jwt}` };
  const api = 'https://api.appstoreconnect.apple.com/v1';
  const apps = await readJson(await args.fetch(`${api}/apps?filter[bundleId]=${encodeURIComponent(args.bundleId)}&limit=1`, { headers: auth }), 'App Store Connect (App)');
  const appRow = (apps.data as Array<{ id: string }> | undefined)?.[0];
  if (!appRow) throw new Error(`App Store Connect kennt keine App mit der Bundle-ID ${args.bundleId}`);
  const out: StoreRelease[] = [];

  const versions = await readJson(await args.fetch(`${api}/apps/${appRow.id}/appStoreVersions?limit=15`, { headers: auth }), 'App Store Connect (Versionen)');
  for (const v of (versions.data as Array<{ id: string; attributes: Record<string, unknown> }> | undefined) ?? []) {
    const a = v.attributes;
    const state = String(a.appStoreState ?? a.appVersionState ?? '');
    out.push({
      external_id: `version:${v.id}`,
      version: String(a.versionString ?? ''),
      build_number: null,
      channel: 'production',
      status: APPLE_VERSION_STATUS[state] ?? 'review',
      rollout_percent: null,
      released_at: typeof a.createdDate === 'string' ? a.createdDate : null,
      notes: state ? `App Store: ${state}` : null,
    });
  }

  const builds = await readJson(
    await args.fetch(`${api}/builds?filter[app]=${appRow.id}&sort=-uploadedDate&limit=15&include=preReleaseVersion`, { headers: auth }),
    'App Store Connect (Builds)',
  );
  const pre = new Map<string, string>();
  for (const inc of (builds.included as Array<{ id: string; type: string; attributes: { version?: string } }> | undefined) ?? []) {
    if (inc.type === 'preReleaseVersions' && inc.attributes.version) pre.set(inc.id, inc.attributes.version);
  }
  for (const b of (builds.data as Array<{ id: string; attributes: Record<string, unknown>; relationships?: Record<string, { data?: { id: string } | null }> }> | undefined) ?? []) {
    const a = b.attributes;
    const processing = String(a.processingState ?? '');
    const preId = b.relationships?.preReleaseVersion?.data?.id;
    out.push({
      external_id: `build:${b.id}`,
      version: (preId ? pre.get(preId) : undefined) ?? String(a.version ?? ''),
      build_number: a.version ? String(a.version) : null,
      channel: 'testflight',
      status: a.expired === true ? 'removed' : processing === 'VALID' ? 'beta' : processing === 'FAILED' || processing === 'INVALID' ? 'rejected' : 'development',
      rollout_percent: null,
      released_at: typeof a.uploadedDate === 'string' ? a.uploadedDate : null,
      notes: processing ? `TestFlight: ${processing}` : null,
    });
  }
  return { releases: out, store_url: `https://appstoreconnect.apple.com/apps/${appRow.id}` };
}
