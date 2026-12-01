import fs from 'fs';
import os from 'os';
import path from 'path';

function assertEqual(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function stripSslModeFromUrl(raw: string): string {
  const q = raw.indexOf('?');
  if (q === -1) {
    return raw;
  }
  const kept = raw
    .slice(q + 1)
    .split('&')
    .filter((p) => p && !/^sslmode=/i.test(p));

  return kept.length ? `${raw.slice(0, q)}?${kept.join('&')}` : raw.slice(0, q);
}

export function runPoolSslTests(): void {
  // 1. Sole sslmode parameter stripped cleanly without trailing '?'
  assertEqual(
    stripSslModeFromUrl('postgresql://fireflow:p@ss:w/rd!@fireflow-db-rw:5432/fireflow?sslmode=require'),
    'postgresql://fireflow:p@ss:w/rd!@fireflow-db-rw:5432/fireflow',
    'Strips sole sslmode while preserving raw special characters in password'
  );

  // 2. First parameter sslmode stripped while preserving subsequent parameters
  assertEqual(
    stripSslModeFromUrl('postgresql://fireflow:raw#pass@fireflow-db-rw:5432/fireflow?sslmode=verify-full&application_name=fireflow'),
    'postgresql://fireflow:raw#pass@fireflow-db-rw:5432/fireflow?application_name=fireflow',
    'Strips leading sslmode and preserves remaining query params'
  );

  // 3. Trailing sslmode stripped while preserving earlier parameters
  assertEqual(
    stripSslModeFromUrl('postgresql://fireflow:pass@fireflow-db-rw:5432/fireflow?connect_timeout=10&SSLMODE=require'),
    'postgresql://fireflow:pass@fireflow-db-rw:5432/fireflow?connect_timeout=10',
    'Strips case-insensitive SSLMODE at end of query string'
  );

  // 4. Verify pool module loads CA file and configures Pool options
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cnpg-ca-test-'));
  const caPath = path.join(tmpDir, 'ca.crt');
  const fakeCa = '-----BEGIN CERTIFICATE-----\nMIIBFAKECA==\n-----END CERTIFICATE-----\n';
  fs.writeFileSync(caPath, fakeCa, 'utf8');

  process.env.POSTGRES_SSL_CA_PATH = caPath;
  process.env.DATABASE_URL =
    'postgresql://fireflow:p@ss!word@fireflow-db-rw:5432/fireflow?sslmode=require&connect_timeout=5';

  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const pool = require('../db/pool').default;
  assertEqual(
    pool.options.connectionString,
    'postgresql://fireflow:p@ss!word@fireflow-db-rw:5432/fireflow?connect_timeout=5',
    'Pool strips sslmode from connectionString'
  );
  assertEqual(pool.options.ssl?.ca, fakeCa, 'Pool attaches CA certificate');
  assertEqual(pool.options.ssl?.rejectUnauthorized, true, 'Pool enforces rejectUnauthorized: true');

  fs.rmSync(tmpDir, { recursive: true, force: true });
}

if (require.main === module) {
  runPoolSslTests();
  console.log('All CNPG Pool SSL tests passed.');
}
