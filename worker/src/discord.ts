// Discord: OAuth sign-in for people, and a bot-token REST client that reads
// the server's members and roles (the "Discord client" of the project).

import { getConfig, loadView, logEvent, now, runAll, setConfigStmt } from "./db";
import { broadcast, kick } from "./hub";
import type { Env, MemberRow } from "./types";
import { diffViews } from "./view";

const DEFAULT_API = "https://discord.com/api/v10";

export interface DiscordUser {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
  bot?: boolean;
}

export interface DiscordMember {
  user: DiscordUser;
  nick?: string | null;
  roles: string[];
  joined_at?: string | null;
}

export interface DiscordRole {
  id: string;
  name: string;
  color: number;
  position: number;
  managed?: boolean;
}

const api = (env: Env) => (env.DISCORD_API || DEFAULT_API).replace(/\/$/, "");

export function redirectUri(env: Env): string {
  return `${env.PUBLIC_URL.replace(/\/$/, "")}/auth/callback`;
}

export function authorizeUrl(env: Env, state: string): string {
  const base = env.DISCORD_API ? `${api(env)}/oauth2/authorize` : "https://discord.com/oauth2/authorize";
  const q = new URLSearchParams({
    client_id: env.DISCORD_CLIENT_ID,
    response_type: "code",
    scope: "identify",
    redirect_uri: redirectUri(env),
    state,
    prompt: "none",
  });
  return `${base}?${q}`;
}

/** Exchange an OAuth code for the Discord user who signed in. */
export async function userFromCode(env: Env, code: string): Promise<DiscordUser | null> {
  const tokenRes = await fetch(`${api(env)}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.DISCORD_CLIENT_ID,
      client_secret: env.DISCORD_CLIENT_SECRET,
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri(env),
    }),
  });
  if (!tokenRes.ok) return null;
  const token = (await tokenRes.json()) as { access_token?: string };
  if (!token.access_token) return null;
  const userRes = await fetch(`${api(env)}/users/@me`, { headers: { authorization: `Bearer ${token.access_token}` } });
  if (!userRes.ok) return null;
  return (await userRes.json()) as DiscordUser;
}

async function bot<T>(env: Env, path: string): Promise<{ status: number; data: T | null }> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${api(env)}${path}`, { headers: { authorization: `Bot ${env.DISCORD_BOT_TOKEN}` } });
    if (res.status === 429 && attempt < 3) {
      const body = (await res.json().catch(() => ({}))) as { retry_after?: number };
      await new Promise((r) => setTimeout(r, Math.min(5000, (body.retry_after ?? 1) * 1000)));
      continue;
    }
    if (!res.ok) return { status: res.status, data: null };
    return { status: res.status, data: (await res.json()) as T };
  }
}

export async function botGuilds(env: Env): Promise<{ id: string; name: string; icon: string | null }[]> {
  return (await bot<{ id: string; name: string; icon: string | null }[]>(env, "/users/@me/guilds")).data ?? [];
}

export async function guildRoles(env: Env, guildId: string): Promise<DiscordRole[] | null> {
  return (await bot<DiscordRole[]>(env, `/guilds/${guildId}/roles`)).data;
}

/** The member, null if they are not in the server, undefined if Discord failed. */
export async function guildMember(env: Env, guildId: string, userId: string): Promise<DiscordMember | null | undefined> {
  const res = await bot<DiscordMember>(env, `/guilds/${guildId}/members/${userId}`);
  if (res.data) return res.data;
  return res.status === 404 ? null : undefined;
}

async function allGuildMembers(env: Env, guildId: string): Promise<DiscordMember[] | null> {
  const out: DiscordMember[] = [];
  let after = "0";
  for (let page = 0; page < 100; page++) {
    const res = await bot<DiscordMember[]>(env, `/guilds/${guildId}/members?limit=1000&after=${after}`);
    if (!res.data) return null;
    out.push(...res.data);
    if (res.data.length < 1000) break;
    after = res.data[res.data.length - 1].user.id;
  }
  return out;
}

