// @ts-nocheck -- uses Node to run the simulator; the worker itself has no Node types.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { encode, memberId, parseAccount, parseGear, parseProfessions, readCards, unpackIds, type Card } from "../src/cards";
import { asObject, parseSavedVariables, str, type LuaObject } from "../src/lua";
import { buildView, resolveOwners, type CharLite, type MemberLite } from "../src/view";

describe("card encoding", () => {
  it("unpacks ids stored as differences", () => {
    expect(unpackIds("")).toEqual([]);
    expect(unpackIds("5")).toEqual([5]);
    // 40 = 8 + 32*1 -> digit 8 with "more" (40 -> "e"), then 1; then +2.
    expect(unpackIds("e12")).toEqual([40, 42]);
  });

  it("has fixed-width numbers", () => {
    expect(encode(0, 3)).toBe("000");
    expect(encode(64 * 64 + 1, 3)).toBe("101");
  });

  it("reads a gear card, naming what it can", () => {
    const g = parseGear("Arms^Dwarf^2^1.16963.4.76^4.53.1.1^16.2092.1.2", (id) => (id === 2092 ? "Worn Dagger" : null));
    expect(g.spec).toBe("Arms");
    expect(Object.keys(g.gear)).toEqual(["1", "4", "16"]);
    expect(g.gear["16"]).toEqual({ id: 2092, name: "Worn Dagger", quality: 1, ilvl: 2, link: null });
    expect(g.gear["1"].name).toBeNull();
    expect(g.ilvl).toBe(39); // the shirt does not count
  });
});

// The real addon, run by tools/sync-sim.mjs: three accounts pass cards
// around and the last one standing would upload this file.
describe("cards written by the addon", () => {
  let guild: LuaObject;
  let names: LuaObject;
  let cards: Card[];
  const idToKey = new Map<string, string>();

  beforeAll(() => {
    const out = execFileSync("node", [fileURLToPath(new URL("../../tools/sync-sim.mjs", import.meta.url))], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const db = asObject(parseSavedVariables(out).NeverwhereRosterDB);
    guild = asObject(Object.values(asObject(db.guilds))[0]);
    names = asObject(db.names);
    cards = readCards(guild.cards, 2_000_000_000);
    for (const [key, m] of Object.entries(asObject(guild.members))) idToKey.set(memberId(key, str(asObject(m).guid)), key);
  }, 120_000);

  const card = (name: string, section: string) => cards.find((c) => idToKey.get(c.subject) === `${name}-` && c.section === section);

  it("names its subjects the way the server works them out", () => {
    const subjects = cards.filter((c) => c.section !== "A").map((c) => idToKey.get(c.subject));
    expect(subjects.every(Boolean)).toBe(true);
    expect(new Set(subjects)).toEqual(new Set(["Morden Gryphus-", "Mordbank Gryphus-", "Withered Bald-", "Banky Bald-", "Elômië Nelore-", "Uther Light-"]));
  });

  it("carries a relayed crafter's professions and recipe ids", () => {
    const profs = parseProfessions(card("Withered Bald", "P")!.data);
    expect(profs.map((p) => `${p.name} ${p.rank}/${p.max} ${p.primary}`)).toEqual(["Blacksmithing 120/150 true", "Mining 150/150 true"]);
    const expected = [...Array.from({ length: 140 }, (_, i) => 2600 + (i + 1) * 37), 1257429];
    expect(profs[0].recipes).toEqual(expected);
    expect(profs[1].recipes).toEqual([]);
    const spells = asObject(names.s);
    expect(profs[0].recipes.every((id) => typeof spells[String(id)] === "string")).toBe(true);
    expect(spells["1257429"]).toBe("Black Slippers");
  });

  it("carries gear by item id", () => {
    const g = parseGear(card("Elômië Nelore", "G")!.data, (id) => str(asObject(names.i)[String(id)]));
    expect(g).toMatchObject({ spec: "Holy", race: "Night Elf", gear: { "16": { id: 22589, name: "Atiesh, Greatstaff of the Guardian" } } });
  });

  it("says which characters share an account", () => {
    const groups = cards
      .filter((c) => c.section === "A")
      .map((c) => parseAccount(c.data).map((id) => idToKey.get(id)).sort().join(" + "))
      .sort();
    expect(groups).toEqual(["Banky Bald- + Withered Bald-", "Elômië Nelore-", "Mordbank Gryphus- + Morden Gryphus-", "Uther Light-"]);
  });
});

describe("characters on one WoW account", () => {
  const member = (id: string, nick: string): MemberLite => ({ id, username: nick.toLowerCase(), global_name: null, nick, avatar: null, main_character: null });
  const char = (name: string, extra: Partial<CharLite> = {}): CharLite => ({ key: `${name}-`, name, level: 10, class: "MAGE", rank: "Member", rank_index: 3, note: "", owner_id: null, ...extra });
  const members = [member("1", "Morden"), member("2", "Withered")];
  const chars = [char("Morden Gryphus"), char("Mordbank Gryphus"), char("Withered Bald"), char("Banky Bald"), char("Stranger One"), char("Stranger Two")];

  it("share the owner of whichever one is matched", () => {
    const owners = resolveOwners(members, chars, [["Morden Gryphus-", "Mordbank Gryphus-"], ["Banky Bald-", "Withered Bald-"], ["Stranger One-", "Stranger Two-"]]);
    expect(owners.get("Mordbank Gryphus-")).toBe("1");
    expect(owners.get("Banky Bald-")).toBe("2");
    expect(owners.has("Stranger One-")).toBe(false);
    const view = buildView(members, chars, null, [["Morden Gryphus-", "Mordbank Gryphus-"]]);
    expect(view.players["1"].alts.map((a) => a.name)).toEqual(["Mordbank Gryphus"]);
    expect(Object.keys(view.unlinked).sort()).toEqual(["Banky Bald-", "Stranger One-", "Stranger Two-"]);
  });

  it("follow a claim made by hand", () => {
    const claimed = chars.map((c) => (c.name === "Stranger Two" ? { ...c, owner_id: "2" } : c));
    expect(resolveOwners(members, claimed, [["Stranger One-", "Stranger Two-"]]).get("Stranger One-")).toBe("2");
  });

  it("are left alone when two accounts claim the same character or the owners disagree", () => {
    const twice = resolveOwners(members, chars, [["Morden Gryphus-", "Banky Bald-"], ["Withered Bald-", "Banky Bald-"]]);
    expect(twice.has("Banky Bald-")).toBe(false);
    const mixed = resolveOwners(members, chars, [["Morden Gryphus-", "Withered Bald-", "Stranger One-"]]);
    expect(mixed.has("Stranger One-")).toBe(false);
  });
});
