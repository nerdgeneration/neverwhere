#!/bin/sh
# Empty the local development database (safe while `wrangler dev` is running).
cd "$(dirname "$0")/../worker" && npx wrangler d1 execute neverwhere --local --command \
  "DELETE FROM config; DELETE FROM members; DELETE FROM roles; DELETE FROM characters; DELETE FROM recipes; DELETE FROM accounts; DELETE FROM names; DELETE FROM sessions; DELETE FROM uploader_tokens; DELETE FROM link_codes; DELETE FROM events;" >/dev/null
