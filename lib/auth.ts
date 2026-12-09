import crypto from "crypto";
import bcrypt from "bcryptjs";
import pool from "./db/pool";
import { ensureSchema } from "./db/schema";

const SESSION_DURATION_MS = 60 * 60 * 1000; // 1 hour

export class AuthHttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function createSessionForUser(userId: string) {
  await ensureSchema();
  const sessionId = crypto.randomBytes(32).toString("hex");
  const csrfToken = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);

  await pool.query('DELETE FROM "session" WHERE expires_at <= NOW()');
  await pool.query(
    'INSERT INTO "session" (session_id, user_id, csrf_token, expires_at) VALUES ($1, $2, $3, $4)',
    [sessionId, userId, csrfToken, expiresAt],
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
      .replace(/[^a-z0-9_.-]/g, "")
      .slice(0, 40) || "user";

  const { rows } = await pool.query(
    'SELECT user_id FROM "user" WHERE username = $1 LIMIT 1',
    [base],
  );
  if (rows.length === 0) {
    return base;
  }

  return `${base}_${crypto.randomBytes(3).toString("hex")}`;
}

export async function registerLocalUser(input: {
  email?: string;
  username?: string;
  password?: string;
}): Promise<void> {
  const { email, username, password } = input;
  if (!email || !password || !username) {
    throw new AuthHttpError(
      400,
      "Email, username, and password are required",
    );
  }

  await ensureSchema();

  const { rows: existingUserRows } = await pool.query(
    'SELECT user_id FROM "user" WHERE email = $1 OR username = $2 LIMIT 1',
    [email, username],
  );

  if (existingUserRows.length > 0) {
    throw new AuthHttpError(400, "Email or username already in use");
  }

  const passwordHash = await bcrypt.hash(password, 10);
  await pool.query(
    'INSERT INTO "user" (email, username, password_hash) VALUES ($1, $2, $3)',
    [email, username, passwordHash],
  );
}

export async function authenticateLocalUser(input: {
  email?: string;
  password?: string;
}) {
  const { email, password } = input;
  if (!email || !password) {
    throw new AuthHttpError(400, "Email and password are required");
  }

  await ensureSchema();

  const { rows } = await pool.query(
    'SELECT user_id, password_hash FROM "user" WHERE email = $1 LIMIT 1',
    [email],
  );

  if (rows.length === 0 || !rows[0].password_hash) {
    throw new AuthHttpError(401, "Invalid credentials");
  }

  const user = rows[0];
  const isMatch = await bcrypt.compare(password, user.password_hash);
  if (!isMatch) {
    throw new AuthHttpError(401, "Invalid credentials");
  }

  return createSessionForUser(user.user_id);
}

export async function provisionOrBindOidcUser(input: {
  sub: string;
  email: string;
  emailVerified: boolean;
  displayName?: string | null;
  preferredUsername?: string;
  autoProvision?: boolean;
}) {
  const sub = input.sub.trim();
  const email = input.email.trim().toLowerCase();
  const displayName = input.displayName?.trim() || null;
  const preferredUsername =
    input.preferredUsername?.trim() || email.split("@")[0] || "user";
  const autoProvision = input.autoProvision !== false;

  if (!sub || !email || !input.emailVerified) {
    throw new AuthHttpError(
      403,
      "A verified email and subject are required",
    );
  }

  await ensureSchema();

  // 1. Match existing user already bound to this OIDC subject
  const { rows: bySubject } = await pool.query(
    'SELECT user_id FROM "user" WHERE oidc_subject = $1 LIMIT 1',
    [sub],
  );

  let userId: string | undefined = bySubject[0]?.user_id;

  // 2. Bind pre-existing account by email once (never overwrite a different subject)
  if (!userId) {
    const { rows: boundRows } = await pool.query(
      `UPDATE "user"
       SET oidc_subject = $1, name = COALESCE(name, $3)
       WHERE LOWER(email) = $2 AND (oidc_subject IS NULL OR oidc_subject = $1)
       RETURNING user_id`,
      [sub, email, displayName],
    );

    if (boundRows.length > 0) {
      userId = boundRows[0].user_id;
    } else {
      const { rows: conflictRows } = await pool.query(
        'SELECT user_id FROM "user" WHERE LOWER(email) = $1 LIMIT 1',
        [email],
      );
      if (conflictRows.length > 0) {
        throw new AuthHttpError(
          403,
          "Email is already bound to another identity",
        );
      }
    }
  }

  // 3. Provision a new FireFlow account unless OIDC_AUTO_PROVISION=false
  if (!userId) {
    if (!autoProvision) {
      throw new AuthHttpError(
        403,
        "Ask your administrator to provision your account",
      );
    }

    const username = await generateUniqueUsername(preferredUsername);
    const { rows: createdRows } = await pool.query(
      'INSERT INTO "user" (email, username, password_hash, name, oidc_subject) VALUES ($1, $2, NULL, $3, $4) RETURNING user_id',
      [email, username, displayName || username, sub],
    );
    userId = createdRows[0].user_id;
  }

  return createSessionForUser(userId!);
}

export async function lookupActiveSession(sessionId: string): Promise<{
  userId: string;
  csrfToken: string;
} | null> {
  await ensureSchema();
  const { rows } = await pool.query(
    'SELECT user_id, csrf_token FROM "session" WHERE session_id = $1 AND expires_at > NOW() LIMIT 1',
    [sessionId],
  );
  if (rows.length === 0) {
    return null;
  }
  return {
    userId: rows[0].user_id,
    csrfToken: rows[0].csrf_token,
  };
}

export async function destroySessionWithCsrf(
  sessionId: string,
  csrfToken: string,
): Promise<void> {
  await ensureSchema();
  const { rows } = await pool.query(
    'SELECT csrf_token FROM "session" WHERE session_id = $1 LIMIT 1',
    [sessionId],
  );
  if (rows.length > 0) {
    if (!csrfToken || !timingSafeEqualStr(csrfToken, rows[0].csrf_token)) {
      throw new AuthHttpError(403, "CSRF validation failed");
    }
    await pool.query('DELETE FROM "session" WHERE session_id = $1', [
      sessionId,
    ]);
  }
}
