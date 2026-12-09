// Turns Discord members + guild characters into the rows the website shows,
// and works out which rows/columns changed between two versions.

import type { CharacterRow, CharSummary, MemberRow, PlayerRow, RosterDiff, RosterView, UnlinkedRow } from "./types";

export type MemberLite = Pick<MemberRow, "id" | "username" | "global_name" | "nick" | "avatar" | "main_character"> & {
  /** JSON array of Discord role ids. */
  roles?: string;
};

export function hasRole(m: { roles?: string }, roleId: string | null | undefined): boolean {
  if (!roleId || !m.roles) return false;
  try {
    return (JSON.parse(m.roles) as string[]).includes(roleId);
  } catch {
    return false;
  }
}
export type CharLite = Pick<
  CharacterRow,
  "key" | "name" | "level" | "class" | "rank" | "rank_index" | "note" | "owner_id"
>;

/** Lower-case, accents folded, letters only: "Thrâll-x" -> "thrallx". */
export function normalize(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
}

function words(s: string): string[] {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 3);
}

export function displayName(m: Pick<MemberRow, "username" | "global_name" | "nick">): string {
  return m.nick || m.global_name || m.username;
}

export function avatarUrl(m: Pick<MemberRow, "id" | "avatar">): string | null {
  return m.avatar ? `https://cdn.discordapp.com/avatars/${m.id}/${m.avatar}.png?size=64` : null;
}

const ALT_HINT = /\b(alt|alts|twink|main|bank|banker|mule)\b/i;
const MAIN_HINT = /\bmain\b/i;

/**
 * Characters on the same WoW account share an owner: once one of them is
 * matched, the rest follow. A character claimed by two accounts is ignored,
 * and so is an account whose characters point at different people.
 */
function spreadOverAccounts(owners: Map<string, string>, accounts: string[][]): void {
  const seen = new Map<string, number>();
  for (const group of accounts) for (const key of new Set(group)) seen.set(key, (seen.get(key) ?? 0) + 1);
  for (const group of accounts) {
    const keys = group.filter((key) => seen.get(key) === 1);
    const found = new Set(keys.map((key) => owners.get(key)).filter((id): id is string => !!id));
    if (found.size !== 1) continue;
    const [owner] = found;
    for (const key of keys) if (!owners.has(key)) owners.set(key, owner);
  }
}

/**
 * Decide who each character belongs to. In order of trust:
 *  1. an explicit owner (set by the uploader app or by hand on the site);
 *  2. the character's name appears in the member's Discord name;
 *  3. it is on the same WoW account as a character that has an owner
 *     (`accounts`: lists of character keys, as announced by the addon);
 *  4. the guild note points at another character ("alt of Thrall"), whose
 *     owner it then shares.
 */
export function resolveOwners(members: MemberLite[], chars: CharLite[], accounts: string[][] = []): Map<string, string> {
  const known = new Set(chars.map((c) => c.key));
  accounts = accounts.map((group) => group.filter((key) => known.has(key))).filter((group) => group.length > 1);
  const owners = new Map<string, string>();
  const memberIds = new Set(members.map((m) => m.id));
  const byName = new Map<string, CharLite[]>();
  for (const c of chars) {
    // "Morden Gryphus" is also known by its first name, "Morden".
    const first = c.name.trim().split(/\s+/)[0];
    for (const n of new Set([normalize(c.name), normalize(first)])) {
      if (!n) continue;
      if (!byName.has(n)) byName.set(n, []);
      byName.get(n)!.push(c);
    }
    if (c.owner_id && memberIds.has(c.owner_id)) owners.set(c.key, c.owner_id);
  }

  // 2. Discord name contains a character name. Only unambiguous matches.
  const claims = new Map<string, Set<string>>();
  for (const m of members) {
    const candidates = new Set<string>();
    for (const label of [m.nick, m.global_name, m.username]) {
      if (!label) continue;
      candidates.add(normalize(label));
      for (const w of words(label)) candidates.add(w);
    }
    for (const cand of candidates) {
      for (const c of byName.get(cand) ?? []) {
        if (owners.has(c.key)) continue;
        if (!claims.has(c.key)) claims.set(c.key, new Set());
        claims.get(c.key)!.add(m.id);
      }
    }
  }
  for (const [key, ids] of claims) {
    if (ids.size === 1) owners.set(key, [...ids][0]);
  }

  // 3. Same WoW account.
  spreadOverAccounts(owners, accounts);

  // 4. Notes that name another character. Repeat so chains resolve.
  const pointers = new Map<string, string>();
  for (const c of chars) {
    if (owners.has(c.key) || !c.note) continue;
    const noteWords = words(c.note);
    const hinted = ALT_HINT.test(c.note);
    for (const w of noteWords) {
      const targets = (byName.get(w) ?? []).filter((t) => t.key !== c.key);
      if (targets.length !== 1) continue;
      if (hinted || noteWords.length === 1) {
        pointers.set(c.key, targets[0].key);
        break;
      }
    }
  }
  for (let pass = 0; pass < 3; pass++) {
    for (const [key, target] of pointers) {
      const owner = owners.get(target);
      if (owner && !owners.has(key)) owners.set(key, owner);
    }
  }
  // A note may have linked one character of an account; bring the rest.
  spreadOverAccounts(owners, accounts);
  return owners;
}

