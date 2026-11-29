-- Site configuration: superuser_id, guild_id, guild_name, role_id, role_name,
-- wow_guild, roster_ts, last_sync, last_upload.
CREATE TABLE config (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Members of the configured Discord server, refreshed by the Discord sync.
CREATE TABLE members (
  id             TEXT PRIMARY KEY,
  username       TEXT NOT NULL,
  global_name    TEXT,
  nick           TEXT,
  avatar         TEXT,
  roles          TEXT NOT NULL DEFAULT '[]',
  joined_at      TEXT,
  in_role        INTEGER NOT NULL DEFAULT 0,
  main_character TEXT,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE roles (
  id       TEXT PRIMARY KEY,
  name     TEXT NOT NULL,
  color    INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0
);

-- Characters of the WoW guild, from addon uploads.
CREATE TABLE characters (
  key          TEXT PRIMARY KEY,           -- Name-Realm
  name         TEXT NOT NULL,
  realm        TEXT NOT NULL,
  level        INTEGER,
  class        TEXT,
  rank         TEXT,
  rank_index   INTEGER,
  note         TEXT NOT NULL DEFAULT '',
  officer_note TEXT NOT NULL DEFAULT '',
  zone         TEXT,
  last_online  INTEGER,
  detail       TEXT,                        -- JSON: gear, professions, spec, stats
  owner_id     TEXT,                        -- Discord member id
  owner_source TEXT,                        -- 'uploader' | 'manual'
  seen_at      INTEGER NOT NULL DEFAULT 0,  -- when an addon last saw them on the roster
  updated_at   INTEGER NOT NULL
);
CREATE INDEX characters_owner ON characters (owner_id);

CREATE TABLE sessions (
  id         TEXT PRIMARY KEY,              -- sha256 of the cookie value
  discord_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE uploader_tokens (
  id           TEXT PRIMARY KEY,            -- sha256 of the token
  discord_id   TEXT NOT NULL,
  device       TEXT,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);

-- Pending "link the uploader to my Discord account" requests.
CREATE TABLE link_codes (
  code        TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL UNIQUE,
  device      TEXT,
  expires_at  INTEGER NOT NULL,
  approved_by TEXT,
  token       TEXT
);

-- Activity log: uploads, Discord syncs, logins, configuration changes.
CREATE TABLE events (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  ts      INTEGER NOT NULL,
  kind    TEXT NOT NULL,
  actor   TEXT,
  summary TEXT NOT NULL
);
