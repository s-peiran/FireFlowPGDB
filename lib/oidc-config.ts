export const OIDC_CALLBACK_PATH = "/api/auth/oidc/callback" as const;

export function getIssuerUrl(): URL | null {
  const raw =
    process.env.OIDC_ISSUER?.trim() ||
    process.env.OIDC_ISSUER_URL?.trim() ||
    process.env.AUTH0_DOMAIN?.trim() ||
    "";
  if (!raw) {
    return null;
  }
  const withProto = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  return new URL(withProto);
}

export function getOidcClientId(): string {
  return (
    process.env.OIDC_CLIENT_ID?.trim() ||
    process.env.AUTH0_CLIENT_ID?.trim() ||
    ""
  );
}

export function getOidcClientSecret(): string {
  return (
    process.env.OIDC_CLIENT_SECRET?.trim() ||
    process.env.AUTH0_CLIENT_SECRET?.trim() ||
    ""
  );
}

export function isOidcConfigured(): boolean {
  return Boolean(getIssuerUrl() && getOidcClientId() && getOidcClientSecret());
}

export function isOidcOnly(): boolean {
  return (
    process.env.OIDC_ONLY === "true" ||
    (process.env.DEMO_MODE === "false" && isOidcConfigured())
  );
}

export function resolveCallbackPath(): `/${string}` {
  const configured = process.env.OIDC_CALLBACK_PATH?.trim();
  if (configured && configured.startsWith("/")) {
    return configured as `/${string}`;
  }
  return OIDC_CALLBACK_PATH;
}
