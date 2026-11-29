-- What a character can make with each profession, as read by its own
-- player's addon when they open the profession window.
CREATE TABLE recipes (
  character_key TEXT NOT NULL,
  profession    TEXT NOT NULL,
  rank          INTEGER,
  ts            INTEGER NOT NULL,           -- when the addon read the list
  items         TEXT NOT NULL,              -- JSON: [{ name, id?, item? }]
  PRIMARY KEY (character_key, profession)
);
