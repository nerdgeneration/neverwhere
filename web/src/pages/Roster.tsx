import { useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, type PlayerRow, type UnlinkedRow } from "../api";
import { Avatar, CharName, Loading, Notice, OfficerMark } from "../components/ui";
import { useRoster } from "../live";
import { fold, matchReasons, parseQuery, professionWords, type SearchIndex } from "../search";
import { className, timeAgo } from "../wow";

type SortKey = "name" | "main" | "alts" | "notes";
type Sort = { key: SortKey; dir: 1 | -1 };

/** Why each shown row matched the search, beyond what the grid shows. */
type Reasons = Record<string, string[]>;

function playerText(p: PlayerRow): string {
  return fold(
    [p.name, p.username, p.officer ? "officer" : "", p.main?.name, className(p.main?.class), ...p.alts.flatMap((a) => [a.name, className(a.class)]), ...p.notes.map((n) => n.note)]
      .filter(Boolean)
      .join(" "),
  );
}

function comparePlayers(a: PlayerRow, b: PlayerRow, sort: Sort): number {
  const byName = a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  let r = 0;
  switch (sort.key) {
    case "main":
      // Players without characters always sink to the bottom.
      if (!a.main || !b.main) return a.main ? -1 : b.main ? 1 : byName;
      r = (b.main.level ?? 0) - (a.main.level ?? 0) || a.main.name.localeCompare(b.main.name);
      break;
    case "alts":
      r = b.alts.length - a.alts.length;
      break;
    case "notes":
      if (!a.notes.length || !b.notes.length) return a.notes.length ? -1 : b.notes.length ? 1 : byName;
      r = a.notes[0].note.localeCompare(b.notes[0].note);
      break;
  }
  return (r || byName) * sort.dir;
}

function HeaderCell({ label, sortKey, sort, onSort, className: cls }: { label: string; sortKey: SortKey; sort: Sort; onSort: (k: SortKey) => void; className?: string }) {
  const active = sort.key === sortKey;
  return (
    <th className={cls} aria-sort={active ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
      <button type="button" className="th-button" onClick={() => onSort(sortKey)}>
        {label}
        <span className={`sort-arrow ${active ? "active" : ""}`} aria-hidden="true">
          {active && sort.dir === 1 ? "▲" : "▼"}
        </span>
      </button>
    </th>
  );
}

/** A table row that behaves like one big link. */
function RowLink({ to, label, children }: { to: string; label: string; children: ReactNode }) {
  const navigate = useNavigate();
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      navigate(to);
    }
  };
  return (
    <tr className="row-link" tabIndex={0} role="link" aria-label={label} onClick={() => navigate(to)} onKeyDown={onKey}>
      {children}
      <td className="col-go" aria-hidden="true">
        ›
      </td>
    </tr>
  );
}

function MatchReasons({ reasons }: { reasons?: string[] }) {
  if (!reasons?.length) return null;
  return (
    <ul className="match-reasons" aria-label="Why this matches">
      {reasons.map((r) => (
        <li key={r}>{r}</li>
      ))}
    </ul>
  );
}

