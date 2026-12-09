import { NextRequest } from "next/server";
import { handleOidcCallback } from "../../../../../lib/oidc";

export async function GET(request: NextRequest) {
  return handleOidcCallback(request);
}
