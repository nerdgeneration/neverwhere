import { withRecipeProfessions } from "./detail";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { accountGroups, getConfig, loadView, logEvent, now, randomHex, runAll, setConfigStmt, sha256 } from "./db";
import { authorizeUrl, botDiagnosis, botGuilds, guildMember, guildRoles, memberStmt, syncMembers, userFromCode } from "./discord";
import { broadcast, connect, RosterHub } from "./hub";
import { ingestUpload, UploadError } from "./ingest";
import type { CharacterDetail, CharacterRow, Env, MemberRow, Recipe, RecipeRow } from "./types";
import { avatarUrl, diffViews, displayName, hasRole, resolveOwners } from "./view";

export { RosterHub };

interface Viewer {
  id: string;
  name: string;
  avatar: string | null;
  isSuperuser: boolean;
  /** Holds the Discord role chosen as "officer". Nothing depends on it yet. */
  isOfficer: boolean;
}

type App = { Bindings: Env; Variables: { viewer: Viewer } };
type Ctx = Context<App>;

const SESSION_COOKIE = "nw_session";
const OAUTH_COOKIE = "nw_oauth";
const SESSION_DAYS = 30;
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

const app = new Hono<App>();

const forbidden = () => new Response("403 Forbidden", { status: 403, headers: { "content-type": "text/plain" } });
const isHttps = (c: Ctx) => new URL(c.req.url).protocol === "https:";

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "Something went wrong on the server." }, 500);
});

// --------------------------------------------------------------- who is this

/** Signed in AND still allowed: the super user, or a member with the role. */
async function viewerFor(env: Env, discordId: string): Promise<Viewer | null> {
  const [cfg, member] = await Promise.all([
    getConfig(env),
    env.DB.prepare("SELECT * FROM members WHERE id = ?").bind(discordId).first<MemberRow>(),
  ]);
  const isSuperuser = cfg.superuser_id === discordId;
  if (!isSuperuser && !(member && member.in_role === 1)) return null;
  return {
    id: discordId,
    name: member ? displayName(member) : "Super user",
    avatar: member ? avatarUrl(member) : null,
    isSuperuser,
    isOfficer: !!member && hasRole(member, cfg.officer_role_id),
  };
}

async function sessionUser(c: Ctx): Promise<string | null> {
  const cookie = getCookie(c, SESSION_COOKIE);
  if (!cookie) return null;
  const row = await c.env.DB.prepare("SELECT discord_id FROM sessions WHERE id = ? AND expires_at > ?")
    .bind(await sha256(cookie), now())
    .first<{ discord_id: string }>();
  return row?.discord_id ?? null;
}

/** 401 when not signed in, 403 when signed in but not (or no longer) allowed. */
const requireMember = async (c: Ctx, next: () => Promise<void>) => {
  // Browsers attach the session cookie to cross-site requests too; only
  // accept state-changing calls that come from our own pages.
  if (c.req.method !== "GET") {
    const origin = c.req.header("origin");
    if (origin && origin !== new URL(c.req.url).origin) return forbidden();
  }
  const id = await sessionUser(c);
  if (!id) return c.json({ error: "Not signed in." }, 401);
  const viewer = await viewerFor(c.env, id);
  if (!viewer) return forbidden();
  c.set("viewer", viewer);
  await next();
};

const requireSuperuser = async (c: Ctx, next: () => Promise<void>) => {
  if (!c.get("viewer").isSuperuser) return forbidden();
  await next();
};

// ------------------------------------------------------------ Discord login

function safeNext(path: string | undefined): string {
  return path && path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/auth") ? path : "/";
}

app.get("/auth/login", (c) => {
  const state = randomHex(16);
  setCookie(c, OAUTH_COOKIE, `${state}|${safeNext(c.req.query("next"))}`, {
    httpOnly: true,
    secure: isHttps(c),
    sameSite: "Lax",
    path: "/auth",
    maxAge: 600,
  });
  return c.redirect(authorizeUrl(c.env, state));
});

