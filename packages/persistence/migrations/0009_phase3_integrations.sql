-- Upgrade Phase 2 integration tables to support Metapi, GitHub, Cloudflare, and multiple Custom HTTP connectors

CREATE TABLE service_connections_v2 (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('luyca', 'nekops', 'metapi', 'github', 'cloudflare', 'custom_http')),
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  browser_url TEXT NOT NULL,
  auth_mode TEXT NOT NULL DEFAULT 'none' CHECK(auth_mode IN ('none', 'bearer', 'header', 'mtls_cert')),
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

INSERT INTO service_connections_v2 (
  owner_id, id, provider, name, base_url, browser_url, auth_mode, config_json,
  encrypted_credentials, credential_flags_json, enabled, poll_interval_sec,
  last_sync_at, last_status, last_error, created_at, updated_at, version
)
SELECT
  owner_id, id, provider, name, base_url, browser_url, auth_mode, '{}',
  encrypted_credentials, credential_flags_json, enabled, poll_interval_sec,
  last_sync_at, last_status, last_error, created_at, updated_at, version
FROM service_connections;

CREATE TABLE service_snapshots_v2 (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('luyca', 'nekops', 'metapi', 'github', 'cloudflare', 'custom_http')),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, connection_id),
  FOREIGN KEY (owner_id, connection_id) REFERENCES service_connections_v2(owner_id, id) ON DELETE CASCADE
);

INSERT INTO service_snapshots_v2 (owner_id, connection_id, provider, payload_json, fetched_at)
SELECT owner_id, connection_id, provider, payload_json, fetched_at
FROM service_snapshots;

DROP TABLE service_snapshots;
DROP TABLE service_connections;

ALTER TABLE service_connections_v2 RENAME TO service_connections;
ALTER TABLE service_snapshots_v2 RENAME TO service_snapshots;

CREATE INDEX service_connections_provider ON service_connections(owner_id, provider, id);

CREATE TABLE inbox_items_v2 (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('luyca', 'nekops', 'metapi', 'github', 'cloudflare', 'todos', 'system')),
  dedup_key TEXT NOT NULL,
  severity TEXT NOT NULL CHECK(severity IN ('critical', 'warning', 'info', 'resolved')),
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  target_url TEXT,
  target_view TEXT CHECK(target_view IS NULL OR target_view IN ('hub-ca', 'hub-ops', 'hub-ai', 'hub-dev', 'todos')),
  read_at TEXT,
  archived_at TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, dedup_key)
);

INSERT INTO inbox_items_v2
SELECT * FROM inbox_items;

DROP TABLE inbox_items;
ALTER TABLE inbox_items_v2 RENAME TO inbox_items;
CREATE INDEX inbox_list_order ON inbox_items(owner_id, archived_at ASC, read_at ASC, last_seen_at DESC, id ASC);

CREATE TABLE resource_index_v2 (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('luyca', 'nekops', 'metapi', 'github', 'cloudflare')),
  resource_type TEXT NOT NULL CHECK(resource_type IN ('node', 'cert', 'identity', 'asset', 'monitor', 'model', 'repo', 'pr', 'zone')),
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL,
  search_key TEXT NOT NULL,
  target_url TEXT,
  target_view TEXT NOT NULL CHECK(target_view IN ('hub-ca', 'hub-ops', 'hub-ai', 'hub-dev')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, id)
);

INSERT INTO resource_index_v2
SELECT * FROM resource_index;

DROP TABLE resource_index;
ALTER TABLE resource_index_v2 RENAME TO resource_index;
CREATE INDEX resource_index_source ON resource_index(owner_id, source, resource_type);
