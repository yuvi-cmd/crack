// Bcore activation schema — self-contained, idempotent D1 migrations.
//
// The Bcore system is deliberately separate from MAK/2: seconds-based
// activation keys, strict canonical JSON, X25519 box requests and a
// double-encrypted response (outer box + inner secretbox keyed by `sk`).

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS bcore_settings (
  setting_key   TEXT PRIMARY KEY,
  setting_value TEXT NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS bcore_server_keys (
  key_id          TEXT PRIMARY KEY,
  algorithm       TEXT NOT NULL DEFAULT 'X25519+ED25519',
  public_key      TEXT NOT NULL,
  secret_key      TEXT NOT NULL,
  sign_public_key TEXT NOT NULL,
  sign_secret_key TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at      INTEGER NOT NULL,
  retired_at      INTEGER
);
CREATE INDEX IF NOT EXISTS idx_bcore_server_keys_status ON bcore_server_keys(status, created_at);

CREATE TABLE IF NOT EXISTS bcore_keys (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  activation_key  TEXT NOT NULL UNIQUE,
  label           TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'ACTIVE',
  duration_days   INTEGER,
  expires_at      INTEGER,
  max_packages    INTEGER NOT NULL DEFAULT 1,
  max_app_names   INTEGER NOT NULL DEFAULT 1,
  signature_bind  INTEGER NOT NULL DEFAULT 1,
  notes           TEXT NOT NULL DEFAULT '',
  created_by      INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  last_used_at    INTEGER,
  activation_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_bcore_keys_status ON bcore_keys(status);
CREATE INDEX IF NOT EXISTS idx_bcore_keys_expiry ON bcore_keys(expires_at);

CREATE TABLE IF NOT EXISTS bcore_bindings (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  key_id        INTEGER NOT NULL,
  package_name  TEXT NOT NULL,
  app_name      TEXT NOT NULL,
  cert_sha256   TEXT NOT NULL DEFAULT '',
  first_seen    INTEGER NOT NULL,
  last_seen     INTEGER NOT NULL,
  UNIQUE(key_id, package_name, app_name)
);
CREATE INDEX IF NOT EXISTS idx_bcore_bindings_key ON bcore_bindings(key_id);
CREATE INDEX IF NOT EXISTS idx_bcore_bindings_package ON bcore_bindings(package_name);

CREATE TABLE IF NOT EXISTS bcore_logs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  key_id        INTEGER,
  key_hint      TEXT NOT NULL DEFAULT '',
  package_name  TEXT NOT NULL DEFAULT '',
  app_name      TEXT NOT NULL DEFAULT '',
  cert_sha256   TEXT NOT NULL DEFAULT '',
  result        TEXT NOT NULL DEFAULT 'INFO',
  code          TEXT NOT NULL DEFAULT '',
  message       TEXT NOT NULL DEFAULT '',
  ip_hash       TEXT NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bcore_logs_key ON bcore_logs(key_id);
CREATE INDEX IF NOT EXISTS idx_bcore_logs_created ON bcore_logs(created_at);
`;

// The first deployed Bcore attempt used a completely different `bcore_keys`
// shape (`sdk_key`, `pkg_limit`, ...). `CREATE TABLE IF NOT EXISTS` cannot
// repair that, so retire any incompatible table before SCHEMA runs. Rows are
// preserved under `*_legacy_v1` names; the new tables are created empty.
async function bcoreColumns(db, table) {
  try {
    const result = await db.prepare('PRAGMA table_info(' + table + ')').all();
    return (result.results || []).map((row) => String(row.name));
  } catch {
    return [];
  }
}

async function retireBcoreTable(db, table, required, legacyName) {
  const columns = await bcoreColumns(db, table);
  if (!columns.length) return;
  if (required.every((column) => columns.includes(column))) return;
  await db.prepare('DROP TABLE IF EXISTS ' + legacyName).run().catch(() => {});
  await db.prepare('ALTER TABLE ' + table + ' RENAME TO ' + legacyName).run();
}

export async function migrateBcoreSchema(db) {
  await retireBcoreTable(db, 'bcore_keys', [
    'activation_key', 'label', 'status', 'max_packages', 'max_app_names',
    'signature_bind', 'notes', 'created_at', 'updated_at',
  ], 'bcore_keys_legacy_v1');
  await retireBcoreTable(db, 'bcore_bindings', [
    'key_id', 'package_name', 'app_name', 'cert_sha256', 'first_seen', 'last_seen',
  ], 'bcore_bindings_legacy_v1');
  await retireBcoreTable(db, 'bcore_logs', [
    'key_id', 'key_hint', 'package_name', 'app_name', 'result', 'code',
    'message', 'created_at',
  ], 'bcore_logs_legacy_v1');
  // `bcore_key_bindings` belongs to the retired design and is intentionally
  // left untouched. It is not referenced by the Bcore/1 code.
}
