import { Router, type Request } from 'express';
import {
  AppError, MAX_COMMAND_LENGTH, MAX_COMMAND_TIMEOUT_SECONDS, agentSupportsAction, type RemoteCommandDto, type RemoteCommandResult,
} from '@devdeck/shared';
import type { AppContext } from '../context.js';
import { requireSystemRole, requireUser, type MachineRecord } from '../auth/middleware.js';
import { verifyPassword } from '../auth/passwords.js';
import { asyncHandler, clientIp, param, requireString } from '../http.js';
import { audit } from '../services/audit.js';
import { enqueueCommand } from '../services/provisioning.js';
import { Backoff, sendRateLimited } from '../services/rateLimit.js';

const DEFAULT_TIMEOUT_SECONDS = 5 * 60;
/** Nicht abgeholte Befehle verfallen schnell: sie sollen nie überraschend später laufen. */
const QUEUE_TTL_SECONDS = 60;

interface Row {
  id: string;
  payload_json: string;
  status: RemoteCommandDto['status'];
  error: string | null;
  result_json: string | null;
  created_at: string;
  finished_at: string | null;
  requested_by_label: string | null;
}

const SELECT = `SELECT c.id, c.payload_json, c.status, c.error, c.result_json, c.created_at, c.finished_at, u.email AS requested_by_label
                FROM agent_commands c LEFT JOIN users u ON u.id = c.requested_by
                WHERE c.machine_id = ? AND c.action = 'command.run'`;

function parse<T>(json: string | null): T | null {
  try {
    return json ? (JSON.parse(json) as T) : null;
  } catch {
    return null;
  }
}

function toDto(row: Row, withOutput: boolean): RemoteCommandDto {
  const payload = parse<{ command?: string; timeout_seconds?: number }>(row.payload_json);
  const result = parse<RemoteCommandResult>(row.result_json);
  return {
    id: row.id,
    command: payload?.command ?? '',
    timeout_seconds: payload?.timeout_seconds ?? 0,
    status: row.status,
    error: row.error,
    requested_by: row.requested_by_label,
    created_at: row.created_at,
    finished_at: row.finished_at,
    result: result ? { ...result, output: withOutput ? String(result.output ?? '') : '' } : null,
  };
}

/**
 * Freie Befehle auf einer Maschine (`command.run`): nur Admins, jedes Mal mit dem eigenen Passwort, nur auf Maschinen, die lokal
 * freigeschaltet sind (das prüft der Agent selbst noch einmal). Befehl und Ergebnis stehen im Audit-Log, die Ausgabe nur im Befehlsverlauf.
 */
export function machineCommandRoutes(ctx: AppContext): Router {
  const { db } = ctx;
  const router = Router();
  const admin = [requireUser(db), requireSystemRole('admin')];
  const backoff = new Backoff({ freeAttempts: 5, baseLockMs: 5_000, maxLockMs: 15 * 60_000, windowMs: 15 * 60_000 });

  const load = (req: Request): MachineRecord => {
    const row = db.get<MachineRecord>('SELECT id, name, agent_version, agent_status, revoked_at, commands_enabled FROM machines WHERE id = ?', param(req, 'id')!);
    if (!row) throw new AppError('NOT_FOUND', 'Maschine nicht gefunden');
    return row;
  };

  router.get(
    '/:id/shell',
    ...admin,
    asyncHandler(async (req, res) => {
      const m = load(req);
      res.json({ data: db.all<Row>(`${SELECT} ORDER BY c.created_at DESC LIMIT 20`, m.id).map((r) => toDto(r, false)) });
    }),
  );

  router.get(
    '/:id/shell/:commandId',
    ...admin,
    asyncHandler(async (req, res) => {
      const m = load(req);
      const row = db.get<Row>(`${SELECT} AND c.id = ?`, m.id, param(req, 'commandId')!);
      if (!row) throw new AppError('NOT_FOUND', 'Befehl nicht gefunden');
      res.json({ data: toDto(row, true) });
    }),
  );

  router.post(
    '/:id/shell',
    ...admin,
    asyncHandler(async (req, res) => {
      const user = req.user!;
      const m = load(req);
      const command = requireString(req.body, 'command').trim();
      if (command.length > MAX_COMMAND_LENGTH || command.includes('\0')) throw new AppError('VALIDATION', `Befehl ist zu lang (höchstens ${MAX_COMMAND_LENGTH} Zeichen)`);
      const timeout = req.body?.timeout_seconds ?? DEFAULT_TIMEOUT_SECONDS;
      if (!Number.isInteger(timeout) || timeout < 1 || timeout > MAX_COMMAND_TIMEOUT_SECONDS) throw new AppError('VALIDATION', 'timeout_seconds: 1 bis 1800 erwartet');
      const password = req.body?.password;
      if (typeof password !== 'string' || password === '' || password.length > 512) throw new AppError('VALIDATION', 'Passwort fehlt');

      const locked = backoff.lockedForMs(user.id);
      if (locked > 0) {
        sendRateLimited(res, locked);
        return;
      }
      const log = (action: string, result: 'success' | 'denied', detail: Record<string, unknown>): void => {
        audit(db, {
          actor_type: 'user', actor_id: user.id, actor_label: user.email, action, machine_id: m.id,
          target_type: 'machine', target_id: m.id, result, detail, ip: clientIp(req),
        });
      };
      const hash = db.get<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ? AND disabled = 0', user.id)?.password_hash;
      if (!hash || !verifyPassword(password, hash)) {
        backoff.fail(user.id);
        log('machine.command.run', 'denied', { reason: 'Passwort falsch' });
        throw new AppError('FORBIDDEN', 'Passwort ist falsch');
      }
      backoff.success(user.id);

      if (m.revoked_at) throw new AppError('AGENT_OFFLINE', 'Maschine ist widerrufen');
      if (m.agent_status !== 'online') throw new AppError('AGENT_OFFLINE', 'Maschine ist nicht online');
      if (!agentSupportsAction(m.agent_version, 'command.run')) throw new AppError('VALIDATION', 'Dieser Agent kennt freie Befehle noch nicht – bitte zuerst den Agent aktualisieren (ab Version 0.20.0).');
      if (!m.commands_enabled) throw new AppError('FORBIDDEN', 'Diese Maschine ist nicht für Befehle freigeschaltet (nur lokal auf der Maschine möglich).');
      if (db.get(`SELECT 1 AS x FROM agent_commands WHERE machine_id = ? AND action = 'command.run' AND status IN ('queued', 'running')`, m.id)) {
        throw new AppError('CONFLICT', 'Auf dieser Maschine läuft bereits ein Befehl');
      }
      const id = enqueueCommand(db, {
        machineId: m.id, action: 'command.run', payload: { command, timeout_seconds: timeout }, requestedBy: user.id, ttlSeconds: QUEUE_TTL_SECONDS,
      });
      log('machine.command.run', 'success', { command_id: id, command, timeout_seconds: timeout });
      res.status(202).json({ data: { command_id: id } });
    }),
  );

  return router;
}
