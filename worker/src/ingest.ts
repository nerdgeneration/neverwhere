// Takes a NeverwhereRoster SavedVariables file from the uploader app and
// merges it into the database. Several people upload overlapping views of
// the same guild, so every piece of data carries the time it was observed
// and the newest observation wins.

import { getConfig, loadView, logEvent, now, runAll, setConfigStmt } from "./db";
import { broadcast } from "./hub";
import { memberId, parseAccount, parseGear, parseProfessions, readCards } from "./cards";
import { mergeDetail, sanitizeDetail, sanitizeRecipes } from "./detail";
import { asObject, num, parseSavedVariables, str, type LuaObject, type LuaValue } from "./lua";
import type { CharacterDetail, CharacterRow, Env, Recipe, RecipeRow } from "./types";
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
  const ownKeys = new Set<string>();
  const saveRecipes = (key: string, profession: string, rank: number | null, ts: number, list: Recipe[]) => {
    const old = knownRecipes.get(`${key}\n${profession}`);
    const items = JSON.stringify(list);
    if (old && (old.ts > ts || old.items === items)) return;
    sheets.add(key);
    knownRecipes.set(`${key}\n${profession}`, { character_key: key, profession, rank, ts, items });
    statements.push(
      env.DB.prepare(
        `INSERT INTO recipes (character_key, profession, rank, ts, items) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (character_key, profession) DO UPDATE SET rank = excluded.rank, ts = excluded.ts, items = excluded.items`,
      ).bind(key, profession, rank, ts, items),
    );
  };

  // What recipe and item ids are called: what we already know, plus anything
  // this file can name.
  const { results: nameRows } = await env.DB.prepare("SELECT kind, id, name, item FROM names").all<{ kind: string; id: number; name: string; item: number | null }>();
  const spells = new Map<number, { name: string; item: number | null }>();
  const itemNames = new Map<number, string>();
  for (const r of nameRows) {
    if (r.kind === "s") spells.set(r.id, { name: r.name, item: r.item });
    else itemNames.set(r.id, r.name);
  }
  const newNames: [string, number, string, number | null][] = [];
  const learnSpell = (id: number | null | undefined, name: string | null, item: number | null = null) => {
    if (!id || !name || id > 2 ** 31) return;
    const old = spells.get(id);
    if (old && old.name === name && (old.item ?? null) === (item ?? old.item ?? null)) return;
    const merged = { name, item: item ?? old?.item ?? null };
    spells.set(id, merged);
    newNames.push(["s", id, merged.name, merged.item]);
  };
  const learnItem = (id: number | null | undefined, name: string | null) => {
    if (!id || !name || id > 2 ** 31 || itemNames.get(id) === name) return;
    itemNames.set(id, name);
    newNames.push(["i", id, name, null]);
  };
  const named = asObject(root.names);
  for (const [id, name] of Object.entries(asObject(named.s)).slice(0, 20000)) learnSpell(Number(id), str(name, 120));
  for (const [id, name] of Object.entries(asObject(named.i)).slice(0, 20000)) learnItem(Number(id), str(name, 120));
  const learnGear = (detail: LuaValue | undefined) => {
    for (const item of Object.values(asObject(asObject(detail).gear))) {
      const i = asObject(item);
      learnItem(num(i.id), str(i.name, 120));
    }
  };
  for (const raw of Object.values(members)) learnGear(asObject(raw).detail);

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
    ownKeys.add(key);
    learnGear(c.detail);

    // What their professions can make, straight from the character's player.
    for (const [profession, list] of Object.entries(sanitizeRecipes(asObject(c.detail).recipes, clock))) {
      for (const r of list.items) learnSpell(r.id, r.name, r.item ?? null);
      saveRecipes(key, profession, list.rank, list.ts, list.items);
    }
  }

  // Cards: what other players' addons announced about their own characters
  // (professions, recipes, gear, and which characters share an account),
  // heard by this uploader's addon directly or passed along by others.
  const idToKey = new Map<string, string>();
  for (const [key, raw] of Object.entries(members)) {
    if (next.has(key)) idToKey.set(memberId(key, str(asObject(raw).guid, 60)), key);
  }
  const { results: accountRows } = await env.DB.prepare("SELECT id, chars, ts FROM accounts").all<{ id: string; chars: string; ts: number }>();
  const knownAccounts = new Map(accountRows.map((r) => [r.id, r]));
  let accountsChanged = 0;
  for (const card of readCards(guild.cards, clock)) {
    if (card.section === "A") {
      const keys = parseAccount(card.data)
        .map((id) => idToKey.get(id))
        .filter((k): k is string => !!k)
        .sort();
      const chars = JSON.stringify(keys);
      const old = knownAccounts.get(card.subject);
      if (!keys.length || (old && (old.ts > card.v || old.chars === chars))) continue;
      accountsChanged++;
      statements.push(
        env.DB.prepare("INSERT INTO accounts (id, chars, ts) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET chars = excluded.chars, ts = excluded.ts").bind(
          card.subject,
          chars,
          card.v,
        ),
      );
      continue;
    }
    const key = idToKey.get(card.subject);
    const row = key ? next.get(key) : null;
    // The uploader's own characters were read in full above.
    if (!key || !row || ownKeys.has(key)) continue;
    let heard: CharacterDetail;
    if (card.section === "P") {
      const professions = parseProfessions(card.data);
      heard = { source: "comm", ts: card.v, professions: professions.map(({ recipes: _, ...p }) => p), profTs: card.v };
      for (const p of professions) {
        const list: Recipe[] = [];
        for (const id of p.recipes) {
          const known = spells.get(id);
          if (known) list.push(known.item ? { name: known.name, id, item: known.item } : { name: known.name, id });
        }
        list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        if (list.length) saveRecipes(key, p.name, p.rank, card.v, list);
      }
    } else {
      const g = parseGear(card.data, (id) => itemNames.get(id) ?? null);
      heard = { source: "comm", ts: card.v, race: g.race, sex: g.sex, spec: g.spec, ilvl: g.ilvl, gear: g.gear, gearTs: card.v };
    }
    const detail = mergeDetail(parseDetail(row.detail), heard);
    next.set(key, { ...row, detail: detail ? JSON.stringify(detail) : null });
  }

  for (let i = 0; i < newNames.length; i += 20) {
    const rows = newNames.slice(i, i + 20);
    statements.push(
      env.DB.prepare(
        `INSERT INTO names (kind, id, name, item) VALUES ${rows.map(() => "(?, ?, ?, ?)").join(", ")}
         ON CONFLICT (kind, id) DO UPDATE SET name = excluded.name, item = COALESCE(excluded.item, names.item)`,
      ).bind(...rows.flat()),
    );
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

  // (A newly announced account can move characters between players.)
  if (changed || accountsChanged) {
    await broadcast(env, diffViews(before, await loadView(env)), [...sheets]);
  }
  await logEvent(env, "upload", uploaderName, `${guildKey}: ${Object.keys(members).length} members, ${changed} changed`);
  return { ok: true, guilds: guildKeys.length, members: Object.keys(members).length, changed };
}
