import { NextRequest, NextResponse } from "next/server";
import { hasValidOrigin } from "@/lib/origin";
import { resolveOidcLogoutUrl } from "@/lib/oidc";
import {
  getInternalApiUrl,
  getSessionCookieName,
  getSessionCookieOptions,
} from "@/lib/server-session";

export async function POST(request: NextRequest) {
  if (!hasValidOrigin(request)) {
    return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  }

  const cookieName = getSessionCookieName(request);
  const sessionId = request.cookies.get(cookieName)?.value;
  const csrfToken = request.headers.get("x-csrf-token") || "";

  if (sessionId) {
    try {
      const backendRes = await fetch(`${getInternalApiUrl()}/login/logout`, {
        method: "POST",
        headers: {
          "X-Session-Id": sessionId,
          "X-CSRF-Token": csrfToken,
        },
      });

      if (backendRes.status === 403) {
        return NextResponse.json(
          { error: "CSRF validation failed" },
          { status: 403 },
        );
      }
    } catch (error) {
      console.error("Backend logout error:", error);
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