app.get("/auth/callback", async (c) => {
  const [state, next] = (getCookie(c, OAUTH_COOKIE) ?? "").split("|");
  deleteCookie(c, OAUTH_COOKIE, { path: "/auth" });
  const code = c.req.query("code");
  if (!code || !state || c.req.query("state") !== state) return forbidden();

  const user = await userFromCode(c.env, code);
  if (!user) return forbidden();

  // The first person to sign in becomes the super user (optionally pinned to
  // one Discord account with SUPERUSER_DISCORD_ID).
  let cfg = await getConfig(c.env);
  if (!cfg.superuser_id && (!c.env.SUPERUSER_DISCORD_ID || c.env.SUPERUSER_DISCORD_ID === user.id)) {
    await c.env.DB.prepare("INSERT OR IGNORE INTO config (key, value) VALUES ('superuser_id', ?)").bind(user.id).run();
    cfg = await getConfig(c.env);
    if (cfg.superuser_id === user.id) {
      await memberStmt(c.env, { user, roles: [] }, "").run();
      await logEvent(c.env, "claimed", user.username, "Became the super user");
    }
  }
  const isSuperuser = cfg.superuser_id === user.id;

  // Everyone else must be in the chosen server with the chosen role, right now.
  let allowed = isSuperuser;
  if (cfg.guild_id && cfg.role_id) {
    const member = await guildMember(c.env, cfg.guild_id, user.id);
    if (member) {
      await memberStmt(c.env, { ...member, user }, cfg.role_id).run();
      if (member.roles.includes(cfg.role_id)) allowed = true;
    }
  }
  if (!allowed) return forbidden();

  const token = randomHex(32);
  await c.env.DB.prepare("INSERT INTO sessions (id, discord_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await sha256(token), user.id, now(), now() + SESSION_DAYS * 86400)
    .run();
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: isHttps(c),
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_DAYS * 86400,
  });
  return c.redirect(isSuperuser && !(cfg.guild_id && cfg.role_id) ? "/settings" : safeNext(next));
});

app.post("/auth/logout", async (c) => {
  const cookie = getCookie(c, SESSION_COOKIE);
  if (cookie) await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(await sha256(cookie)).run();
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.json({ ok: true });
});

// ------------------------------------------------------------- uploader app
// These are called by the Windows app, not a browser: no cookie involved.

const LINK_TTL = 600;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function linkCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]);
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

app.post("/api/uploader/link/start", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { device?: unknown };
  const device = typeof body.device === "string" ? body.device.slice(0, 60) : null;
  await c.env.DB.prepare("DELETE FROM link_codes WHERE expires_at < ?").bind(now()).run();
  const pending = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM link_codes").first<{ n: number }>();
  if ((pending?.n ?? 0) > 200) return c.json({ error: "Too many link requests. Try again in a few minutes." }, 429);

  const code = linkCode();
  const secret = randomHex(32);
  await c.env.DB.prepare("INSERT INTO link_codes (code, secret_hash, device, expires_at) VALUES (?, ?, ?, ?)")
    .bind(code, await sha256(secret), device, now() + LINK_TTL)
    .run();
  const base = c.env.PUBLIC_URL.replace(/\/$/, "");
  return c.json({ code, secret, verifyUrl: `${base}/link?code=${code}`, expiresIn: LINK_TTL, interval: 3 });
});

app.post("/api/uploader/link/poll", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { secret?: unknown };
  if (typeof body.secret !== "string") return c.json({ status: "expired" }, 410);
  const hash = await sha256(body.secret);
  const row = await c.env.DB.prepare("SELECT * FROM link_codes WHERE secret_hash = ?")
    .bind(hash)
    .first<{ code: string; expires_at: number; approved_by: string | null; token: string | null }>();
  if (!row || row.expires_at < now()) return c.json({ status: "expired" }, 410);
  if (!row.token || !row.approved_by) return c.json({ status: "pending" });

  // Hand the token over exactly once.
  await c.env.DB.prepare("DELETE FROM link_codes WHERE code = ?").bind(row.code).run();
  const viewer = await viewerFor(c.env, row.approved_by);
  return c.json({ status: "approved", token: row.token, user: viewer?.name ?? "" });
});