function PlayersTable({ rows, sort, onSort, reasons }: { rows: PlayerRow[]; sort: Sort; onSort: (k: SortKey) => void; reasons: Reasons }) {
  const { flashes } = useRoster();
  const flash = (id: string, col: string) => (flashes.has(`${id}:${col}`) ? " flash" : "");
  return (
    <table className="grid">
      <thead>
        <tr>
          <HeaderCell label="Discord name" sortKey="name" sort={sort} onSort={onSort} className="col-name" />
          <HeaderCell label="Guild main" sortKey="main" sort={sort} onSort={onSort} className="col-main" />
          <HeaderCell label="Guild alts" sortKey="alts" sort={sort} onSort={onSort} className="col-alts" />
          <HeaderCell label="Notes" sortKey="notes" sort={sort} onSort={onSort} className="col-notes" />
          <th className="col-go" />
        </tr>
      </thead>
      <tbody>
        {rows.map((p) => (
          <RowLink key={p.id} to={`/player/${p.id}`} label={`${p.name}, open details`}>
            <td className={`col-name${flash(p.id, "name")}`}>
              <div className="player-cell">
                <Avatar src={p.avatar} name={p.name} />
                <div>
                  <div className="player-name">
                    {p.name}
                    {p.officer && <OfficerMark />}
                  </div>
                  {p.username !== p.name && <div className="player-username">@{p.username}</div>}
                  <MatchReasons reasons={reasons[p.id]} />
                </div>
              </div>
            </td>
            <td className={`col-main${flash(p.id, "main")}`}>
              {p.main ? <CharName char={p.main} size="lg" /> : <span className="none">No character yet</span>}
            </td>
            <td className={`col-alts${flash(p.id, "alts")}${p.alts.length ? "" : " cell-empty"}`} data-label="Alts">
              {p.alts.length ? (
                <div className="alts">
                  {p.alts.map((a) => (
                    <CharName key={a.key} char={a} />
                  ))}
                </div>
              ) : (
                <span className="none">—</span>
              )}
            </td>
            <td className={`col-notes${flash(p.id, "notes")}${p.notes.length ? "" : " cell-empty"}`} data-label="Notes">
              {p.notes.length ? (
                <ul className="notes">
                  {p.notes.map((n) => (
                    <li key={n.name}>
                      {n.name !== p.main?.name && <span className="note-who">{n.name}: </span>}
                      {n.note}
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="none">—</span>
              )}
            </td>
          </RowLink>
        ))}
      </tbody>
    </table>
  );
}

function UnlinkedTable({ rows, reasons }: { rows: UnlinkedRow[]; reasons: Reasons }) {
  const { flashes } = useRoster();
  return (
    <table className="grid grid-plain">
      <thead>
        <tr>
          <th className="col-main">Character</th>
          <th>Class</th>
          <th>Guild rank</th>
          <th className="col-notes">Note</th>
          <th className="col-go" />
        </tr>
      </thead>
      <tbody>
        {rows.map((c) => (
          <RowLink key={c.key} to={`/character/${encodeURIComponent(c.key)}`} label={`${c.name}, open details`}>
            <td className={`col-main${flashes.has(`${c.key}:level`) ? " flash" : ""}`}>
              <CharName char={c} size="lg" />
              <MatchReasons reasons={reasons[c.key]} />
            </td>
            <td className={className(c.class) ? "" : "cell-empty"} data-label="Class">
              {className(c.class) || <span className="none">—</span>}
            </td>
            <td className={c.rank ? "" : "cell-empty"} data-label="Guild rank">
              {c.rank ?? <span className="none">—</span>}
            </td>
            <td className={`col-notes${c.note ? "" : " cell-empty"}`} data-label="Note">
              {c.note || <span className="none">—</span>}
            </td>
          </RowLink>
        ))}
      </tbody>
    </table>
  );
}

export default function Roster() {
  const { loaded, error, players, unlinked, meta, sheetsVersion } = useRoster();
  const [index, setIndex] = useState<SearchIndex>({});

  // Professions, recipes and worn items, for the search box.
  useEffect(() => {
    let cancelled = false;
    api<{ characters: SearchIndex }>("/api/search-index")
      .then((r) => !cancelled && setIndex(r.characters))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [sheetsVersion]);
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "unlinked" ? "unlinked" : "players";
  const query = params.get("q") ?? "";
  const [sort, setSort] = useState<Sort>({ key: "name", dir: 1 });

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };
  const onSort = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: 1 }));

  const parsed = useMemo(() => parseQuery(query), [query]);
  const searching = parsed.words.length > 0 || parsed.min !== null;
  const isProfession = useMemo(() => professionWords(index), [index]);

  const [playerRows, playerReasons] = useMemo(() => {
    const reasons: Reasons = {};
    const rows = Object.values(players)
      .filter((p) => {
        if (!searching) return true;
        const chars = [p.main, ...p.alts].filter((c) => !!c);
        const why = matchReasons(parsed, playerText(p), chars, index, isProfession);
        if (why) reasons[p.id] = why;
        return !!why;
      })
      .sort((a, b) => comparePlayers(a, b, sort));
    return [rows, reasons] as const;
  }, [players, parsed, searching, sort, index, isProfession]);

  const [unlinkedRows, unlinkedReasons] = useMemo(() => {
    const reasons: Reasons = {};
    const rows = Object.values(unlinked)
      .filter((c) => {
        if (!searching) return true;
        const text = fold(`${c.name} ${className(c.class)} ${c.rank ?? ""} ${c.note}`);
        const why = matchReasons(parsed, text, [c], index, isProfession);
        if (why) reasons[c.key] = why;
        return !!why;
      })
      .sort((a, b) => (b.level ?? 0) - (a.level ?? 0) || a.name.localeCompare(b.name));
    return [rows, reasons] as const;
  }, [unlinked, parsed, searching, index, isProfession]);

  if (error) return <Notice title="The roster could not be loaded" tone="error">{error}</Notice>;
  if (!loaded) return <Loading label="Loading the roster…" />;

  const totalPlayers = Object.keys(players).length;
  const totalUnlinked = Object.keys(unlinked).length;
  const shown = tab === "players" ? playerRows.length : unlinkedRows.length;
  const total = tab === "players" ? totalPlayers : totalUnlinked;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{meta.guild ? meta.guild.split("-")[0] : "Guild roster"}</h1>
          <p className="subtle">
            {meta.lastUpload ? `Game data updated ${timeAgo(meta.lastUpload)}` : "No game data uploaded yet"}
          </p>
        </div>
        <label className="search">
          <span className="visually-hidden">Search the roster</span>
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="2" />
            <path d="M13 13l5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
          <input
            type="search"
            placeholder="Search names, notes, professions, recipes, gear"
            title="Add a number for a minimum profession skill, for example: tailoring 170"
            value={query}
            onChange={(e) => setParam("q", e.target.value)}
            autoComplete="off"
          />
        </label>
      </div>

      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "players"} className="tab" onClick={() => setParam("tab", "")}>
          Players <span className="count">{totalPlayers}</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === "unlinked"} className="tab" onClick={() => setParam("tab", "unlinked")}>
          Unlinked characters <span className="count">{totalUnlinked}</span>
        </button>
        {searching && (
          <span className="result-count" aria-live="polite">
            Showing {shown} of {total}
          </span>
        )}
      </div>

      <div className="panel grid-panel">
        {tab === "players" ? (
          totalPlayers === 0 ? (
            <Notice title="No players yet">
              Nobody with the guild role has been found in Discord yet. The super user can check this under <Link to="/settings">Settings</Link>.
            </Notice>
          ) : shown === 0 ? (
            <Notice title="Nothing matches that search">
              Every word has to match. A number means a minimum profession skill, as in “tailoring 170”.
            </Notice>
          ) : (
            <PlayersTable rows={playerRows} sort={sort} onSort={onSort} reasons={playerReasons} />
          )
        ) : totalUnlinked === 0 ? (
          <Notice title="Every character is linked">All guild characters belong to a Discord member.</Notice>
        ) : shown === 0 ? (
          <Notice title="Nothing matches that search">
              Every word has to match. A number means a minimum profession skill, as in “tailoring 170”.
            </Notice>
        ) : (
          <>
            <p className="grid-hint">
              Guild characters we could not match to a Discord member. Open one to say whose it is.
            </p>
            <UnlinkedTable rows={unlinkedRows} reasons={unlinkedReasons} />
          </>
        )}
      </div>

      {totalPlayers > 0 && !meta.lastUpload && (
        <p className="subtle center">
          Characters appear once someone runs the addon and uploader — see <Link to="/get-started">Addon &amp; uploader</Link>.
        </p>
      )}
    </div>
  );
}
