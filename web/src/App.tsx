import { useCallback, useEffect, useState } from "react";
import { Link, NavLink, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { api, type Me } from "./api";
import { Avatar, Loading } from "./components/ui";
import { RosterProvider, useRoster } from "./live";
import Character from "./pages/Character";
import GetStarted from "./pages/GetStarted";
import LinkUploader from "./pages/LinkUploader";
import Player from "./pages/Player";
import Profession from "./pages/Profession";
import Roster from "./pages/Roster";
import Settings from "./pages/Settings";

type Auth = { state: "loading" } | { state: "signed-out" } | { state: "forbidden" } | { state: "error"; message: string } | { state: "ok"; me: Me };

function Crest() {
  return (
    <svg className="crest" viewBox="0 0 64 64" aria-hidden="true">
      <rect x="3" y="3" width="58" height="58" rx="8" />
      <path d="M19 46V18h6l14 18V18h6v28h-6L25 28v18z" />
    </svg>
  );
}

/** Shown to visitors who are not signed in. */
function SignIn() {
  const location = useLocation();
  const next = encodeURIComponent(location.pathname + location.search);
  return (
    <main className="gate">
      <div className="panel gate-panel">
        <Crest />
        <h1>Neverwhere</h1>
        <p>The guild roster. Members only.</p>
        <a className="btn btn-primary btn-large" href={`/auth/login?next=${next}`}>
          Existing Guildee Sign-In
        </a>
        <p className="gate-note">Signs you in with your Discord account.</p>
        <div className="gate-links">
          <h2>Not a guildee yet?</h2>
          <a className="btn btn-quiet" href="https://discord.gg/mvqTsJvtSm" target="_blank" rel="noopener noreferrer">
            Discord Server
          </a>
          <a className="btn btn-quiet" href="https://discord.gg/gAgTRKN7DG" target="_blank" rel="noopener noreferrer">
            Discord PuG Server
          </a>
        </div>
      </div>
    </main>
  );
}

function Forbidden() {
  return (
    <main className="gate">
      <div className="panel gate-panel">
        <h1>403 Forbidden</h1>
      </div>
    </main>
  );
}

function LiveBadge() {
  const { connection } = useRoster();
  const label = { live: "Live", connecting: "Connecting…", offline: "Reconnecting…" }[connection];
  const hint = connection === "live" ? "Changes appear here the moment they are uploaded" : "Trying to reach the server";
  return (
    <span className={`live live-${connection}`} title={hint} role="status">
      <span className="live-dot" aria-hidden="true" />
      {label}
    </span>
  );
}

function Shell({ me, onSignedOut, onMeChanged }: { me: Me; onSignedOut: () => void; onMeChanged: () => void }) {
  const signOut = async () => {
    await fetch("/auth/logout", { method: "POST" }).catch(() => {});
    onSignedOut();
  };
  const needsSetup = me.user.isSuperuser && !me.configured;

  return (
    <>
      <header className="topbar">
        <Link to="/" className="brand">
          <Crest />
          <span>Neverwhere</span>
        </Link>
        <nav aria-label="Main">
          <NavLink to="/" end>
            Roster
          </NavLink>
          <NavLink to="/get-started">Addon &amp; uploader</NavLink>
          {me.user.isSuperuser && <NavLink to="/settings">Settings</NavLink>}
        </nav>
        <div className="topbar-right">
          <LiveBadge />
          <span className="whoami">
            <Avatar src={me.user.avatar} name={me.user.name} size={32} />
            <span className="whoami-name">{me.user.name}</span>
          </span>
          <button type="button" className="btn btn-quiet" onClick={signOut}>
            Sign out
          </button>
        </div>
      </header>
      <main>
        <Routes>
          <Route path="/" element={needsSetup ? <Navigate to="/settings" replace /> : <Roster />} />
          <Route path="/player/:id" element={<Player />} />
          <Route path="/character/:key" element={<Character me={me} />} />
          <Route path="/character/:key/profession/:profession" element={<Profession />} />
          <Route path="/get-started" element={<GetStarted />} />
          <Route path="/link" element={<LinkUploader me={me} />} />
          <Route path="/settings" element={<Settings me={me} onChanged={onMeChanged} />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </>
  );
}

export default function App() {
  const [auth, setAuth] = useState<Auth>({ state: "loading" });

  const load = useCallback(() => {
    api<Me>("/api/me")
      .then((me) => setAuth({ state: "ok", me }))
      .catch((e) => {
        if (e.status === 401) setAuth({ state: "signed-out" });
        else if (e.status === 403) setAuth({ state: "forbidden" });
        else setAuth({ state: "error", message: e.message });
      });
  }, []);
  useEffect(load, [load]);

  switch (auth.state) {
    case "loading":
      return <Loading />;
    case "signed-out":
      return <SignIn />;
    case "forbidden":
      return <Forbidden />;
    case "error":
      return (
        <main className="gate">
          <div className="panel gate-panel">
            <h1>Cannot reach the server</h1>
            <p>{auth.message}</p>
            <button type="button" className="btn btn-primary" onClick={load}>
              Try again
            </button>
          </div>
        </main>
      );
    case "ok":
      return (
        <RosterProvider onForbidden={load}>
          <Shell me={auth.me} onSignedOut={() => setAuth({ state: "signed-out" })} onMeChanged={load} />
        </RosterProvider>
      );
  }
}
