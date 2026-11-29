import { describe, expect, it } from "vitest";
import { mergeDetail } from "../src/detail";
import { buildView, diffViews, isEmptyDiff, type CharLite, type MemberLite } from "../src/view";

const member = (id: string, nick: string, extra: Partial<MemberLite> = {}): MemberLite => ({
  id,
  username: nick.toLowerCase(),
  global_name: null,
  nick,
  avatar: null,
  main_character: null,
  ...extra,
});
const char = (name: string, level: number, note = "", extra: Partial<CharLite> = {}): CharLite => ({
  key: `${name}-Realm`,
  name,
  level,
  class: "MAGE",
  rank: "Member",
  rank_index: 3,
  note,
  owner_id: null,
  ...extra,
});

describe("buildView", () => {
  const members = [member("1", "Thrall | Shaman"), member("2", "Jaina"), member("3", "Nochars")];
  const chars = [
    char("Thrall", 60, "Main"),
    char("Gazlowe", 42, "Alt of Thrall"),
    char("Bankbot", 1, "gazlowe bank alt"),
    char("Jaína", 58),
    char("Stranger", 30, "friend of the guild"),
    char("Uploaded", 60, "", { owner_id: "2" }),
  ];
  const view = buildView(members, chars);

  it("links by Discord name, guild note chains and explicit owner", () => {
    expect(view.players["1"].main?.name).toBe("Thrall");
    expect(view.players["1"].alts.map((a) => a.name)).toEqual(["Gazlowe", "Bankbot"]);
    expect(view.players["2"].main?.name).toBe("Jaína");
    expect(view.players["2"].alts.map((a) => a.name)).toEqual(["Uploaded"]);
    expect(view.players["3"].main).toBeNull();
    expect(Object.keys(view.unlinked)).toEqual(["Stranger-Realm"]);
  });

  it("honours a manually chosen main", () => {
    const v = buildView([member("2", "Jaina", { main_character: "Uploaded-Realm" })], chars);
    expect(v.players["2"].main?.name).toBe("Uploaded");
  });

  it("diffs only the changed rows and columns", () => {
    expect(isEmptyDiff(diffViews(view, buildView(members, chars)))).toBe(true);
    const levelled = chars.map((c) => (c.name === "Gazlowe" ? { ...c, level: 43 } : c));
    const diff = diffViews(view, buildView(members, levelled.filter((c) => c.name !== "Stranger")));
    expect(Object.keys(diff.players)).toEqual(["1"]);
    expect(Object.keys(diff.players["1"]!)).toEqual(["alts"]);
    expect(diff.unlinked).toEqual({ "Stranger-Realm": null });
  });
});

describe("mergeDetail", () => {
  it("keeps the newest gear and professions independently", () => {
    const old = { source: "inspect", ts: 100, spec: "Fire", gear: { "1": { id: 1, name: "Old", quality: 2, ilvl: 10, link: null } }, gearTs: 100 };
    const comm = { source: "comm", ts: 200, spec: "Frost", professions: [{ name: "Tailoring", rank: 10, max: 75 }], profTs: 200 };
    const merged = mergeDetail(old, comm)!;
    expect(merged.spec).toBe("Frost");
    expect(merged.gear?.["1"].name).toBe("Old");
    expect(merged.professions?.[0].name).toBe("Tailoring");
    const stale = mergeDetail(merged, { ts: 50, spec: "Arcane", gear: {}, gearTs: 50 })!;
    expect(stale.spec).toBe("Frost");
    expect(stale.gear?.["1"].name).toBe("Old");
    expect(JSON.stringify(mergeDetail(merged, merged))).toBe(JSON.stringify(merged));
  });
});
