import fs from "fs";
import { Pool, PoolConfig, QueryResult, QueryResultRow } from "pg";

export interface QueryablePool {
  query<R extends QueryResultRow = any>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
  options?: PoolConfig & {
    ssl?: { ca?: string; rejectUnauthorized?: boolean };
  };
  end?: () => Promise<void>;
}

const globalForPg = globalThis as unknown as {
  fireflowPgPool?: QueryablePool;
};

export function stripSslModeFromUrl(raw: string): string {
  const q = raw.indexOf("?");
  if (q === -1) {
    return raw;
  }

  const kept = raw
    .slice(q + 1)
    .split("&")
    .filter((param) => param && !/^sslmode=/i.test(param));

  return kept.length ? `${raw.slice(0, q)}?${kept.join("&")}` : raw.slice(0, q);
}

const DEFAULT_DEV_DATABASE_URL =
  "postgresql://fireflow:password@localhost:5432/fireflow";

export function buildPoolConfig(
  env: NodeJS.ProcessEnv = process.env,
): PoolConfig {
  const rawConnectionString =
    env.DATABASE_URL ||
    env.POSTGRES_URL ||
    (env.NODE_ENV !== "production" ? DEFAULT_DEV_DATABASE_URL : undefined);
  const caCertPath = env.POSTGRES_SSL_CA_PATH;

  const poolOptions: PoolConfig = {
    connectionString: rawConnectionString,
  };

  if (caCertPath && rawConnectionString) {
    const ca = fs.readFileSync(caCertPath, "utf8");
    poolOptions.connectionString = stripSslModeFromUrl(rawConnectionString);
    poolOptions.ssl = {
      ca,
      rejectUnauthorized: true,
    };
  }

  return poolOptions;
}

export function getPool(): QueryablePool {
  if (!globalForPg.fireflowPgPool) {
    globalForPg.fireflowPgPool = new Pool(buildPoolConfig()) as unknown as QueryablePool;
  }
  return globalForPg.fireflowPgPool;
}

export function resetPool(customPool?: QueryablePool): void {
  globalForPg.fireflowPgPool = customPool;
}

const pool: QueryablePool = {
  query<R extends QueryResultRow = any>(text: string, values?: unknown[]) {
    return getPool().query<R>(text, values);
  },
  get options() {
    return getPool().options;
  },
};

export default pool;
