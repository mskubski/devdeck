import type { LiveSessionState } from '@devdeck/shared';
import type { Database } from '../db/database.js';

const WORKING_MAX_MS = 30 * 60_000;
const IDLE_MAX_MS = 12 * 3_600_000;

export interface LiveRow {
  live_state: string | null;
  live_at: string | null;
  last_activity_at: string | null;
  machine_status?: string | null;
}

/**
 * Gemeldeter Zustand, solange er noch glaubhaft ist: Stürzt Claude ab oder geht die Maschine aus, kommt keine Ende-Meldung.
 * „Arbeitet“ gilt deshalb nur bei Aktivität in der letzten halben Stunde (der Agent meldet sie alle 5 Minuten), der Rest höchstens 12 Stunden.
 */
export function liveStateOf(row: LiveRow, now = Date.now()): LiveSessionState | null {
  const state = row.live_state;
  if (!row.live_at || (state !== 'working' && state !== 'waiting' && state !== 'ready')) return null;
  if (row.machine_status !== undefined && row.machine_status !== 'online') return null;
  const since = Math.max(Date.parse(row.live_at), state === 'working' ? Date.parse(row.last_activity_at ?? row.live_at) : 0);
  return now - since < (state === 'working' ? WORKING_MAX_MS : IDLE_MAX_MS) ? state : null;
}

export interface LiveSession {
  id: string;
  title: string | null;
  state: LiveSessionState;
  since: string;
  project: { id: string; name: string };
  machine: string | null;
  branch: string | null;
  href: string;
}

const ORDER: Record<LiveSessionState, number> = { waiting: 0, working: 1, ready: 2 };

/** Laufende Claude-Sessions der angegebenen Projekte: zuerst die, die auf eine Antwort warten. */
export function liveSessions(db: Database, projectIds: Set<string>, now = Date.now()): LiveSession[] {
  const rows = db.all<LiveRow & { id: string; goal: string | null; git_branch: string | null; project_id: string; project_name: string; machine_name: string | null }>(
    `SELECT cs.id, cs.goal, cs.git_branch, cs.live_state, cs.live_at, cs.last_activity_at, cs.project_id, p.name AS project_name, m.name AS machine_name, m.agent_status AS machine_status
     FROM coding_sessions cs JOIN projects p ON p.id = cs.project_id LEFT JOIN machines m ON m.id = cs.machine_id
     WHERE cs.live_state IN ('working', 'waiting', 'ready') AND cs.live_at > ? AND p.deleted_at IS NULL`,
    new Date(now - 24 * 3_600_000).toISOString(),
  );
  return rows
    .filter((r) => projectIds.has(r.project_id))
    .flatMap((r) => {
      const state = liveStateOf(r, now);
      return state
        ? [{ id: r.id, title: r.goal, state, since: r.live_at!, project: { id: r.project_id, name: r.project_name }, machine: r.machine_name, branch: r.git_branch, href: `#/projects/${r.project_id}?tab=sessions` }]
        : [];
    })
    .sort((a, b) => ORDER[a.state] - ORDER[b.state] || (a.since < b.since ? 1 : -1))
    .slice(0, 20);
}