function summary(c: CharLite): CharSummary {
  return { key: c.key, name: c.name, level: c.level, class: c.class };
}

function pickMain(m: MemberLite, chars: CharLite[]): CharLite | null {
  if (chars.length === 0) return null;
  const manual = chars.find((c) => c.key === m.main_character);
  if (manual) return manual;
  const flagged = chars.filter((c) => MAIN_HINT.test(c.note) && !/\balt\b/i.test(c.note));
  if (flagged.length === 1) return flagged[0];
  const labels = [m.nick, m.global_name, m.username].filter(Boolean).map((l) => normalize(l!));
  const named = chars.find((c) => labels.includes(normalize(c.name)) || labels.includes(normalize(c.name.trim().split(/\s+/)[0])));
  if (named) return named;
  return [...chars].sort(
    (a, b) =>
      (b.level ?? 0) - (a.level ?? 0) || (a.rank_index ?? 99) - (b.rank_index ?? 99) || a.name.localeCompare(b.name),
  )[0];
}

export function buildView(members: MemberLite[], chars: CharLite[], officerRole: string | null = null, accounts: string[][] = []): RosterView {
  const owners = resolveOwners(members, chars, accounts);
  const owned = new Map<string, CharLite[]>();
  const unlinked: Record<string, UnlinkedRow> = {};
  for (const c of chars) {
    const owner = owners.get(c.key);
    if (owner) {
      if (!owned.has(owner)) owned.set(owner, []);
      owned.get(owner)!.push(c);
    } else {
      unlinked[c.key] = { ...summary(c), rank: c.rank, note: c.note };
    }
  }

  const players: Record<string, PlayerRow> = {};
  for (const m of members) {
    const mine = owned.get(m.id) ?? [];
    const main = pickMain(m, mine);
    const alts = mine
      .filter((c) => c !== main)
      .sort((a, b) => (b.level ?? 0) - (a.level ?? 0) || a.name.localeCompare(b.name));
    const notes = [main, ...alts]
      .filter((c): c is CharLite => !!c && c.note.trim() !== "")
      .map((c) => ({ name: c.name, note: c.note }));
    players[m.id] = {
      id: m.id,
      name: displayName(m),
      username: m.username,
      avatar: avatarUrl(m),
      officer: hasRole(m, officerRole),
      main: main ? summary(main) : null,
      alts: alts.map(summary),
      notes,
    };
  }
  return { players, unlinked };
}

function diffRows<T extends object>(before: Record<string, T>, after: Record<string, T>): Record<string, Partial<T> | null> {
  const out: Record<string, Partial<T> | null> = {};
  for (const id of Object.keys(before)) if (!(id in after)) out[id] = null;
  for (const [id, row] of Object.entries(after)) {
    const old = before[id];
    if (!old) {
      out[id] = row;
      continue;
    }
    const changed: Partial<T> = {};
    let any = false;
    for (const col of Object.keys(row) as (keyof T)[]) {
      if (JSON.stringify(row[col]) !== JSON.stringify(old[col])) {
        changed[col] = row[col];
        any = true;
      }
    }
    if (any) out[id] = changed;
  }
  return out;
}

export function diffViews(before: RosterView, after: RosterView): RosterDiff {
  return { players: diffRows(before.players, after.players), unlinked: diffRows(before.unlinked, after.unlinked) };
}

export function isEmptyDiff(d: RosterDiff): boolean {
  return Object.keys(d.players).length === 0 && Object.keys(d.unlinked).length === 0;
}
