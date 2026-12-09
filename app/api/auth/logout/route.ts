import { NextRequest, NextResponse } from "next/server";
import { hasValidOrigin } from "../../../../lib/origin";
import { resolveOidcLogoutUrl } from "../../../../lib/oidc";
import { AuthHttpError, destroySessionWithCsrf } from "../../../../lib/auth";
import {
  extractSessionId,
  getSessionCookieName,
  getSessionCookieOptions,
} from "../../../../lib/server-session";

export async function POST(request: NextRequest) {
  if (!hasValidOrigin(request)) {
    return NextResponse.json(
      { error: "Invalid request origin" },
      { status: 403 },
    );
  }

  const cookieName = getSessionCookieName(request);
  const sessionId = extractSessionId(request);
  const csrfToken = request.headers.get("x-csrf-token") || "";

  if (sessionId) {
    try {
      await destroySessionWithCsrf(sessionId, csrfToken);
    } catch (error) {
      if (error instanceof AuthHttpError) {
        return NextResponse.json(
          { error: error.message },
          { status: error.status },
        );
      }
      console.error("Session logout error:", error);
    }
  }

  const logoutUrl = await resolveOidcLogoutUrl(request);
  const response = NextResponse.json(
    { message: "Logout successful", logoutUrl },
    { status: 200 },
  );
  response.cookies.set(cookieName, "", getSessionCookieOptions(request, 0));
  return response;
}
