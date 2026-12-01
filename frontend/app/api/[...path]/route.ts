import { NextRequest, NextResponse } from "next/server";
import { hasValidOrigin } from "@/lib/origin";
import {
  getInternalApiUrl,
  getSessionCookieName,
  getSessionCookieOptions,
} from "@/lib/server-session";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

async function proxyApiRequest(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<NextResponse> {
  const method = request.method.toUpperCase();

  if (!SAFE_METHODS.has(method) && !hasValidOrigin(request)) {
    return NextResponse.json(
      { error: "Invalid request origin" },
      { status: 403 },
    );
  }

  const cookieName = getSessionCookieName(request);
  const sessionId = request.cookies.get(cookieName)?.value;
  if (!sessionId) {
    return NextResponse.json(
      { error: "Authentication required" },
      { status: 401 },
    );
  }

  if (!SAFE_METHODS.has(method) && !request.headers.get("x-csrf-token")) {
    return NextResponse.json(
      { error: "Missing CSRF token" },
      { status: 403 },
    );
  }

  const { path } = await context.params;
  const subPath = path.map((segment) => encodeURIComponent(segment)).join("/");
  const search = request.nextUrl.search || "";
  const targetUrl = `${getInternalApiUrl()}/api/${subPath}${search}`;

  const upstreamHeaders = new Headers();
  upstreamHeaders.set("X-Session-Id", sessionId);

  const csrfToken = request.headers.get("x-csrf-token");
  if (csrfToken) {
    upstreamHeaders.set("X-CSRF-Token", csrfToken);
  }

  let body: string | undefined;
  if (!SAFE_METHODS.has(method)) {
    const rawBody = await request.text();
    if (rawBody.length > 0) {
      body = rawBody;
      upstreamHeaders.set(
        "Content-Type",
        request.headers.get("content-type") || "application/json",
      );
    }
  }

  try {
    const backendRes = await fetch(targetUrl, {
      method,
      headers: upstreamHeaders,
      body,
      cache: "no-store",
    });

    const responseText = await backendRes.text();
    const responseHeaders = new Headers();
    const contentType = backendRes.headers.get("content-type");
    if (contentType) {
      responseHeaders.set("Content-Type", contentType);
    }

    const nextRes = new NextResponse(responseText, {
      status: backendRes.status,
      headers: responseHeaders,
    });

    if (
      backendRes.status === 401 ||
      (method === "DELETE" && subPath === "users/delete" && backendRes.ok)
    ) {
      nextRes.cookies.set(cookieName, "", getSessionCookieOptions(request, 0));
    }

    return nextRes;
  } catch (error) {
    console.error(`API proxy error for ${method} /api/${subPath}:`, error);
    return NextResponse.json(
      { error: "Upstream API request failed" },
      { status: 502 },
    );
  }
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
) {
  return proxyApiRequest(request, context);
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
) {
  return proxyApiRequest(request, context);
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
) {
  return proxyApiRequest(request, context);
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
) {
  return proxyApiRequest(request, context);
}
