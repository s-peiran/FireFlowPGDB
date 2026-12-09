import { NextRequest } from "next/server";
import { initiateOidcLogin } from "../../../../../lib/oidc";

export async function GET(request: NextRequest) {
  return initiateOidcLogin(request);
}
