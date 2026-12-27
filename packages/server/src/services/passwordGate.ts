import type { Request, Response } from 'express';
import { AppError } from '@devdeck/shared';
import type { Database } from '../db/database.js';
import { verifyPassword } from '../auth/passwords.js';
import { Backoff, sendRateLimited } from './rateLimit.js';

/** Heikle Aktionen mit dem eigenen Passwort bestätigen lassen; Fehlversuche bremsen aus. */
export function passwordGate(db: Database, onDenied: (req: Request) => void) {
  const backoff = new Backoff({ freeAttempts: 5, baseLockMs: 5_000, maxLockMs: 15 * 60_000, windowMs: 15 * 60_000 });
  /** true = bestätigt; false = gesperrt, die Antwort ist schon gesendet. */
  return (req: Request, res: Response): boolean => {
    const user = req.user!;
    const password: unknown = req.body?.password;
    if (typeof password !== 'string' || password === '' || password.length > 512) throw new AppError('VALIDATION', 'Bitte mit deinem DevDeck-Passwort bestätigen');
    const locked = backoff.lockedForMs(user.id);
    if (locked > 0) {
      sendRateLimited(res, locked);
      return false;
    }
    const hash = db.get<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ? AND disabled = 0', user.id)?.password_hash;
    if (!hash || !verifyPassword(password, hash)) {
      backoff.fail(user.id);
      onDenied(req);
      throw new AppError('FORBIDDEN', 'Passwort ist falsch');
    }
    backoff.success(user.id);
    return true;
  };
}
