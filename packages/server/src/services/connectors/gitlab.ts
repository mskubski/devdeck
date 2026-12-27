import type { Connector } from './types.js';

const REPO_RE = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/;

/**
 * GitLab (gitlab.com): prüft genau das, wofür DevDeck das Token nutzt, nämlich Lesen und Pushen per Git.
 * So genügen die Rechte read_repository/write_repository. Feste Domain (kein SSRF-Vektor).
 */
export const gitlabConnector: Connector = {
  type: 'gitlab',
  label: 'GitLab',
  fields: [{ key: 'repo', label: 'Repository', placeholder: 'gruppe/projekt' }],
  tokenHint:
    'In GitLab im Projekt unter „Settings → Access tokens“ oder in deinem Profil ein Token mit write_repository (Rolle mindestens Developer) anlegen. ' +
    'Das Secret am besten in der Umgebung „production“ ablegen, dann landet das Token nicht in der .env der Maschinen.',

  validateConfig(config) {
    const repo = (typeof config.repo === 'string' ? config.repo.trim() : '').replace(/^https:\/\/gitlab\.com\//i, '').replace(/\.git$/i, '');
    if (!REPO_RE.test(repo) || repo.split('/').some((part) => part === '.' || part === '..')) throw new Error('repo muss die Form "gruppe/projekt" haben');
    return { repo };
  },

  async check({ config, credential, fetch: doFetch }) {
    const call = async (service: string) => {
      try {
        const res = await doFetch(`https://gitlab.com/${config.repo}.git/info/refs?service=${service}`, {
          headers: { Authorization: `Basic ${Buffer.from(`oauth2:${credential}`).toString('base64')}`, 'User-Agent': 'devdeck' },
          redirect: 'manual',
          signal: AbortSignal.timeout(10_000),
        });
        await res.body?.cancel();
        return res.status;
      } catch {
        return null;
      }
    };
    const read = await call('git-upload-pack');
    if (read === null) return { ok: false, message: 'GitLab nicht erreichbar' };
    if (read === 401 || read === 403) return { ok: false, message: `Kein Zugriff auf ${config.repo}: Token ungültig, abgelaufen, ohne das Recht write_repository/read_repository oder für ein anderes Repository` };
    if (read === 404 || (read >= 300 && read < 400)) return { ok: false, message: `Repository ${config.repo} nicht gefunden, umbenannt oder kein Zugriff` };
    if (read !== 200) return { ok: false, message: `GitLab antwortete mit HTTP ${read}` };
    const push = (await call('git-receive-pack')) === 200;
    return { ok: true, message: `Verbunden: ${config.repo} (${push ? 'lesen und pushen' : 'nur lesen – zum Pushen fehlt write_repository'})`, details: { push } };
  },
};
