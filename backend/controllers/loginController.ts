import crypto from 'crypto';
import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import pool from '../db/pool';

const SESSION_DURATION_MS = 60 * 60 * 1000; // 1 hour

function getSharedAuthSecret(): string | undefined {
  return (
    process.env.SESSION_SECRET ||
    process.env.AUTH_SECRET ||
    process.env.JWT_SECRET
  );
}

function extractSessionId(req: Request): string | undefined {
  const basePath = process.env.APP_BASE_PATH || '';
  const appName =
    process.env.APP_NAME ||
    (basePath.startsWith('/') && basePath.length > 1 ? basePath.slice(1) : 'fireflow');
  return (
    req.header('x-session-id') ||
    req.cookies?.[`__Secure-${appName}-session`] ||
    req.cookies?.[`${appName}-session`]
  );
}

async function createSessionForUser(userId: string) {
  const sessionId = crypto.randomBytes(32).toString('hex');
  const csrfToken = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);

  await pool.query('DELETE FROM "session" WHERE expires_at <= NOW()');
  await pool.query(
    'INSERT INTO "session" (session_id, user_id, csrf_token, expires_at) VALUES ($1, $2, $3, $4)',
    [sessionId, userId, csrfToken, expiresAt]
  );

  return {
    sessionId,
    csrfToken,
    maxAgeSeconds: Math.floor(SESSION_DURATION_MS / 1000),
  };
}

async function generateUniqueUsername(preferred: string): Promise<string> {
  const base =
    preferred
      .toLowerCase()
      .replace(/[^a-z0-9_.-]/g, '')
      .slice(0, 40) || 'user';

  const { rows } = await pool.query(
    'SELECT user_id FROM "user" WHERE username = $1 LIMIT 1',
    [base]
  );
  if (rows.length === 0) {
    return base;
  }

  return `${base}_${crypto.randomBytes(3).toString('hex')}`;
}

export const registerUser = async (req: Request, res: Response) => {
  const { email, password, username } = req.body;

  if (!email || !password || !username) {
    res.status(400).json({ error: 'Email, username, and password are required' });
    return;
  }

  try {
    const { rows: existingUserRows } = await pool.query(
      'SELECT user_id FROM "user" WHERE email = $1 OR username = $2 LIMIT 1',
      [email, username]
    );

    if (existingUserRows.length > 0) {
      res.status(400).json({ error: 'Email or username already in use' });
      return;
    }

    const password_hash = await bcrypt.hash(password, 10);

    await pool.query(
      'INSERT INTO "user" (email, username, password_hash) VALUES ($1, $2, $3)',
      [email, username, password_hash]
    );

    res.status(201).json({ message: 'User registered successfully' });
  } catch (error) {
    console.error('Registration error:', error);
    res.status(500).json({ error: 'Registration failed' });
  }
};

