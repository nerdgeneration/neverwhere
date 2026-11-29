import { describe, expect, it } from "vitest";
import { asObject, parseSavedVariables } from "../src/lua";

describe("parseSavedVariables", () => {
  it("parses the shapes WoW writes", () => {
    const src = `
NeverwhereRosterDB = {
["schema"] = 1,
["guilds"] = {
["Neverwhere-Stormrage"] = {
["members"] = {
["Thrâll-Stormrage"] = {
["note"] = "He said \\"hi\\"\\nline2 \\\\ end",
["level"] = 60,
["online"] = true,
["ratio"] = -1.5e2,
["detail"] = {
["gear"] = {
{
["id"] = 1,
}, -- [1]
nil, -- [2]
{
["id"] = 3,
}, -- [3]
[16] = {
["link"] = "|cffa335ee|Hitem:18348::::::::60:::::|h[Quel'Serrar]|h|r",
},
},
["professions"] = {
{
["name"] = "Mining",
["rank"] = 300,
}, -- [1]
{
["name"] = "Engineering",
}, -- [2]
},
},
},
},
},
},
}
Other = nil
`;
    const db = asObject(parseSavedVariables(src).NeverwhereRosterDB);
    expect(db.schema).toBe(1);
    const m = asObject(asObject(asObject(asObject(db.guilds)["Neverwhere-Stormrage"]).members)["Thrâll-Stormrage"]);
    expect(m.note).toBe('He said "hi"\nline2 \\ end');
    expect(m.ratio).toBe(-150);
    expect(m.online).toBe(true);
    const detail = asObject(m.detail);
    const gear = asObject(detail.gear);
    expect(Object.keys(gear)).toEqual(["1", "3", "16"]);
    expect(asObject(gear["16"]).link).toContain("[Quel'Serrar]");
    expect(Array.isArray(detail.professions)).toBe(true);
  });

  it("rejects code and garbage", () => {
    expect(() => parseSavedVariables("X = os.execute('rm')")).toThrow();
    expect(() => parseSavedVariables("X = {")).toThrow();
    expect(() => parseSavedVariables("X = " + "{".repeat(100))).toThrow(/nested/);
  });
});
