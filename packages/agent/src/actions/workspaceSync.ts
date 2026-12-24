import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '@devdeck/shared';
import { registerAction } from './index.js';
import { applyHooksFromPayload } from './claudeHooksStep.js';
import { resolveWorkspacePath } from './workspaceStatus.js';
import { loadManifest } from '../manifest.js';
import { dirtyPaths, gitStatus, incomingChangedFiles, isGitRepo, pullFFOnly } from '../git.js';
import { buildReadiness } from '../readiness.js';
import { installDependencies, lockfileHash } from '../dependencies.js';
import { writeContextFiles } from '../contextFiles.js';
import { collectFacts } from '../facts.js';
import { fileList } from '../deploy.js';

/**
 * workspace.sync – SICHERER Workspace-Sync (Spezifikation §10):
 * Git-Status → lokale Änderungen, die das Update berühren würde → STOP → fetch + pull --ff-only →
 * Dependency-Check → Secret-Checks → Context-Refresh → Readiness.
 * Nie reset/stash/clean – nicht committete Änderungen werden nie überschrieben.
 */
registerAction('workspace.sync', async (ctx) => {
  const workspacePath = resolveWorkspacePath(ctx, ctx.payload.local_path);
  const manifest = loadManifest(workspacePath);
  const workspaceId =
    typeof ctx.payload.workspace_id === 'string' ? ctx.payload.workspace_id : null;

  // 1) Git-Status prüfen
  const repo = await isGitRepo(workspacePath);
  if (!repo) {
    throw new AppError('GIT_UNREACHABLE', 'Workspace ist kein Git-Repository – Sync gestoppt');
  }
  const gitState = await gitStatus(workspacePath);
  const strategy = ctx.payload.strategy === 'merge' ? 'merge' : 'ff';
  let keptLocalChanges = 0;
  if (gitState.dirty) {
    // Laufende Arbeit blockiert den Sync nur, wenn das Update dieselben Dateien ändern würde.
    // Git selbst verweigert zusätzlich jedes Überschreiben (pull --ff-only bricht dann ohne Änderung ab).
    // Zusammenführen (Merge-Commit) verlangt weiterhin einen sauberen Stand.
    const local = dirtyPaths(gitState.files);
    const incoming = strategy === 'merge' ? new Set<string>() : await incomingChangedFiles(workspacePath);
    const overlap = strategy === 'merge' ? local : local.filter((f) => incoming.has(f));
    if (overlap.length > 0) {
      const which = strategy === 'merge' ? 'lokale, nicht committete Änderung(en)' : 'lokale Änderung(en) an Dateien, die das Update ebenfalls ändert';
      throw new AppError(
        'GIT_DIRTY',
        `STOP: ${overlap.length} ${which}: ${fileList(overlap)}. ` +
          'Es wurde nichts verändert – diese Dateien committen oder stashen und erneut syncen.',
        { files: overlap.slice(0, 50) },
      );
    }
    keptLocalChanges = local.length;
  }

  // 2) Sicheres Git-Update (nur Fast-Forward)
  await pullFFOnly(workspacePath, strategy);
  const afterSync = await gitStatus(workspacePath);

  // 3) Dependency-Check: Lockfile-Hash gegen letzten Installationsstand
  const statePath = path.join(workspacePath, '.devdeck', 'state.json');
  let previousHash: string | null = null;
  try {
    if (fs.existsSync(statePath)) {
      previousHash =
        (JSON.parse(fs.readFileSync(statePath, 'utf8')) as { lockfile_hash?: string })
          .lockfile_hash ?? null;
    }
  } catch {
    previousHash = null;
  }
  const currentHash = await lockfileHash(workspacePath);
  let dependencyAction: 'none' | 'install' | 'skipped' = 'none';
  let dependencySkipped: string | null = null;
  if (manifest?.package_manager && currentHash && currentHash !== previousHash) {
    const dep = await installDependencies(workspacePath, manifest);
    dependencyAction = dep.skipped ? 'skipped' : 'install';
    if (dep.skipped) dependencySkipped = dep.skipped;
  }

  // 4+5) Secret-/Context-Checks – Endpunkte werden in Phasen G/F genutzt;
  // solange sie fehlen, werden die Schritte übersprungen (degradiert kontrolliert).
  const secretsCheck = await ctx.client.request('POST', '/api/agent/secrets/check', {
    body: { workspace_id: workspaceId, local_path: workspacePath },
  });
  const secretState =
    secretsCheck.status === 200 ? (secretsCheck.data as Record<string, unknown>) : null;
  const contextRefresh = await ctx.client.request('POST', '/api/agent/context/write', {
    body: { workspace_id: workspaceId, local_path: workspacePath },
  });
  const contextState =
    contextRefresh.status === 200 && contextRefresh.data
      ? { files: writeContextFiles(workspacePath, contextRefresh.data as Record<string, string>) }
      : null;

  const claudeHooks = await applyHooksFromPayload(workspacePath, ctx.payload);

  // 6) Readiness bewerten und melden
  const readiness = await buildReadiness({
    workspacePath,
    manifest,
    gitState: afterSync,
    isRepo: true,
    gitAvailable: true,
  });
  if (workspaceId) {
    await ctx.client.request('POST', `/api/agent/workspaces/${workspaceId}/status`, {
      body: { git: afterSync, readiness, facts: collectFacts(workspacePath) },
    });
  }
  if (currentHash && !dependencySkipped) {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify({ lockfile_hash: currentHash }), 'utf8');
  }

  return {
    local_path: workspacePath,
    git: afterSync as unknown as Record<string, unknown>,
    dependency_action: dependencyAction,
    ...(keptLocalChanges ? { local_changes_kept: keptLocalChanges } : {}),
    ...(dependencySkipped ? { dependency_message: dependencySkipped } : {}),
    secrets: secretState,
    context: contextState,
    ...(claudeHooks ? { claude_hooks: claudeHooks } : {}),
    readiness: readiness as unknown as Record<string, unknown>,
  };
});
