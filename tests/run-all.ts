import { runPoolSslTests } from "./pool.test";
import { runSubpathAndOriginTests } from "./origin.test";
import {
  runF5ApmEdgeCaseTests,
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

  await runF5ApmEdgeCaseTests();
  console.log("PASS: F5 APM edge cases (NPD host, JWT/sub-less userinfo, basic auth)");
}

main().catch((error) => {
  console.error("Test suite failed:", error);
  process.exit(1);
});
