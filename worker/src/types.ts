export interface Env {
  DB: D1Database;
  HUB: DurableObjectNamespace;
  ASSETS: Fetcher;
  PUBLIC_URL: string;
  DISCORD_CLIENT_ID: string;
  DISCORD_CLIENT_SECRET: string;
  DISCORD_BOT_TOKEN: string;
  /** Optional: only this Discord user may become the super user. */
  SUPERUSER_DISCORD_ID?: string;
  /** Optional: Discord API base, overridden by the local test harness. */
  DISCORD_API?: string;
}

// ------------------------------------------------------------- database rows

export interface MemberRow {
  id: string;
  username: string;
  global_name: string | null;
  nick: string | null;
  avatar: string | null;
  roles: string;
  joined_at: string | null;
  in_role: number;
  main_character: string | null;
  updated_at: number;
}

export interface CharacterRow {
  key: string;
  name: string;
  realm: string;
  level: number | null;
  class: string | null;
  rank: string | null;
  rank_index: number | null;
  note: string;
  officer_note: string;
  zone: string | null;
  last_online: number | null;
  detail: string | null;
  owner_id: string | null;
  owner_source: string | null;
  seen_at: number;
  updated_at: number;
}

// ------------------------------------------------------- character details

export interface GearItem {
  id: number | null;
  name: string | null;
  quality: number | null;
  ilvl: number | null;
  link: string | null;
}

export interface Profession {
  name: string;
  rank: number;
  max: number;
  primary?: boolean;
}

/** Something a profession can make. */
export interface Recipe {
  name: string;
  /** Recipe (spell) id, when the game gave one. */
  id?: number;
  /** Id of the item it makes. */
  item?: number;
}

export interface RecipeList {
  ts: number;
  rank: number | null;
  items: Recipe[];
}

export interface RecipeRow {
  character_key: string;
  profession: string;
  rank: number | null;
  ts: number;
  items: string;
}

export interface CharacterDetail {
  source?: string;
  ts?: number;
  race?: string;
  sex?: number;
  spec?: string;
  ilvl?: number;
  talents?: string;
  talentNodes?: string;
  gear?: Record<string, GearItem>;
  gearTs?: number;
  professions?: Profession[];
  profTs?: number;
  stats?: Record<string, number>;
}

// ------------------------------------------------------------ roster views

/** A character as shown in the grid. */
export interface CharSummary {
  key: string;
  name: string;
  level: number | null;
  class: string | null;
}

/** One grid row: a Discord member and the characters that belong to them. */
export interface PlayerRow {
  id: string;
  name: string;
  username: string;
  avatar: string | null;
  /** Holds the Discord role chosen as "officer" in Settings. */
  officer: boolean;
  main: CharSummary | null;
  alts: CharSummary[];
  notes: { name: string; note: string }[];
}

/** A guild character that could not be matched to a Discord member. */
export interface UnlinkedRow extends CharSummary {
  rank: string | null;
  note: string;
}

export interface RosterView {
  players: Record<string, PlayerRow>;
  unlinked: Record<string, UnlinkedRow>;
}

/** Changed columns only; a null row means it was removed. */
export interface RosterDiff {
  players: Record<string, Partial<PlayerRow> | null>;
  unlinked: Record<string, Partial<UnlinkedRow> | null>;
}
