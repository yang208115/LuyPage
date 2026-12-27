CREATE TABLE service_connections (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('luyca', 'nekops')),
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  browser_url TEXT NOT NULL,
  auth_mode TEXT NOT NULL DEFAULT 'none' CHECK(auth_mode IN ('none', 'bearer', 'mtls_cert')),
  encrypted_credentials TEXT,
  credential_flags_json TEXT NOT NULL DEFAULT '{"bearerToken":false,"clientCert":false,"caCert":false}' CHECK(json_valid(credential_flags_json)),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
  poll_interval_sec INTEGER NOT NULL DEFAULT 120 CHECK(poll_interval_sec BETWEEN 30 AND 86400),
  last_sync_at TEXT,
  last_status TEXT NOT NULL DEFAULT 'idle' CHECK(last_status IN ('idle', 'ok', 'degraded', 'error')),
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, provider)
);

CREATE TABLE service_snapshots (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, provider),
  FOREIGN KEY (owner_id, connection_id) REFERENCES service_connections(owner_id, id) ON DELETE CASCADE
);

CREATE TABLE inbox_items (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('luyca', 'nekops', 'todos', 'system')),
  dedup_key TEXT NOT NULL,
  severity TEXT NOT NULL CHECK(severity IN ('critical', 'warning', 'info', 'resolved')),
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  target_url TEXT,
  target_view TEXT CHECK(target_view IS NULL OR target_view IN ('hub-ca', 'hub-ops', 'todos')),
  read_at TEXT,
  archived_at TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, dedup_key)
);
CREATE INDEX inbox_list_order ON inbox_items(owner_id, archived_at ASC, read_at ASC, last_seen_at DESC, id ASC);

CREATE TABLE resource_index (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('luyca', 'nekops')),
  resource_type TEXT NOT NULL CHECK(resource_type IN ('node', 'cert', 'identity', 'asset', 'monitor')),
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL,
  search_key TEXT NOT NULL,
  target_url TEXT,
  target_view TEXT NOT NULL CHECK(target_view IN ('hub-ca', 'hub-ops')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, id)
);
CREATE INDEX resource_index_source ON resource_index(owner_id, source, resource_type);
