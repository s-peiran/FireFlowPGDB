import { NextRequest, NextResponse } from "next/server";
import { hasValidOrigin } from "../../../../lib/origin";
import { initiateOidcLogin, isOidcOnly } from "../../../../lib/oidc";
import { AuthHttpError, authenticateLocalUser } from "../../../../lib/auth";
import {
  getSessionCookieName,
  getSessionCookieOptions,
} from "../../../../lib/server-session";

export async function GET(request: NextRequest) {
  return initiateOidcLogin(request);
}

export async function POST(request: NextRequest) {
  if (!hasValidOrigin(request)) {
    return NextResponse.json(
      { error: "Invalid request origin" },
      { status: 403 },
    );
  }

  if (isOidcOnly()) {
    return NextResponse.json(
      { error: "Password login is disabled. Please sign in with SSO." },
      { status: 403 },
    );
  }

  try {
    const body = await request.json().catch(() => ({}));
    const session = await authenticateLocalUser(body);

    const response = NextResponse.json(
      {
        message: "Login successful",
        csrfToken: session.csrfToken,
      },
      { status: 200 },
    );

    response.cookies.set(
      getSessionCookieName(request),
      session.sessionId,
      getSessionCookieOptions(request, Number(session.maxAgeSeconds) || 3600),
    );

    return response;
  } catch (error) {
    if (error instanceof AuthHttpError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error("Login route error:", error);
    return NextResponse.json({ error: "Login failed" }, { status: 500 });
  }
}
