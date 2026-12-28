import * as oidc from "openid-client";
import {
  createLocalJWKSet,
  decodeJwt,
  decodeProtectedHeader,
  JSONWebKeySet,
  jwtVerify,
  SignJWT,
} from "jose";
import { NextRequest, NextResponse } from "next/server";
import { appUrl } from "./origin";
import { provisionOrBindOidcUser } from "./auth";
import {
  OIDC_CALLBACK_PATH,
  getIssuerUrl,
  getOidcClientId,
  getOidcClientSecret,
  isOidcConfigured,
  isOidcOnly,
  resolveCallbackPath,
} from "./oidc-config";
import {
  getAppName,
  getCookieBasePath,
  getSessionCookieName,
  getSessionCookieOptions,
  isHttpsRequest,
} from "./server-session";

export {
  OIDC_CALLBACK_PATH,
  getIssuerUrl,
  getOidcClientId,
  getOidcClientSecret,
  isOidcConfigured,
  isOidcOnly,
  resolveCallbackPath,
};

const globals = globalThis as unknown as { fireflowDevSecret?: Uint8Array };

function getSigningSecret(): Uint8Array {
  const configured =
    process.env.SESSION_SECRET ||
    process.env.AUTH_SECRET ||
    process.env.JWT_SECRET;

  if (process.env.NODE_ENV === "production" && isOidcConfigured()) {
    if (!configured || configured.length < 32) {
      throw new Error(
        "A SESSION_SECRET of at least 32 characters is required for OIDC in production.",
      );
    }
  }

  if (configured) {
    return new TextEncoder().encode(configured);
  }

  if (!globals.fireflowDevSecret) {
    const bytes = new Uint8Array(32);
    globalThis.crypto.getRandomValues(bytes);
    globals.fireflowDevSecret = bytes;
  }
  return globals.fireflowDevSecret;
}

export async function signOidcFlowToken(
  payload: Record<string, unknown>,
  expiry = "10m",
): Promise<string> {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "HS256" })
    .setAudience("fireflow-oidc-state")
    .setIssuedAt()
    .setExpirationTime(expiry)
    .sign(getSigningSecret());
}

export async function verifyOidcFlowToken(token: string) {
  const { payload } = await jwtVerify(token, getSigningSecret(), {
    algorithms: ["HS256"],
    audience: "fireflow-oidc-state",
  });
  return payload;
}

export function getOidcStateCookieName(request: Request): string {
  const appName = getAppName();
  return isHttpsRequest(request)
    ? `__Secure-${appName}-oidc`
    : `${appName}-oidc`;
}

export function getOidcStateCookieOptions(
  request: Request,
  maxAgeSeconds: number,
) {
  return {
    httpOnly: true,
    secure: isHttpsRequest(request),
    sameSite: "lax" as const,
    path: getCookieBasePath(),
    maxAge: maxAgeSeconds,
  };
}

const SUPPORTED_ASYMMETRIC_JWS_ALGS = [
  "RS256",
  "RS384",
  "RS512",
  "PS256",
  "PS384",
  "PS512",
  "ES256",
  "ES384",
  "ES512",
];

function hasStaticEndpointConfig(): boolean {
  return Boolean(
    process.env.OIDC_AUTHORIZATION_URL?.trim() &&
      process.env.OIDC_TOKEN_URL?.trim(),
  );
}

function resolveClientAuthentication(clientSecret: string): oidc.ClientAuth {
  const method = process.env.OIDC_TOKEN_AUTH_METHOD?.trim().toLowerCase();
  if (method === "client_secret_basic" || method === "basic") {
    return oidc.ClientSecretBasic(clientSecret);
  }
  if (method === "none") {
    return oidc.None();
  }
  return oidc.ClientSecretPost(clientSecret);
}

function isTrustedEnterpriseOrF5Idp(issuerHost: string): boolean {
  if (
    issuerHost === "idp.ngine.gov.sg" ||
    issuerHost.endsWith(".ngine.gov.sg") ||
    issuerHost.endsWith(".ngine.htd.gov.sg")
  ) {
    return true;
  }
  if (hasStaticEndpointConfig()) {
    return true;
  }
  return [
    process.env.OIDC_ISSUER,
    process.env.OIDC_AUTHORIZATION_URL,
    process.env.OIDC_TOKEN_URL,
    process.env.OIDC_USERINFO_URL,
  ].some((u) => typeof u === "string" && u.includes("/f5-oauth2/"));
}

