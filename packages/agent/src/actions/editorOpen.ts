import { spawn } from 'node:child_process';
import { AppError } from '@devdeck/shared';
import { registerAction } from './index.js';
import { resolveWorkspacePath } from './workspaceStatus.js';
import { prepareCommand, resolveExecutable, spawnEnv } from '../executables.js';

/** Feste Editor-Allowlist – keine freien Programme/Argumente (Spec §28). */
const EDITORS: Record<string, string[]> = {
  code: [],
  'code-insiders': [],
  cursor: [],
  subl: [],
  nano: [],
  vim: [],
  notepad: [],
};

/** editor.open – öffnet den allowlisteden Editor im Workspace. */
registerAction('editor.open', async (ctx) => {
  const workspacePath = resolveWorkspacePath(ctx, ctx.payload.local_path);
  const requested =
    typeof ctx.payload.editor === 'string' && ctx.payload.editor ? ctx.payload.editor : null;

  const candidates = requested ? [requested] : Object.keys(EDITORS);
  for (const name of candidates) {
    const extraArgs = EDITORS[name];
    if (!extraArgs) {
      throw new AppError('FORBIDDEN', `Editor nicht in der Allowlist: ${name}`);
    }
    if (!resolveExecutable(name)) continue;
    const prepared = prepareCommand(name);
    const child = spawn(prepared.file, [...extraArgs], {
      cwd: workspacePath,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: spawnEnv(),
      ...(prepared.shell ? { shell: true } : {}),
    });
    child.unref();
    return { editor: name, local_path: workspacePath };
  }
  throw new AppError('TOOL_MISSING', `Kein allowlistedes Editor verfügbar: ${candidates.join(', ')}`);
});
