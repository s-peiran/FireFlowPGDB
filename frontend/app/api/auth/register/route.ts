import { NextRequest, NextResponse } from "next/server";
import { hasValidOrigin } from "@/lib/origin";
import { isOidcOnly } from "@/lib/oidc-config";
import { getInternalApiUrl } from "@/lib/server-session";

export async function POST(request: NextRequest) {
  if (!hasValidOrigin(request)) {
    return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  }

  if (isOidcOnly()) {
    return NextResponse.json(
      { error: "Local registration is disabled. Please sign in with SSO." },
      { status: 403 },
    );
  }

  try {
    const body = await request.text();
    const backendRes = await fetch(`${getInternalApiUrl()}/login/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });

    const data = await backendRes.json().catch(() => ({}));
    return NextResponse.json(data, { status: backendRes.status });
  } catch (error) {
    console.error("Register route error:", error);
    return NextResponse.json({ error: "Registration failed" }, { status: 500 });
  }
}
