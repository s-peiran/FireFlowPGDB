import { NextRequest, NextResponse } from "next/server";
import {
  getInternalApiUrl,
  getSessionCookieName,
  getSessionCookieOptions,
} from "@/lib/server-session";

export async function GET(request: NextRequest) {
  const cookieName = getSessionCookieName(request);
  const sessionId = request.cookies.get(cookieName)?.value;

  if (!sessionId) {
    return NextResponse.json({ error: "No active session" }, { status: 401 });
  }

  try {
    const backendRes = await fetch(`${getInternalApiUrl()}/login/session`, {
      method: "GET",
      headers: { "X-Session-Id": sessionId },
      cache: "no-store",
    });

    if (!backendRes.ok) {
      const response = NextResponse.json(
        { error: "Session expired or invalid" },
        { status: 401 },
      );
      response.cookies.set(cookieName, "", getSessionCookieOptions(request, 0));
      return response;
    }

    const data = await backendRes.json();
    return NextResponse.json(
      { authenticated: true, csrfToken: data.csrfToken },
      { status: 200 },
    );
  } catch (error) {
    console.error("Session route error:", error);
    return NextResponse.json({ error: "Session lookup failed" }, { status: 500 });
  }
}
