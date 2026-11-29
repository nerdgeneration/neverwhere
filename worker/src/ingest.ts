// Takes a NeverwhereRoster SavedVariables file from the uploader app and
// merges it into the database. Several people upload overlapping views of
// the same guild, so every piece of data carries the time it was observed
// and the newest observation wins.

import { getConfig, loadView, logEvent, now, runAll, setConfigStmt } from "./db";
import { broadcast } from "./hub";
import { mergeDetail, sanitizeDetail, sanitizeRecipes } from "./detail";
import { asObject, num, parseSavedVariables, str, type LuaObject } from "./lua";
import type { CharacterDetail, CharacterRow, Env, RecipeRow } from "./types";
import { diffViews } from "./view";

export class UploadError extends Error {}

export interface UploadResult {
  ok: true;
  guilds: number;
  members: number;
  changed: number;
}

function parseDetail(json: string | null): CharacterDetail | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as CharacterDetail;
  } catch {
    return null;
  }
}

const COLUMNS = [
  "key",
  "name",
  "realm",
  "level",
  "class",
  "rank",
  "rank_index",
  "note",
  "officer_note",
  "zone",
  "last_online",
  "detail",
  "owner_id",
  "owner_source",
  "seen_at",
  "updated_at",
] as const;

function upsert(env: Env, row: CharacterRow): D1PreparedStatement {
  const cols = COLUMNS.join(", ");
  const marks = COLUMNS.map(() => "?").join(", ");
  const updates = COLUMNS.filter((c) => c !== "key")
    .map((c) => `${c} = excluded.${c}`)
    .join(", ");
  return env.DB.prepare(`INSERT INTO characters (${cols}) VALUES (${marks}) ON CONFLICT (key) DO UPDATE SET ${updates}`).bind(
    ...COLUMNS.map((c) => row[c] ?? null),
  );
}

function sameRow(a: CharacterRow, b: CharacterRow): boolean {
  return COLUMNS.every((c) => c === "updated_at" || c === "seen_at" || (a[c] ?? null) === (b[c] ?? null));
}

/** Did anything a detail page shows change (beyond the grid columns)? */
function sameSheet(a: CharacterRow, b: CharacterRow): boolean {
  return a.detail === b.detail && a.zone === b.zone && a.rank === b.rank && a.officer_note === b.officer_note && a.last_online === b.last_online;
}

