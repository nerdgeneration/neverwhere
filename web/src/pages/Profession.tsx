// Everything one character can make with one profession.

import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, type RecipesPage } from "../api";
import { Loading, Notice, Panel } from "../components/ui";
import { useRoster } from "../live";
import { fold } from "../search";
import { classColor, timeAgo } from "../wow";

export default function Profession() {
  const { key = "", profession = "" } = useParams();
  const { characterVersion } = useRoster();
  const [data, setData] = useState<RecipesPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const version = characterVersion([key]);

  useEffect(() => {
    let cancelled = false;
    api<RecipesPage>(`/api/characters/${encodeURIComponent(key)}/recipes/${encodeURIComponent(profession)}`)
      .then((p) => !cancelled && (setData(p), setError(null)))
      .catch((e) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [key, profession, version]);

  const shown = useMemo(() => {
    const words = fold(filter).split(/\s+/).filter(Boolean);
    return (data?.recipes ?? []).filter((r) => words.every((w) => fold(r.name).includes(w)));
  }, [data, filter]);

  const back = data?.owner ? `/player/${data.owner.id}` : `/character/${encodeURIComponent(key)}`;
  const backLink = (
    <Link to={back} className="back-link">
      <span aria-hidden="true">‹</span> Back to {data?.owner?.name ?? data?.character.name ?? "character"}
    </Link>
  );

  if (error && !data) {
    return (
      <div className="page">
        {backLink}
        <Notice title="These recipes could not be shown" tone="error">{error}</Notice>
      </div>
    );
  }
  if (!data) return <Loading />;

  const { character: c, profession: p, recipes } = data;
  return (
    <div className="page">
      {backLink}
      <Panel className="recipes">
        <header className="sheet-head">
          <div className="sheet-title">
            <span className="sheet-level">{p.rank}</span>
            <div>
              <h1>{p.name}</h1>
              <p className="sheet-identity">
                <span style={{ color: classColor(c.class) }}>{c.name}</span>
                {" · "}skill {p.rank}
                {p.max ? ` of ${p.max}` : ""}
                {" · "}
                {recipes.length} {recipes.length === 1 ? "recipe" : "recipes"}
              </p>
            </div>
          </div>
          {recipes.length > 0 && (
            <label className="search">
              <span className="visually-hidden">Filter recipes</span>
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="2" />
                <path d="M13 13l5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
              <input type="search" placeholder={`Filter ${p.name} recipes`} value={filter} onChange={(e) => setFilter(e.target.value)} autoComplete="off" />
            </label>
          )}
        </header>

        {recipes.length === 0 ? (
          <p className="empty">
            No recipes recorded yet. They are saved when {c.name}'s player opens the {p.name} window in game with the addon running.
          </p>
        ) : shown.length === 0 ? (
          <p className="empty">No recipe matches “{filter}”.</p>
        ) : (
          <ul className="recipe-list">
            {shown.map((r) => (
              <li key={r.name}>{r.name}</li>
            ))}
          </ul>
        )}

        {data.recordedAt && (
          <footer className="sheet-foot subtle">
            {filter ? `Showing ${shown.length} of ${recipes.length}. ` : ""}Recipe list read from the game {timeAgo(data.recordedAt)}.
          </footer>
        )}
      </Panel>
    </div>
  );
}
