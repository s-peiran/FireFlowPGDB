import { NextRequest, NextResponse } from "next/server";
import { hasValidOrigin } from "@/lib/origin";
import { initiateOidcLogin, isOidcOnly } from "@/lib/oidc";
import {
  getInternalApiUrl,
  getSessionCookieName,
  getSessionCookieOptions,
} from "@/lib/server-session";

export async function GET(request: NextRequest) {
  const provider = request.nextUrl.searchParams.get("provider") || undefined;
  return initiateOidcLogin(request, provider);
}

export async function POST(request: NextRequest) {
  if (!hasValidOrigin(request)) {
    return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  }

  if (isOidcOnly()) {
    return NextResponse.json(
      { error: "Password login is disabled. Please sign in with SSO." },
      { status: 403 },
    );
  }

  try {
    const body = await request.text();
    const backendRes = await fetch(`${getInternalApiUrl()}/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });

    const data = await backendRes.json().catch(() => ({}));
    if (!backendRes.ok || !data.sessionId) {
      return NextResponse.json(
        { error: data.error || "Invalid credentials" },
        { status: backendRes.status || 401 },
      );
    }

    const response = NextResponse.json(
      {
        message: "Login successful",
        csrfToken: data.csrfToken,
      },
      { status: 200 },
    );

    response.cookies.set(
      getSessionCookieName(request),
      data.sessionId,
      getSessionCookieOptions(request, Number(data.maxAgeSeconds) || 3600),
    );

    return response;
  } catch (error) {
    console.error("Login route error:", error);
    return NextResponse.json({ error: "Login failed" }, { status: 500 });
  }
}
