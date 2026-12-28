import { createHash } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { NextRequest } from "next/server";
import { QueryResult } from "pg";
import { QueryablePool, resetPool } from "../lib/db/pool";
import { resetSchemaStateForTesting } from "../lib/db/schema";
import { isOidcConfigured, resolveCallbackPath } from "../lib/oidc-config";
import { GET as loginOidcRoute } from "../app/api/auth/login/route";
import { GET as oidcCallbackRoute } from "../app/api/auth/oidc/callback/route";
import { GET as getSessionRoute } from "../app/api/auth/session/route";
import { POST as logoutRoute } from "../app/api/auth/logout/route";
import { GET as getUsersRoute } from "../app/api/users/[[...slug]]/route";
import { POST as postTransactionsRoute } from "../app/api/transactions/[[...slug]]/route";
import { middleware } from "../middleware";

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

interface MockUser {
  user_id: string;
  username: string;
  email: string;
  password_hash: string | null;
  name: string | null;
  oidc_subject: string | null;
  monthlySavings: number;
  monthlyResetDate: number;
}

interface MockSession {
  session_id: string;
  user_id: string;
  csrf_token: string;
  expires_at: Date;
}

function createInMemoryPgPool() {
  const users: MockUser[] = [];
  const sessions = new Map<string, MockSession>();
  const transactions: Record<string, unknown>[] = [];

  const mockPool: QueryablePool = {
    async query<R extends Record<string, any> = any>(
      sql: string,
      values: unknown[] = [],
    ): Promise<QueryResult<R>> {
      const normalized = sql.replace(/\s+/g, " ").trim();

      // Lookup user by oidc_subject
      if (normalized.startsWith('SELECT user_id FROM "user" WHERE oidc_subject = $1')) {
        const sub = String(values[0]);
        const found = users.find((u) => u.oidc_subject === sub);
        return { rows: (found ? [{ user_id: found.user_id }] : []) as unknown as R[], rowCount: found ? 1 : 0 } as QueryResult<R>;
      }

      // Bind existing user by email
      if (normalized.startsWith('UPDATE "user" SET oidc_subject = $1')) {
        const [sub, email, displayName] = values as [string, string, string | null];
        const found = users.find(
          (u) =>
            u.email.toLowerCase() === email.toLowerCase() &&
            (u.oidc_subject === null || u.oidc_subject === sub),
        );
        if (!found) {
          return { rows: [], rowCount: 0 } as unknown as QueryResult<R>;
        }
        found.oidc_subject = sub;
        found.name = found.name ?? displayName;
        return { rows: [{ user_id: found.user_id }] as unknown as R[], rowCount: 1 } as QueryResult<R>;
      }

      // Conflict check by email
      if (normalized.startsWith('SELECT user_id FROM "user" WHERE LOWER(email) = $1')) {
        const email = String(values[0]).toLowerCase();
        const found = users.find((u) => u.email.toLowerCase() === email);
        return { rows: (found ? [{ user_id: found.user_id }] : []) as unknown as R[], rowCount: found ? 1 : 0 } as QueryResult<R>;
      }

      // Unique username check
      if (normalized.startsWith('SELECT user_id FROM "user" WHERE username = $1')) {
        const username = String(values[0]);
        const found = users.find((u) => u.username === username);
        return { rows: (found ? [{ user_id: found.user_id }] : []) as unknown as R[], rowCount: found ? 1 : 0 } as QueryResult<R>;
      }

      // Provision OIDC user
      if (normalized.startsWith('INSERT INTO "user" (email, username, password_hash, name, oidc_subject)')) {
        const [email, username, name, sub] = values as [string, string, string, string];
        const created: MockUser = {
          user_id: `00000000-0000-4000-8000-${String(users.length + 1).padStart(12, "0")}`,
          email,
          username,
          password_hash: null,
          name,
          oidc_subject: sub,
          monthlySavings: 0,
          monthlyResetDate: 1,
        };
        users.push(created);
        return { rows: [{ user_id: created.user_id }] as unknown as R[], rowCount: 1 } as QueryResult<R>;
      }

      // Fetch user profile
      if (normalized.startsWith('SELECT user_id, username, email, name, "monthlySavings", "monthlyResetDate" FROM "user" WHERE user_id = $1')) {
        const found = users.find((u) => u.user_id === String(values[0]));
        return { rows: (found ? [found] : []) as unknown as R[], rowCount: found ? 1 : 0 } as QueryResult<R>;
      }

      // Delete expired sessions
      if (normalized.startsWith('DELETE FROM "session" WHERE expires_at <= NOW()')) {
        const now = Date.now();
        for (const [sid, s] of sessions.entries()) {
          if (s.expires_at.getTime() <= now) {
            sessions.delete(sid);
          }
        }
        return { rows: [], rowCount: 0 } as unknown as QueryResult<R>;
      }

      // Insert session
      if (normalized.startsWith('INSERT INTO "session"')) {
        const [session_id, user_id, csrf_token, expires_at] = values as [
          string,
          string,
          string,
          Date,
        ];
        sessions.set(session_id, { session_id, user_id, csrf_token, expires_at });
        return { rows: [], rowCount: 1 } as unknown as QueryResult<R>;
      }

      // Active session lookup
      if (normalized.startsWith('SELECT user_id, csrf_token FROM "session" WHERE session_id = $1 AND expires_at > NOW()')) {
        const sid = String(values[0]);
        const sess = sessions.get(sid);
        if (!sess || sess.expires_at.getTime() <= Date.now()) {
          return { rows: [], rowCount: 0 } as unknown as QueryResult<R>;
        }
        return {
          rows: [{ user_id: sess.user_id, csrf_token: sess.csrf_token }] as unknown as R[],
          rowCount: 1,
        } as QueryResult<R>;
      }

      // Session CSRF lookup on logout
      if (normalized.startsWith('SELECT csrf_token FROM "session" WHERE session_id = $1')) {
        const sess = sessions.get(String(values[0]));
        return {
          rows: (sess ? [{ csrf_token: sess.csrf_token }] : []) as unknown as R[],
          rowCount: sess ? 1 : 0,
        } as QueryResult<R>;
      }

      // Delete session
      if (normalized.startsWith('DELETE FROM "session" WHERE session_id = $1')) {
        const existed = sessions.delete(String(values[0]));
        return { rows: [], rowCount: existed ? 1 : 0 } as unknown as QueryResult<R>;
      }

      // Insert transaction
      if (normalized.startsWith('INSERT INTO "transaction"')) {
        const [description, type, amount, dateTime, category, user_id] = values;
        const created = {
          trans_id: transactions.length + 1,
          description,
          type,
          amount,
          dateTime,
          category,
          user_id,
        };
        transactions.push(created);
        return { rows: [created] as unknown as R[], rowCount: 1 } as QueryResult<R>;
      }

      throw new Error(`Unhandled mock SQL query: ${normalized}`);
    },
  };

  return { mockPool, users, sessions, transactions };
}

