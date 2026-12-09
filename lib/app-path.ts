const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

export function validateBasePath(basePath: string): void {
  if (basePath && !/^\/[a-z][a-z0-9-]{2,30}$/.test(basePath)) {
    throw new Error(`Invalid application base path: ${basePath}`);
  }
}

validateBasePath(BASE_PATH);

export const APP_BASE_PATH = BASE_PATH;
export const APP_NAME =
  process.env.NEXT_PUBLIC_APP_NAME ||
  (BASE_PATH ? BASE_PATH.slice(1) : "fireflow");

export function createAppPath(basePath: string) {
  validateBasePath(basePath);

  return function resolveAppPath(path: `/${string}`): string {
    if (!path.startsWith("/")) {
      throw new Error(`Application path must start with "/": ${path}`);
    }

    if (
      basePath &&
      (path === basePath || path.startsWith(`${basePath}/`))
    ) {
      throw new Error(
        `Pass an unprefixed path to appPath(); received: ${path}`,
      );
    }

    return `${basePath}${path}`;
  };
}

/**
 * Prefixes a same-application path with the deployment base path.
 *
 * Pass an unprefixed, root-relative application path:
 *   appPath("/api/items")
 *
 * Do not use this helper for external URLs.
 */
export const appPath = createAppPath(BASE_PATH);
