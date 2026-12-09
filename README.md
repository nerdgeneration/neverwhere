# Neverwhere

This is the website, addon and uploader of **Neverwhere**, a guild in World of Warcraft: Forever (EU).
The site lives at [neverwhereguild.eu](https://neverwhereguild.eu).

**This isn't useful to anyone outside the guild.** The site only lets in members of our Discord server who hold the
guild role, and the addon and uploader only talk to that site. The code is here so guildees can see exactly what the
addon records and what the uploader sends. It is not a general-purpose roster tool and is not set up to be reused by
other guilds.

If you are a guildee, you don't need anything from this repository: sign in at the site and follow
*Addon & uploader* there.

## What's here

```
WoW addon ──(SavedVariables file)──▶ Windows uploader ──HTTPS──▶ Cloudflare Worker ──▶ D1
                                                                     │  ▲
Discord ◀── bot token (members, roles) + OAuth sign-in ──────────────┘  │ websocket diffs
                                                                        ▼
                                                                  React website
```

| Folder      | What it is |
|-------------|------------|
| `addon/`    | **NeverwhereRoster** addon (Interface 16001). Records every guild member (name, level, class, rank, notes, zone, last online), inspects guild mates in range for gear/spec/item level, records your own gear, professions, recipes, attributes and talents. Addons pass each other's professions, recipes, gear and account (alt) lists along over the guild addon channel, so they reach the site through whoever runs the uploader (see below). |
| `uploader/` | **Neverwhere Uploader**, a Go tray app for Windows. Watches for WoW to exit (and for `/reload`) and uploads `NeverwhereRoster.lua`. Links to a Discord account through a browser approval page; no password or key to copy. |
| `worker/`   | Cloudflare Worker: Discord sign-in, the Discord member/role sync (cron, every 10 min), upload ingest, D1 storage, and a Durable Object that pushes row/column diffs to browsers over a websocket. |
| `web/`      | React site, served by the same Worker as static assets. |
| `tools/`    | Local test harness: a mock Discord API, a mock WoW client that runs the real addon (one client, or several sharing a guild channel), and the end-to-end test. |

## How access works

- The **first person to sign in** becomes the super user and picks the Discord server and role under *Settings*.
  Set the optional `SUPERUSER_DISCORD_ID` secret to make sure only your account can claim that.
- Everyone else must be in that server **with that role**; otherwise the sign-in answers `403 Forbidden`.
  Losing the role ends sessions, closes websockets and revokes uploader links at the next sync.
- Officer notes are only shown to the super user.

## How characters are matched to Discord members

1. Characters on the uploader's own WoW account belong to whoever linked that uploader.
2. A character whose name appears in a member's Discord name (nickname, display name or username).
3. A character on the same WoW account as one that is already matched (each addon announces which guild characters
   share its account).
4. A guild note that names another character ("alt of Thrall") shares that character's owner.
5. Anything else is listed under *Unlinked characters*; members can claim their own, the super user can assign any.

## How addons share data in game

Only a few people run the uploader, so addons carry each other's data to them. Each addon keeps "cards": per character
one for professions and recipes and one for gear, and per account one listing its guild characters. A card has a
version (when its author last changed it); the newest wins and unchanged cards are never resent.

- At login an addon sends one message: a checksum of the cards it holds, in 32 buckets.
- Where checksums differ, addons list the versions they hold in that bucket, ask for the cards they lack, and whoever
  has them answers: the author straight away, anyone else after a random pause, and only if nobody got there first.
- So a crafter and an uploader never need to be online together; any addon that met both is enough.
- Sending is capped at one message a second, pauses in combat, backs off when the game refuses a message, and relayed
  cards are limited per hour.

Cards carry recipe and item ids; the addon looks up their names before upload and the server remembers them. The
format is described at the top of `addon/NeverwhereRoster/Sync.lua` and read by `worker/src/cards.ts`.

## Local development

```sh
npm install
cp worker/.dev.vars.example worker/.dev.vars
npm run migrate:local -w worker
node tools/mock-discord.mjs &        # fake Discord on :8788
npm run dev                          # site + API on http://localhost:8787
npm run e2e                          # end-to-end test (needs an empty local DB: tools/reset-local.sh)
npm test                             # worker unit tests
node tools/addon-sim.mjs thrall      # run the addon in a mock client, print its SavedVariables
node tools/sync-sim.mjs --verbose    # several mock clients passing cards around, every message listed
```

## Deploying

No keys or tokens are kept in this repository. The Discord credentials are Cloudflare Worker secrets, and local
development uses the dummy values in `worker/.dev.vars.example` against a mock Discord.

One-time, in the [Discord developer portal](https://discord.com/developers/applications): create an application, add the
redirect `https://neverwhereguild.eu/auth/callback`, create a bot, enable the **Server Members Intent**, and invite the
bot to the server (no permissions needed).

```sh
cd worker
npx wrangler secret put DISCORD_CLIENT_ID
npx wrangler secret put DISCORD_CLIENT_SECRET
npx wrangler secret put DISCORD_BOT_TOKEN
cd .. && npm run deploy              # builds the site, applies D1 migrations, deploys the Worker
```

Then attach `neverwhereguild.eu` to the Worker as a custom domain and sign in first.
