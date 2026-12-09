import { NextRequest, NextResponse } from "next/server";
import { hasValidOrigin } from "../../../../lib/origin";
import { isOidcOnly } from "../../../../lib/oidc-config";
import { AuthHttpError, registerLocalUser } from "../../../../lib/auth";

export async function POST(request: NextRequest) {
  if (!hasValidOrigin(request)) {
    return NextResponse.json(
      { error: "Invalid request origin" },
      { status: 403 },
    );
  }

  if (isOidcOnly()) {
    return NextResponse.json(
      { error: "Local registration is disabled. Please sign in with SSO." },
      { status: 403 },
    );
  }

  try {
    const body = await request.json().catch(() => ({}));
    await registerLocalUser(body);
    return NextResponse.json(
      { message: "User registered successfully" },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof AuthHttpError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error("Register route error:", error);
    return NextResponse.json({ error: "Registration failed" }, { status: 500 });
  }
}
