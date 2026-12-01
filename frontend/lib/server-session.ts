import { APP_BASE_PATH, APP_NAME } from "@/lib/app-path";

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

export function getSessionCookieOptions(request: Request, maxAgeSeconds: number) {
  return {
    httpOnly: true,
    secure: isHttpsRequest(request),
    sameSite: "lax" as const,
    path: getCookieBasePath(),
    maxAge: maxAgeSeconds,
  };
}

export function getInternalApiUrl(): string {
  return process.env.INTERNAL_API_URL || "http://localhost:5100";
}
