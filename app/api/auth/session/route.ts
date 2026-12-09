import { NextRequest, NextResponse } from "next/server";
import { lookupActiveSession } from "../../../../lib/auth";
import {
  extractSessionId,
  getSessionCookieName,
  getSessionCookieOptions,
} from "../../../../lib/server-session";

export async function GET(request: NextRequest) {
  const cookieName = getSessionCookieName(request);
  const sessionId = extractSessionId(request);

  if (!sessionId) {
    return NextResponse.json({ error: "No active session" }, { status: 401 });
  }

  try {
    const session = await lookupActiveSession(sessionId);
    if (!session) {
      const response = NextResponse.json(
        { error: "Session expired or invalid" },
        { status: 401 },
      );
      if (request.cookies.get(cookieName)?.value) {
        response.cookies.set(
          cookieName,
          "",
          getSessionCookieOptions(request, 0),
        );
      }
      return response;
    }

    return NextResponse.json(
      { authenticated: true, csrfToken: session.csrfToken },
      { status: 200 },
    );
  } catch (error) {
    console.error("Session route error:", error);
    return NextResponse.json(
      { error: "Session lookup failed" },
      { status: 500 },
    );
  }
}
