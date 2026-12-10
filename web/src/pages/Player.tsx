import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, type Player as PlayerData } from "../api";
import { CharacterSheet } from "../components/CharacterSheet";
import { Avatar, BackLink, Button, Loading, Notice, Panel } from "../components/ui";
import { useRoster } from "../live";

const roleColor = (color: number) => (color ? `#${color.toString(16).padStart(6, "0")}` : undefined);

export default function Player() {
  const { id = "" } = useParams();
  const { players, characterVersion } = useRoster();
  const [data, setData] = useState<PlayerData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);

  // Reload when the grid row changes or one of this player's sheets changes.
  const row = players[id];
  const rowVersion = JSON.stringify(row ?? null);
  const sheetVersion = characterVersion(data?.characters.map((c) => c.key) ?? []);

  useEffect(() => {
    let cancelled = false;
    api<PlayerData>(`/api/players/${id}`)
      .then((p) => !cancelled && (setData(p), setError(null)))
      .catch((e) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [id, rowVersion, sheetVersion, tick]);

  const act = async (path: string, body: unknown) => {
    setBusy(true);
    try {
      await api(path, { method: "POST", body });
      setTick((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (error && !data) {
    return (
      <div className="page">
        <BackLink />
        <Notice title="This player could not be shown" tone="error">{error}</Notice>
      </div>
    );
  }
  if (!data) return <Loading />;

  const joined = data.joinedAt ? new Date(data.joinedAt).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }) : null;

  return (
    <div className="page">
      <BackLink />
      <Panel className="profile">
        <div className="profile-head">
          <Avatar src={data.avatar} name={data.name} size={88} />
          <div className="profile-text">
            <h1>
              {data.name}
              {data.officer && <span className="tag tag-officer">Officer</span>}
            </h1>
            <p className="subtle">
              @{data.username}
              {data.globalName && data.globalName !== data.name ? ` · ${data.globalName}` : ""}
              {joined ? ` · joined Discord server ${joined}` : ""}
            </p>
            {data.roles.length > 0 && (
              <ul className="roles" aria-label="Discord roles">
                {data.roles.map((r) => (
                  <li key={r.name}>
                    <span className="role-dot" style={{ background: roleColor(r.color) }} />
                    {r.name}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <dl className="profile-count">
            <dt>Characters</dt>
            <dd>{data.characters.length}</dd>
          </dl>
        </div>
      </Panel>

      {error && <Notice title="That did not work" tone="error">{error}</Notice>}

      {data.characters.length === 0 ? (
        <Notice title="No characters linked yet">
          {data.name} has no guild characters linked. Characters link automatically when their Discord name matches, when a guild note
          names their main, or when they run the uploader. You can also link one by hand from{" "}
          <Link to="/?tab=unlinked">Unlinked characters</Link>.
        </Notice>
      ) : (
        data.characters.map((c) => (
          <CharacterSheet
            key={c.key}
            character={c}
            isMain={c.key === data.main}
            mainName={data.characters.find((m) => m.key === data.main)?.name}
            actions={
              data.canEdit && (
                <>
                  {c.key !== data.main && (
                    <Button variant="quiet" disabled={busy} onClick={() => act(`/api/players/${data.id}/main`, { key: c.key })}>
                      Make main
                    </Button>
                  )}
                  <Button
                    variant="quiet"
                    disabled={busy}
                    title="This character does not belong to this player"
                    onClick={() => act(`/api/characters/${encodeURIComponent(c.key)}/owner`, { memberId: null })}
                  >
                    Unlink
                  </Button>
                </>
              )
            }
          />
        ))
      )}
    </div>
  );
}
