// "Cards": what addons tell each other over the guild channel, kept in the
// uploader's SavedVariables exactly as it was sent. See addon Sync.lua.
//
// A card id is 5 characters naming its subject plus one for the section:
//   P professions and recipes, G gear (of a character);
//   A the characters on one WoW account.

import { asObject, num, str, type LuaValue } from "./lua";
import type { GearItem, Profession } from "./types";

const B64 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";
const MOD = 1073741789;
const utf8 = new TextEncoder();

/** The addon's hash, over the bytes of the text. */
export function cardHash(s: string): number {
  let h = 7;
  for (const b of utf8.encode(s)) h = (h * 33 + b) % MOD;
  return h;
}

export function encode(n: number, width: number): string {
  let out = "";
  for (let i = 0; i < width; i++) {
    out = B64[n % 64] + out;
    n = Math.floor(n / 64);
  }
  return out;
}

/** The 5-character id of a roster member: from the GUID when there is one. */
export function memberId(key: string, guid: string | null): string {
  return encode(cardHash(guid ?? `k:${key}`), 5);
}

/** Ascending numbers stored as differences, five bits per character. */
export function unpackIds(s: string): number[] {
  const ids: number[] = [];
  let value = 0;
  let n = 0;
  let mult = 1;
  for (const ch of s) {
    let digit = B64.indexOf(ch);
    if (digit < 0) break;
    const more = digit >= 32;
    if (more) digit -= 32;
    n += digit * mult;
    mult *= 32;
    if (!more) {
      value += n;
      ids.push(value);
      n = 0;
      mult = 1;
    }
    if (ids.length >= 4000) break;
  }
  return ids;
}

export interface Card {
  id: string;
  /** First five characters: a member id, or an account id for section A. */
  subject: string;
  section: "P" | "G" | "A";
  /** When its author last changed it. */
  v: number;
  data: string;
}

export function readCards(v: LuaValue | undefined, clock: number): Card[] {
  const out: Card[] = [];
  for (const [id, raw] of Object.entries(asObject(v))) {
    if (!/^[0-9A-Za-z_-]{5}[PGA]$/.test(id)) continue;
    const c = asObject(raw);
    const version = num(c.v);
    const data = str(c.d, 6000);
    if (version === null || data === null || version > clock + 86400) continue;
    out.push({ id, subject: id.slice(0, 5), section: id[5] as Card["section"], v: Math.floor(version), data });
  }
  return out;
}

export interface CardProfession extends Profession {
  recipes: number[];
}

/** "Name:rank:max:p:recipes;..." */
export function parseProfessions(data: string): CardProfession[] {
  const out: CardProfession[] = [];
  for (const entry of data.split(";").slice(0, 12)) {
    const [name, rank, max, primary, packed] = entry.split(":");
    if (!name) continue;
    const p: CardProfession = { name: name.slice(0, 60), rank: Number(rank) || 0, max: Number(max) || 0, recipes: unpackIds(packed ?? "") };
    if (primary === "p") p.primary = true;
    out.push(p);
  }
  return out;
}

export interface CardGear {
  spec?: string;
  race?: string;
  sex?: number;
  ilvl?: number;
  gear: Record<string, GearItem>;
}

/** "spec^race^sex^slot.item.quality.itemlevel^..." */
export function parseGear(data: string, itemName: (id: number) => string | null): CardGear {
  const [spec, race, sex, ...items] = data.split("^");
  const gear: Record<string, GearItem> = {};
  const levels: number[] = [];
  for (const entry of items) {
    const [slot, id, quality, ilvl] = entry.split(".").map(Number);
    if (!(slot >= 1 && slot <= 19) || !(id > 0)) continue;
    gear[String(slot)] = { id, name: itemName(id), quality: Number.isFinite(quality) ? quality : null, ilvl: ilvl > 0 ? ilvl : null, link: null };
    // Shirts and tabards do not count towards a character's item level.
    if (ilvl > 0 && slot !== 4 && slot !== 19) levels.push(ilvl);
  }
  const sorted: Record<string, GearItem> = {};
  for (let slot = 1; slot <= 19; slot++) if (gear[String(slot)]) sorted[String(slot)] = gear[String(slot)];
  const out: CardGear = { gear: sorted };
  if (spec) out.spec = spec.slice(0, 40);
  if (race) out.race = race.slice(0, 40);
  if (sex && Number.isFinite(Number(sex))) out.sex = Number(sex);
  if (levels.length) out.ilvl = Math.round((levels.reduce((a, b) => a + b, 0) / levels.length) * 10) / 10;
  return out;
}

/** Section A: the member ids of the characters on one account. */
export function parseAccount(data: string): string[] {
  return data.split("^").filter((id) => /^[0-9A-Za-z_-]{5}$/.test(id)).slice(0, 60);
}
