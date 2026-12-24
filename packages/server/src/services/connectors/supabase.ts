import { formatBytes, regionLabel } from '../architecture/catalog.js';
import { callApi, isOk, list, obj, str } from './api.js';
import type { Connector, ConnectorLive } from './types.js';

const API = 'https://api.supabase.com';
const STATUS: Record<string, [string, ConnectorLive['state']]> = {
  ACTIVE_HEALTHY: ['aktiv', 'ok'],
  ACTIVE_UNHEALTHY: ['aktiv, aber gestört', 'bad'],
  INACTIVE: ['pausiert', 'bad'],
  PAUSING: ['wird pausiert', 'bad'],
  PAUSE_FAILED: ['Pausieren fehlgeschlagen', 'bad'],
  GOING_DOWN: ['wird heruntergefahren', 'bad'],
  REMOVED: ['gelöscht', 'bad'],
  INIT_FAILED: ['Einrichtung fehlgeschlagen', 'bad'],
  RESTORE_FAILED: ['Wiederherstellung fehlgeschlagen', 'bad'],
  COMING_UP: ['startet', 'warn'],
  RESTORING: ['wird wiederhergestellt', 'warn'],
  UPGRADING: ['wird aktualisiert', 'warn'],
  RESTARTING: ['startet neu', 'warn'],
  RESIZING: ['Größe wird geändert', 'warn'],
};

/** Zahl der Bytes aus der Antwort der Nur-Lese-Abfrage (Zeilen direkt oder unter `result`). */
function sizeOf(data: unknown): number | null {
  const row = (Array.isArray(data) ? list(data) : list(obj(data).result))[0];
  const n = Number(row?.bytes ?? NaN);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Supabase (nur lesend): Projektstatus, Region und Datenbankgröße über die Management-API. */
export const supabaseConnector: Connector = {
  type: 'supabase',
  label: 'Supabase',
  fields: [{ key: 'ref', label: 'Projekt-Referenz', placeholder: 'abcdefghijklmnopqrst (aus der Supabase-URL)' }],
  tokenHint: 'Persönliches Zugriffstoken (Supabase → Account → Access Tokens), nicht der Service-Key. Nötige Rechte: Projekt lesen, für die Größe zusätzlich Datenbank lesen.',
  arch: { key: 'db:supabase', kind: 'database' },

  validateConfig(config) {
    const raw = typeof config.ref === 'string' ? config.ref.trim().toLowerCase() : '';
    // Auch die ganze Projekt-URL annehmen
    const ref = /^(?:https:\/\/)?([a-z0-9]+)\.supabase\.co(?:\/.*)?$/.exec(raw)?.[1] ?? raw;
    if (!/^[a-z0-9]{15,40}$/.test(ref)) throw new Error('Projekt-Referenz: die Kennung aus der Supabase-URL (https://<kennung>.supabase.co) angeben');
    return { ref };
  },

  async check({ config, credential, fetch: doFetch }) {
    const base = `${API}/v1/projects/${config.ref}`;
    const res = await callApi(doFetch, base, credential);
    if (res.status === 0) return { ok: false, message: 'Supabase nicht erreichbar' };
    if (res.status === 401) return { ok: false, message: 'Token ungültig oder abgelaufen' };
    if (res.status === 403 || res.status === 404) return { ok: false, message: `Projekt ${config.ref} nicht gefunden oder kein Zugriff` };
    if (!isOk(res)) return { ok: false, message: `Supabase antwortete mit HTTP ${res.status}` };
    const project = obj(res.data);
    const status = str(project.status) ?? 'UNKNOWN';
    const [label, state] = STATUS[status] ?? [status.toLowerCase(), 'unknown' as const];

    const facts: ConnectorLive['facts'] = [{ label: 'Status', value: label }];
    if (status.startsWith('ACTIVE_')) {
      const size = await callApi(doFetch, `${base}/database/query/read-only`, credential, {
        query: 'select pg_catalog.pg_database_size(pg_catalog.current_database()) as bytes',
      });
      const bytes = isOk(size) ? sizeOf(size.data) : null;
      const reason = size.status === 401 || size.status === 403 ? 'unbekannt (dem Token fehlt „Datenbank lesen“)' : 'nicht abrufbar';
      facts.push({ label: 'Größe', value: bytes === null ? reason : formatBytes(bytes) });
    }
    const region = str(project.region);
    if (region) facts.push({ label: 'Region', value: regionLabel(region) });
    const version = str(obj(project.database).version);
    if (version) facts.push({ label: 'PostgreSQL', value: version });
    facts.push({ label: 'Projekt', value: config.ref! });

    return { ok: state !== 'bad', message: `${str(project.name) ?? config.ref}: ${label}`, live: { state, facts } };
  },
};
