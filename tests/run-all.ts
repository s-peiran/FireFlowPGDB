import { runPoolSslTests } from "./pool.test";
import { runSubpathAndOriginTests } from "./origin.test";
import {
  runOidcIntegrationTests,
  runPlatformIdpClaimTests,
} from "./oidc.test";

async function main() {
  await runPoolSslTests();
  console.log("PASS: CNPG Pool SSL tests");

  runSubpathAndOriginTests();
  console.log("PASS: Subpath & Origin validation tests");

  await runOidcIntegrationTests();
  console.log("PASS: Single-port OIDC (OIDC_ISSUER + /api/auth/oidc/callback) & API auth tests");

  await runPlatformIdpClaimTests();
  console.log("PASS: F5 platform IdP claims (userinfo fallback, no email_verified)");
}

main().catch((error) => {
  console.error("Test suite failed:", error);
  process.exit(1);
});
