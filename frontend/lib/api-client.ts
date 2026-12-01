import { appPath } from "@/lib/app-path";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

let csrfTokenMemory: string | null = null;
let csrfInflight: Promise<string | null> | null = null;

export function setCsrfToken(token: string | null): void {
  csrfTokenMemory = token;
}

export function clearCsrfToken(): void {
  csrfTokenMemory = null;
}

async function ensureCsrfToken(): Promise<string | null> {
  if (csrfTokenMemory) {
    return csrfTokenMemory;
  }
  if (csrfInflight) {
    return csrfInflight;
  }

  csrfInflight = (async () => {
    try {
      const res = await fetch(appPath("/api/auth/session"), {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) {
        return null;
      }
      const data = await res.json();
      csrfTokenMemory = data.csrfToken || null;
      return csrfTokenMemory;
    } catch {
      return null;
    } finally {
      csrfInflight = null;
    }
  })();

  return csrfInflight;
}

/**
 * Wrapper around fetch for same-application API requests.
 * Expects a path already prefixed via appPath("/api/...").
 * Uses HttpOnly session cookies (no localStorage tokens) and attaches
 * the in-memory CSRF token on state-changing requests.
 */
export async function apiFetch(
  input: string,
  init: RequestInit = {},
): Promise<Response> {
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});

  if (!SAFE_METHODS.has(method)) {
    const token = await ensureCsrfToken();
    if (token) {
      headers.set("X-CSRF-Token", token);
    }
  }

  const response = await fetch(input, {
    ...init,
    method,
    credentials: "same-origin",
    headers,
  });

  if (response.status === 403 && !SAFE_METHODS.has(method)) {
    csrfTokenMemory = null;
    const refreshed = await ensureCsrfToken();
    if (refreshed) {
      headers.set("X-CSRF-Token", refreshed);
      return fetch(input, {
        ...init,
        method,
        credentials: "same-origin",
        headers,
      });
    }
  }

  return response;
}