function resolveRequireVerifiedEmail(issuerHost: string): boolean {
  const raw = process.env.OIDC_REQUIRE_EMAIL_VERIFIED?.trim().toLowerCase();
  if (raw && raw.length > 0) {
    return raw !== "false" && raw !== "0";
  }
  const isEntraIssuer =
    issuerHost === "login.microsoftonline.com" ||
    issuerHost.endsWith(".microsoftonline.com");
  return !isEntraIssuer && !isTrustedEnterpriseOrF5Idp(issuerHost);
}

export async function discoverOidcConfiguration(): Promise<oidc.Configuration> {
  const issuer = getIssuerUrl();
  const clientId = getOidcClientId();
  const clientSecret = getOidcClientSecret();

  if (!issuer || !clientId || !clientSecret) {
    throw new Error("OIDC is not configured.");
  }

  const isLocalHttp =
    issuer.protocol === "http:" &&
    (issuer.hostname === "localhost" || issuer.hostname === "127.0.0.1");
  const clientAuth = resolveClientAuthentication(clientSecret);

  // The platform's IdP does not serve /.well-known/openid-configuration to
  // pods (the endpoint sits behind the F5 APM access policy and redirects
  // to a login page). The platform therefore delivers the authorization
  // server metadata as environment variables (see AGENT.md §3.9). Require
  // only the core authorization + token URLs so omitting optional URLs (such
  // as OIDC_LOGOUT_URL or OIDC_JWKS_URI) never silently drops back to
  // .well-known discovery.
  const authorizationEndpoint = process.env.OIDC_AUTHORIZATION_URL?.trim();
  const tokenEndpoint = process.env.OIDC_TOKEN_URL?.trim();
  const userinfoEndpoint = process.env.OIDC_USERINFO_URL?.trim();
  const jwksUri = process.env.OIDC_JWKS_URI?.trim();
  const endSessionEndpoint = process.env.OIDC_LOGOUT_URL?.trim();

  if (authorizationEndpoint && tokenEndpoint) {
    // issuer.href always ends in "/" for a bare origin; the IdP's iss claim
    // does not (F5: "https://idp.ngine.gov.sg"), and oauth4webapi compares it
    // by exact string. Strip the slash so id_token validation matches.
    const config = new oidc.Configuration(
      {
        issuer: issuer.href.replace(/\/$/, ""),
        authorization_endpoint: authorizationEndpoint,
        token_endpoint: tokenEndpoint,
        ...(userinfoEndpoint ? { userinfo_endpoint: userinfoEndpoint } : {}),
        ...(jwksUri ? { jwks_uri: jwksUri } : {}),
        ...(endSessionEndpoint
          ? { end_session_endpoint: endSessionEndpoint }
          : {}),
        id_token_signing_alg_values_supported: SUPPORTED_ASYMMETRIC_JWS_ALGS,
        userinfo_signing_alg_values_supported: SUPPORTED_ASYMMETRIC_JWS_ALGS,
      },
      clientId,
      clientSecret,
      clientAuth,
    );
    if (isLocalHttp) {
      oidc.allowInsecureRequests(config);
    }
    return config;
  }

  return oidc.discovery(
    issuer,
    clientId,
    clientSecret,
    clientAuth,
    isLocalHttp ? { execute: [oidc.allowInsecureRequests] } : undefined,
  );
}

