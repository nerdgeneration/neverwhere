// A stand-in for the Discord API for local development and tests.
// Point the worker at it with DISCORD_API=http://localhost:8788 (.dev.vars).
//   GET /_as/<userId>   choose who "signs in" next
//   POST /_role/<userId>/<on|off>   grant or remove the guild role
import { createServer } from "node:http";

const GUILD = { id: "900", name: "Neverwhere", icon: null };
const ROLE = "501";
const roles = [
  { id: "900", name: "@everyone", color: 0, position: 0 },
  { id: ROLE, name: "Guild Member", color: 0xffd100, position: 2 },
  { id: "502", name: "Officer", color: 0x40c040, position: 3 },
  { id: "503", name: "Friend", color: 0x8888ff, position: 1 },
];
const person = (id, username, global_name, nick, r) => ({ user: { id, username, global_name, avatar: null }, nick, roles: r, joined_at: "2025-03-14T19:22:00Z" });
const members = [
  person("1", "markg", "Mark", "Thrall", [ROLE, "502"]),
  person("2", "jaina.p", "Jaina Proudmoore", null, [ROLE, "502"]),
  person("3", "lightbringer", "Uther", "Uther | Holy", [ROLE, "502"]),
  person("4", "darklady", "Sylvanas", null, [ROLE]),
  person("5", "wrynn", "Anduin", "Anduin (EU)", [ROLE]),
  person("6", "shadowblade", "Val", "Valeera", [ROLE]),
  person("7", "stormrage", "Malfurion", null, [ROLE]),
  person("8", "newbie", "Fresh Recruit", null, [ROLE]),
  person("9", "outsider", "Not In Guild", null, ["503"]),
  { ...person("99", "rosterbot", "Bot", null, []), user: { id: "99", username: "rosterbot", bot: true } },
];
const strangers = { "77": { id: "77", username: "stranger", global_name: "Stranger", avatar: null } };
let current = "1";

createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const json = (body, status = 200) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const p = url.pathname;
  let m;
  if ((m = p.match(/^\/_as\/(\d+)$/))) return (current = m[1]), json({ current });
  if ((m = p.match(/^\/_role\/(\d+)\/(on|off)$/))) {
    const who = members.find((x) => x.user.id === m[1]);
    who.roles = who.roles.filter((r) => r !== ROLE).concat(m[2] === "on" ? [ROLE] : []);
    return json({ roles: who.roles });
  }
  if (p === "/oauth2/authorize") {
    const back = new URL(url.searchParams.get("redirect_uri"));
    back.searchParams.set("code", current);
    back.searchParams.set("state", url.searchParams.get("state"));
    res.writeHead(302, { location: back.toString() });
    return res.end();
  }
  if (p === "/oauth2/token") {
    let body = "";
    req.on("data", (c) => (body += c));
    return req.on("end", () => json({ access_token: new URLSearchParams(body).get("code"), token_type: "Bearer" }));
  }
  const auth = req.headers.authorization ?? "";
  if (p === "/users/@me" && auth.startsWith("Bearer ")) {
    const id = auth.slice(7);
    const user = members.find((x) => x.user.id === id)?.user ?? strangers[id];
    return user ? json(user) : json({ message: "401" }, 401);
  }
  if (!auth.startsWith("Bot ")) return json({ message: "401: Unauthorized" }, 401);
  if (p === "/users/@me/guilds") return json([GUILD]);
  if (p === `/guilds/${GUILD.id}/roles`) return json(roles);
  if (p === `/guilds/${GUILD.id}/members`) return json(url.searchParams.get("after") === "0" ? members : []);
  if ((m = p.match(/^\/guilds\/900\/members\/(\d+)$/))) {
    const who = members.find((x) => x.user.id === m[1]);
    return who ? json(who) : json({ message: "Unknown Member" }, 404);
  }
  json({ message: "404" }, 404);
}).listen(8788, () => console.log("mock Discord on http://localhost:8788"));
