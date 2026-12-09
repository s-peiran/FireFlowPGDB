import { NextResponse } from "next/server";
import { APP_BASE_PATH } from "../../../lib/app-path";
import { getAppName } from "../../../lib/server-session";

export async function GET() {
  const app = getAppName();
  const basePath = process.env.APP_BASE_PATH || APP_BASE_PATH || `/${app}`;

  return NextResponse.json(
    {
      status: "ok",
      app,
      basePath,
    },
    { status: 200 },
  );
}
