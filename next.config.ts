import type { NextConfig } from "next";

const DEFAULT_PRODUCTION_BASE_PATH = "/fireflow";

const basePath =
  process.env.NEXT_PUBLIC_BASE_PATH !== undefined
    ? process.env.NEXT_PUBLIC_BASE_PATH
    : process.env.APP_BASE_PATH !== undefined
      ? process.env.APP_BASE_PATH
      : process.env.NODE_ENV === "production"
        ? DEFAULT_PRODUCTION_BASE_PATH
        : "";

if (process.env.NODE_ENV === "production" && !basePath) {
  throw new Error("NEXT_PUBLIC_BASE_PATH must be set for a production build");
}

if (basePath && !/^\/[a-z][a-z0-9-]{2,30}$/.test(basePath)) {
  throw new Error(`Invalid NEXT_PUBLIC_BASE_PATH: ${basePath}`);
}

const appName =
  process.env.APP_NAME ||
  process.env.NEXT_PUBLIC_APP_NAME ||
  (basePath ? basePath.slice(1) : "fireflow");

const nextConfig: NextConfig = {
  basePath,
  output: "standalone",
  serverExternalPackages: ["pg"],
  images: {
    unoptimized: true,
  },
  env: {
    NEXT_PUBLIC_BASE_PATH: basePath,
    NEXT_PUBLIC_APP_NAME: appName,
  },
};

export default nextConfig;
