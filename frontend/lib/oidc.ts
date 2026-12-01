import * as oidc from "openid-client";
import { SignJWT, jwtVerify } from "jose";
import { NextRequest, NextResponse } from "next/server";
import { appUrl } from "@/lib/origin";
import {
  getIssuerUrl,
  getOidcClientId,
  getOidcClientSecret,
  isOidcConfigured,
  isOidcOnly,
  resolveCallbackPath,
} from "@/lib/oidc-config";
import {
  getAppName,
  getCookieBasePath,
  getInternalApiUrl,
  getSessionCookieName,
  getSessionCookieOptions,
  isHttpsRequest,
} from "@/lib/server-session";

export {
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
        "A SESSION_SECRET (or JWT_SECRET) of at least 32 characters is required for OIDC in production.",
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

export async function signInternalOidcAssertion(
  payload: Record<string, unknown>,
): Promise<string> {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "HS256" })
    .setAudience("fireflow-internal-oidc")
    .setIssuedAt()
    .setExpirationTime("60s")
    .sign(getSigningSecret());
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

export async function initiateOidcLogin(
  request: NextRequest,
  provider?: string,
): Promise<NextResponse> {
  try {
    const configuration = await discoverOidcConfiguration();
    const callbackPath = resolveCallbackPath(provider);
    const redirectUri = appUrl(request, callbackPath).toString();

    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const codeChallenge = await oidc.calculatePKCECodeChallenge(verifier);

    const authorizationUrl = oidc.buildAuthorizationUrl(configuration, {
      redirect_uri: redirectUri,
      scope: process.env.OIDC_SCOPE || "openid profile email",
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
  provider?: string,
): Promise<NextResponse> {
  const oidcCookieName = getOidcStateCookieName(request);

  try {
    const flowCookie = request.cookies.get(oidcCookieName)?.value;
    if (!flowCookie) {
      throw new Error("OIDC login flow expired or missing cookie.");
    }

    const flow = await verifyOidcFlowToken(flowCookie);
    const expectedCallbackPath = resolveCallbackPath(provider);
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

    const claims = tokens.claims();
    const issuerHost = getIssuerUrl()?.hostname.toLowerCase() || "";
    const isEntraIssuer =
      issuerHost === "login.microsoftonline.com" ||
      issuerHost.endsWith(".microsoftonline.com");
    const requireVerifiedEmail =
      process.env.OIDC_REQUIRE_EMAIL_VERIFIED !== undefined
        ? process.env.OIDC_REQUIRE_EMAIL_VERIFIED !== "false"
        : !isEntraIssuer;

    const resolvedEmail =
      (typeof claims?.email === "string" && claims.email.trim()) ||
      (typeof claims?.preferred_username === "string" &&
      claims.preferred_username.includes("@")
        ? claims.preferred_username.trim()
        : "");

    if (
      !claims?.sub ||
      !resolvedEmail ||
      (requireVerifiedEmail && claims.email_verified !== true)
    ) {
      throw new Error("A verified email and subject are required from OIDC.");
    }

    const assertion = await signInternalOidcAssertion({
      sub: String(claims.sub),
      email: resolvedEmail,
      email_verified: claims.email_verified === true || !requireVerifiedEmail,
      name: typeof claims.name === "string" ? claims.name : undefined,
      preferred_username:
        typeof claims.preferred_username === "string"
          ? claims.preferred_username
          : undefined,
      auto_provision: process.env.OIDC_AUTO_PROVISION !== "false",
    });

    const backendRes = await fetch(`${getInternalApiUrl()}/login/oidc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ assertion }),
    });

    const data = await backendRes.json().catch(() => ({}));
    if (!backendRes.ok || !data.sessionId) {
      throw new Error(data.error || "Backend OIDC session creation failed.");
    }

    const response = NextResponse.redirect(appUrl(request, "/"));
    response.cookies.set(
      getSessionCookieName(request),
      data.sessionId,
      getSessionCookieOptions(request, Number(data.maxAgeSeconds) || 3600),
    );
    response.cookies.set(
      oidcCookieName,
      "",
      getOidcStateCookieOptions(request, 0),
    );
    return response;
  } catch (error) {
    console.error("OIDC callback error:", error);
    const response = NextResponse.redirect(
      appUrl(request, "/login?error=oidc_callback"),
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