export const loginUser = async (req: Request, res: Response) => {
  const { email, password } = req.body;
  if (!email || !password) {
    res.status(400).json({ error: 'Email and password are required' });
    return;
  }

  try {
    const { rows } = await pool.query(
      'SELECT user_id, password_hash FROM "user" WHERE email = $1 LIMIT 1',
      [email]
    );

    if (rows.length === 0 || !rows[0].password_hash) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    const user = rows[0];
    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    const session = await createSessionForUser(user.user_id);

    res.status(200).json({
      message: 'Login successful',
      ...session,
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Login failed' });
  }
};

export const oidcLoginUser = async (req: Request, res: Response) => {
  const secret = getSharedAuthSecret();
  if (!secret) {
    res.status(500).json({ error: 'SESSION_SECRET or JWT_SECRET is not configured' });
    return;
  }

  const assertion = req.body?.assertion;
  if (!assertion || typeof assertion !== 'string') {
    res.status(400).json({ error: 'Missing OIDC assertion' });
    return;
  }

  let claims: jwt.JwtPayload;
  try {
    claims = jwt.verify(assertion, secret, {
      algorithms: ['HS256'],
      audience: 'fireflow-internal-oidc',
    }) as jwt.JwtPayload;
  } catch {
    res.status(401).json({ error: 'Invalid OIDC assertion' });
    return;
  }

  const sub = typeof claims.sub === 'string' ? claims.sub : '';
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  const emailVerified = claims.email_verified === true;
  const displayName = typeof claims.name === 'string' ? claims.name.trim() : null;
  const preferredUsername =
    typeof claims.preferred_username === 'string'
      ? claims.preferred_username
      : email.split('@')[0] || 'user';
  const autoProvision = claims.auto_provision !== false;

  if (!sub || !email || !emailVerified) {
    res.status(403).json({ error: 'A verified email and subject are required' });
    return;
  }

  try {
    // 1. Match existing user already bound to this OIDC subject
    const { rows: bySubject } = await pool.query(
      'SELECT user_id FROM "user" WHERE oidc_subject = $1 LIMIT 1',
      [sub]
    );

    let userId: string | undefined = bySubject[0]?.user_id;

    // 2. Bind pre-existing account by email once (never overwrite a different subject)
    if (!userId) {
      const { rows: boundRows } = await pool.query(
        `UPDATE "user"
         SET oidc_subject = $1, name = COALESCE(name, $3)
         WHERE LOWER(email) = $2 AND (oidc_subject IS NULL OR oidc_subject = $1)
         RETURNING user_id`,
        [sub, email, displayName]
      );

      if (boundRows.length > 0) {
        userId = boundRows[0].user_id;
      } else {
        const { rows: conflictRows } = await pool.query(
          'SELECT user_id FROM "user" WHERE LOWER(email) = $1 LIMIT 1',
          [email]
        );
        if (conflictRows.length > 0) {
          res.status(403).json({ error: 'Email is already bound to another identity' });
          return;
        }
      }
    }

    // 3. Provision a new FireFlow account unless OIDC_AUTO_PROVISION=false
    if (!userId) {
      if (!autoProvision) {
        res.status(403).json({ error: 'Ask your administrator to provision your account' });
        return;
      }

      const username = await generateUniqueUsername(preferredUsername);
      const { rows: createdRows } = await pool.query(
        'INSERT INTO "user" (email, username, password_hash, name, oidc_subject) VALUES ($1, $2, NULL, $3, $4) RETURNING user_id',
        [email, username, displayName || username, sub]
      );
      userId = createdRows[0].user_id;
    }

    const session = await createSessionForUser(userId!);

    res.status(200).json({
      message: 'OIDC login successful',
      ...session,
    });
  } catch (error) {
    console.error('OIDC login error:', error);
    res.status(500).json({ error: 'OIDC login failed' });
  }
};

export const getSession = async (req: Request, res: Response) => {
  const sessionId = extractSessionId(req);
  if (!sessionId) {
    res.status(401).json({ error: 'No active session' });
    return;
  }

  try {
    const { rows } = await pool.query(
      'SELECT user_id, csrf_token FROM "session" WHERE session_id = $1 AND expires_at > NOW() LIMIT 1',
      [sessionId]
    );

    if (rows.length === 0) {
      res.status(401).json({ error: 'Session expired or invalid' });
      return;
    }

    res.status(200).json({
      authenticated: true,
      csrfToken: rows[0].csrf_token,
    });
  } catch (error) {
    console.error('Session lookup error:', error);
    res.status(500).json({ error: 'Session lookup failed' });
  }
};

export const logoutUser = async (req: Request, res: Response) => {
  const sessionId = extractSessionId(req);

  try {
    if (sessionId) {
      const { rows } = await pool.query(
        'SELECT csrf_token FROM "session" WHERE session_id = $1 LIMIT 1',
        [sessionId]
      );
      if (rows.length > 0) {
        const csrfHeader = req.header('x-csrf-token') || '';
        const expected = Buffer.from(rows[0].csrf_token, 'utf8');
        const received = Buffer.from(csrfHeader, 'utf8');
        if (
          expected.length !== received.length ||
          !crypto.timingSafeEqual(expected, received)
        ) {
          res.status(403).json({ error: 'CSRF validation failed' });
          return;
        }
        await pool.query('DELETE FROM "session" WHERE session_id = $1', [sessionId]);
      }
    }

    res.status(200).json({ message: 'Logout successful' });
  } catch (error) {
    console.error('Logout error:', error);
    res.status(500).json({ error: 'Logout failed' });
  }
};
