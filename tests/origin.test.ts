import { appBase, appUrl, expectedOrigin, hasValidOrigin } from "../lib/origin";
import { createAppPath, validateBasePath } from "../lib/app-path";

function assertEqual(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${String(expected)}, got ${String(actual)}`,
    );
  }
}

function assertThrows(fn: () => unknown, message: string): void {
  let threw = false;
  try {
    fn();
  } catch {
    threw = true;
  }
  if (!threw) {
    throw new Error(`Expected function to throw: ${message}`);
  }
}

export function runSubpathAndOriginTests(): void {
  const prevBasePath = process.env.APP_BASE_PATH;
  const prevPublicOrigin = process.env.APP_PUBLIC_ORIGIN;
  const prevBaseUrl = process.env.APP_BASE_URL;

  try {
    // 1. appPath validation & prefixing
    const prefixFireflow = createAppPath("/fireflow");
    assertEqual(
      prefixFireflow("/api/users"),
      "/fireflow/api/users",
      "appPath prefixes subpath",
    );
    assertEqual(
      prefixFireflow("/api/auth/oidc/callback"),
      "/fireflow/api/auth/oidc/callback",
      "appPath prefixes fixed OIDC callback path",
    );
    assertThrows(
      () => prefixFireflow("/fireflow/api/users"),
      "appPath rejects already-prefixed path",
    );
    assertThrows(
      () => validateBasePath("fireflow"),
      "validateBasePath rejects missing slash",
    );
    assertThrows(
      () => validateBasePath("/UPPERCASE"),
      "validateBasePath rejects uppercase",
    );

    // 2. Host header vs bind address when APP_PUBLIC_ORIGIN / APP_BASE_URL unset
    delete process.env.APP_PUBLIC_ORIGIN;
    delete process.env.APP_BASE_URL;
    process.env.APP_BASE_PATH = "/fireflow";

    const spoofedBindReq = new Request("http://0.0.0.0:3000/fireflow/goals", {
      headers: { host: "localhost:3000", origin: "http://localhost:3000" },
    });
    assertEqual(
      appBase(spoofedBindReq),
      "http://localhost:3000/fireflow",
      "appBase uses Host header over bind address when public origin unset",
    );
    assertEqual(
      appUrl(spoofedBindReq, "/login").toString(),
      "http://localhost:3000/fireflow/login",
      "appUrl preserves basePath on redirects",
    );
    assertEqual(
      hasValidOrigin(spoofedBindReq),
      true,
      "hasValidOrigin accepts matching origin",
    );

    // 3. APP_BASE_URL / APP_PUBLIC_ORIGIN precedence over spoofed Host header
    process.env.APP_BASE_URL = "https://apps.npd.ngine.htd.gov.sg/fireflow";
    const untrustedHostReq = new Request(
      "http://0.0.0.0:3000/fireflow/api/users",
      {
        headers: {
          host: "evil.example.com",
          origin: "https://evil.example.com",
        },
      },
    );
    assertEqual(
      appBase(untrustedHostReq),
      "https://apps.npd.ngine.htd.gov.sg/fireflow",
      "APP_BASE_URL overrides spoofed Host header and preserves basePath",
    );
    assertEqual(
      expectedOrigin(untrustedHostReq),
      "https://apps.npd.ngine.htd.gov.sg",
      "expectedOrigin extracts origin without subpath",
    );
    assertEqual(
      hasValidOrigin(untrustedHostReq),
      false,
      "hasValidOrigin rejects cross-origin requests",
    );
  } finally {
    if (prevBasePath === undefined) delete process.env.APP_BASE_PATH;
    else process.env.APP_BASE_PATH = prevBasePath;
    if (prevPublicOrigin === undefined) delete process.env.APP_PUBLIC_ORIGIN;
    else process.env.APP_PUBLIC_ORIGIN = prevPublicOrigin;
    if (prevBaseUrl === undefined) delete process.env.APP_BASE_URL;
    else process.env.APP_BASE_URL = prevBaseUrl;
  }
}
