// Typed access to the worker's API.

export interface CharSummary {
  key: string;
  name: string;
  level: number | null;
  class: string | null;
}

export interface PlayerRow {
  id: string;
  name: string;
  username: string;
  avatar: string | null;
  officer: boolean;
  main: CharSummary | null;
  alts: CharSummary[];
  notes: { name: string; note: string }[];
}

export interface UnlinkedRow extends CharSummary {
  rank: string | null;
  note: string;
}

export interface RosterMeta {
  guild: string | null;
  lastUpload: number | null;
  lastSync: number | null;
}

export interface DiffMessage {
  type: "diff";
  players: Record<string, Partial<PlayerRow> | null>;
  unlinked: Record<string, Partial<UnlinkedRow> | null>;
  characters: string[];
}

export interface GearItem {
  id: number | null;
  name: string | null;
  quality: number | null;
  ilvl: number | null;
  link: string | null;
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
  professions?: { name: string; rank: number; max: number; primary?: boolean; recipes?: number }[];
  profTs?: number;
  stats?: Record<string, number>;
}

export interface Character {
  key: string;
  name: string;
  realm: string;
  level: number | null;
  class: string | null;
  rank: string | null;
  rankIndex: number | null;
  note: string;
  officerNote?: string;
  zone: string | null;
  lastOnline: number | null;
  seenAt: number;
  linked: string | null;
  detail: CharacterDetail | null;
}

export interface Player {
  id: string;
  name: string;
  username: string;
  globalName: string | null;
  nick: string | null;
  avatar: string | null;
  joinedAt: string | null;
  roles: { name: string; color: number }[];
  officer: boolean;
  main: string | null;
  characters: Character[];
  canEdit: boolean;
}

export interface CharacterPage {
  character: Character;
  owner: { id: string; name: string } | null;
  canAssign: boolean;
  canClaim: boolean;
  members?: { id: string; name: string }[];
}

export interface RecipesPage {
  character: CharSummary;
  owner: { id: string; name: string } | null;
  profession: { name: string; rank: number; max: number };
  recordedAt: number | null;
  recipes: { name: string; id?: number; item?: number }[];
}

export interface Me {
  user: { id: string; name: string; avatar: string | null; isSuperuser: boolean; isOfficer: boolean };
  configured: boolean;
  guild: string | null;
  discordServer: string | null;
  role: string | null;
  officerRole: string | null;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? "GET",
    headers: init?.body !== undefined ? { "content-type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    credentials: "same-origin",
  });
  if (!res.ok) {
    let message = res.status === 403 ? "403 Forbidden" : `Request failed (${res.status})`;
    try {
      const body = (await res.clone().json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // Not JSON; keep the generic message.
    }
    throw new ApiError(res.status, message);
  }
  return (await res.json()) as T;
}