app.post("/api/upload", async (c) => {
  const auth = c.req.header("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return c.json({ error: "Missing uploader token." }, 401);
  const tokenId = await sha256(token);
  const row = await c.env.DB.prepare("SELECT discord_id FROM uploader_tokens WHERE id = ?")
    .bind(tokenId)
    .first<{ discord_id: string }>();
  if (!row) return c.json({ error: "Unknown uploader token. Link the uploader again." }, 401);
  const viewer = await viewerFor(c.env, row.discord_id);
  if (!viewer) return forbidden();

  if (Number(c.req.header("content-length") ?? 0) > MAX_UPLOAD_BYTES) return c.json({ error: "File too large." }, 413);
  const text = await c.req.text();
  if (text.length > MAX_UPLOAD_BYTES) return c.json({ error: "File too large." }, 413);

  try {
    const result = await ingestUpload(c.env, viewer.id, viewer.name, text);
    await c.env.DB.prepare("UPDATE uploader_tokens SET last_used_at = ? WHERE id = ?").bind(now(), tokenId).run();
    return c.json(result);
  } catch (e) {
    if (e instanceof UploadError) return c.json({ error: e.message }, 400);
    throw e;
  }
});

// -------------------------------------------------------- signed-in website

app.use("/api/*", requireMember);

app.get("/api/me", async (c) => {
  const cfg = await getConfig(c.env);
  return c.json({
    user: c.get("viewer"),
    configured: !!(cfg.guild_id && cfg.role_id),
    guild: cfg.wow_guild ?? null,
    discordServer: cfg.guild_name ?? null,
    role: cfg.role_name ?? null,
    officerRole: cfg.officer_role_name ?? null,
  });
});

app.get("/api/roster", async (c) => {
  const [view, cfg] = await Promise.all([loadView(c.env), getConfig(c.env)]);
  return c.json({
    players: Object.values(view.players),
    unlinked: Object.values(view.unlinked),
    meta: {
      guild: cfg.wow_guild ?? null,
      lastUpload: Number(cfg.last_upload ?? 0) || null,
      lastSync: Number(cfg.last_sync ?? 0) || null,
    },
  });
});

app.get("/api/ws", async (c) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") return c.text("Expected a websocket", 426);
  return connect(c.env, c.req.raw, c.get("viewer").id);
});

/** "character key\nprofession" -> how many recipes are recorded. */
/** Recorded recipe lists per character: profession, skill and how many. */
type RecipeCounts = Map<string, { name: string; rank: number; n: number }[]>;

async function recipeCounts(env: Env): Promise<RecipeCounts> {
  const { results } = await env.DB.prepare(
    "SELECT character_key AS k, profession AS p, rank AS r, json_array_length(items) AS n FROM recipes ORDER BY profession",
  ).all<{ k: string; p: string; r: number | null; n: number }>();
  const out: RecipeCounts = new Map();
  for (const r of results) {
    const list = out.get(r.k) ?? [];
    list.push({ name: r.p, rank: r.r ?? 0, n: r.n });
    out.set(r.k, list);
  }
  return out;
}

function characterJson(row: CharacterRow, viewer: Viewer, recipes: RecipeCounts) {
  const detail = row.detail ? (JSON.parse(row.detail) as CharacterDetail) : null;
  const recorded = recipes.get(row.key) ?? [];
  const professions = detail
    ? withRecipeProfessions(detail.professions, recorded).map((p) => ({ ...p, recipes: recorded.find((r) => r.name === p.name)?.n ?? 0 }))
    : undefined;
  return {
    key: row.key,
    name: row.name,
    realm: row.realm,
    level: row.level,
    class: row.class,
    rank: row.rank,
    rankIndex: row.rank_index,
    note: row.note,
    // Officer notes are for the super user's eyes only.
    officerNote: viewer.isSuperuser ? row.officer_note : undefined,
    zone: row.zone,
    lastOnline: row.last_online,
    seenAt: row.seen_at,
    linked: row.owner_source,
    detail: detail ? { ...detail, professions } : null,
  };
}

