CREATE TABLE workspaces (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT 'home',
  template TEXT NOT NULL DEFAULT 'daily',
  position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 9007199254740991),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0, 1)),
  wallpaper_id TEXT,
  layout_json TEXT NOT NULL DEFAULT '{"version":2,"desktop":null,"mobile":null}' CHECK(json_valid(layout_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, slug),
  UNIQUE (owner_id, name_key)
);
CREATE INDEX workspaces_order ON workspaces(owner_id, position ASC, id ASC);

CREATE TABLE todos (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  search_key TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('normal', 'high')),
  due_date TEXT,
  pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0, 1)),
  completed INTEGER NOT NULL DEFAULT 0 CHECK(completed IN (0, 1)),
  completed_at TEXT,
  position INTEGER NOT NULL DEFAULT 0 CHECK(position BETWEEN 0 AND 9007199254740991),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
  PRIMARY KEY (owner_id, id)
);
CREATE INDEX todos_pending_order ON todos(owner_id, completed ASC, pinned DESC, due_date ASC, updated_at DESC, id ASC);
CREATE INDEX todos_due_date ON todos(owner_id, completed ASC, due_date ASC);