export function memberStmt(env: Env, m: DiscordMember, roleId: string): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO members (id, username, global_name, nick, avatar, roles, joined_at, in_role, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET username = excluded.username, global_name = excluded.global_name,
       nick = excluded.nick, avatar = excluded.avatar, roles = excluded.roles, joined_at = excluded.joined_at,
       in_role = excluded.in_role, updated_at = excluded.updated_at`,
  ).bind(
    m.user.id,
    m.user.username,
    m.user.global_name ?? null,
    m.nick ?? null,
    m.user.avatar ?? null,
    JSON.stringify([...m.roles].sort()),
    m.joined_at ?? null,
    m.roles.includes(roleId) ? 1 : 0,
    now(),
  );
}

function sameMember(row: MemberRow, m: DiscordMember, roleId: string): boolean {
  return (
    row.username === m.user.username &&
    row.global_name === (m.user.global_name ?? null) &&
    row.nick === (m.nick ?? null) &&
    row.avatar === (m.user.avatar ?? null) &&
    row.roles === JSON.stringify([...m.roles].sort()) &&
    row.joined_at === (m.joined_at ?? null) &&
    row.in_role === (m.roles.includes(roleId) ? 1 : 0)
  );
}

export interface SyncResult {
  ok: boolean;
  message: string;
}

/**
 * Pull the server's member list and roles into the database, tell connected
 * browsers what changed, and sign out anyone who lost the role.
 */
export async function syncMembers(env: Env, actor: string | null = null): Promise<SyncResult> {
  const cfg = await getConfig(env);
  if (!cfg.guild_id || !cfg.role_id) return { ok: false, message: "Discord server and role are not configured yet." };

  const [roles, members] = await Promise.all([guildRoles(env, cfg.guild_id), allGuildMembers(env, cfg.guild_id)]);
  if (!roles || !members) {
    const message =
      "Discord refused the member list. Check the bot is in the server and has the Server Members intent enabled.";
    await logEvent(env, "sync-failed", actor, message);
    return { ok: false, message };
  }

  const before = await loadView(env);
  const { results: existing } = await env.DB.prepare("SELECT * FROM members").all<MemberRow>();
  const byId = new Map(existing.map((r) => [r.id, r]));
  const people = members.filter((m) => !m.user.bot);
  const seen = new Set(people.map((m) => m.user.id));

  const statements: D1PreparedStatement[] = [];
  let added = 0;
  let updated = 0;
  for (const m of people) {
    const row = byId.get(m.user.id);
    if (!row) added++;
    else if (!sameMember(row, m, cfg.role_id)) updated++;
    else continue;
    statements.push(memberStmt(env, m, cfg.role_id));
  }

  const revoked: string[] = [];
  let removed = 0;
  for (const row of existing) {
    const current = people.find((m) => m.user.id === row.id);
    const stillInRole = !!current && current.roles.includes(cfg.role_id);
    if (row.in_role && !stillInRole && row.id !== cfg.superuser_id) revoked.push(row.id);
    if (!seen.has(row.id)) {
      removed++;
      statements.push(env.DB.prepare("DELETE FROM members WHERE id = ?").bind(row.id));
      statements.push(
        env.DB.prepare("UPDATE characters SET owner_id = NULL, owner_source = NULL WHERE owner_id = ?").bind(row.id),
      );
    }
  }
  for (const id of revoked) {
    statements.push(env.DB.prepare("DELETE FROM sessions WHERE discord_id = ?").bind(id));
    statements.push(env.DB.prepare("DELETE FROM uploader_tokens WHERE discord_id = ?").bind(id));
  }

  statements.push(env.DB.prepare("DELETE FROM roles"));
  for (const r of roles) {
    statements.push(
      env.DB.prepare("INSERT INTO roles (id, name, color, position) VALUES (?, ?, ?, ?)").bind(r.id, r.name, r.color, r.position),
    );
  }
  const roleName = roles.find((r) => r.id === cfg.role_id)?.name;
  if (roleName && roleName !== cfg.role_name) statements.push(setConfigStmt(env, "role_name", roleName));
  const officerName = roles.find((r) => r.id === cfg.officer_role_id)?.name;
  if (officerName && officerName !== cfg.officer_role_name) statements.push(setConfigStmt(env, "officer_role_name", officerName));
  statements.push(setConfigStmt(env, "last_sync", String(now())));
  await runAll(env, statements);

  const diff = diffViews(before, await loadView(env));
  await broadcast(env, diff);
  if (revoked.length) await kick(env, revoked);

  const inRole = people.filter((m) => m.roles.includes(cfg.role_id!)).length;
  const message = `${people.length} members, ${inRole} with the role`;
  if (added || updated || removed || actor) {
    await logEvent(env, "sync", actor, `${message} (+${added} new, ${updated} changed, ${removed} left)`);
  }
  return { ok: true, message };
}

/** What Discord says about the bot token, for the Settings page. */
export async function botDiagnosis(env: Env): Promise<{ bot: string | null; problem: string | null }> {
  const me = await bot<DiscordUser>(env, "/users/@me");
  if (me.status === 401) {
    return { bot: null, problem: "Discord rejected the bot token (401). DISCORD_BOT_TOKEN must be the token from the application's Bot page (Reset Token), not the client secret or public key." };
  }
  if (!me.data) return { bot: null, problem: `Discord did not answer the bot (HTTP ${me.status}).` };
  const guilds = await bot<unknown[]>(env, "/users/@me/guilds");
  if (!guilds.data) return { bot: me.data.username, problem: `Discord would not list the bot's servers (HTTP ${guilds.status}).` };
  if (guilds.data.length === 0) {
    return {
      bot: me.data.username,
      problem: `The token works and belongs to the bot "${me.data.username}", but that bot is not a member of any server. Check that the bot added to your server has this exact name, and that it was invited with the "bot" scope (it should appear in the server's member list).`,
    };
  }
  return { bot: me.data.username, problem: null };
}