async function ownership(env: Env) {
  const [members, chars, accounts] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM members WHERE in_role = 1"),
    env.DB.prepare("SELECT * FROM characters"),
    env.DB.prepare("SELECT chars FROM accounts"),
  ]);
  const m = members.results as MemberRow[];
  const ch = chars.results as CharacterRow[];
  return { members: m, chars: ch, owners: resolveOwners(m, ch, accountGroups(accounts.results as { chars: string }[])) };
}

app.get("/api/players/:id", async (c) => {
  const viewer = c.get("viewer");
  const { members, chars, owners } = await ownership(c.env);
  const member = members.find((m) => m.id === c.req.param("id"));
  if (!member) return c.json({ error: "No such player." }, 404);

  const [view, recipes, cfg] = await Promise.all([loadView(c.env), recipeCounts(c.env), getConfig(c.env)]);
  const row = view.players[member.id];
  const mine = chars.filter((ch) => owners.get(ch.key) === member.id);
  const order = [row.main?.key, ...row.alts.map((a) => a.key)];
  mine.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));

  const { results: roles } = await c.env.DB.prepare("SELECT * FROM roles ORDER BY position DESC").all<{
    id: string;
    name: string;
    color: number;
  }>();
  const memberRoles = new Set(JSON.parse(member.roles) as string[]);
  return c.json({
    id: member.id,
    name: displayName(member),
    username: member.username,
    globalName: member.global_name,
    nick: member.nick,
    avatar: avatarUrl(member),
    joinedAt: member.joined_at,
    roles: roles.filter((r) => memberRoles.has(r.id) && r.name !== "@everyone").map((r) => ({ name: r.name, color: r.color })),
    officer: hasRole(member, cfg.officer_role_id),
    main: row.main?.key ?? null,
    characters: mine.map((ch) => characterJson(ch, viewer, recipes)),
    canEdit: viewer.isSuperuser || viewer.id === member.id,
  });
});

app.get("/api/characters/:key", async (c) => {
  const viewer = c.get("viewer");
  const { members, chars, owners } = await ownership(c.env);
  const row = chars.find((ch) => ch.key === c.req.param("key"));
  if (!row) return c.json({ error: "No such character." }, 404);
  const owner = members.find((m) => m.id === owners.get(row.key));
  return c.json({
    character: characterJson(row, viewer, await recipeCounts(c.env)),
    owner: owner ? { id: owner.id, name: displayName(owner) } : null,
    canAssign: viewer.isSuperuser,
    canClaim: !owner && members.some((m) => m.id === viewer.id),
    members: viewer.isSuperuser
      ? members.map((m) => ({ id: m.id, name: displayName(m) })).sort((a, b) => a.name.localeCompare(b.name))
      : undefined,
  });
});

// Everything one character can make with one profession.
app.get("/api/characters/:key/recipes/:profession", async (c) => {
  const key = c.req.param("key");
  const profession = c.req.param("profession");
  const { members, chars, owners } = await ownership(c.env);
  const row = chars.find((ch) => ch.key === key);
  if (!row) return c.json({ error: "No such character." }, 404);
  const detail = row.detail ? (JSON.parse(row.detail) as CharacterDetail) : null;
  const skill = detail?.professions?.find((p) => p.name === profession);
  if (!skill) return c.json({ error: "This character does not have that profession." }, 404);
  const list = await c.env.DB.prepare("SELECT * FROM recipes WHERE character_key = ? AND profession = ?")
    .bind(key, profession)
    .first<RecipeRow>();
  const owner = members.find((m) => m.id === owners.get(row.key));
  return c.json({
    character: { key: row.key, name: row.name, level: row.level, class: row.class },
    owner: owner ? { id: owner.id, name: displayName(owner) } : null,
    profession: skill,
    recordedAt: list?.ts ?? null,
    recipes: list ? (JSON.parse(list.items) as Recipe[]) : [],
  });
});

