import { NextRequest, NextResponse } from "next/server";
import { hasValidOrigin } from "./origin";
import { lookupActiveSession, timingSafeEqualStr } from "./auth";
import {
  extractSessionId,
  getSessionCookieName,
  getSessionCookieOptions,
} from "./server-session";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export interface AuthenticatedContext {
  userId: string;
  sessionId: string;
  csrfToken: string;
}

export async function withApiAuth(
  request: NextRequest,
  handler: (ctx: AuthenticatedContext) => Promise<NextResponse>,
): Promise<NextResponse> {
  const method = request.method.toUpperCase();
  const isStateChanging = !SAFE_METHODS.has(method);

  if (isStateChanging && !hasValidOrigin(request)) {
    return NextResponse.json(
      { error: "Invalid request origin" },
      { status: 403 },
    );
  }

  const sessionId = extractSessionId(request);
  if (!sessionId) {
    return NextResponse.json(
      { error: "Authentication required" },
      { status: 401 },
    );
  }

  const csrfHeader = request.headers.get("x-csrf-token") || "";
  if (isStateChanging && !csrfHeader) {
    return NextResponse.json(
      { error: "Missing CSRF token" },
      { status: 403 },
    );
  }

  try {
    const session = await lookupActiveSession(sessionId);
    if (!session) {
      const res = NextResponse.json(
        { error: "Invalid or expired session" },
        { status: 401 },
      );
      res.cookies.set(
        getSessionCookieName(request),
        "",
        getSessionCookieOptions(request, 0),
      );
      return res;
    }

    if (isStateChanging && !timingSafeEqualStr(csrfHeader, session.csrfToken)) {
      return NextResponse.json(
        { error: "CSRF validation failed" },
        { status: 403 },
      );
    }

    return await handler({
      userId: session.userId,
      sessionId,
      csrfToken: session.csrfToken,
    });
  } catch (error) {
    console.error("API authentication/execution error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
