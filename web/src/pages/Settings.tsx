import { useEffect, useState } from "react";
import { api, type Me } from "../api";
import { Button, Loading, Notice, Panel } from "../components/ui";
import { timeAgo } from "../wow";

interface Status {
  config: {
    guildId: string | null;
    guildName: string | null;
    roleId: string | null;
    roleName: string | null;
    officerRoleId: string | null;
    officerRoleName: string | null;
    wowGuild: string | null;
    lastSync: number | null;
    lastUpload: number | null;
  };
  counts: { members: number; inRole: number; characters: number };
  events: { ts: number; kind: string; actor: string | null; summary: string }[];
}
interface Option {
  id: string;
  name: string;
}

export default function Settings({ me, onChanged }: { me: Me; onChanged: () => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [guilds, setGuilds] = useState<Option[] | null>(null);
  const [roles, setRoles] = useState<Option[] | null>(null);
  const [guildId, setGuildId] = useState("");
  const [roleId, setRoleId] = useState("");
  const [officerRoleId, setOfficerRoleId] = useState("");
  const [savedRoles, setSavedRoles] = useState<Option[] | null>(null);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [botProblem, setBotProblem] = useState<string | null>(null);

  const load = () =>
    api<Status>("/api/admin/status").then((s) => {
      setStatus(s);
      setGuildId((g) => g || s.config.guildId || "");
      setRoleId((r) => r || s.config.roleId || "");
      setOfficerRoleId(s.config.officerRoleId ?? "");
    });

  // Roles of the server that is saved (the officer role comes from there).
  const savedGuildId = status?.config.guildId ?? "";
  useEffect(() => {
    if (!savedGuildId) return setSavedRoles(null);
    let cancelled = false;
    api<{ roles: Option[] }>(`/api/admin/options?guild=${savedGuildId}`)
      .then((o) => !cancelled && setSavedRoles(o.roles))
      .catch(() => !cancelled && setSavedRoles([]));
    return () => {
      cancelled = true;
    };
  }, [savedGuildId]);

  useEffect(() => {
    load().catch((e) => setMessage({ tone: "error", text: e.message }));
    api<{ guilds: Option[]; problem?: string | null }>("/api/admin/options")
      .then((o) => {
        setGuilds(o.guilds);
        setBotProblem(o.problem ?? null);
      })
      .catch(() => setGuilds([]));
  }, []);

  useEffect(() => {
    if (!guildId) return setRoles(null);
    let cancelled = false;
    setRoles(null);
    api<{ roles: Option[] }>(`/api/admin/options?guild=${guildId}`)
      .then((o) => !cancelled && setRoles(o.roles))
      .catch((e) => !cancelled && (setRoles([]), setMessage({ tone: "error", text: e.message })));
    return () => {
      cancelled = true;
    };
  }, [guildId]);

  const run = async (name: string, path: string, body?: unknown) => {
    setBusy(name);
    setMessage(null);
    try {
      const res = await api<{ ok: boolean; message?: string }>(path, { method: "POST", body: body ?? {} });
      setMessage({ tone: res.ok ? "info" : "error", text: res.message ?? "Done." });
      await load();
      onChanged();
    } catch (e) {
      setMessage({ tone: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  };

  if (!me.user.isSuperuser) return <Notice title="403 Forbidden" tone="error" />;
  if (!status) return <Loading />;

  const dirty = guildId !== (status.config.guildId ?? "") || roleId !== (status.config.roleId ?? "");
  const configured = !!(status.config.guildId && status.config.roleId);

  return (
    <div className="page narrow">
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="subtle">Only you, the super user, can see this page.</p>
        </div>
      </div>

      {!configured && (
        <Notice title="Welcome — one step to finish">
          Choose your Discord server and the role that grants access. Until you do, nobody else can sign in.
        </Notice>
      )}
      {message && <Notice title={message.text} tone={message.tone} />}

      <Panel title="Who can sign in">
        <p className="subtle">Members of this Discord server who hold this role can see the roster. Everyone else gets 403 Forbidden.</p>
        {guilds && guilds.length === 0 ? (
          <Notice title="The bot is not in any Discord server" tone="error">
            {botProblem ?? "Invite the Neverwhere bot to your server, then reload this page."}
          </Notice>
        ) : (
          <div className="form-row">
            <label className="field">
              <span>Discord server</span>
              <select
                value={guildId}
                onChange={(e) => {
                  setGuildId(e.target.value);
                  setRoleId("");
                }}
                disabled={!guilds}
              >
                <option value="">{guilds ? "Choose a server…" : "Loading…"}</option>
                {guilds?.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Role</span>
              <select value={roleId} onChange={(e) => setRoleId(e.target.value)} disabled={!guildId || !roles}>
                <option value="">{!guildId ? "Choose a server first" : roles ? "Choose a role…" : "Loading…"}</option>
                {roles?.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
            <Button disabled={!guildId || !roleId || !dirty || !!busy} onClick={() => run("save", "/api/admin/config", { guildId, roleId })}>
              {busy === "save" ? "Saving…" : "Save"}
            </Button>
          </div>
        )}
      </Panel>

      {configured && (
        <Panel title="Officers">
          <p className="subtle">
            Members with this Discord role are marked as guild officers on the roster. It does not change what anyone can see or do yet.
          </p>
          <div className="form-row">
            <label className="field">
              <span>Officer role</span>
              <select value={officerRoleId} onChange={(e) => setOfficerRoleId(e.target.value)} disabled={!savedRoles}>
                <option value="">{savedRoles ? "No officer role" : "Loading…"}</option>
                {savedRoles?.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
            <Button
              disabled={!savedRoles || !!busy || officerRoleId === (status.config.officerRoleId ?? "")}
              onClick={() => run("officer", "/api/admin/officer-role", { roleId: officerRoleId || null })}
            >
              {busy === "officer" ? "Saving…" : "Save"}
            </Button>
          </div>
        </Panel>
      )}

      <Panel
        title="Discord members"
        action={
          <Button variant="quiet" disabled={!configured || !!busy} onClick={() => run("sync", "/api/admin/sync")}>
            {busy === "sync" ? "Syncing…" : "Sync now"}
          </Button>
        }
      >
        <dl className="facts">
          <div className="fact">
            <dt>In the server</dt>
            <dd>{status.counts.members}</dd>
          </div>
          <div className="fact">
            <dt>With the role</dt>
            <dd>{status.counts.inRole}</dd>
          </div>
          <div className="fact">
            <dt>Last synced</dt>
            <dd>{timeAgo(status.config.lastSync)}</dd>
          </div>
        </dl>
        <p className="subtle">Members, names and roles are read from Discord every 10 minutes.</p>
      </Panel>

      <Panel title="World of Warcraft guild">
        <dl className="facts">
          <div className="fact">
            <dt>Guild</dt>
            <dd>{status.config.wowGuild ?? "Set by the first upload"}</dd>
          </div>
          <div className="fact">
            <dt>Characters</dt>
            <dd>{status.counts.characters}</dd>
          </div>
          <div className="fact">
            <dt>Last upload</dt>
            <dd>{timeAgo(status.config.lastUpload)}</dd>
          </div>
        </dl>
        {status.config.wowGuild &&
          (confirmReset ? (
            <div className="confirm">
              <span>Delete all {status.counts.characters} characters and start again with the next upload?</span>
              <Button disabled={!!busy} onClick={() => run("reset", "/api/admin/reset-guild").then(() => setConfirmReset(false))}>
                Yes, clear it
              </Button>
              <Button variant="quiet" onClick={() => setConfirmReset(false)}>
                Cancel
              </Button>
            </div>
          ) : (
            <Button variant="quiet" onClick={() => setConfirmReset(true)}>
              Clear guild data…
            </Button>
          ))}
      </Panel>

      <Panel title="Recent activity">
        {status.events.length === 0 ? (
          <p className="empty">Nothing has happened yet.</p>
        ) : (
          <ul className="events">
            {status.events.map((e, i) => (
              <li key={i}>
                <span className="event-time">{timeAgo(e.ts)}</span>
                <span className="event-kind">{e.kind}</span>
                <span>
                  {e.actor ? <strong>{e.actor}: </strong> : null}
                  {e.summary}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