// What the roster search looks through beyond the grid's own columns:
// professions with their skill, worn items and things each character can make.
app.get("/api/search-index", async (c) => {
  const [chars, recipes] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT key, detail FROM characters WHERE detail IS NOT NULL"),
    c.env.DB.prepare("SELECT character_key, profession, rank, items FROM recipes ORDER BY profession"),
  ]);
  const made = new Map<string, string[]>();
  const recorded = new Map<string, { name: string; rank: number }[]>();
  for (const r of recipes.results as Pick<RecipeRow, "character_key" | "profession" | "rank" | "items">[]) {
    made.set(`${r.character_key}\n${r.profession}`, (JSON.parse(r.items) as Recipe[]).map((i) => i.name));
    const list = recorded.get(r.character_key) ?? [];
    list.push({ name: r.profession, rank: r.rank ?? 0 });
    recorded.set(r.character_key, list);
  }
  const out: Record<string, { professions: { name: string; rank: number; recipes: string[] }[]; gear: string[] }> = {};
  for (const row of chars.results as { key: string; detail: string }[]) {
    const d = JSON.parse(row.detail) as CharacterDetail;
    const professions = withRecipeProfessions(d.professions, recorded.get(row.key) ?? []).map((p) => ({
      name: p.name,
      rank: p.rank,
      recipes: made.get(`${row.key}\n${p.name}`) ?? [],
    }));
    const gear = Object.values(d.gear ?? {})
      .map((g) => g.name)
      .filter((n): n is string => !!n);
    if (professions.length || gear.length) out[row.key] = { professions, gear };
  }
  return c.json({ characters: out });
});

/** Apply a change, then tell every browser what it did to the grid. */
async function mutate(env: Env, statements: D1PreparedStatement[], characters: string[] = []) {
  const before = await loadView(env);
  await runAll(env, statements);
  await broadcast(env, diffViews(before, await loadView(env)), characters);
}

// Link a character to a Discord member (or unlink with memberId: null).
// Members may claim an unlinked character for themselves; the super user may
// assign anything to anyone.
app.post("/api/characters/:key/owner", async (c) => {
  const viewer = c.get("viewer");
  const key = c.req.param("key");
  const body = (await c.req.json().catch(() => ({}))) as { memberId?: string | null };
  const memberId = body.memberId ?? null;

  const { members, chars, owners } = await ownership(c.env);
  if (!chars.some((ch) => ch.key === key)) return c.json({ error: "No such character." }, 404);
  if (memberId && !members.some((m) => m.id === memberId)) return c.json({ error: "No such player." }, 404);
  const current = owners.get(key) ?? null;
  const claimingOwn = memberId === viewer.id && current === null;
  const releasingOwn = memberId === null && current === viewer.id;
  if (!viewer.isSuperuser && !claimingOwn && !releasingOwn) return forbidden();

  await mutate(
    c.env,
    [
      c.env.DB.prepare("UPDATE characters SET owner_id = ?, owner_source = ?, updated_at = ? WHERE key = ?").bind(
        memberId,
        "manual",
        now(),
        key,
      ),
    ],
    [key],
  );
  await logEvent(c.env, "link", viewer.name, memberId ? `${key} linked to ${memberId}` : `${key} unlinked`);
  return c.json({ ok: true });
});

// Choose which character is a player's main (key: null = decide automatically).
app.post("/api/players/:id/main", async (c) => {
  const viewer = c.get("viewer");
  const id = c.req.param("id");
  if (!viewer.isSuperuser && viewer.id !== id) return forbidden();
  const body = (await c.req.json().catch(() => ({}))) as { key?: string | null };
  await mutate(c.env, [c.env.DB.prepare("UPDATE members SET main_character = ? WHERE id = ?").bind(body.key ?? null, id)]);
  return c.json({ ok: true });
});

