import { describe, expect, it } from "vitest";
import { matchReasons, parseQuery, professionWords, type SearchIndex } from "../../web/src/search";
import { mergeDetail, sanitizeDetail, sanitizeRecipes, withRecipeProfessions } from "../src/detail";
import { buildView } from "../src/view";

const index: SearchIndex = {
  "Morden Gryphus-": {
    professions: [
      { name: "Tailoring", rank: 145, recipes: ["Small Silk Pack", "Heavy Woolen Gloves"] },
      { name: "Enchanting", rank: 212, recipes: ["Enchant Bracer - Minor Health"] },
    ],
    gear: ["Magister Cowl", "Belt of Arugal"],
  },
};
const chars = [{ key: "Morden Gryphus-", name: "Morden Gryphus" }];
const isProf = professionWords(index);
const find = (q: string, text = "palahniuk morden gryphus warlock") => matchReasons(parseQuery(q), text, chars, index, isProf);

describe("roster search", () => {
  it("matches grid text without reasons", () => {
    expect(find("warlock")).toEqual([]);
    expect(find("paladin")).toBeNull();
  });
  it("finds professions, worn items and recipes", () => {
    expect(find("tailor")).toEqual(["Morden Gryphus: Tailoring 145"]);
    expect(find("arugal")).toEqual(["Morden Gryphus wears Belt of Arugal"]);
    expect(find("silk pack")).toEqual(["Morden Gryphus makes Small Silk Pack"]);
    expect(find("silk hammer")).toBeNull();
  });
  it("treats a number as the minimum skill of that profession", () => {
    expect(find("tailoring 140")).toEqual(["Morden Gryphus: Tailoring 145"]);
    expect(find("tailoring 170")).toBeNull(); // enchanting is 212, but that is not tailoring
    expect(find("170 ench")).toEqual(["Morden Gryphus: Enchanting 212"]);
    expect(find("200")).toEqual(["Morden Gryphus: Enchanting 212"]);
    expect(find("tailoring 170", "note says tailoring")).toBeNull();
    expect(find("bracer 200")).toEqual(["Morden Gryphus: Enchanting 212", "Morden Gryphus makes Enchant Bracer - Minor Health"]);
  });
});

describe("officers and names", () => {
  const member = { id: "1", username: "morden", global_name: null, nick: null, avatar: null, main_character: null, roles: '["r1","r2"]' };
  const char = { key: "Morden Gryphus-", name: "Morden Gryphus", level: 44, class: "WARLOCK", rank: "GM", rank_index: 0, note: "", owner_id: null };
  it("marks holders of the officer role", () => {
    expect(buildView([member], [], "r2").players["1"].officer).toBe(true);
    expect(buildView([member], [], "r9").players["1"].officer).toBe(false);
    expect(buildView([member], [], null).players["1"].officer).toBe(false);
  });
  it("links two-word character names by their first name", () => {
    expect(buildView([member], [char]).players["1"].main?.key).toBe("Morden Gryphus-");
  });
});

describe("recipes", () => {
  it("keeps named recipes, sorted and de-duplicated", () => {
    const out = sanitizeRecipes({ Tailoring: { ts: 100, rank: 145, list: [{ name: "B", id: 2 }, { name: "A", item: 9 }, { name: "B" }, { id: 3 }] } }, 1000);
    expect(out.Tailoring).toEqual({ ts: 100, rank: 145, items: [{ name: "A", item: 9 }, { name: "B", id: 2 }] });
    expect(sanitizeRecipes({ Mining: { list: [] } }, 1000)).toEqual({});
  });
});

describe("logout snapshots from addon 1.1.0", () => {
  const good = sanitizeDetail(
    { source: "self", ts: 100, gear: { "1": { id: 5, name: "Magister Cowl" } }, gearTs: 100, professions: [{ name: "Tailoring", rank: 145, max: 150 }], profTs: 100, stats: { armor: 300, health: 1776 } },
    1000,
  );
  const wiped = sanitizeDetail({ source: "self", ts: 200, gear: {}, gearTs: 200, professions: [], profTs: 200, stats: { armor: 0, health: 1776 } }, 1000);

  it("do not erase known gear and professions", () => {
    const merged = mergeDetail(good, wiped)!;
    expect(merged.gear?.["1"].name).toBe("Magister Cowl");
    expect(merged.professions?.[0].name).toBe("Tailoring");
    expect(merged.stats?.armor).toBe(300);
    expect(merged.ts).toBe(200);
  });

  it("still accept a character that really took everything off", () => {
    const naked = sanitizeDetail({ ts: 200, gear: {}, gearTs: 200, professions: [{ name: "Tailoring", rank: 145, max: 150 }], profTs: 200, stats: { armor: 40 } }, 1000);
    expect(mergeDetail(good, naked)!.gear).toEqual({});
  });

  it("lists professions known only from their recipes", () => {
    const list = withRecipeProfessions([{ name: "Tailoring", rank: 150, max: 150 }], [{ name: "Tailoring", rank: 145 }, { name: "Cooking", rank: 150 }]);
    expect(list.map((p) => `${p.name} ${p.rank}`)).toEqual(["Tailoring 150", "Cooking 150"]);
  });
});

import { TALENT_TABLE, talentBuild } from "../../web/src/talents";

describe("Wowhead talent links", () => {
  it("has the table exactly as copied from Wowhead", () => {
    // Length and checksum computed in the page the table was read from.
    let h = 7;
    for (const ch of TALENT_TABLE) h = (h * 33 + ch.charCodeAt(0)) % 1073741789;
    expect(TALENT_TABLE.length).toBe(2820);
    expect(h).toBe(233959349);
  });

  it("builds the link Wowhead's own code builds for the same nodes", () => {
    // Wowhead's getTraitNodeBuild gave "vgakgd25-1-003" for these warlock nodes.
    const build = talentBuild("WARLOCK", "105921:2:135452,105925:5:135456,105905:1,105888:3");
    expect(build?.url).toBe("https://www.wowhead.com/forever/talent-calc/warlock/vgakgd25-1-003");
    expect(build?.points).toEqual([7, 1, 3]);
    expect(talentBuild("WARLOCK", "105921:2,105925:5")?.url).toMatch(/\/warlock\/vgakgd25$/);
  });

  it("caps ranks and ignores what it does not know", () => {
    expect(talentBuild("WARLOCK", "105921:9,1:3")?.points).toEqual([2, 0, 0]);
    expect(talentBuild("WARLOCK", "1:3")).toBeNull();
    expect(talentBuild("DEATHKNIGHT", "105921:2")).toBeNull();
    expect(talentBuild("WARLOCK", "")).toBeNull();
  });
});
