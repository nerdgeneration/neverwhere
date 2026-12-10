// World of Warcraft reference data: the colours and names the game itself uses.

export const CLASS_COLORS: Record<string, string> = {
  WARRIOR: "#C69B6D",
  PALADIN: "#F48CBA",
  HUNTER: "#AAD372",
  ROGUE: "#FFF468",
  PRIEST: "#FFFFFF",
  SHAMAN: "#0070DD",
  MAGE: "#3FC7EB",
  WARLOCK: "#8788EE",
  DRUID: "#FF7C0A",
  DEATHKNIGHT: "#C41E3A",
  MONK: "#00FF98",
  DEMONHUNTER: "#A330C9",
  EVOKER: "#33937F",
};

export const CLASS_NAMES: Record<string, string> = {
  WARRIOR: "Warrior",
  PALADIN: "Paladin",
  HUNTER: "Hunter",
  ROGUE: "Rogue",
  PRIEST: "Priest",
  SHAMAN: "Shaman",
  MAGE: "Mage",
  WARLOCK: "Warlock",
  DRUID: "Druid",
  DEATHKNIGHT: "Death Knight",
  MONK: "Monk",
  DEMONHUNTER: "Demon Hunter",
  EVOKER: "Evoker",
};

export const classColor = (cls: string | null | undefined) => (cls && CLASS_COLORS[cls]) || "#d8ccb0";
export const className = (cls: string | null | undefined) => (cls && CLASS_NAMES[cls]) || "";

// Item quality: poor, common, uncommon, rare, epic, legendary, artifact, heirloom.
export const QUALITY_COLORS = ["#9d9d9d", "#ffffff", "#1eff00", "#0070dd", "#a335ee", "#ff8000", "#e6cc80", "#00ccff"];
export const QUALITY_NAMES = ["Poor", "Common", "Uncommon", "Rare", "Epic", "Legendary", "Artifact", "Heirloom"];

/** Inventory slots in character-sheet order: left column, right column, weapons. */
export const GEAR_SLOTS: { id: number; label: string }[] = [
  { id: 1, label: "Head" },
  { id: 2, label: "Neck" },
  { id: 3, label: "Shoulders" },
  { id: 15, label: "Back" },
  { id: 5, label: "Chest" },
  { id: 4, label: "Shirt" },
  { id: 19, label: "Tabard" },
  { id: 9, label: "Wrists" },
  { id: 10, label: "Hands" },
  { id: 6, label: "Waist" },
  { id: 7, label: "Legs" },
  { id: 8, label: "Feet" },
  { id: 11, label: "Ring" },
  { id: 12, label: "Ring" },
  { id: 13, label: "Trinket" },
  { id: 14, label: "Trinket" },
  { id: 16, label: "Main hand" },
  { id: 17, label: "Off hand" },
  { id: 18, label: "Ranged" },
];

export const STAT_LABELS: Record<string, string> = {
  health: "Health",
  armor: "Armor",
  strength: "Strength",
  agility: "Agility",
  stamina: "Stamina",
  intellect: "Intellect",
  spirit: "Spirit",
};

export function timeAgo(ts: number | null | undefined): string {
  if (!ts) return "never";
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 90) return "just now";
  const units: [number, string][] = [
    [31536000, "year"],
    [2592000, "month"],
    [86400, "day"],
    [3600, "hour"],
    [60, "minute"],
  ];
  for (const [size, name] of units) {
    if (s >= size) {
      const n = Math.floor(s / size);
      return `${n} ${name}${n === 1 ? "" : "s"} ago`;
    }
  }
  return "just now";
}

/** "Elômië Nelore" -> the character's page on Blizzard's WoW: Forever Armory. */
/**
 * Hover text for a character's name. Guild notes are only ever shown this
 * way: "Gazlowe alt of Thrall: bank alt".
 */
export function noteTitle(name: string, note?: string | null, altOf?: string | null): string | undefined {
  const text = (note ?? "").trim();
  if (!altOf && !text) return undefined;
  return `${name}${altOf ? ` alt of ${altOf}` : ""}${text ? `: ${text}` : ""}`;
}

export function armoryUrl(name: string): string {
  const slug = name.trim().toLowerCase().split(/\s+/).join("-");
  return `https://worldofwarcraft.blizzard.com/en-gb/forever/eu/armory/character/${encodeURIComponent(slug)}`;
}
