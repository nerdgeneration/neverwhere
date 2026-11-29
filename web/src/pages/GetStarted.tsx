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
          <p className="subtle">Both are optional. Pick how much you want to share; you can change your mind at any time.</p>
        </div>
      </div>

      <div className="choices">
        <section className="panel choice">
          <h2>Neither</h2>
          <p className="choice-lead">Just use the site.</p>
          <ul>
            <li className="yes">Search and browse the whole roster any time</li>
            <li className="yes">Your characters still appear, from guild mates' uploads: name, level, class, rank and guild note</li>
            <li className="maybe">Your gear shows only after a guild mate running both has been near you in game</li>
            <li className="no">Your professions, skill levels and recipes are not shown</li>
            <li className="no">Characters are matched to you by name or guild note, or linked by hand</li>
          </ul>
        </section>

        <section className="panel choice">
          <h2>Addon only</h2>
          <p className="choice-lead">Share your professions in game.</p>
          <ul>
            <li className="yes">Everything under “Neither”</li>
            <li className="yes">Your professions and skill levels, spec and item level reach the site through guild mates</li>
            <li className="maybe">Only while a guild mate running both is online at the same time as you</li>
            <li className="no">Your recipes, attributes and anything you record yourself stay on your PC</li>
          </ul>
        </section>

        <section className="panel choice choice-best">
          <h2>Addon + uploader</h2>
          <p className="choice-lead">The full picture, kept fresh.</p>
          <ul>
            <li className="yes">Your gear, professions, recipes, attributes and talents, updated every time you close WoW</li>
            <li className="yes">Guild mates can find you by what you can craft</li>
            <li className="yes">Your characters are linked to your Discord name automatically</li>
            <li className="yes">You keep the roster, and the gear of guild mates you meet, up to date for everyone</li>
            <li className="maybe">Windows only, and Windows may warn that the publisher is unknown</li>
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
          <strong>Neverwhere Uploader</strong> sits in the Windows tray. When you close WoW it sends the addon's data here; without it,
          what your addon records never leaves your PC. The first time it runs it opens this site so you can link it to your Discord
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
