/** Git-Anbieter, deren Token DevDeck den Maschinen auf Abruf geben kann (Konnektor-Typ → Host und Benutzername für HTTPS). */
export const GIT_PROVIDERS = {
  github: { label: 'GitHub', host: 'github.com', username: 'x-access-token' },
  gitlab: { label: 'GitLab', host: 'gitlab.com', username: 'oauth2' },
} as const;
export type GitProvider = keyof typeof GIT_PROVIDERS;

export interface GitRepoRef {
  provider: GitProvider;
  /** `owner/name`, bei GitLab auch mit Untergruppen */
  repo: string;
}

/** Repository aus einer https- oder ssh-Adresse; null = anderer Anbieter oder keine Repository-Adresse. */
export function parseGitRepo(url: string | null | undefined): GitRepoRef | null {
  const m = /^(?:https:\/\/(?:[^@/\s]+@)?|(?:ssh:\/\/)?git@)([\w.-]+)[:/]([\w.-]+(?:\/[\w.-]+)+)$/i.exec((url ?? '').trim().replace(/\/$/, '').replace(/\.git$/i, ''));
  if (!m) return null;
  const provider = (Object.keys(GIT_PROVIDERS) as GitProvider[]).find((p) => GIT_PROVIDERS[p].host === m[1]!.toLowerCase());
  return provider && (provider !== 'github' || m[2]!.split('/').length === 2) ? { provider, repo: m[2]! } : null;
}

export const gitRepoUrl = (ref: GitRepoRef): string => `https://${GIT_PROVIDERS[ref.provider].host}/${ref.repo}.git`;
