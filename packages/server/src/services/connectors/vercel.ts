import { callApi, isOk, list, obj, str, when } from './api.js';
import type { Connector, ConnectorLive } from './types.js';

const API = 'https://api.vercel.com';
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const STATE: Record<string, string> = {
  READY: 'bereit', ERROR: 'fehlgeschlagen', BUILDING: 'wird gebaut', INITIALIZING: 'startet', QUEUED: 'in der Warteschlange', CANCELED: 'abgebrochen', BLOCKED: 'blockiert', DELETED: 'gelöscht',
};

/** Vercel (nur lesend): letztes Deployment je Umgebung und Domains. */
export const vercelConnector: Connector = {
  type: 'vercel',
  label: 'Vercel',
  fields: [
    { key: 'project', label: 'Projekt (Name oder ID)', placeholder: 'mein-projekt' },
    { key: 'team', label: 'Team (Slug oder ID, bei Team-Projekten)', placeholder: 'mein-team', optional: true },
  ],
  tokenHint: 'Vercel-Token (Account Settings → Tokens), möglichst auf das Team begrenzt. DevDeck liest nur.',
  arch: { key: 'hosting:vercel', kind: 'hosting' },

  validateConfig(config) {
    const project = typeof config.project === 'string' ? config.project.trim() : '';
    const team = typeof config.team === 'string' ? config.team.trim() : '';
    if (!NAME_RE.test(project)) throw new Error('Projekt: Name oder ID des Vercel-Projekts angeben');
    if (team && !NAME_RE.test(team)) throw new Error('Team: Slug oder ID des Vercel-Teams angeben');
    return { project, ...(team ? { team } : {}) };
  },

  async check({ config, credential, fetch: doFetch }) {
    const call = (path: string, params: Record<string, string> = {}) => {
      const q = new URLSearchParams(params);
      if (config.team) q.set(config.team.startsWith('team_') ? 'teamId' : 'slug', config.team);
      return callApi(doFetch, `${API}${path}${q.size ? `?${q}` : ''}`, credential);
    };
    const base = `/v9/projects/${encodeURIComponent(config.project!)}`;
    const res = await call(base);
    if (res.status === 0) return { ok: false, message: 'Vercel nicht erreichbar' };
    if (res.status === 401) return { ok: false, message: 'Token ungültig oder abgelaufen' };
    if (res.status === 403 || res.status === 404) return { ok: false, message: `Projekt ${config.project} nicht gefunden oder kein Zugriff${config.team ? '' : ' (gehört es einem Team? Dann das Team eintragen)'}` };
    if (!isOk(res)) return { ok: false, message: `Vercel antwortete mit HTTP ${res.status}` };
    const project = obj(res.data);
    const projectId = str(project.id) ?? config.project!;

    const [prodRes, lastRes, domainRes] = await Promise.all([
      call('/v7/deployments', { projectId, target: 'production', limit: '1' }),
      call('/v7/deployments', { projectId, limit: '1' }),
      call(`${base}/domains`, { limit: '20' }),
    ]);
    const facts: ConnectorLive['facts'] = [];
    let state: ConnectorLive['state'] = 'ok';
    const describe = (d: Record<string, unknown>) => {
      const s = str(d.readyState) ?? str(d.state) ?? '';
      return [STATE[s] ?? (s || 'unbekannt'), when(d.createdAt ?? d.created), str(obj(d.meta).githubCommitRef)].filter(Boolean).join(' · ');
    };

    const prod = list(obj(prodRes.data).deployments)[0];
    const last = list(obj(lastRes.data).deployments)[0];
    if (!isOk(prodRes)) {
      state = 'unknown';
      facts.push({ label: 'Produktion', value: 'nicht abrufbar' });
    } else if (prod) {
      const s = str(prod.readyState) ?? str(prod.state);
      if (s === 'ERROR' || s === 'BLOCKED') state = 'warn';
      facts.push({ label: 'Produktion', value: describe(prod) });
    } else {
      facts.push({ label: 'Produktion', value: 'noch kein Deployment' });
    }
    if (isOk(domainRes)) {
      const domains = list(obj(domainRes.data).domains).filter((d) => str(d.name));
      const open = domains.filter((d) => d.verified === false);
      if (open.length && state === 'ok') state = 'warn';
      const names = domains.filter((d) => !d.redirect).map((d) => `${str(d.name)}${d.verified === false ? ' (nicht bestätigt)' : ''}`);
      if (names.length) facts.push({ label: 'Domains', value: `${names.slice(0, 5).join(', ')}${names.length > 5 ? ` und ${names.length - 5} weitere` : ''}` });
    }
    // Vorschau nur zeigen, wenn sie neuer ist als die Produktion
    if (last && str(last.uid) !== str(prod?.uid)) facts.push({ label: 'Letzte Vorschau', value: describe(last) });
    const framework = str(project.framework);
    if (framework) facts.push({ label: 'Framework', value: framework });

    return { ok: true, message: `${str(project.name) ?? config.project}: ${facts[0]!.label} ${facts[0]!.value}`, live: { state, facts } };
  },
};
