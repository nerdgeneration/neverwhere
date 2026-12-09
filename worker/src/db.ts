import type { Env, RosterView } from "./types";
import { buildView, type CharLite, type MemberLite } from "./view";

export const now = () => Math.floor(Date.now() / 1000);

export type ConfigKey =
  | "superuser_id"
  | "guild_id"
  | "guild_name"
  | "role_id"
  | "role_name"
  | "officer_role_id"
  | "officer_role_name"
  | "wow_guild"
  | "roster_ts"
  | "last_sync"
  | "last_upload";

export async function getConfig(env: Env): Promise<Partial<Record<ConfigKey, string>>> {
  const { results } = await env.DB.prepare("SELECT key, value FROM config").all<{ key: ConfigKey; value: string }>();
  const out: Partial<Record<ConfigKey, string>> = {};
  for (const r of results) out[r.key] = r.value;
  return out;
}

export function setConfigStmt(env: Env, key: ConfigKey, value: string): D1PreparedStatement {
  return env.DB.prepare("INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(
    key,
    value,
  );
}

export async function setConfig(env: Env, key: ConfigKey, value: string): Promise<void> {
  await setConfigStmt(env, key, value).run();
}

export async function logEvent(env: Env, kind: string, actor: string | null, summary: string): Promise<void> {
  await env.DB.prepare("INSERT INTO events (ts, kind, actor, summary) VALUES (?, ?, ?, ?)")
    .bind(now(), kind, actor, summary.slice(0, 500))
    .run();
}

/** Run statements in batches (D1 limits the size of a single batch). */
export async function runAll(env: Env, statements: D1PreparedStatement[], size = 40): Promise<void> {
  for (let i = 0; i < statements.length; i += size) {
    await env.DB.batch(statements.slice(i, i + size));
  }
}

/** Lists of character keys that share a WoW account. */
export function accountGroups(rows: { chars: string }[]): string[][] {
  const out: string[][] = [];
  for (const r of rows) {
    try {
      const keys = JSON.parse(r.chars);
      if (Array.isArray(keys)) out.push(keys.filter((k): k is string => typeof k === "string"));
    } catch {
      // ignore a damaged row
    }
  }
  return out;
}

export async function loadView(env: Env): Promise<RosterView> {
  const [members, chars, officer, accounts] = await env.DB.batch([
    env.DB.prepare("SELECT id, username, global_name, nick, avatar, main_character, roles FROM members WHERE in_role = 1"),
    env.DB.prepare("SELECT key, name, level, class, rank, rank_index, note, owner_id FROM characters"),
    env.DB.prepare("SELECT value FROM config WHERE key = 'officer_role_id'"),
    env.DB.prepare("SELECT chars FROM accounts"),
  ]);
  const officerRole = (officer.results[0] as { value: string } | undefined)?.value ?? null;
  return buildView(members.results as MemberLite[], chars.results as CharLite[], officerRole, accountGroups(accounts.results as { chars: string }[]));
}

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomHex(bytes: number): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return [...buf].map((b) => b.toString(16).padStart(2, "0")).join("");
}
