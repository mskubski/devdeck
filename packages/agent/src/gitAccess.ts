import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError, GIT_PROVIDERS, parseGitRepo } from '@devdeck/shared';
import type { ServerClient } from './client.js';
import { activeConfigFile } from './config.js';
import { git } from './git.js';

const SECTIONS = Object.values(GIT_PROVIDERS).map((p) => `credential.https://${p.host}`);
const sectionFor = (repoUrl: string): string => `credential.${new URL(repoUrl).origin}`;
const MARKER = 'git-credential --workspace';
/** Ohne Rückfragen: ein unbekannter Host oder ein Schlüssel mit Passphrase soll scheitern, nicht warten. */
const QUIET_SSH = (): Record<string, string> => ({ GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes -o ConnectTimeout=15' });

const shell = (s: string): string => `'${s.replace(/\\/g, '/').replace(/'/g, `'\\''`)}'`;

/** Befehl, den Git zum Abholen des Tokens startet. Er enthält nur die Workspace-ID, nie das Token. */
export function credentialHelper(workspaceId: string, entry = fileURLToPath(new URL('./index.js', import.meta.url))): string {
  return `!${shell(process.execPath)} ${shell(entry)} ${MARKER} ${shell(workspaceId)} --config ${shell(path.resolve(activeConfigFile()))}`;
}

/** Git-Einstellungen für einen Workspace: andere Helfer für den Host des Repositorys abschalten, den von DevDeck eintragen. */
export function credentialConfig(workspaceId: string, repoUrl: string): Array<[string, string]> {
  const section = sectionFor(repoUrl);
  return [
    [`${section}.helper`, ''],
    [`${section}.helper`, credentialHelper(workspaceId)],
    [`${section}.useHttpPath`, 'true'],
  ];
}

/** Abschnitte der Git-Konfiguration, in denen der Helfer von DevDeck steht. */
async function devdeckSections(cwd: string): Promise<string[]> {
  const found: string[] = [];
  for (const section of SECTIONS) {
    if ((await git(cwd, ['config', '--local', '--get-all', `${section}.helper`])).stdout.includes(MARKER)) found.push(section);
  }
  return found;
}

/** Kommt die Maschine mit ihren eigenen Zugangsdaten an das Repository? */
export async function canRead(remote: string, cwd = process.cwd()): Promise<boolean> {
  return (await readProblem(remote, cwd)) === null;
}

/** null = lesbar, sonst die Begründung von Git (ohne Zugangsdaten aus der Adresse). */
export async function readProblem(remote: string, cwd = process.cwd()): Promise<string | null> {
  const res = await git(cwd, ['ls-remote', '--', remote, 'HEAD'], 60_000, QUIET_SSH());
  if (res.code === 0) return null;
  const lines = res.stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return (lines.findLast((l) => l.startsWith('fatal:')) ?? lines.at(-1) ?? 'unbekannter Fehler').replace(/\/\/[^@/\s]*@/g, '//').slice(0, 200);
}

async function canPush(cwd: string): Promise<boolean> {
  return (await git(cwd, ['push', '--dry-run', '--no-verify', 'origin', 'HEAD:refs/heads/devdeck-access-check'], 60_000, QUIET_SSH())).code === 0;
}

async function useDevdeckToken(cwd: string, workspaceId: string, repoUrl: string): Promise<void> {
  await removeDevdeckToken(cwd);
  for (const [key, value] of credentialConfig(workspaceId, repoUrl)) {
    const res = await git(cwd, ['config', '--local', '--add', key, value]);
    if (res.code !== 0) throw new AppError('INTERNAL', `Git-Zugang ließ sich nicht einrichten: ${res.stderr.trim().slice(0, 200)}`);
  }
  await git(cwd, ['remote', 'set-url', 'origin', repoUrl]);
}

async function removeDevdeckToken(cwd: string): Promise<void> {
  for (const section of await devdeckSections(cwd)) await git(cwd, ['config', '--local', '--remove-section', section]);
}

/**
 * Git-Zugang eines Workspaces einrichten: Eigene Zugangsdaten der Maschine haben Vorrang; reichen sie nicht, holt Git das Token
 * bei jedem Zugriff aus DevDeck. `repoUrl` null = Token nicht (mehr) freigegeben.
 */
export async function ensureGitAccess(cwd: string, workspaceId: string, repoUrl: string | null, needPush = false): Promise<'own' | 'devdeck' | 'none' | null> {
  const origin = await git(cwd, ['remote', 'get-url', 'origin']);
  if (origin.code !== 0) return null;
  const configured = (await devdeckSections(cwd)).length > 0;
  if (repoUrl && configured) {
    // Helfer erneuern, falls sich Agent-Ordner, Workspace oder Anbieter geändert haben
    if (!(await git(cwd, ['config', '--local', '--get-all', `${sectionFor(repoUrl)}.helper`])).stdout.includes(credentialHelper(workspaceId))) await useDevdeckToken(cwd, workspaceId, repoUrl);
    return 'devdeck';
  }
  if (configured) await removeDevdeckToken(cwd);
  if (!repoUrl && !configured) return null;
  const own = (await canRead(origin.stdout.trim(), cwd)) && (!needPush || (await canPush(cwd)));
  if (own) return 'own';
  if (!repoUrl) return 'none';
  await useDevdeckToken(cwd, workspaceId, repoUrl);
  return 'devdeck';
}

/** Zeigen zwei Adressen auf dasselbe Repository (https/ssh egal)? */
export function sameRepo(a: string, b: string): boolean {
  const norm = (u: string): string => {
    const ref = parseGitRepo(u);
    return (ref ? `${ref.provider}:${ref.repo}` : u.trim().replace(/\\/g, '/').replace(/\/+$/, '').replace(/\.git$/, '')).toLowerCase();
  };
  return norm(a) === norm(b);
}

/** Helfer für Git: `get` liefert das Token aus DevDeck auf die Standardausgabe, `store`/`erase` tun nichts. */
export async function runGitCredential(client: ServerClient, workspaceId: string, operation: string, input: string): Promise<{ out: string; error?: string }> {
  if (operation !== 'get') return { out: '' };
  const fields = Object.fromEntries(input.split(/\r?\n/).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  const refused = (error: string): { out: string; error: string } => ({ out: 'quit=1\n', error });
  try {
    const res = await client.request<{ username: string; password: string }>('POST', '/api/agent/git/credential', {
      body: { workspace_id: workspaceId, protocol: fields.protocol, host: fields.host, path: fields.path }, timeoutMs: 15_000,
    });
    if (res.status !== 200 || !res.data) return refused(res.error?.message ?? `HTTP ${res.status}`);
    return { out: `username=${res.data.username}\npassword=${res.data.password}\n` };
  } catch (err) {
    return refused(err instanceof Error ? err.message : String(err));
  }
}
