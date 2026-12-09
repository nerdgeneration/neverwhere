import { useEffect, useState } from "react";
import { api } from "../api";
import { BackLink, Button, Panel } from "../components/ui";
import { timeAgo } from "../wow";

interface Token {
  id: string;
  device: string | null;
  createdAt: number;
  lastUsedAt: number | null;
}

export default function GetStarted() {
  const [tokens, setTokens] = useState<Token[]>([]);
  const load = () => api<{ tokens: Token[] }>("/api/uploader/tokens").then((r) => setTokens(r.tokens));
  useEffect(() => {
    load().catch(() => {});
  }, []);

  const revoke = async (id: string) => {
    await api(`/api/uploader/tokens/${id}`, { method: "DELETE" });
    await load();
  };

  return (
    <div className="page narrow">
      <BackLink />
      <div className="page-head">
        <div>
          <h1>Addon &amp; uploader</h1>
          <p className="subtle">Both are optional. Most people only need the addon. You can change your mind at any time.</p>
        </div>
      </div>

      <div className="choices">
        <section className="panel choice">
          <h2>Neither</h2>
          <p className="choice-lead">Just use the site.</p>
          <ul>
            <li className="yes">Search and browse the whole roster any time</li>
            <li className="yes">Your characters still appear, from guild mates' uploads: name, level, class, rank and guild note</li>
            <li className="maybe">Your gear shows only after a guild mate running the addon has been near you in game</li>
            <li className="no">Your professions, skill levels and recipes are not shown</li>
            <li className="no">Characters are matched to you by name or guild note, or linked by hand</li>
          </ul>
        </section>

        <section className="panel choice choice-best">
          <h2>Addon only</h2>
          <p className="choice-lead">Nothing else to install. Recommended.</p>
          <ul>
            <li className="yes">Your professions, skill levels, recipes and worn gear are shown</li>
            <li className="yes">Guild mates can find you by what you can craft</li>
            <li className="yes">Your alts are grouped with your main once one of them is linked to you</li>
            <li className="yes">Addons pass this along in game, so it gets there even if you are never online with an uploader</li>
            <li className="maybe">It arrives when a guild mate who runs the uploader next closes WoW, so allow a day or so</li>
            <li className="maybe">Open each profession window once so its recipes can be recorded</li>
            <li className="no">Attributes and talents stay on your PC</li>
          </ul>
        </section>

        <section className="panel choice">
          <h2>Addon + uploader</h2>
          <p className="choice-lead">For those who keep the site fed.</p>
          <ul>
            <li className="yes">Everything under “Addon only”, updated every time you close WoW</li>
            <li className="yes">Also your attributes and talents</li>
            <li className="yes">Your characters are linked to your Discord name automatically</li>
            <li className="yes">You carry everyone else's roster, professions and gear to the site</li>
            <li className="maybe">Windows only, and Windows may warn that the publisher is unknown</li>
            <li className="maybe">The guild needs a few people doing this, not everyone</li>
          </ul>
        </section>
      </div>

      <Panel title="Install the addon">
        <p>
          <strong>Neverwhere Roster</strong> records the guild roster and notes, your own gear and professions, and the gear of guild mates
          you meet. Unzip it into your WoW: Forever addons folder:
        </p>
        <p>
          <code>World of Warcraft\_forever_\Interface\AddOns\</code>
        </p>
        <p>
          Open each profession window once so its recipes are recorded. Type <code>/nwr</code> in game to see what has been saved.
        </p>
        <a className="btn btn-primary" href="/download/NeverwhereRoster.zip" download>
          Download the addon
        </a>
      </Panel>

      <Panel title="Run the uploader">
        <p>
          <strong>Neverwhere Uploader</strong> sits in the Windows tray. When you close WoW it sends the addon's data here: your
          own, and everything your addon has heard from guild mates' addons. Not everyone needs it, but nothing reaches the site
          unless somebody runs it. The first time it runs it opens this site so you can link it to your Discord
          account.
        </p>
        <a className="btn btn-primary" href="/download/NeverwhereUploader.exe" download>
          Download the uploader
        </a>
      </Panel>

      <Panel title="Your linked uploaders">
        {tokens.length === 0 ? (
          <p className="empty">None yet. Run the uploader and approve the link it opens.</p>
        ) : (
          <ul className="events">
            {tokens.map((t) => (
              <li key={t.id}>
                <span>
                  <strong>{t.device ?? "Unknown PC"}</strong>
                  <span className="subtle">
                    {" "}
                    · linked {timeAgo(t.createdAt)} · last upload {timeAgo(t.lastUsedAt)}
                  </span>
                </span>
                <Button variant="quiet" onClick={() => revoke(t.id)}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