function extractUsableEmail(claims: Record<string, unknown>): string {
  for (const key of ["email", "mail"]) {
    const value = claims[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  for (const key of ["preferred_username", "upn", "userPrincipalName"]) {
    const value = claims[key];
    if (typeof value === "string" && value.includes("@") && value.trim()) {
      return value.trim();
    }
  }
  return "";
}

function extractDisplayName(claims: Record<string, unknown>): string | null {
  for (const key of ["name", "displayName", "cn"]) {
    const value = claims[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  const given =
    typeof claims.given_name === "string" ? claims.given_name.trim() : "";
  const family =
    typeof claims.family_name === "string" ? claims.family_name.trim() : "";
  const combined = `${given} ${family}`.trim();
  return combined || null;
}

const COMPACT_JWS_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

async function fetchOidcUserInfoClaims(
  configuration: oidc.Configuration,
  accessToken: string,
  expectedSubject: string,
  relaxSubjectCheck: boolean,
): Promise<Record<string, unknown> | null> {
  const serverMeta = configuration.serverMetadata();
  if (!serverMeta.userinfo_endpoint) {
    return null;
  }

  const response = await oidc.fetchProtectedResource(
    configuration,
    accessToken,
    new URL(serverMeta.userinfo_endpoint),
    "GET",
    undefined,
    new Headers({ accept: "application/json, application/jwt" }),
  );

  if (!response.ok) {
    throw new Error(`UserInfo endpoint returned HTTP ${response.status}`);
  }

  const contentType =
    response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ||
    "";
  const rawBody = (await response.text()).trim();
  if (!rawBody) {
    return null;
  }

  let payload: Record<string, unknown>;

  if (
    contentType === "application/jwt" ||
    (!contentType.includes("json") && COMPACT_JWS_RE.test(rawBody))
  ) {
    const header = decodeProtectedHeader(rawBody);
    const alg = typeof header.alg === "string" ? header.alg : "";
    const clientSecret = getOidcClientSecret();

    if (alg.startsWith("HS") && clientSecret) {
      const verified = await jwtVerify(
        rawBody,
        new TextEncoder().encode(clientSecret),
      );
      payload = verified.payload as Record<string, unknown>;
    } else if (serverMeta.jwks_uri) {
      const jwksRes = await fetch(serverMeta.jwks_uri, {
        headers: { accept: "application/json, application/jwk-set+json" },
      });
      if (!jwksRes.ok) {
        throw new Error(`JWKS fetch for UserInfo failed (${jwksRes.status})`);
      }
      const jwks = (await jwksRes.json()) as JSONWebKeySet;
      const verified = await jwtVerify(rawBody, createLocalJWKSet(jwks));
      payload = verified.payload as Record<string, unknown>;
    } else {
      payload = decodeJwt(rawBody) as Record<string, unknown>;
    }

    if (
      payload.iss !== undefined &&
      payload.iss !== serverMeta.issuer
    ) {
      throw new Error("UserInfo JWT issuer mismatch.");
    }
    const clientId = configuration.clientMetadata().client_id;
    if (payload.aud !== undefined) {
      const audMatches = Array.isArray(payload.aud)
        ? payload.aud.includes(clientId)
        : payload.aud === clientId;
      if (!audMatches) {
        throw new Error("UserInfo JWT audience mismatch.");
      }
    }
  } else {
    const parsed: unknown = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("UserInfo response must be a JSON object.");
    }
    payload = parsed as Record<string, unknown>;
  }

  if (
    typeof payload.sub === "string" &&
    payload.sub.trim() &&
    expectedSubject &&
    payload.sub.trim() !== expectedSubject
  ) {
    if (!relaxSubjectCheck || process.env.OIDC_STRICT_USERINFO_SUB === "true") {
      throw new Error("UserInfo subject does not match ID token subject.");
    }
    console.warn(
      "OIDC userinfo sub differs from id_token sub on platform/F5 IdP; keeping id_token sub.",
    );
  }

  return payload;
}

export async function initiateOidcLogin(
  request: NextRequest,
): Promise<NextResponse> {
  try {
    const configuration = await discoverOidcConfiguration();
    const callbackPath = resolveCallbackPath();
    const redirectUri = appUrl(request, callbackPath).toString();

    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const codeChallenge = await oidc.calculatePKCECodeChallenge(verifier);

    const authorizationUrl = oidc.buildAuthorizationUrl(configuration, {
      redirect_uri: redirectUri,
      // The platform delivers OIDC_SCOPES (plural); OIDC_SCOPE is the older
      // single-key spelling. Accept both.
      scope:
        process.env.OIDC_SCOPES ||
        process.env.OIDC_SCOPE ||
        "openid profile email",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      state,
      nonce,
    });

    const flowToken = await signOidcFlowToken({
      verifier,
      state,
      nonce,
      callbackPath,
    });

    const response = NextResponse.redirect(authorizationUrl);
    response.cookies.set(
      getOidcStateCookieName(request),
      flowToken,
      getOidcStateCookieOptions(request, 600),
    );
    return response;
  } catch (error) {
    console.error("OIDC login initiation failed:", error);
    return NextResponse.redirect(appUrl(request, "/login?error=oidc_init"));
  }
}

export async function handleOidcCallback(
  request: NextRequest,
): Promise<NextResponse> {
  const oidcCookieName = getOidcStateCookieName(request);

  try {
    const flowCookie = request.cookies.get(oidcCookieName)?.value;
    if (!flowCookie) {
      throw new Error("OIDC login flow expired or missing cookie.");
    }

    const flow = await verifyOidcFlowToken(flowCookie);
    const expectedCallbackPath = resolveCallbackPath();
    if (flow.callbackPath !== expectedCallbackPath) {
      throw new Error("OIDC callback path mismatch.");
    }

    const canonicalCallback = appUrl(request, expectedCallbackPath);
    canonicalCallback.search = request.nextUrl.search;

    const configuration = await discoverOidcConfiguration();
    const tokens = await oidc.authorizationCodeGrant(
      configuration,
      canonicalCallback,
      {
        pkceCodeVerifier: String(flow.verifier),
        expectedState: String(flow.state),
        expectedNonce: String(flow.nonce),
        idTokenExpected: true,
      },
    );

    type ClaimBag = Record<string, unknown>;
    const claims: ClaimBag = (tokens.claims() ?? {}) as ClaimBag;
    const issuerHost = getIssuerUrl()?.hostname.toLowerCase() || "";
    const isEnterpriseOrF5 = isTrustedEnterpriseOrF5Idp(issuerHost);
    const requireVerifiedEmail = resolveRequireVerifiedEmail(issuerHost);

    let subject = typeof claims.sub === "string" ? claims.sub.trim() : "";

    // F5 APM is not a drop-in OIDC provider: its id_token carries `sub` but
    // the profile claims (email / name) are only served by the userinfo
    // endpoint — and F5 `/userinfo` may omit `sub` or return a signed
    // `application/jwt` payload when a UserInfo Primary Key is configured.
    let resolvedEmail = extractUsableEmail(claims);

    if (!resolvedEmail && typeof tokens.access_token === "string") {
      try {
        const userInfoBag = await fetchOidcUserInfoClaims(
          configuration,
          tokens.access_token,
          subject,
          isEnterpriseOrF5,
        );
        if (userInfoBag) {
          resolvedEmail = extractUsableEmail({
            ...claims,
            ...userInfoBag,
          });
          if (!subject && typeof userInfoBag.sub === "string") {
            subject = userInfoBag.sub.trim();
          }
          claims.name =
            extractDisplayName(claims) ?? extractDisplayName(userInfoBag);
          claims.preferred_username =
            claims.preferred_username ?? userInfoBag.preferred_username;
          if (claims.email_verified === undefined) {
            claims.email_verified = userInfoBag.email_verified;
          }
        }
      } catch (error) {
        console.error("OIDC userinfo fetch failed:", error);
      }
    }

    const displayName = extractDisplayName(claims);

    if (
      !subject ||
      !resolvedEmail ||
      (requireVerifiedEmail && claims.email_verified !== true)
    ) {
      const response = NextResponse.redirect(
        appUrl(request, "/login?error=oidc_claims"),
      );
      response.cookies.set(
        oidcCookieName,
        "",
        getOidcStateCookieOptions(request, 0),
      );
      return response;
    }

    const session = await provisionOrBindOidcUser({
      sub: subject,
      email: resolvedEmail,
      emailVerified: claims.email_verified === true || !requireVerifiedEmail,
      displayName,
      preferredUsername:
        typeof claims.preferred_username === "string"
          ? claims.preferred_username
          : undefined,
      autoProvision: process.env.OIDC_AUTO_PROVISION !== "false",
    });

    const response = NextResponse.redirect(appUrl(request, "/"));
    response.cookies.set(
      getSessionCookieName(request),
      session.sessionId,
      getSessionCookieOptions(request, Number(session.maxAgeSeconds) || 3600),
    );
    response.cookies.set(
      oidcCookieName,
      "",
      getOidcStateCookieOptions(request, 0),
    );
    return response;
  } catch (error) {
    console.error("OIDC callback error:", error);
    const errCode = (error as { code?: string })?.code;
    const isDbConnectionError =
      errCode === "ECONNREFUSED" ||
      errCode === "ENOTFOUND" ||
      errCode === "ETIMEDOUT" ||
      errCode === "57P03";
    const errorKey = isDbConnectionError ? "db_unavailable" : "oidc_callback";
    const response = NextResponse.redirect(
      appUrl(request, `/login?error=${errorKey}`),
    );
    response.cookies.set(
      oidcCookieName,
      "",
      getOidcStateCookieOptions(request, 0),
    );
    return response;
  }
}

export async function resolveOidcLogoutUrl(
  request: NextRequest,
): Promise<string | null> {
  const explicitLogoutUrl =
    process.env.OIDC_LOGOUT_URL?.trim() ||
    process.env.NEXT_PUBLIC_OIDC_LOGOUT_URL?.trim();
  if (explicitLogoutUrl) {
    return explicitLogoutUrl;
  }

  if (!isOidcConfigured()) {
    return null;
  }

  try {
    const configuration = await discoverOidcConfiguration();
    const metadata = configuration.serverMetadata();
    if (!metadata.end_session_endpoint) {
      return null;
    }
    const endSessionUrl = oidc.buildEndSessionUrl(configuration, {
      post_logout_redirect_uri: appUrl(request, "/login").toString(),
    });
    return endSessionUrl.toString();
  } catch {
    return null;
  }
}
