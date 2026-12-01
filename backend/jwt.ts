import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import dotenv from 'dotenv';
import path from 'path';
import jwt from 'jsonwebtoken';
import pool from './db/pool';

dotenv.config({ path: path.resolve(__dirname, '../.env.local') });

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function getSessionCookieName(): string {
  const basePath = process.env.APP_BASE_PATH || '';
  const appName =
    process.env.APP_NAME ||
    (basePath.startsWith('/') && basePath.length > 1 ? basePath.slice(1) : 'fireflow');
  return `__Secure-${appName}-session`;
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export const verifyJWT = async (req: Request, res: Response, next: NextFunction) => {
  const sessionCookieName = getSessionCookieName();
  const appName =
    process.env.APP_NAME ||
    (process.env.APP_BASE_PATH?.startsWith('/') && process.env.APP_BASE_PATH.length > 1
      ? process.env.APP_BASE_PATH.slice(1)
      : 'fireflow');
  const sessionId =
    req.header('x-session-id') ||
    req.cookies?.[sessionCookieName] ||
    req.cookies?.[`${appName}-session`];

  if (sessionId) {
    try {
      const { rows } = await pool.query(
        'SELECT user_id, csrf_token FROM "session" WHERE session_id = $1 AND expires_at > NOW() LIMIT 1',
        [sessionId]
      );

      if (rows.length === 0) {
        res.status(401).json({ error: 'Invalid or expired session' });
        return;
      }

      const session = rows[0];

      if (!SAFE_METHODS.has(req.method.toUpperCase())) {
        const csrfHeader = req.header('x-csrf-token') || '';
        if (!csrfHeader || !timingSafeEqualStr(csrfHeader, session.csrf_token)) {
          res.status(403).json({ error: 'CSRF validation failed' });
          return;
        }
      }

      req.user = { sub: session.user_id };
      next();
      return;
    } catch (err) {
      console.error('Session verification error:', err);
      res.status(500).json({ error: 'Session verification failed' });
      return;
    }
  }

  const token = req.headers.authorization?.split(' ')[1];
  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) {
    res.status(500).json({ error: 'JWT secret not configured' });
    return;
  }

  try {
    const decoded = jwt.verify(token, jwtSecret) as jwt.JwtPayload;
    req.user = decoded;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
};
