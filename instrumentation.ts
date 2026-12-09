export async function register() {
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    (process.env.DATABASE_URL || process.env.POSTGRES_URL)
  ) {
    try {
      const { ensureSchema } = await import("./lib/db/schema");
      await ensureSchema();
    } catch (error) {
      console.error(
        "Database schema bootstrap deferred until first request:",
        error,
      );
    }
  }
}
