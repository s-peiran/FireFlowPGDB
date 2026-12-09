import { APP_BASE_PATH, APP_NAME } from "./app-path";

export function getAppName(): string {
  const basePath = process.env.APP_BASE_PATH || APP_BASE_PATH;
  return (
    process.env.APP_NAME ||
    (basePath ? basePath.replace(/^\//, "") : APP_NAME || "fireflow")
  );
}

export function getCookieBasePath(): string {
  return process.env.APP_BASE_PATH || APP_BASE_PATH || "/";
}

export function isHttpsRequest(request: Request): boolean {
  const configuredUrl =
    process.env.APP_PUBLIC_ORIGIN ||
    process.env.APP_BASE_URL ||
    process.env.APP_PUBLIC_URL;

  if (configuredUrl) {
    try {
      return new URL(configuredUrl).protocol === "https:";
    } catch {
      // Fall through to request inspection
    }
  }

  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  if (forwardedProto === "https") {
    return true;
  }

  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return process.env.NODE_ENV === "production";
  }
}

export function getSessionCookieName(request: Request): string {
  const appName = getAppName();
  return isHttpsRequest(request)
    ? `__Secure-${appName}-session`
    : `${appName}-session`;
}

export function getSessionCookieOptions(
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

function readCookieFromHeader(
  cookieHeader: string | null,
  name: string,
): string | undefined {
  if (!cookieHeader) {
    return undefined;
  }
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(eqIdx + 1).trim());
    }
  }
  return undefined;
}

export function extractSessionId(request: Request): string | undefined {
  const headerSessionId = request.headers.get("x-session-id")?.trim();
  if (headerSessionId) {
    return headerSessionId;
  }

  const appName = getAppName();
  const primaryName = getSessionCookieName(request);
  const cookieHeader = request.headers.get("cookie");

  return (
    readCookieFromHeader(cookieHeader, primaryName) ||
    readCookieFromHeader(cookieHeader, `__Secure-${appName}-session`) ||
    readCookieFromHeader(cookieHeader, `${appName}-session`)
  );
}

export function getLocalLoopbackSessionUrl(
  request: Request,
  explicitBasePath?: string,
): string {
  const basePath =
    explicitBasePath !== undefined
      ? explicitBasePath
      : process.env.APP_BASE_PATH ??
        process.env.NEXT_PUBLIC_BASE_PATH ??
        APP_BASE_PATH;

  let port = process.env.PORT?.trim() || "";
  if (!port) {
    try {
      port = new URL(request.url).port;
    } catch {
      port = "";
    }
  }
  const resolvedPort = port || "3000";
  return `http://127.0.0.1:${resolvedPort}${basePath}/api/auth/session`;
}
