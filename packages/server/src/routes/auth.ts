import { Router } from 'express';
import { AppError, type UserDto } from '@devdeck/shared';
import {
  asyncHandler,
  bearerToken,
  clientIp,
  parseCookies,
  useSecureCookie,
  requireString,
} from '../http.js';
import type { AppContext } from '../context.js';
import { verifyPassword } from '../auth/passwords.js';
import { createSession, revokeSession } from '../auth/sessions.js';
import { SESSION_COOKIE, requireUser, type UserRecord } from '../auth/middleware.js';
import { audit } from '../services/audit.js';
import { Backoff, clip, sendRateLimited } from '../services/rateLimit.js';

export function toUserDto(user: UserRecord): UserDto {
  return {
    id: user.id,
    email: user.email,
    display_name: user.display_name,
    system_role: user.system_role,
    disabled: Boolean(user.disabled),
    created_at: user.created_at,
  };
}

export function authRoutes(ctx: AppContext): Router {
  const { db, config } = ctx;
  const router = Router();

  // Backoff je IP (großzügiger, NAT) und je Konto (strenger)
  const ipBackoff = new Backoff({ freeAttempts: 20, baseLockMs: 5_000, maxLockMs: 15 * 60_000, windowMs: 15 * 60_000 });
  const accountBackoff = new Backoff({ freeAttempts: 5, baseLockMs: 2_000, maxLockMs: 15 * 60_000, windowMs: 15 * 60_000 });

  router.post(
    '/login',
    asyncHandler(async (req, res) => {
      const email = requireString(req.body, 'email').trim().toLowerCase();
      const password = requireString(req.body, 'password');
      if (email.length > 254) throw new AppError('VALIDATION', 'E-Mail ist zu lang');
      if (password.length > 512) throw new AppError('VALIDATION', 'Passwort ist zu lang');
      const ip = clientIp(req) ?? 'unknown';
      const ipKey = `ip:${ip}`;
      const accKey = `acc:${email}`;
      const locked = Math.max(ipBackoff.lockedForMs(ipKey), accountBackoff.lockedForMs(accKey));
      if (locked > 0) {
        sendRateLimited(res, locked); // vor scrypt: gesperrte Versuche kosten keine CPU und keine Audit-Zeile
        return;
      }
      const user = db.get<UserRecord>(
        `SELECT id, email, password_hash, system_role, display_name, created_at, updated_at, disabled
         FROM users WHERE email = ?`,
        email,
      );
      const valid =
        Boolean(user) &&
        !user!.disabled &&
        verifyPassword(password, user!.password_hash);

      if (valid) {
        accountBackoff.success(accKey);
        audit(db, {
          actor_type: 'user',
          actor_id: user!.id,
          actor_label: clip(email),
          action: 'auth.login',
          result: 'success',
          ip: clientIp(req),
        });
      } else {
        ipBackoff.fail(ipKey);
        accountBackoff.fail(accKey);
        // Fehlversuche aggregieren: höchstens eine Audit-Zeile je Konto und Minute
        const suppressed = accountBackoff.auditSlot(accKey);
        if (suppressed !== null) {
          audit(db, {
            actor_type: 'user',
            actor_id: user?.id ?? null,
            actor_label: clip(email),
            action: 'auth.login',
            result: 'failure',
            detail: suppressed > 0 ? { additional_failures: suppressed } : null,
            ip: clientIp(req),
          });
        }
      }

      if (!valid) {
        // Kein Unterscheidungssignal zwischen „unbekannt" und „falsch".
        throw new AppError('UNAUTHORIZED', 'Ungültige Anmeldedaten');
      }

      const { token } = createSession(db, user!.id, config.sessionTtlMs, {
        user_agent: req.headers['user-agent'] ?? null,
        ip: clientIp(req),
      });

      res.cookie(SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: useSecureCookie(req, config),
        path: '/',
        maxAge: config.sessionTtlMs,
      });
      res.json({ data: toUserDto(user!) });
    }),
  );

  router.post(
    '/logout',
    asyncHandler(async (req, res) => {
      const token = parseCookies(req)[SESSION_COOKIE] ?? bearerToken(req);
      if (token) revokeSession(db, token);
      res.clearCookie(SESSION_COOKIE, { path: '/' });
      res.json({ data: { ok: true } });
    }),
  );

  router.get(
    '/me',
    requireUser(db),
    asyncHandler(async (req, res) => {
      const user = req.user!;
      const memberships = db.all<{ project_id: string; role: string; name: string; slug: string }>(
        `SELECT m.project_id, m.role, p.name, p.slug
         FROM project_members m JOIN projects p ON p.id = m.project_id
         WHERE m.user_id = ? AND p.deleted_at IS NULL ORDER BY p.name`,
        user.id,
      );
      res.json({
        data: {
          user: toUserDto(user),
          memberships: memberships.map((m) => ({
            project_id: m.project_id,
            role: m.role,
            name: m.name,
            slug: m.slug,
          })),
        },
      });
    }),
  );

  return router;
}
