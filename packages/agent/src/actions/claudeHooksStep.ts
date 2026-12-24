import { applyClaudeHooks } from '../claudeHooks.js';
import { log } from '../logger.js';

/** Live-Status einrichten oder entfernen, wie im Projekt eingestellt. Ohne Angabe (z. B. Sync über die CLI) bleibt alles, wie es ist; ein Fehler stört den Sync nie. */
export async function applyHooksFromPayload(workspacePath: string, payload: Record<string, unknown>): Promise<string | null> {
  if (typeof payload.claude_hooks !== 'boolean') return null;
  try {
    return await applyClaudeHooks(workspacePath, typeof payload.workspace_id === 'string' ? payload.workspace_id : null, payload.claude_hooks);
  } catch (err) {
    log.warn(`Claude-Hooks nicht eingerichtet: ${err instanceof Error ? err.message : String(err)}`);
    return 'skipped';
  }
}
