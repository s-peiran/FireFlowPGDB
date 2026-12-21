import * as oidc from "openid-client";
import { SignJWT, jwtVerify } from "jose";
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

export async function discoverOidcConfiguration(): Promise<oidc.Configuration> {
  const issuer = getIssuerUrl();
  const clientId = getOidcClientId();
  const clientSecret = getOidcClientSecret();

  if (!issuer || !clientId || !clientSecret) {
    throw new Error("OIDC is not configured.");
  }

  // The platform's IdP does not serve /.well-known/openid-configuration to
  // pods (the endpoint sits behind the F5 APM access policy and redirects
  // to a login page). The platform therefore delivers the authorization
  // server metadata as environment variables (see AGENT.md §3.9). When
  // every endpoint URL is present, build the Configuration directly; fall
  // back to RFC 8414 discovery only for local development against an IdP
  // that does serve its discovery document.
  const metadataUrls = {
    authorization_endpoint: process.env.OIDC_AUTHORIZATION_URL,
    token_endpoint: process.env.OIDC_TOKEN_URL,
    userinfo_endpoint: process.env.OIDC_USERINFO_URL,
    jwks_uri: process.env.OIDC_JWKS_URI,
    end_session_endpoint: process.env.OIDC_LOGOUT_URL,
  };
  if (Object.values(metadataUrls).every((url) => url)) {
    // issuer.href always ends in "/" for a bare origin; the IdP's iss claim
    // does not (F5: "https://idp.ngine.gov.sg"), and oauth4webapi compares it
    // by exact string. Strip the slash so id_token validation matches.
    return new oidc.Configuration(
      { issuer: issuer.href.replace(/\/$/, ""), ...metadataUrls },
      clientId,
      clientSecret,
    );
  }

  const isLocalHttp =
    issuer.protocol === "http:" &&
    (issuer.hostname === "localhost" || issuer.hostname === "127.0.0.1");

  return oidc.discovery(
    issuer,
    clientId,
    clientSecret,
    undefined,
    isLocalHttp ? { execute: [oidc.allowInsecureRequests] } : undefined,
  );
}

function extractUsableEmail(claims: Record<string, unknown>): string {
  const email = claims.email;
  if (typeof email === "string" && email.trim()) return email.trim();
  const preferred = claims.preferred_username;
  if (typeof preferred === "string" && preferred.includes("@")) {
    return preferred.trim();
  }
  const upn = claims.upn;
  if (typeof upn === "string" && upn.includes("@")) return upn.trim();
  return "";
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
    const isEntraIssuer =
      issuerHost === "login.microsoftonline.com" ||
      issuerHost.endsWith(".microsoftonline.com");
    // The platform F5 APM IdP authenticates users through its access policy
    // (LDAP) and never emits `email_verified`; its email is trusted the same
    // way Entra's is, and the working NGINE apps accept it as-is.
    const isPlatformIdp = issuerHost === "idp.ngine.gov.sg";
    const requireVerifiedEmail =
      process.env.OIDC_REQUIRE_EMAIL_VERIFIED !== undefined
        ? process.env.OIDC_REQUIRE_EMAIL_VERIFIED !== "false"
        : !isEntraIssuer && !isPlatformIdp;

    // F5 APM is not a drop-in OIDC provider: its id_token carries `sub` but
    // the profile claims (email / name) are only served by the userinfo
    // endpoint — the same split the working NGINE apps (pledgewebportal,
    // budgetledger) consume. When the id_token has no usable email, read it
    // from userinfo.
    let resolvedEmail = extractUsableEmail(claims);

    if (!resolvedEmail && typeof tokens.access_token === "string") {
      try {
        const userInfo = await oidc.fetchUserInfo(
          configuration,
          tokens.access_token,
          oidc.skipSubjectCheck,
        );
        const userInfoBag = userInfo as unknown as ClaimBag;
        resolvedEmail = extractUsableEmail({
          email: userInfoBag.email ?? claims.email,
          preferred_username:
            userInfoBag.preferred_username ?? claims.preferred_username,
          upn: userInfoBag.upn ?? claims.upn,
        });
        claims.name = claims.name ?? userInfoBag.name;
        if (claims.email_verified === undefined) {
          claims.email_verified = userInfoBag.email_verified;
        }
      } catch (error) {
        console.error("OIDC userinfo fetch failed:", error);
      }
    }

    const subject =
      typeof claims.sub === "string" ? claims.sub.trim() : "";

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
      displayName: typeof claims.name === "string" ? claims.name : null,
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