// Approve the uploader app's link request (the page the app opens).
app.get("/api/uploader/link/:code", async (c) => {
  const row = await c.env.DB.prepare("SELECT device, approved_by FROM link_codes WHERE code = ? AND expires_at > ?")
    .bind(c.req.param("code").toUpperCase(), now())
    .first<{ device: string | null; approved_by: string | null }>();
  if (!row) return c.json({ error: "This link request has expired. Start again from the uploader." }, 404);
  return c.json({ device: row.device, approved: !!row.approved_by });
});

app.post("/api/uploader/link/approve", async (c) => {
  const viewer = c.get("viewer");
  const body = (await c.req.json().catch(() => ({}))) as { code?: unknown };
  const code = typeof body.code === "string" ? body.code.toUpperCase() : "";
  const row = await c.env.DB.prepare("SELECT device FROM link_codes WHERE code = ? AND expires_at > ? AND approved_by IS NULL")
    .bind(code, now())
    .first<{ device: string | null }>();
  if (!row) return c.json({ error: "This link request has expired. Start again from the uploader." }, 404);

  const token = `nwu_${randomHex(32)}`;
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO uploader_tokens (id, discord_id, device, created_at) VALUES (?, ?, ?, ?)").bind(
      await sha256(token),
      viewer.id,
      row.device,
      now(),
    ),
    c.env.DB.prepare("UPDATE link_codes SET approved_by = ?, token = ? WHERE code = ?").bind(viewer.id, token, code),
  ]);
  await logEvent(c.env, "uploader-linked", viewer.name, `Uploader on ${row.device ?? "unknown device"}`);
  return c.json({ ok: true });
});

app.get("/api/uploader/tokens", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT substr(id, 1, 12) AS id, device, created_at AS createdAt, last_used_at AS lastUsedAt FROM uploader_tokens WHERE discord_id = ? ORDER BY created_at DESC",
  )
    .bind(c.get("viewer").id)
    .all();
  return c.json({ tokens: results });
});

app.delete("/api/uploader/tokens/:id", async (c) => {
  await c.env.DB.prepare("DELETE FROM uploader_tokens WHERE discord_id = ? AND substr(id, 1, 12) = ?")
    .bind(c.get("viewer").id, c.req.param("id"))
    .run();
  return c.json({ ok: true });
});

// ----------------------------------------------------------------- super user

app.use("/api/admin/*", requireSuperuser);

app.get("/api/admin/status", async (c) => {
  const cfg = await getConfig(c.env);
  const [events, counts] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT ts, kind, actor, summary FROM events ORDER BY id DESC LIMIT 40"),
    c.env.DB.prepare(
      "SELECT (SELECT COUNT(*) FROM members) AS members, (SELECT COUNT(*) FROM members WHERE in_role = 1) AS inRole, (SELECT COUNT(*) FROM characters) AS characters",
    ),
  ]);
  return c.json({
    config: {
      guildId: cfg.guild_id ?? null,
      guildName: cfg.guild_name ?? null,
      roleId: cfg.role_id ?? null,
      roleName: cfg.role_name ?? null,
      officerRoleId: cfg.officer_role_id ?? null,
      officerRoleName: cfg.officer_role_name ?? null,
      wowGuild: cfg.wow_guild ?? null,
      lastSync: Number(cfg.last_sync ?? 0) || null,
      lastUpload: Number(cfg.last_upload ?? 0) || null,
    },
    counts: counts.results[0],
    events: events.results,
  });
});

// Servers the bot has been invited to, and the roles of one of them.
app.get("/api/admin/options", async (c) => {
  const guildId = c.req.query("guild");
  if (!guildId) {
    const guilds = await botGuilds(c.env);
    return c.json({ guilds, ...(guilds.length === 0 ? await botDiagnosis(c.env) : {}) });
  }
  const roles = await guildRoles(c.env, guildId);
  if (!roles) return c.json({ error: "Could not read that server's roles. Is the bot a member?" }, 502);
  return c.json({
    roles: roles
      .filter((r) => r.name !== "@everyone" && !r.managed)
      .sort((a, b) => b.position - a.position)
      .map((r) => ({ id: r.id, name: r.name, color: r.color })),
  });
});

