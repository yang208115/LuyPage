-- Add database-backed sync ordering fences (instance_uid + sync_seq), server-mounted mtls_workload auth_mode,
-- and explicit manual vs auto archive reason tracking on inbox_items.

CREATE TABLE service_connections_v3 (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  instance_uid TEXT NOT NULL,
  sync_seq INTEGER NOT NULL DEFAULT 0 CHECK(sync_seq >= 0),
  provider TEXT NOT NULL CHECK(provider IN ('luyca', 'nekops', 'metapi', 'github', 'cloudflare', 'custom_http')),
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  browser_url TEXT NOT NULL,
  auth_mode TEXT NOT NULL DEFAULT 'none' CHECK(auth_mode IN ('none', 'bearer', 'header', 'mtls_workload', 'mtls_cert')),
  config_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(config_json)),
  encrypted_credentials TEXT,
  credential_flags_json TEXT NOT NULL DEFAULT '{"bearerToken":false,"customHeader":false,"clientCert":false,"caCert":false}' CHECK(json_valid(credential_flags_json)),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
  poll_interval_sec INTEGER NOT NULL DEFAULT 120 CHECK(poll_interval_sec BETWEEN 30 AND 86400),
  last_sync_at TEXT,
  last_status TEXT NOT NULL DEFAULT 'idle' CHECK(last_status IN ('idle', 'ok', 'degraded', 'error')),
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
  PRIMARY KEY (owner_id, id)
);

INSERT INTO service_connections_v3 (
  owner_id, id, instance_uid, sync_seq, provider, name, base_url, browser_url, auth_mode, config_json,
  encrypted_credentials, credential_flags_json, enabled, poll_interval_sec,
  last_sync_at, last_status, last_error, created_at, updated_at, version
)
SELECT
  owner_id,
  id,
  'inst-' || id || '-v' || version,
  0,
  provider,
  name,
  base_url,
  browser_url,
  auth_mode,
  config_json,
  encrypted_credentials,
  credential_flags_json,
  enabled,
  poll_interval_sec,
  last_sync_at,
  last_status,
  last_error,
  created_at,
  updated_at,
  version
FROM service_connections;

CREATE TABLE service_snapshots_v3 (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('luyca', 'nekops', 'metapi', 'github', 'cloudflare', 'custom_http')),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, connection_id),
  FOREIGN KEY (owner_id, connection_id) REFERENCES service_connections_v3(owner_id, id) ON DELETE CASCADE
);

INSERT INTO service_snapshots_v3 (owner_id, connection_id, provider, payload_json, fetched_at)
SELECT owner_id, connection_id, provider, payload_json, fetched_at
FROM service_snapshots;

DROP TABLE service_snapshots;
DROP TABLE service_connections;

ALTER TABLE service_connections_v3 RENAME TO service_connections;
ALTER TABLE service_snapshots_v3 RENAME TO service_snapshots;

CREATE INDEX service_connections_provider ON service_connections(owner_id, provider, id);

ALTER TABLE inbox_items
  ADD COLUMN archived_reason TEXT CHECK(archived_reason IS NULL OR archived_reason IN ('manual', 'auto'));

UPDATE inbox_items
SET archived_reason = CASE WHEN severity = 'resolved' THEN 'auto' ELSE 'manual' END
WHERE archived_at IS NOT NULL AND archived_reason IS NULL;
