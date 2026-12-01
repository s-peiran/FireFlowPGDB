import fs from 'fs';
import path from 'path';
import { Pool, PoolConfig } from 'pg';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const rawConnectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
const caCertPath = process.env.POSTGRES_SSL_CA_PATH;

const poolOptions: PoolConfig = {
  connectionString: rawConnectionString,
};

if (caCertPath && rawConnectionString) {
  const ca = fs.readFileSync(caCertPath, 'utf8');
  const q = rawConnectionString.indexOf('?');

  poolOptions.connectionString =
    q === -1
      ? rawConnectionString
      : (() => {
          const kept = rawConnectionString
            .slice(q + 1)
            .split('&')
            .filter((p) => p && !/^sslmode=/i.test(p));

          return kept.length
            ? `${rawConnectionString.slice(0, q)}?${kept.join('&')}`
            : rawConnectionString.slice(0, q);
        })();

  poolOptions.ssl = {
    ca,
    rejectUnauthorized: true,
  };
}

const pool = new Pool(poolOptions);

export default pool;
