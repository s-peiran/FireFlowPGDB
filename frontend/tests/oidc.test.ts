import { createHash } from "node:crypto";
import { exportJWK, generateKeyPair, jwtVerify, SignJWT } from "jose";
import { NextRequest } from "next/server";
import { handleOidcCallback, initiateOidcLogin } from "@/lib/oidc";
import { GET as getSessionRoute } from "@/app/api/auth/session/route";
import { POST as logoutRoute } from "@/app/api/auth/logout/route";
import { middleware } from "@/middleware";

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

export async function runOidcIntegrationTests(): Promise<void> {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = "test-oidc-key-1";
  publicJwk.alg = "RS256";
  publicJwk.use = "sig";

  const issuerOrigin = "http://127.0.0.1:49123";
  const backendOrigin = "http://127.0.0.1:49124";
  const sharedSecret = "0123456789abcdef0123456789abcdef_test_secret";

  process.env.APP_NAME = "fireflow";
  process.env.APP_BASE_PATH = "/fireflow";
  process.env.APP_PUBLIC_ORIGIN = "https://apps.npd.ngine.htd.gov.sg";
  process.env.APP_PUBLIC_URL = "https://apps.npd.ngine.htd.gov.sg/fireflow";
  process.env.OIDC_ISSUER_URL = issuerOrigin;
  process.env.OIDC_CLIENT_ID = "fireflow-f5-client";
  process.env.OIDC_CLIENT_SECRET = "fireflow-f5-secret";
  process.env.INTERNAL_API_URL = backendOrigin;
  process.env.SESSION_SECRET = sharedSecret;

  let capturedCodeChallenge = "";
  let capturedNonce = "";
  let capturedRedirectUri = "";
  const activeSessions = new Map<string, { userId: string; csrfToken: string; expired: boolean }>();

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const reqUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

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
    if (reqUrl === `${issuerOrigin}/jwks`) {
      return Response.json({ keys: [publicJwk] });
    }

    // Mock OIDC Token Exchange (verifies PKCE code_verifier & exact redirect_uri)
    if (reqUrl === `${issuerOrigin}/token`) {
      const bodyStr =
        typeof init?.body === "string"
          ? init.body
          : init?.body instanceof URLSearchParams
            ? init.body.toString()
            : input instanceof Request
              ? await input.text()
              : "";
      const params = new URLSearchParams(bodyStr);
      assert(params.get("code") === "valid-auth-code", "Expected authorization code");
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
        .setIssuer(issuerOrigin)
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

    // Mock Backend OIDC session creation
    if (reqUrl === `${backendOrigin}/login/oidc`) {
      const payload = JSON.parse(String(init?.body || "{}"));
      const verified = await jwtVerify(
        payload.assertion,
        new TextEncoder().encode(sharedSecret),
        { algorithms: ["HS256"], audience: "fireflow-internal-oidc" },
      );
      assert(verified.payload.sub === "f5|alice-001", "Assertion carries OIDC sub");
      assert(verified.payload.email === "alice@htd.gov.sg", "Assertion carries OIDC email");

      const sessionId = "opaque-session-id-123";
      const csrfToken = "csrf-token-456";
      activeSessions.set(sessionId, { userId: "uuid-alice", csrfToken, expired: false });

      return Response.json({
        message: "OIDC login successful",
        sessionId,
        csrfToken,
        maxAgeSeconds: 3600,
      });
    }

    // Mock Backend session lookup
    if (reqUrl === `${backendOrigin}/login/session`) {
      const headers = new Headers(init?.headers);
      const sid = headers.get("x-session-id") || "";
      const sess = activeSessions.get(sid);
      if (!sess || sess.expired) {
        return Response.json({ error: "Session expired" }, { status: 401 });
      }
      return Response.json({ authenticated: true, csrfToken: sess.csrfToken });
    }

    // Mock Backend logout
    if (reqUrl === `${backendOrigin}/login/logout`) {
      const headers = new Headers(init?.headers);
      const sid = headers.get("x-session-id") || "";
      const csrf = headers.get("x-csrf-token") || "";
      const sess = activeSessions.get(sid);
      if (sess && sess.csrfToken !== csrf) {
        return Response.json({ error: "CSRF validation failed" }, { status: 403 });
      }
      activeSessions.delete(sid);
      return Response.json({ message: "Logout successful" });
    }

    return originalFetch(input, init);
  };

  try {
    // 1. Direct navigation to a protected subpath redirects to subpath login
    const unauthNavReq = new NextRequest("http://0.0.0.0:3000/goals", {
      headers: { host: "0.0.0.0:3000" },
    });
    const unauthNavRes = await middleware(unauthNavReq);
    assert(unauthNavRes.status === 307, "Protected subpath redirects when unauthenticated");
    assert(
      unauthNavRes.headers.get("location") ===
        "https://apps.npd.ngine.htd.gov.sg/fireflow/login",
      "Protected subpath redirect preserves public origin and /fireflow basePath",
    );

    // 2. Authorization redirect & exact F5 callback URL matching
    const loginReq = new NextRequest(
      "http://0.0.0.0:3000/api/auth/login?provider=f5",
      { headers: { host: "evil.spoofed.local" } },
    );
    const loginRes = await initiateOidcLogin(loginReq, "f5");
    assert(loginRes.status === 307, "OIDC login initiates redirect");
    const authUrl = new URL(loginRes.headers.get("location")!);
    assert(
      authUrl.origin + authUrl.pathname === `${issuerOrigin}/authorize`,
      "Redirects to IdP authorization_endpoint",
    );
    capturedRedirectUri = authUrl.searchParams.get("redirect_uri") || "";
    assert(
      capturedRedirectUri ===
        "https://apps.npd.ngine.htd.gov.sg/fireflow/api/auth/callback/f5",
      `Callback URL matches registered F5 client exactly (got ${capturedRedirectUri})`,
    );
    capturedCodeChallenge = authUrl.searchParams.get("code_challenge") || "";
    capturedNonce = authUrl.searchParams.get("nonce") || "";
    const state = authUrl.searchParams.get("state") || "";
    assert(Boolean(capturedCodeChallenge && capturedNonce && state), "PKCE, state, and nonce set");

    const oidcCookie = loginRes.cookies.get("__Secure-fireflow-oidc");
    assert(Boolean(oidcCookie?.value), "Sets __Secure-fireflow-oidc cookie");
    assert(oidcCookie?.path === "/fireflow", "OIDC state cookie scoped to /fireflow");
    assert(oidcCookie?.httpOnly === true && oidcCookie?.secure === true, "OIDC cookie HttpOnly+Secure");

    // 3. Callback handling
    const cbReq = new NextRequest(
      `http://0.0.0.0:3000/api/auth/callback/f5?code=valid-auth-code&state=${encodeURIComponent(state)}`,
      {
        headers: {
          cookie: `__Secure-fireflow-oidc=${oidcCookie!.value}`,
        },
      },
    );
    const cbRes = await handleOidcCallback(cbReq, "f5");
    assert(cbRes.status === 307, "Callback redirects to application home");
    assert(
      cbRes.headers.get("location") === "https://apps.npd.ngine.htd.gov.sg/fireflow/",
      "Callback redirects beneath /fireflow/",
    );
    const sessionCookie = cbRes.cookies.get("__Secure-fireflow-session");
    assert(
      sessionCookie?.value === "opaque-session-id-123",
      "Issues opaque server-side session cookie",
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

    // 4. Session lookup
    const sessionLookupReq = new NextRequest("http://0.0.0.0:3000/api/auth/session", {
      headers: {
        cookie: `__Secure-fireflow-session=${sessionCookie!.value}`,
      },
    });
    const sessionLookupRes = await getSessionRoute(sessionLookupReq);
    assert(sessionLookupRes.status === 200, "Active session lookup returns 200");
    const sessionData = await sessionLookupRes.json();
    assert(sessionData.authenticated === true, "Session lookup reports authenticated");
    assert(sessionData.csrfToken === "csrf-token-456", "Session lookup returns CSRF token");

    // 5. Expired session behavior
    activeSessions.get("opaque-session-id-123")!.expired = true;
    const expiredNavReq = new NextRequest("http://0.0.0.0:3000/goals", {
      headers: {
        cookie: `__Secure-fireflow-session=${sessionCookie!.value}`,
      },
    });
    const expiredNavRes = await middleware(expiredNavReq);
    assert(
      expiredNavRes.status === 307 &&
        expiredNavRes.headers.get("location") ===
          "https://apps.npd.ngine.htd.gov.sg/fireflow/login",
      "Expired session redirects protected subpath back to /fireflow/login",
    );
    activeSessions.get("opaque-session-id-123")!.expired = false;

    // 6. Logout redirect
    const logoutReq = new NextRequest("http://0.0.0.0:3000/api/auth/logout", {
      method: "POST",
      headers: {
        origin: "https://apps.npd.ngine.htd.gov.sg",
        cookie: `__Secure-fireflow-session=${sessionCookie!.value}`,
        "x-csrf-token": "csrf-token-456",
      },
    });
    const logoutRes = await logoutRoute(logoutReq);
    assert(logoutRes.status === 200, "Logout succeeds with valid Origin + CSRF");
    const logoutData = await logoutRes.json();
    const parsedLogoutUrl = new URL(logoutData.logoutUrl);
    assert(
      `${parsedLogoutUrl.origin}${parsedLogoutUrl.pathname}` === `${issuerOrigin}/logout` &&
        parsedLogoutUrl.searchParams.get("client_id") === "fireflow-f5-client" &&
        parsedLogoutUrl.searchParams.get("post_logout_redirect_uri") ===
          "https://apps.npd.ngine.htd.gov.sg/fireflow/login",
      `Logout returns IdP end_session_endpoint with subpath post_logout_redirect_uri (got ${logoutData.logoutUrl})`,
    );
    assert(
      logoutRes.cookies.get("__Secure-fireflow-session")?.maxAge === 0,
      "Logout clears __Secure-fireflow-session cookie",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
}