export async function ingestUpload(env: Env, uploaderId: string, uploaderName: string, text: string): Promise<UploadResult> {
  let root: LuaObject;
  try {
    root = asObject(parseSavedVariables(text).NeverwhereRosterDB);
  } catch (e) {
    throw new UploadError(`Could not read the SavedVariables file: ${(e as Error).message}`);
  }
  if (num(root.schema) !== 1) throw new UploadError("Unsupported NeverwhereRoster data version. Update the addon.");

  const clock = now();
  const guilds = asObject(root.guilds);
  const guildKeys = Object.keys(guilds);
  const cfg = await getConfig(env);
  const statements: D1PreparedStatement[] = [];

  // The first upload decides which WoW guild this site is about.
  let guildKey = cfg.wow_guild;
  if (!guildKey && guildKeys.length) {
    guildKey = guildKeys
      .map((k) => ({ k, n: Object.keys(asObject(asObject(guilds[k]).members)).length }))
      .sort((a, b) => b.n - a.n)[0].k;
    statements.push(setConfigStmt(env, "wow_guild", guildKey));
  }
  const guild = guildKey ? asObject(guilds[guildKey]) : null;
  if (!guildKey || !guild || !guilds[guildKey]) {
    return { ok: true, guilds: guildKeys.length, members: 0, changed: 0 };
  }

  const members = asObject(guild.members);
  const scanTs = Math.min(num(guild.updated) ?? 0, clock + 300);
  const canSeeOfficerNotes = guild.officerNotes === true;

  const before = await loadView(env);
  const { results } = await env.DB.prepare("SELECT * FROM characters").all<CharacterRow>();
  const existing = new Map(results.map((r) => [r.key, r]));
  const next = new Map<string, CharacterRow>();

  for (const [key, raw] of Object.entries(members)) {
    if (!raw || typeof raw !== "object" || key.length > 80) continue;
    const m = asObject(raw);
    const old = existing.get(key);
    const seen = Math.min(num(m.seen) ?? scanTs, clock + 300);
    // Not on the newest complete roster we know of: they have left the guild.
    if (!old && seen < Number(cfg.roster_ts ?? 0)) continue;
    const [fallbackName, fallbackRealm] = key.split("-");
    const detail = mergeDetail(parseDetail(old?.detail ?? null), sanitizeDetail(m.detail, clock));
    const detailJson = detail ? JSON.stringify(detail) : null;

    if (old && old.seen_at > seen) {
      // Someone else uploaded a newer roster; only the sheet may still be new.
      next.set(key, { ...old, detail: detailJson });
      continue;
    }
    next.set(key, {
      key,
      name: str(m.name, 40) ?? fallbackName,
      realm: str(m.realm, 40) ?? fallbackRealm ?? "",
      level: num(m.level) ?? old?.level ?? null,
      class: str(m.class, 20) ?? old?.class ?? null,
      rank: str(m.rank, 40) ?? old?.rank ?? null,
      rank_index: num(m.rankIndex) ?? old?.rank_index ?? null,
      note: str(m.note, 200) ?? "",
      officer_note: canSeeOfficerNotes ? (str(m.officerNote, 200) ?? "") : (str(m.officerNote, 200) ?? old?.officer_note ?? ""),
      zone: str(m.zone, 80) ?? old?.zone ?? null,
      last_online: Math.max(Math.min(num(m.lastOnline) ?? 0, clock + 300), old?.last_online ?? 0) || null,
      detail: detailJson,
      owner_id: old?.owner_id ?? null,
      owner_source: old?.owner_source ?? null,
      seen_at: seen,
      updated_at: clock,
    });
  }

  // The game does not always name a character the same way on the roster as
  // it does to the character's own player (WoW: Forever lists "Morden
  // Gryphus" but reports name "Morden", realm "Gryphus"), so the uploader's
  // own characters are matched by GUID, then by that spelling.
  const byGuid = new Map<string, string>();
  const byName = new Map<string, string>();
  for (const [key, raw] of Object.entries(members)) {
    if (!next.has(key)) continue;
    const m = asObject(raw);
    const guid = str(m.guid, 60);
    if (guid) byGuid.set(guid, key);
    byName.set(next.get(key)!.name.toLowerCase(), key);
  }
  const rosterKey = (key: string, c: LuaObject): string | null => {
    if (next.has(key) || existing.has(key)) return key;
    const guid = str(c.guid, 60);
    if (guid && byGuid.has(guid)) return byGuid.get(guid)!;
    const name = str(c.name, 40);
    const realm = str(c.realm, 40);
    return (name && realm && byName.get(`${name} ${realm}`.toLowerCase())) || null;
  };

  // Characters on the uploader's own WoW account belong to the uploader.
  const own = asObject(asObject(root.account).characters);
  const { results: recipeRows } = await env.DB.prepare("SELECT * FROM recipes").all<RecipeRow>();
  const knownRecipes = new Map(recipeRows.map((r) => [`${r.character_key}\n${r.profession}`, r]));
  const sheets = new Set<string>();
  for (const [ownKey, raw] of Object.entries(own)) {
    if (!raw || typeof raw !== "object") continue;
    const c = asObject(raw);
    if (str(c.guild) !== guildKey) continue;
    const key = rosterKey(ownKey, c);
    const row = key ? (next.get(key) ?? existing.get(key)) : null;
    if (!key || !row) continue;
    const detail = mergeDetail(parseDetail(row.detail), sanitizeDetail(c.detail, clock));
    const claimed = row.owner_source === "manual" ? {} : { owner_id: uploaderId, owner_source: "uploader" };
    next.set(key, { ...row, ...claimed, detail: detail ? JSON.stringify(detail) : null });

    // What their professions can make; only the character's own player knows.
    for (const [profession, list] of Object.entries(sanitizeRecipes(asObject(c.detail).recipes, clock))) {
      const old = knownRecipes.get(`${key}\n${profession}`);
      const items = JSON.stringify(list.items);
      if (old && (old.ts > list.ts || old.items === items)) continue;
      sheets.add(key);
      statements.push(
        env.DB.prepare(
          `INSERT INTO recipes (character_key, profession, rank, ts, items) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (character_key, profession) DO UPDATE SET rank = excluded.rank, ts = excluded.ts, items = excluded.items`,
        ).bind(key, profession, list.rank, list.ts, items),
      );
    }
  }

  // Write what changed.
  let changed = 0;
  const counted = new Set<string>();
  for (const [key, row] of next) {
    const old = existing.get(key);
    if (old && sameRow(old, row)) {
      // Keep "last seen" fresh without counting it as a change.
      if (row.seen_at > old.seen_at) {
        statements.push(env.DB.prepare("UPDATE characters SET seen_at = ? WHERE key = ?").bind(row.seen_at, key));
      }
      continue;
    }
    changed++;
    counted.add(key);
    if (!old || !sameSheet(old, row)) sheets.add(key);
    statements.push(upsert(env, { ...row, updated_at: clock }));
  }

  // A new recipe list is a change even when nothing else about them moved.
  for (const key of sheets) if (!counted.has(key)) changed++;

  // Forget characters that left the guild - but only on the word of a
  // complete roster scan that is newer than any we have processed.
  if (guild.complete === true && scanTs > Number(cfg.roster_ts ?? 0)) {
    for (const [key, old] of existing) {
      if (!(key in members) && old.seen_at < scanTs) {
        changed++;
        statements.push(env.DB.prepare("DELETE FROM characters WHERE key = ?").bind(key));
        statements.push(env.DB.prepare("DELETE FROM recipes WHERE character_key = ?").bind(key));
      }
    }
    statements.push(setConfigStmt(env, "roster_ts", String(scanTs)));
  }

  statements.push(setConfigStmt(env, "last_upload", String(clock)));
  await runAll(env, statements);

  if (changed) {
    await broadcast(env, diffViews(before, await loadView(env)), [...sheets]);
  }
  await logEvent(env, "upload", uploaderName, `${guildKey}: ${Object.keys(members).length} members, ${changed} changed`);
  return { ok: true, guilds: guildKeys.length, members: Object.keys(members).length, changed };
}