export async function runOidcIntegrationTests(): Promise<void> {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = "test-oidc-key-1";
  publicJwk.alg = "RS256";
  publicJwk.use = "sig";

  const issuerOrigin = "http://127.0.0.1:49123";
  const f5IssuerOrigin = "https://idp.ngine.gov.sg";
  const sharedSecret = "0123456789abcdef0123456789abcdef_test_secret";

  process.env.PORT = "3000";
  process.env.APP_NAME = "fireflow";
  process.env.APP_BASE_PATH = "/fireflow";
  process.env.APP_PUBLIC_ORIGIN = "https://apps.npd.ngine.htd.gov.sg";
  process.env.APP_PUBLIC_URL = "https://apps.npd.ngine.htd.gov.sg/fireflow";
  process.env.SESSION_SECRET = sharedSecret;

  // Verify OIDC_ISSUER delivered by Vault is primary and takes precedence
  delete process.env.OIDC_ISSUER;
  delete process.env.AUTH0_DOMAIN;
  delete (process.env as Record<string, string | undefined>).OIDC_ISSUER_URL;
  process.env.OIDC_CLIENT_ID = "fireflow-f5-client";
  process.env.OIDC_CLIENT_SECRET = "fireflow-f5-secret";
  assert(
    isOidcConfigured() === false,
    "OIDC is disabled when OIDC_ISSUER is unset",
  );

  (process.env as Record<string, string | undefined>).OIDC_ISSUER_URL =
    "https://legacy-unused.example.com";
  process.env.OIDC_ISSUER = issuerOrigin;
  assert(
    isOidcConfigured() === true,
    "OIDC_ISSUER activates OIDC configuration and takes precedence",
  );
  delete (process.env as Record<string, string | undefined>).OIDC_ISSUER_URL;
  assert(
    resolveCallbackPath() === "/api/auth/oidc/callback",
    "Callback path is fixed to /api/auth/oidc/callback",
  );

  const { mockPool, sessions } = createInMemoryPgPool();
  resetPool(mockPool);
  resetSchemaStateForTesting(true);

  let capturedCodeChallenge = "";
  let capturedNonce = "";
  let capturedRedirectUri = "";

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const reqUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    // Route single-port loopback session check from middleware directly to in-process route handler
    if (reqUrl === "http://127.0.0.1:3000/fireflow/api/auth/session") {
      const loopbackReq = new NextRequest(reqUrl, {
        method: "GET",
        headers: init?.headers,
      });
      return getSessionRoute(loopbackReq);
    }

    // Mock OIDC Discovery
    if (reqUrl === `${issuerOrigin}/.well-known/openid-configuration`) {
      return Response.json({
        issuer: issuerOrigin,
        authorization_endpoint: `${issuerOrigin}/authorize`,
        token_endpoint: `${issuerOrigin}/token`,
        jwks_uri: `${issuerOrigin}/jwks`,
        end_session_endpoint: `${issuerOrigin}/logout`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
      });
    }

    // Mock OIDC JWKS
    if (
      reqUrl === `${issuerOrigin}/jwks` ||
      reqUrl === `${f5IssuerOrigin}/f5-oauth2/v1/jwks`
    ) {
      return Response.json({ keys: [publicJwk] });
    }

    // F5 APM blocks /.well-known/openid-configuration behind an access policy
    if (reqUrl === `${f5IssuerOrigin}/.well-known/openid-configuration`) {
      throw new Error(
        "Discovery endpoint must not be called when static OIDC metadata env vars are configured",
      );
    }

    // Mock OIDC Token Exchange (verifies PKCE code_verifier & exact F5 redirect_uri)
    if (
      reqUrl === `${issuerOrigin}/token` ||
      reqUrl === `${f5IssuerOrigin}/f5-oauth2/v1/token`
    ) {
      const tokenIssuer =
        reqUrl === `${f5IssuerOrigin}/f5-oauth2/v1/token`
          ? f5IssuerOrigin
          : issuerOrigin;
      const bodyStr =
        typeof init?.body === "string"
          ? init.body
          : init?.body instanceof URLSearchParams
            ? init.body.toString()
            : input instanceof Request
              ? await input.text()
              : "";
      const params = new URLSearchParams(bodyStr);
      assert(
        params.get("code") === "valid-auth-code",
        "Expected authorization code",
      );
      assert(
        params.get("redirect_uri") === capturedRedirectUri,
        `Token exchange redirect_uri must match F5 registered URI (${capturedRedirectUri})`,
      );
      const verifier = params.get("code_verifier") || "";
      const computedChallenge = createHash("sha256")
        .update(verifier)
        .digest("base64url");
      assert(
        computedChallenge === capturedCodeChallenge,
        "PKCE S256 code_verifier must match authorization code_challenge",
      );

      const idToken = await new SignJWT({
        email: "alice@htd.gov.sg",
        email_verified: true,
        name: "Alice Tan",
        nonce: capturedNonce,
      })
        .setProtectedHeader({ alg: "RS256", kid: "test-oidc-key-1" })
        .setIssuer(tokenIssuer)
        .setSubject("f5|alice-001")
        .setAudience("fireflow-f5-client")
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);

      return Response.json({
        access_token: "mock-access-token",
        token_type: "Bearer",
        expires_in: 3600,
        id_token: idToken,
      });
    }

    return originalFetch(input, init);
  };

  try {
    // 1. Direct navigation to a protected subpath redirects to subpath login
    const unauthNavReq = new NextRequest("http://0.0.0.0:3000/goals", {
      headers: { host: "0.0.0.0:3000" },
    });
    const unauthNavRes = await middleware(unauthNavReq);
    assert(
      unauthNavRes.status === 307,
      "Protected subpath redirects when unauthenticated",
    );
    assert(
      unauthNavRes.headers.get("location") ===
        "https://apps.npd.ngine.htd.gov.sg/fireflow/login",
      "Protected subpath redirect preserves public origin and /fireflow basePath",
    );

    // 2. Authorization redirect & fixed /api/auth/oidc/callback F5 URL matching
    const loginReq = new NextRequest("http://0.0.0.0:3000/api/auth/login", {
      headers: { host: "evil.spoofed.local" },
    });
    const loginRes = await loginOidcRoute(loginReq);
    assert(loginRes.status === 307, "OIDC login initiates redirect");
    const authUrl = new URL(loginRes.headers.get("location")!);
    assert(
      authUrl.origin + authUrl.pathname === `${issuerOrigin}/authorize`,
      "Redirects to IdP authorization_endpoint",
    );
    capturedRedirectUri = authUrl.searchParams.get("redirect_uri") || "";
    assert(
      capturedRedirectUri ===
        "https://apps.npd.ngine.htd.gov.sg/fireflow/api/auth/oidc/callback",
      `Callback URL matches registered F5 onboarding path exactly (got ${capturedRedirectUri})`,
    );
    capturedCodeChallenge = authUrl.searchParams.get("code_challenge") || "";
    capturedNonce = authUrl.searchParams.get("nonce") || "";
    const state = authUrl.searchParams.get("state") || "";
    assert(
      Boolean(capturedCodeChallenge && capturedNonce && state),
      "PKCE, state, and nonce set",
    );

    const oidcCookie = loginRes.cookies.get("__Secure-fireflow-oidc");
    assert(Boolean(oidcCookie?.value), "Sets __Secure-fireflow-oidc cookie");
    assert(
      oidcCookie?.path === "/fireflow",
      "OIDC state cookie scoped to /fireflow",
    );
    assert(
      oidcCookie?.httpOnly === true && oidcCookie?.secure === true,
      "OIDC cookie HttpOnly+Secure",
    );

    // 3. Fixed /api/auth/oidc/callback handling & in-process PostgreSQL session provisioning
    const cbReq = new NextRequest(
      `http://0.0.0.0:3000/api/auth/oidc/callback?code=valid-auth-code&state=${encodeURIComponent(state)}`,
      {
        headers: {
          cookie: `__Secure-fireflow-oidc=${oidcCookie!.value}`,
        },
      },
    );
    const cbRes = await oidcCallbackRoute(cbReq);
    assert(cbRes.status === 307, "Callback redirects to application home");
    assert(
      cbRes.headers.get("location") ===
        "https://apps.npd.ngine.htd.gov.sg/fireflow/",
      "Callback redirects beneath /fireflow/",
    );
    const sessionCookie = cbRes.cookies.get("__Secure-fireflow-session");
    assert(
      Boolean(sessionCookie?.value && sessions.has(sessionCookie.value)),
      "Issues opaque server-side PostgreSQL session cookie",
    );
    assert(
      sessionCookie?.path === "/fireflow" &&
        sessionCookie?.httpOnly === true &&
        sessionCookie?.secure === true &&
        sessionCookie?.sameSite === "lax",
      "Session cookie enforces Secure, HttpOnly, SameSite=Lax, Path=/fireflow",
    );
    assert(
      cbRes.cookies.get("__Secure-fireflow-oidc")?.maxAge === 0,
      "Clears temporary OIDC state cookie",
    );

    // 4. Session lookup & CSRF token retrieval
    const sessionLookupReq = new NextRequest(
      "http://0.0.0.0:3000/api/auth/session",
      {
        headers: {
          cookie: `__Secure-fireflow-session=${sessionCookie!.value}`,
        },
      },
    );
    const sessionLookupRes = await getSessionRoute(sessionLookupReq);
    assert(
      sessionLookupRes.status === 200,
      "Active session lookup returns 200",
    );
    const sessionData = await sessionLookupRes.json();
    assert(
      sessionData.authenticated === true && Boolean(sessionData.csrfToken),
      "Session lookup reports authenticated and returns CSRF token",
    );

    // 5. Direct in-process API routes (GET /api/users + POST /api/transactions/create with CSRF)
    const userReq = new NextRequest("http://0.0.0.0:3000/api/users", {
      headers: {
        cookie: `__Secure-fireflow-session=${sessionCookie!.value}`,
      },
    });
    const userRes = await getUsersRoute(userReq, {
      params: Promise.resolve({ slug: undefined }),
    });
    assert(userRes.status === 200, "GET /api/users succeeds in-process");
    const userProfile = await userRes.json();
    assert(
      userProfile.email === "alice@htd.gov.sg" &&
        userProfile.name === "Alice Tan",
      "Provisioned OIDC user returned from PostgreSQL",
    );

    const missingCsrfTxReq = new NextRequest(
      "http://0.0.0.0:3000/api/transactions/create",
      {
        method: "POST",
        headers: {
          origin: "https://apps.npd.ngine.htd.gov.sg",
          cookie: `__Secure-fireflow-session=${sessionCookie!.value}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          description: "Lunch",
          type: "expense",
          amount: 12.5,
          dateTime: "2026-12-09T12:00:00Z",
          category: "Food",
        }),
      },
    );
    const missingCsrfTxRes = await postTransactionsRoute(missingCsrfTxReq, {
      params: Promise.resolve({ slug: ["create"] }),
    });
    assert(
      missingCsrfTxRes.status === 403,
      "State-changing API route rejects missing CSRF token with 403",
    );

    const validTxReq = new NextRequest(
      "http://0.0.0.0:3000/api/transactions/create",
      {
        method: "POST",
        headers: {
          origin: "https://apps.npd.ngine.htd.gov.sg",
          cookie: `__Secure-fireflow-session=${sessionCookie!.value}`,
          "x-csrf-token": sessionData.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          description: "Lunch",
          type: "expense",
          amount: 12.5,
          dateTime: "2026-12-09T12:00:00Z",
          category: "Food",
        }),
      },
    );
    const validTxRes = await postTransactionsRoute(validTxReq, {
      params: Promise.resolve({ slug: ["create"] }),
    });
    assert(
      validTxRes.status === 201,
      "POST /api/transactions/create succeeds in-process with valid Origin + CSRF",
    );

    // 6. Middleware allows active session and redirects expired session
    const authedNavReq = new NextRequest("http://0.0.0.0:3000/goals", {
      headers: {
        cookie: `__Secure-fireflow-session=${sessionCookie!.value}`,
      },
    });
    const authedNavRes = await middleware(authedNavReq);
    assert(
      authedNavRes.status === 200,
      "Middleware permits navigation with active session",
    );

    const savedExpiresAt = sessions.get(sessionCookie!.value)!.expires_at;
    sessions.get(sessionCookie!.value)!.expires_at = new Date(Date.now() - 1000);
    const expiredNavRes = await middleware(authedNavReq);
    assert(
      expiredNavRes.status === 307 &&
        expiredNavRes.headers.get("location") ===
          "https://apps.npd.ngine.htd.gov.sg/fireflow/login",
      "Expired session redirects protected subpath back to /fireflow/login",
    );
    sessions.get(sessionCookie!.value)!.expires_at = savedExpiresAt;

    // 7. Logout revokes PostgreSQL session and returns subpath post_logout_redirect_uri
    const logoutReq = new NextRequest("http://0.0.0.0:3000/api/auth/logout", {
      method: "POST",
      headers: {
        origin: "https://apps.npd.ngine.htd.gov.sg",
        cookie: `__Secure-fireflow-session=${sessionCookie!.value}`,
        "x-csrf-token": sessionData.csrfToken,
      },
    });
    const logoutRes = await logoutRoute(logoutReq);
    assert(
      logoutRes.status === 200,
      "Logout succeeds with valid Origin + CSRF",
    );
    assert(
      !sessions.has(sessionCookie!.value),
      "Logout removes session row from PostgreSQL",
    );
    const logoutData = await logoutRes.json();
    const parsedLogoutUrl = new URL(logoutData.logoutUrl);
    assert(
      `${parsedLogoutUrl.origin}${parsedLogoutUrl.pathname}` ===
        `${issuerOrigin}/logout` &&
        parsedLogoutUrl.searchParams.get("client_id") ===
          "fireflow-f5-client" &&
        parsedLogoutUrl.searchParams.get("post_logout_redirect_uri") ===
          "https://apps.npd.ngine.htd.gov.sg/fireflow/login",
      `Logout returns IdP end_session_endpoint with subpath post_logout_redirect_uri (got ${logoutData.logoutUrl})`,
    );
    assert(
      logoutRes.cookies.get("__Secure-fireflow-session")?.maxAge === 0,
      "Logout clears __Secure-fireflow-session cookie",
    );

    // 8. Static F5 metadata env vars bypass /.well-known/openid-configuration and strip bare-origin trailing slash
    process.env.OIDC_ISSUER = f5IssuerOrigin;
    process.env.OIDC_AUTHORIZATION_URL = `${f5IssuerOrigin}/f5-oauth2/v1/authorize`;
    process.env.OIDC_TOKEN_URL = `${f5IssuerOrigin}/f5-oauth2/v1/token`;
    process.env.OIDC_USERINFO_URL = `${f5IssuerOrigin}/f5-oauth2/v1/userinfo`;
    process.env.OIDC_JWKS_URI = `${f5IssuerOrigin}/f5-oauth2/v1/jwks`;
    process.env.OIDC_LOGOUT_URL = `${f5IssuerOrigin}/vdesk/hangup.php3`;

    const f5LoginReq = new NextRequest("http://0.0.0.0:3000/api/auth/login");
    const f5LoginRes = await loginOidcRoute(f5LoginReq);
    assert(
      f5LoginRes.status === 307,
      "Static metadata OIDC login initiates redirect without calling discovery",
    );
    const f5AuthUrl = new URL(f5LoginRes.headers.get("location")!);
    assert(
      `${f5AuthUrl.origin}${f5AuthUrl.pathname}` ===
        `${f5IssuerOrigin}/f5-oauth2/v1/authorize`,
      "Redirects to static OIDC_AUTHORIZATION_URL",
    );
    capturedRedirectUri = f5AuthUrl.searchParams.get("redirect_uri") || "";
    capturedCodeChallenge = f5AuthUrl.searchParams.get("code_challenge") || "";
    capturedNonce = f5AuthUrl.searchParams.get("nonce") || "";
    const f5State = f5AuthUrl.searchParams.get("state") || "";
    const f5OidcCookie = f5LoginRes.cookies.get("__Secure-fireflow-oidc");

    const f5CbReq = new NextRequest(
      `http://0.0.0.0:3000/api/auth/oidc/callback?code=valid-auth-code&state=${encodeURIComponent(f5State)}`,
      {
        headers: {
          cookie: `__Secure-fireflow-oidc=${f5OidcCookie!.value}`,
        },
      },
    );
    const f5CbRes = await oidcCallbackRoute(f5CbReq);
    assert(
      f5CbRes.status === 307 &&
        f5CbRes.headers.get("location") ===
          "https://apps.npd.ngine.htd.gov.sg/fireflow/",
      "Static metadata OIDC callback validates F5 bare-origin iss claim and redirects home",
    );
  } finally {
    delete process.env.OIDC_AUTHORIZATION_URL;
    delete process.env.OIDC_TOKEN_URL;
    delete process.env.OIDC_USERINFO_URL;
    delete process.env.OIDC_JWKS_URI;
    delete process.env.OIDC_LOGOUT_URL;
    globalThis.fetch = originalFetch;
    resetPool();
    resetSchemaStateForTesting(false);
  }
}

/**
 * F5 APM (idp.ngine.gov.sg) delivers the user's profile claims on the
 * userinfo endpoint, not in the id_token, and never sets `email_verified`.
 * The callback must fall back to userinfo for the email and must not reject
 * the login for a missing email_verified claim.
 */
export async function runPlatformIdpClaimTests(): Promise<void> {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = "f5-claims-key-1";
  publicJwk.alg = "RS256";
  publicJwk.use = "sig";

  const issuer = "https://idp.ngine.gov.sg";
  process.env.APP_NAME = "fireflow";
  process.env.APP_BASE_PATH = "/fireflow";
  process.env.APP_PUBLIC_ORIGIN = "https://apps.npd.ngine.htd.gov.sg";
  process.env.APP_PUBLIC_URL = "https://apps.npd.ngine.htd.gov.sg/fireflow";
  process.env.SESSION_SECRET = "0123456789abcdef0123456789abcdef_test_secret";
  process.env.OIDC_ISSUER = issuer;
  process.env.OIDC_CLIENT_ID = "fireflow-f5-client";
  process.env.OIDC_CLIENT_SECRET = "fireflow-f5-secret";
  process.env.OIDC_AUTHORIZATION_URL = `${issuer}/oauth/authorize`;
  process.env.OIDC_TOKEN_URL = `${issuer}/oauth/token`;
  process.env.OIDC_JWKS_URI = `${issuer}/oauth/jwks`;
  process.env.OIDC_USERINFO_URL = `${issuer}/oauth/userinfo`;
  process.env.OIDC_LOGOUT_URL = `${issuer}/users/sign_out`;
  process.env.OIDC_SCOPES = "openid profile email";

  const { mockPool, sessions } = createInMemoryPgPool();
  resetPool(mockPool);
  resetSchemaStateForTesting(true);

  let capturedNonce = "";
  let capturedRedirectUri = "";
  let userinfoCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const reqUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    // env-built configuration: discovery must never be requested
    if (reqUrl.includes("/.well-known/")) {
      throw new Error(`unexpected discovery request: ${reqUrl}`);
    }
    if (reqUrl === `${issuer}/oauth/jwks`) {
      return Response.json({ keys: [publicJwk] });
    }
    if (reqUrl === `${issuer}/oauth/token`) {
      const bodyStr =
        typeof init?.body === "string"
          ? init.body
          : init?.body instanceof URLSearchParams
            ? init.body.toString()
            : "";
      const params = new URLSearchParams(bodyStr);
      capturedRedirectUri = params.get("redirect_uri") || capturedRedirectUri;
      // F5 id_token: subject only — no email, no email_verified.
      const idToken = await new SignJWT({ nonce: capturedNonce })
        .setProtectedHeader({ alg: "RS256", kid: "f5-claims-key-1" })
        .setIssuer(issuer)
        .setSubject("f5|bob-001")
        .setAudience("fireflow-f5-client")
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);
      return Response.json({
        access_token: "f5-access-token",
        token_type: "Bearer",
        expires_in: 300,
        id_token: idToken,
      });
    }
    if (reqUrl === `${issuer}/oauth/userinfo`) {
      userinfoCalls += 1;
      const headers = new Headers(init?.headers);
      assert(
        headers.get("authorization") === "Bearer f5-access-token",
        `userinfo must be called with the access token bearer (got ${headers.get("authorization")})`,
      );
      return Response.json({
        sub: "f5|bob-001",
        email: "bob@htd.gov.sg",
        name: "Bob Tan",
      });
    }
    return originalFetch(input, init);
  };

  try {
    const loginRes = await loginOidcRoute(
      new NextRequest("http://0.0.0.0:3000/api/auth/login", {
        headers: { host: "0.0.0.0:3000" },
      }),
    );
    assert(loginRes.status === 307, "OIDC login initiates redirect");
    const authUrl = new URL(loginRes.headers.get("location")!);
    assert(
      authUrl.origin + authUrl.pathname === `${issuer}/oauth/authorize`,
      `redirects to the env-built authorization endpoint (got ${authUrl.origin}${authUrl.pathname})`,
    );
    assert(
      authUrl.searchParams.get("scope") === "openid profile email",
      `scope comes from OIDC_SCOPES (got ${authUrl.searchParams.get("scope")})`,
    );
    capturedNonce = authUrl.searchParams.get("nonce") || "";
    const state = authUrl.searchParams.get("state") || "";
    const oidcCookie = loginRes.cookies.get("__Secure-fireflow-oidc");
    assert(Boolean(oidcCookie?.value), "sets the OIDC state cookie");

    const cbRes = await oidcCallbackRoute(
      new NextRequest(
        `http://0.0.0.0:3000/api/auth/oidc/callback?code=valid-code&state=${encodeURIComponent(state)}`,
        { headers: { cookie: `__Secure-fireflow-oidc=${oidcCookie!.value}` } },
      ),
    );
    assert(
      cbRes.headers.get("location") ===
        "https://apps.npd.ngine.htd.gov.sg/fireflow/",
      `F5 callback logs in via userinfo email (got ${cbRes.headers.get("location")})`,
    );
    assert(userinfoCalls === 1, "userinfo was called exactly once");
    const sessionCookie = cbRes.cookies.get("__Secure-fireflow-session");
    assert(
      Boolean(sessionCookie?.value && sessions.has(sessionCookie.value)),
      "issues a session for the F5 user",
    );
    assert(
      capturedRedirectUri ===
        "https://apps.npd.ngine.htd.gov.sg/fireflow/api/auth/oidc/callback",
      `token exchange redirect_uri matches F5 registration (got ${capturedRedirectUri})`,
    );
  } finally {
    globalThis.fetch = originalFetch;
    resetPool();
    resetSchemaStateForTesting(false);
    for (const k of [
      "OIDC_ISSUER",
      "OIDC_CLIENT_ID",
      "OIDC_CLIENT_SECRET",
      "OIDC_AUTHORIZATION_URL",
      "OIDC_TOKEN_URL",
      "OIDC_JWKS_URI",
      "OIDC_USERINFO_URL",
      "OIDC_LOGOUT_URL",
      "OIDC_SCOPES",
    ]) {
      delete process.env[k];
    }
  }
}

