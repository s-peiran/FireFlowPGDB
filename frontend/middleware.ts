import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { appUrl } from "@/lib/origin";
import { isOidcOnly } from "@/lib/oidc-config";
import {
  getInternalApiUrl,
  getSessionCookieName,
} from "@/lib/server-session";

const PUBLIC_EXACT_PATHS = new Set([
  "/login",
  "/sign-up",
  "/api/health",
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/callback",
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
    pathname.startsWith("/api/auth/callback/") ||
    pathname.startsWith("/_next/") ||
    pathname === "/_next"
  ) {
    return NextResponse.next();
  }

  // Let /api/* route handlers return proper JSON 401/403 instead of HTML redirects
  if (pathname.startsWith("/api/")) {
    return NextResponse.next();
  }

  const sessionId = request.cookies.get(getSessionCookieName(request))?.value;
  if (!sessionId) {
    return NextResponse.redirect(appUrl(request, "/login"));
  }

  try {
    const res = await fetch(`${getInternalApiUrl()}/login/session`, {
      method: "GET",
      headers: {
        "X-Session-Id": sessionId,
      },
      cache: "no-store",
    });

    if (!res.ok) {
      return NextResponse.redirect(appUrl(request, "/login"));
    }

    return NextResponse.next();
  } catch (error) {
    console.error("Error validating session:", error);
    return NextResponse.redirect(appUrl(request, "/login"));
  }
}
