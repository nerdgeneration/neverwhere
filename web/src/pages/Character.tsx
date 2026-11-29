import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, type CharacterPage, type Me } from "../api";
import { CharacterSheet } from "../components/CharacterSheet";
import { BackLink, Button, Loading, Notice, Panel } from "../components/ui";
import { useRoster } from "../live";

export default function Character({ me }: { me: Me }) {
  const { key = "" } = useParams();
  const navigate = useNavigate();
  const { characterVersion, unlinked } = useRoster();
  const [data, setData] = useState<CharacterPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [memberId, setMemberId] = useState("");
  const [busy, setBusy] = useState(false);
  const version = characterVersion([key]) + (key in unlinked ? "u" : "l");

  useEffect(() => {
    let cancelled = false;
    api<CharacterPage>(`/api/characters/${encodeURIComponent(key)}`)
      .then((p) => !cancelled && (setData(p), setError(null)))
      .catch((e) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [key, version]);

  const link = async (id: string) => {
    setBusy(true);
    try {
      await api(`/api/characters/${encodeURIComponent(key)}/owner`, { method: "POST", body: { memberId: id } });
      navigate(`/player/${id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  if (error && !data) {
    return (
      <div className="page">
        <BackLink />
        <Notice title="This character could not be shown" tone="error">{error}</Notice>
      </div>
    );
  }
  if (!data) return <Loading />;

  return (
    <div className="page">
      <BackLink />
      {error && <Notice title="That did not work" tone="error">{error}</Notice>}

      {data.owner ? (
        <Panel>
          <p className="lead">
            This character belongs to <Link to={`/player/${data.owner.id}`}>{data.owner.name}</Link>.
          </p>
        </Panel>
      ) : (
        <Panel title="Whose character is this?">
          <p className="subtle">It is on the guild roster but not matched to anyone in Discord yet.</p>
          <div className="assign">
            {data.canClaim && (
              <Button disabled={busy} onClick={() => link(me.user.id)}>
                It's mine
              </Button>
            )}
            {data.canAssign && data.members && (
              <>
                <label className="field">
                  <span>Belongs to</span>
                  <select value={memberId} onChange={(e) => setMemberId(e.target.value)}>
                    <option value="">Choose a player…</option>
                    {data.members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </label>
                <Button disabled={busy || !memberId} onClick={() => link(memberId)}>
                  Link character
                </Button>
              </>
            )}
          </div>
        </Panel>
      )}

      <CharacterSheet character={data.character} />
    </div>
  );
}
