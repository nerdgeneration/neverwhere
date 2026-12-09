-- What recipe (spell) and item ids are called. Addons pass each other ids
-- only; names are learned from uploads and reused for everyone.
CREATE TABLE names (
  kind TEXT NOT NULL,              -- 's' recipe (spell) | 'i' item
  id   INTEGER NOT NULL,
  name TEXT NOT NULL,
  item INTEGER,                    -- for a recipe: the item it makes, when known
  PRIMARY KEY (kind, id)
);

-- Characters that share a WoW account, as announced by that account's addon.
CREATE TABLE accounts (
  id    TEXT PRIMARY KEY,          -- random id the addon made up for the account
  chars TEXT NOT NULL,             -- JSON array of character keys
  ts    INTEGER NOT NULL
);