app.post("/api/admin/config", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { guildId?: string; roleId?: string };
  if (!body.guildId || !body.roleId) return c.json({ error: "Choose a server and a role." }, 400);
  const [guilds, roles] = await Promise.all([botGuilds(c.env), guildRoles(c.env, body.guildId)]);
  const guild = guilds.find((g) => g.id === body.guildId);
  const role = roles?.find((r) => r.id === body.roleId);
  if (!guild || !role) return c.json({ error: "The bot cannot see that server or role." }, 400);

  const cfg = await getConfig(c.env);
  await runAll(c.env, [
    // Roles belong to a server: a different server has no officer role yet.
    ...(cfg.guild_id && cfg.guild_id !== guild.id
      ? [c.env.DB.prepare("DELETE FROM config WHERE key IN ('officer_role_id', 'officer_role_name')")]
      : []),
    setConfigStmt(c.env, "guild_id", guild.id),
    setConfigStmt(c.env, "guild_name", guild.name),
    setConfigStmt(c.env, "role_id", role.id),
    setConfigStmt(c.env, "role_name", role.name),
    // Membership is per server: start clean and re-read it.
    c.env.DB.prepare("UPDATE members SET in_role = 0"),
  ]);
  await logEvent(c.env, "config", c.get("viewer").name, `Access: role "${role.name}" in "${guild.name}"`);
  return c.json(await syncMembers(c.env, c.get("viewer").name));
});

// Which Discord role marks a guild officer (roleId: null = nobody).
app.post("/api/admin/officer-role", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { roleId?: string | null };
  const cfg = await getConfig(c.env);
  if (!cfg.guild_id) return c.json({ error: "Choose the Discord server first." }, 400);
  if (!body.roleId) {
    await mutate(c.env, [c.env.DB.prepare("DELETE FROM config WHERE key IN ('officer_role_id', 'officer_role_name')")]);
    await logEvent(c.env, "config", c.get("viewer").name, "Officer role cleared");
    return c.json({ ok: true, message: "Nobody is marked as an officer now." });
  }
  const role = (await guildRoles(c.env, cfg.guild_id))?.find((r) => r.id === body.roleId);
  if (!role) return c.json({ error: "The bot cannot see that role." }, 400);
  await mutate(c.env, [setConfigStmt(c.env, "officer_role_id", role.id), setConfigStmt(c.env, "officer_role_name", role.name)]);
  await logEvent(c.env, "config", c.get("viewer").name, `Officers: role "${role.name}"`);
  const n = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM members, json_each(members.roles) WHERE in_role = 1 AND json_each.value = ?",
  )
    .bind(role.id)
    .first<{ n: number }>();
  return c.json({ ok: true, message: `Officers are members with the "${role.name}" role (${n?.n ?? 0} right now).` });
});

app.post("/api/admin/sync", async (c) => c.json(await syncMembers(c.env, c.get("viewer").name)));

// Forget the stored WoW guild so the next upload decides it again.
app.post("/api/admin/reset-guild", async (c) => {
  await mutate(c.env, [
    c.env.DB.prepare("DELETE FROM characters"),
    c.env.DB.prepare("DELETE FROM recipes"),
    c.env.DB.prepare("DELETE FROM accounts"),
    c.env.DB.prepare("DELETE FROM config WHERE key IN ('wow_guild', 'roster_ts')"),
  ]);
  await logEvent(c.env, "config", c.get("viewer").name, "WoW guild data cleared");
  return c.json({ ok: true });
});

app.all("/api/*", (c) => c.json({ error: "Not found." }, 404));

export default {
  fetch: app.fetch,

  // The Discord client: refresh members and roles, and tidy up.
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      (async () => {
        await syncMembers(env);
        await env.DB.batch([
          env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now()),
          env.DB.prepare("DELETE FROM link_codes WHERE expires_at < ?").bind(now()),
          env.DB.prepare("DELETE FROM events WHERE id <= (SELECT MAX(id) FROM events) - 500"),
        ]);
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
