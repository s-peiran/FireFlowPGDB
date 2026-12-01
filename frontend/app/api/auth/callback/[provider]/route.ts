import { NextRequest } from "next/server";
import { handleOidcCallback } from "@/lib/oidc";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ provider: string }> },
) {
  const { provider } = await context.params;
  return handleOidcCallback(request, provider);
}
