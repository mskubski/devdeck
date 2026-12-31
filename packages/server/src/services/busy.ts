import type { AppContext } from '../context.js';

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Was gerade läuft und von einem Neustart des Servers gestört würde (für das automatische Update und die Warnung vor dem manuellen). */
export function runningWork(ctx: AppContext): string[] {
  const count = (sql: string): number => ctx.db.get<{ n: number }>(sql)?.n ?? 0;
  const out: string[] = [];
  const add = (n: number, one: string, many: string): void => void (n > 0 && out.push(plural(n, one, many)));
  add(count(`SELECT COUNT(*) AS n FROM project_backups WHERE status IN ('queued','running')`), 'Backup', 'Backups');
  add(count(`SELECT COUNT(*) AS n FROM backup_restores WHERE status = 'running'`), 'Restore', 'Restores');
  add(count(`SELECT COUNT(*) AS n FROM backup_replicas WHERE enabled = 1 AND state <> 'idle'`), 'Kopie auf eine zweite Maschine', 'Kopien auf zweite Maschinen');
  add(count(`SELECT COUNT(*) AS n FROM agent_commands WHERE status = 'running' AND action NOT LIKE 'backup.%'`), 'Auftrag an eine Maschine', 'Aufträge an Maschinen');
  return out;
}
