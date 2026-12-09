import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { appUrl } from "./lib/origin";
import { isOidcOnly } from "./lib/oidc-config";
import {
  getLocalLoopbackSessionUrl,
  getSessionCookieName,
  getSessionCookieOptions,
} from "./lib/server-session";

const PUBLIC_EXACT_PATHS = new Set([
  "/login",
  "/sign-up",
  "/api/health",
  "/api/auth/login",
  "/api/auth/oidc/login",
  "/api/auth/oidc/callback",
  "/api/auth/callback",
  "/api/auth/register",
  "/Fireflow.svg",
  "/login.jpg",
  "/login-bg.jpg",
  "/placeholder.svg",
  "/favicon.ico",
]);

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname === "/sign-up" && isOidcOnly()) {
    return NextResponse.redirect(appUrl(request, "/login"));
  }

  if (
    PUBLIC_EXACT_PATHS.has(pathname) ||
    pathname.startsWith("/_next/") ||
    pathname === "/_next"
  ) {
    return NextResponse.next();
  }

  // Let /api/* route handlers return proper JSON 401/403 instead of HTML redirects
  if (pathname.startsWith("/api/")) {
    return NextResponse.next();
  }

  const cookieName = getSessionCookieName(request);
  const sessionId = request.cookies.get(cookieName)?.value;
  if (!sessionId) {
    return NextResponse.redirect(appUrl(request, "/login"));
  }

  try {
    const sessionCheckUrl = getLocalLoopbackSessionUrl(
      request,
      request.nextUrl.basePath || undefined,
    );
    const res = await fetch(sessionCheckUrl, {
      method: "GET",
      headers: {
        "X-Session-Id": sessionId,
      },
      cache: "no-store",
    });

    if (!res.ok) {
      const redirectRes = NextResponse.redirect(appUrl(request, "/login"));
      redirectRes.cookies.set(
        cookieName,
        "",
        getSessionCookieOptions(request, 0),
      );
      return redirectRes;
    }

    return NextResponse.next();
  } catch (error) {
    console.error("Error validating session:", error);
    return NextResponse.redirect(appUrl(request, "/login"));
  }
}
