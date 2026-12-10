// Character sheet data (gear, professions, spec, stats) as sent by the addon:
// validation, and merging observations made at different times.

import { asList, asObject, num, str, type LuaValue } from "./lua";
import type { CharacterDetail, GearItem, Profession, Recipe, RecipeList } from "./types";

const STAT_KEYS = ["strength", "agility", "stamina", "intellect", "spirit", "armor", "health"];

/** Copy only known, well-typed fields, in a fixed order (so JSON compares). */
export function sanitizeDetail(v: LuaValue | undefined, clock: number): CharacterDetail | null {
  if (!v || typeof v !== "object") return null;
  const d = asObject(v);
  const ts = (x: LuaValue | undefined) => {
    const n = num(x);
    return n === null ? undefined : Math.min(Math.floor(n), clock + 300);
  };
  const out: CharacterDetail = {};
  out.source = str(d.source, 16) ?? undefined;
  out.ts = ts(d.ts);
  out.race = str(d.race, 40) ?? undefined;
  out.sex = num(d.sex) ?? undefined;
  out.spec = str(d.spec, 40) ?? undefined;
  out.ilvl = num(d.ilvl) ?? undefined;
  out.talents = str(d.talents, 2000) ?? undefined;
  // "node:rank:definition,..." - which talents have points.
  const nodes = str(d.talentNodes, 2400);
  if (nodes && /^\d+:\d+(:\d+)?(,\d+:\d+(:\d+)?)*$/.test(nodes)) out.talentNodes = nodes;

  if (d.gear && typeof d.gear === "object") {
    const gear: Record<string, GearItem> = {};
    const src = asObject(d.gear);
    for (let slot = 1; slot <= 19; slot++) {
      const item = src[String(slot)];
      if (!item || typeof item !== "object") continue;
      const i = asObject(item);
      gear[String(slot)] = {
        id: num(i.id),
        name: str(i.name, 120),
        quality: num(i.quality),
        ilvl: num(i.ilvl),
        link: str(i.link, 400),
      };
    }
    out.gear = gear;
    out.gearTs = ts(d.gearTs) ?? out.ts;
  }

  if (d.professions && typeof d.professions === "object") {
    const list: Profession[] = [];
    for (const p of asList(d.professions).slice(0, 12)) {
      const o = asObject(p);
      const name = str(o.name, 60);
      if (!name) continue;
      const prof: Profession = { name, rank: num(o.rank) ?? 0, max: num(o.max) ?? 0 };
      if (o.primary === true) prof.primary = true;
      list.push(prof);
    }
    out.professions = list;
    out.profTs = ts(d.profTs) ?? out.ts;
  }

  if (d.stats && typeof d.stats === "object") {
    const stats: Record<string, number> = {};
    const src = asObject(d.stats);
    for (const k of STAT_KEYS) {
      const n = num(src[k]);
      if (n !== null) stats[k] = n;
    }
    if (Object.keys(stats).length) out.stats = stats;
  }

  // Addon 1.1.0 and older took a snapshot while logging out, when the game
  // reports no gear, no professions and no armour. That is not news: leave
  // all three out so whatever was known before is kept.
  const bare = out.gear && !Object.keys(out.gear).length && out.professions && !out.professions.length;
  if (bare && !out.stats?.armor) {
    delete out.gear;
    delete out.gearTs;
    delete out.professions;
    delete out.profTs;
    delete out.stats;
  }
  return out;
}

/** Newest observation wins, separately for the sheet, gear and professions. */
export function mergeDetail(old: CharacterDetail | null, next: CharacterDetail | null): CharacterDetail | null {
  if (!next) return old;
  if (!old) return next;
  const newer = (next.ts ?? 0) >= (old.ts ?? 0);
  const a = newer ? next : old; // preferred
  const b = newer ? old : next;
  const gearFrom = next.gear && (next.gearTs ?? 0) >= (old.gear ? (old.gearTs ?? 0) : -1) ? next : old;
  const profFrom = next.professions && (next.profTs ?? 0) >= (old.professions ? (old.profTs ?? 0) : -1) ? next : old;
  return {
    // A sheet read by its own player beats one seen from outside.
    source: old.source === "self" || next.source === "self" ? "self" : (a.source ?? b.source),
    ts: a.ts ?? b.ts,
    race: a.race ?? b.race,
    sex: a.sex ?? b.sex,
    spec: a.spec ?? b.spec,
    ilvl: a.ilvl ?? b.ilvl,
    talents: a.talents ?? b.talents,
    talentNodes: a.talentNodes ?? b.talentNodes,
    gear: gearFrom.gear,
    gearTs: gearFrom.gearTs,
    professions: profFrom.professions,
    profTs: profFrom.profTs,
    stats: a.stats ?? b.stats,
  };
}

const MAX_RECIPES = 2000;

/** detail.recipes from the addon: profession name -> what it can make. */
export function sanitizeRecipes(v: LuaValue | undefined, clock: number): Record<string, RecipeList> {
  const out: Record<string, RecipeList> = {};
  if (!v || typeof v !== "object") return out;
  for (const [profession, raw] of Object.entries(asObject(v)).slice(0, 16)) {
    const o = asObject(raw);
    const seen = new Set<string>();
    const items: Recipe[] = [];
    for (const entry of asList(o.list).slice(0, MAX_RECIPES)) {
      const e = asObject(entry);
      const name = str(e.name, 120)?.trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const recipe: Recipe = { name };
      const id = num(e.id);
      const item = num(e.item);
      if (id !== null) recipe.id = id;
      if (item !== null) recipe.item = item;
      items.push(recipe);
    }
    if (!items.length || !profession || profession.length > 60) continue;
    items.sort((a, b) => a.name.localeCompare(b.name));
    out[profession] = { ts: Math.min(Math.floor(num(o.ts) ?? clock), clock + 300), rank: num(o.rank), items };
  }
  return out;
}

/**
 * A character's professions, including any we only know from a recorded
 * recipe list (the profession list itself can be missing or out of date).
 */
export function withRecipeProfessions(professions: Profession[] | undefined, recorded: { name: string; rank: number }[]): Profession[] {
  const list = [...(professions ?? [])];
  for (const r of recorded) {
    if (!list.some((p) => p.name === r.name)) list.push({ name: r.name, rank: r.rank, max: 0 });
  }
  return list;
}