/**
 * Covers F5 APM deployment edge cases:
 *  1. NPD hostname (`idp.npd.ngine.htd.gov.sg`), omitted `OIDC_LOGOUT_URL`,
 *     empty-string `OIDC_REQUIRE_EMAIL_VERIFIED=""`, and `/userinfo` JSON
 *     payload omitting `sub` and using LDAP `mail` + `given_name`/`family_name`.
 *  2. Signed `application/jwt` UserInfo response (F5 UserInfo Primary Key != none)
 *     plus `OIDC_TOKEN_AUTH_METHOD=client_secret_basic`.
 *  3. Public discovery IdP still enforces `email_verified === true` by default.
 */
export async function runF5ApmEdgeCaseTests(): Promise<void> {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = "f5-edge-key-1";
  publicJwk.alg = "RS256";
  publicJwk.use = "sig";

  const npdIssuer = "https://idp.npd.ngine.htd.gov.sg";
  const publicIssuer = "https://public-idp.example.com";

  process.env.APP_NAME = "fireflow";
  process.env.APP_BASE_PATH = "/fireflow";
  process.env.APP_PUBLIC_ORIGIN = "https://apps.npd.ngine.htd.gov.sg";
  process.env.APP_PUBLIC_URL = "https://apps.npd.ngine.htd.gov.sg/fireflow";
  process.env.SESSION_SECRET = "0123456789abcdef0123456789abcdef_test_secret";

  const { mockPool, users, sessions } = createInMemoryPgPool();
  resetPool(mockPool);
  resetSchemaStateForTesting(true);

  let capturedNonce = "";
  let userinfoMode: "json_no_sub" | "signed_jwt" = "json_no_sub";
  let expectBasicAuthOnToken = false;
  let basicAuthHeaderCount = 0;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const reqUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    if (reqUrl.startsWith(npdIssuer) && reqUrl.includes("/.well-known/")) {
      throw new Error(
        `Discovery must not be called for partial static F5 config: ${reqUrl}`,
      );
    }

    if (reqUrl === `${npdIssuer}/f5-oauth2/v1/jwks`) {
      return Response.json({ keys: [publicJwk] });
    }

    if (reqUrl === `${npdIssuer}/f5-oauth2/v1/token`) {
      const headers = new Headers(init?.headers);
      if (expectBasicAuthOnToken) {
        const authHeader = headers.get("authorization") || "";
        assert(
          authHeader.startsWith("Basic "),
          `Expected HTTP Basic auth header on /token (got ${authHeader})`,
        );
        const [decodedId, decodedSecret] = Buffer.from(
          authHeader.slice(6),
          "base64",
        )
          .toString("utf8")
          .split(":")
          .map((part) => decodeURIComponent(part));
        assert(
          decodedId === "fireflow-f5-client" &&
            decodedSecret === "fireflow-f5-secret",
          `Basic auth credentials mismatch (${decodedId}:${decodedSecret})`,
        );
        basicAuthHeaderCount += 1;
      }

      const subjectId =
        userinfoMode === "json_no_sub" ? "f5|carol-001" : "f5|dave-002";
      const idToken = await new SignJWT({ nonce: capturedNonce })
        .setProtectedHeader({ alg: "RS256", kid: "f5-edge-key-1" })
        .setIssuer(npdIssuer)
        .setSubject(subjectId)
        .setAudience("fireflow-f5-client")
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);

      return Response.json({
        access_token: "f5-edge-access-token",
        token_type: "Bearer",
        expires_in: 300,
        id_token: idToken,
      });
    }

    if (reqUrl === `${npdIssuer}/f5-oauth2/v1/userinfo`) {
      if (userinfoMode === "json_no_sub") {
        // Omit `sub` and `email`; emit LDAP `mail`, `preferred_username`, `given_name`, `family_name`
        return Response.json({
          mail: "carol@htd.gov.sg",
          preferred_username: "carol_tan",
          given_name: "Carol",
          family_name: "Tan",
        });
      }

      // Signed JWT UserInfo response (`Content-Type: application/jwt`)
      const signedUserInfo = await new SignJWT({
        sub: "different-f5-session-sub",
        email: "dave@htd.gov.sg",
        displayName: "Dave Lim",
      })
        .setProtectedHeader({ alg: "RS256", kid: "f5-edge-key-1" })
        .setIssuer(npdIssuer)
        .setAudience("fireflow-f5-client")
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);

      return new Response(signedUserInfo, {
        status: 200,
        headers: { "content-type": "application/jwt" },
      });
    }

    // Public discovery IdP mocks (unverified email rejection check)
    if (reqUrl === `${publicIssuer}/.well-known/openid-configuration`) {
      return Response.json({
        issuer: publicIssuer,
        authorization_endpoint: `${publicIssuer}/authorize`,
        token_endpoint: `${publicIssuer}/token`,
        jwks_uri: `${publicIssuer}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
      });
    }

    if (reqUrl === `${publicIssuer}/token`) {
      const idToken = await new SignJWT({
        email: "unverified@example.com",
        email_verified: false,
        nonce: capturedNonce,
      })
        .setProtectedHeader({ alg: "RS256", kid: "f5-edge-key-1" })
        .setIssuer(publicIssuer)
        .setSubject("pub|unverified-1")
        .setAudience("fireflow-f5-client")
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);

      return Response.json({
        access_token: "pub-access-token",
        token_type: "Bearer",
        expires_in: 300,
        id_token: idToken,
      });
    }

    return originalFetch(input, init);
  };

  try {
    // Case 1: NPD hostname + empty OIDC_REQUIRE_EMAIL_VERIFIED="" + omitted OIDC_LOGOUT_URL + UserInfo JSON without `sub`
    process.env.OIDC_ISSUER = npdIssuer;
    process.env.OIDC_CLIENT_ID = "fireflow-f5-client";
    process.env.OIDC_CLIENT_SECRET = "fireflow-f5-secret";
    process.env.OIDC_AUTHORIZATION_URL = `${npdIssuer}/f5-oauth2/v1/authorize`;
    process.env.OIDC_TOKEN_URL = `${npdIssuer}/f5-oauth2/v1/token`;
    process.env.OIDC_USERINFO_URL = `${npdIssuer}/f5-oauth2/v1/userinfo`;
    process.env.OIDC_JWKS_URI = `${npdIssuer}/f5-oauth2/v1/jwks`;
    delete process.env.OIDC_LOGOUT_URL;
    process.env.OIDC_REQUIRE_EMAIL_VERIFIED = "";

    userinfoMode = "json_no_sub";
    const loginRes1 = await loginOidcRoute(
      new NextRequest("http://0.0.0.0:3000/api/auth/login"),
    );
    assert(loginRes1.status === 307, "NPD F5 login initiates redirect");
    const authUrl1 = new URL(loginRes1.headers.get("location")!);
    capturedNonce = authUrl1.searchParams.get("nonce") || "";
    const state1 = authUrl1.searchParams.get("state") || "";
    const cookie1 = loginRes1.cookies.get("__Secure-fireflow-oidc")!;

    const cbRes1 = await oidcCallbackRoute(
      new NextRequest(
        `http://0.0.0.0:3000/api/auth/oidc/callback?code=npd-code-1&state=${encodeURIComponent(state1)}`,
        { headers: { cookie: `__Secure-fireflow-oidc=${cookie1.value}` } },
      ),
    );
    assert(
      cbRes1.headers.get("location") ===
        "https://apps.npd.ngine.htd.gov.sg/fireflow/",
      `NPD F5 callback succeeds without sub in userinfo and empty OIDC_REQUIRE_EMAIL_VERIFIED (got ${cbRes1.headers.get("location")})`,
    );
    const carol = users.find((u) => u.oidc_subject === "f5|carol-001");
    assert(
      Boolean(
        carol &&
          carol.email === "carol@htd.gov.sg" &&
          carol.username === "carol_tan" &&
          carol.name === "Carol Tan",
      ),
      `Provisioned Carol from LDAP mail + preferred_username + given/family name (got ${JSON.stringify(carol)})`,
    );

    // Case 2: Signed application/jwt UserInfo + client_secret_basic token auth
    process.env.OIDC_TOKEN_AUTH_METHOD = "client_secret_basic";
    expectBasicAuthOnToken = true;
    userinfoMode = "signed_jwt";

    const loginRes2 = await loginOidcRoute(
      new NextRequest("http://0.0.0.0:3000/api/auth/login"),
    );
    const authUrl2 = new URL(loginRes2.headers.get("location")!);
    capturedNonce = authUrl2.searchParams.get("nonce") || "";
    const state2 = authUrl2.searchParams.get("state") || "";
    const cookie2 = loginRes2.cookies.get("__Secure-fireflow-oidc")!;

    const cbRes2 = await oidcCallbackRoute(
      new NextRequest(
        `http://0.0.0.0:3000/api/auth/oidc/callback?code=npd-code-2&state=${encodeURIComponent(state2)}`,
        { headers: { cookie: `__Secure-fireflow-oidc=${cookie2.value}` } },
      ),
    );
    assert(
      basicAuthHeaderCount === 1,
      "Sent HTTP Basic auth header when OIDC_TOKEN_AUTH_METHOD=client_secret_basic",
    );
    assert(
      cbRes2.headers.get("location") ===
        "https://apps.npd.ngine.htd.gov.sg/fireflow/",
      `Signed JWT userinfo callback succeeds (got ${cbRes2.headers.get("location")})`,
    );
    const dave = users.find((u) => u.oidc_subject === "f5|dave-002");
    assert(
      Boolean(
        dave && dave.email === "dave@htd.gov.sg" && dave.name === "Dave Lim",
      ),
      `Provisioned Dave from signed JWT userinfo keeping id_token sub (got ${JSON.stringify(dave)})`,
    );
    assert(sessions.size === 2, "Two active sessions created for F5 edge cases");

    // Case 3: Public discovery IdP still rejects unverified email when OIDC_REQUIRE_EMAIL_VERIFIED is empty/unset
    delete process.env.OIDC_AUTHORIZATION_URL;
    delete process.env.OIDC_TOKEN_URL;
    delete process.env.OIDC_USERINFO_URL;
    delete process.env.OIDC_JWKS_URI;
    delete process.env.OIDC_TOKEN_AUTH_METHOD;
    expectBasicAuthOnToken = false;
    process.env.OIDC_ISSUER = publicIssuer;

    const loginRes3 = await loginOidcRoute(
      new NextRequest("http://0.0.0.0:3000/api/auth/login"),
    );
    const authUrl3 = new URL(loginRes3.headers.get("location")!);
    capturedNonce = authUrl3.searchParams.get("nonce") || "";
    const state3 = authUrl3.searchParams.get("state") || "";
    const cookie3 = loginRes3.cookies.get("__Secure-fireflow-oidc")!;

    const cbRes3 = await oidcCallbackRoute(
      new NextRequest(
        `http://0.0.0.0:3000/api/auth/oidc/callback?code=pub-code-3&state=${encodeURIComponent(state3)}`,
        { headers: { cookie: `__Secure-fireflow-oidc=${cookie3.value}` } },
      ),
    );
    assert(
      cbRes3.headers.get("location") ===
        "https://apps.npd.ngine.htd.gov.sg/fireflow/login?error=oidc_claims",
      `Public discovery IdP rejects unverified email by default (got ${cbRes3.headers.get("location")})`,
    );
  } finally {
    globalThis.fetch = originalFetch;
    resetPool();
    resetSchemaStateForTesting(false);
    for (const k of [
      "OIDC_ISSUER",
      "OIDC_CLIENT_ID",
      "OIDC_CLIENT_SECRET",
      "OIDC_AUTHORIZATION_URL",
      "OIDC_TOKEN_URL",
      "OIDC_JWKS_URI",
      "OIDC_USERINFO_URL",
      "OIDC_LOGOUT_URL",
      "OIDC_SCOPES",
      "OIDC_TOKEN_AUTH_METHOD",
      "OIDC_REQUIRE_EMAIL_VERIFIED",
    ]) {
      delete process.env[k];
    }
  }
}
