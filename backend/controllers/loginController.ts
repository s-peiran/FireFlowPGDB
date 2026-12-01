import crypto from 'crypto';
import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import pool from '../db/pool';

const SESSION_DURATION_MS = 60 * 60 * 1000; // 1 hour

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

    if (rows.length === 0) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    const user = rows[0];
    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    const sessionId = crypto.randomBytes(32).toString('hex');
    const csrfToken = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);

    await pool.query('DELETE FROM "session" WHERE expires_at <= NOW()');
    await pool.query(
      'INSERT INTO "session" (session_id, user_id, csrf_token, expires_at) VALUES ($1, $2, $3, $4)',
      [sessionId, user.user_id, csrfToken, expiresAt]
    );

    res.status(200).json({
      message: 'Login successful',
      sessionId,
      csrfToken,
      maxAgeSeconds: Math.floor(SESSION_DURATION_MS / 1000),
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Login failed' });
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
