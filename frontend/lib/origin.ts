import { APP_BASE_PATH, createAppPath } from "@/lib/app-path";

function resolveBasePath(): string {
  return (
    process.env.APP_BASE_PATH ??
    process.env.NEXT_PUBLIC_BASE_PATH ??
    APP_BASE_PATH
  );
}

export function appBase(request: Request): string {
  const basePath = resolveBasePath();
  const configuredPublicUrl =
    process.env.APP_PUBLIC_ORIGIN ||
    process.env.APP_BASE_URL ||
    process.env.APP_PUBLIC_URL;

  if (configuredPublicUrl) {
    return `${new URL(configuredPublicUrl).origin}${basePath}`;
  }

  const url = new URL(request.url);
  return `${url.protocol}//${request.headers.get("host") || url.host}${basePath}`;
}

export function appUrl(request: Request, path: `/${string}`): URL {
  const basePath = resolveBasePath();
  const prefixer = createAppPath(basePath);
  const origin = new URL(appBase(request)).origin;
  return new URL(prefixer(path), origin);
}

export function expectedOrigin(request: Request): string {
  return new URL(appBase(request)).origin;
}

export function hasValidOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) {
    return false;
  }
  return origin === expectedOrigin(request);
}
