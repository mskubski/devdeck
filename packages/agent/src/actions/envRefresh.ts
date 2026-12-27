import fs from 'node:fs';
import path from 'node:path';
import { AppError, type SecretsFetchResponse } from '@devdeck/shared';
import { registerAction, type ActionContext } from './index.js';
import { resolveWorkspacePath } from './workspaceStatus.js';
import { ensureGitAccess } from '../gitAccess.js';
import { isGitRepo } from '../git.js';
import { loadManifest } from '../manifest.js';
import { applySecretFiles, type AppliedSecrets } from '../secretFiles.js';

/** Secrets nach Einstellung holen, Dateien angleichen, Git-Zugang einrichten und das Ergebnis (nur Dateinamen) melden. */
export async function deliverSecrets(
  ctx: ActionContext,
  workspacePath: string,
  workspaceId: string | null,
  options: { overwrite?: boolean; needPush?: boolean } = {},
): Promise<AppliedSecrets & { git: string | null }> {
  const target = { ...(workspaceId ? { workspace_id: workspaceId } : {}), local_path: workspacePath };
  const res = await ctx.client.request<SecretsFetchResponse>('POST', '/api/agent/secrets/fetch', { body: { ...target, purpose: 'files' } });
  if (res.status !== 200 || !res.data) {
    throw new AppError('SECRET_UNAVAILABLE', res.error?.message ?? 'Secrets konnten nicht bezogen werden (Berechtigung/Vault)');
  }
  const applied = await applySecretFiles(workspacePath, res.data, { envTarget: loadManifest(workspacePath)?.environment?.target, overwrite: options.overwrite });
  const git = workspaceId && (await isGitRepo(workspacePath)) ? await ensureGitAccess(workspacePath, workspaceId, res.data.git?.repo_url ?? null, options.needPush) : null;
  const state = { ...applied, git };
  const report = await ctx.client.request('POST', '/api/agent/secrets/applied', { body: { ...target, revision: res.data.revision, state } });
  if (report.status !== 200) throw new AppError('INTERNAL', report.error?.message ?? 'Stand der Secrets konnte nicht gemeldet werden');
  return state;
}

/**
 * env.refresh – Secret-Dateien aus dem Vault erneuern. Mit `revoke` (Projekt entfernt oder kein Zugriff mehr) wird nichts abgerufen,
 * sondern nur entfernt, was DevDeck geschrieben hat.
 */
registerAction('env.refresh', async (ctx) => {
  if (ctx.payload.revoke === true) {
    // Der Ordner darf schon weg sein
    if (typeof ctx.payload.local_path === 'string' && !fs.existsSync(path.resolve(ctx.payload.local_path))) return { files: [], conflicts: [], removed: [], git: null };
    const dir = resolveWorkspacePath(ctx, ctx.payload.local_path);
    const applied = await applySecretFiles(dir, null);
    return { ...applied, git: (await isGitRepo(dir)) ? await ensureGitAccess(dir, '', null) : null };
  }
  const workspacePath = resolveWorkspacePath(ctx, ctx.payload.local_path);
  const workspaceId = typeof ctx.payload.workspace_id === 'string' ? ctx.payload.workspace_id : null;
  return { local_path: workspacePath, ...(await deliverSecrets(ctx, workspacePath, workspaceId, { overwrite: ctx.payload.overwrite === true })) };
});
