// Everything known about one character: identity, guild standing, notes,
// gear, professions, attributes and talents.

import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Character } from "../api";
import { armoryUrl, noteTitle, classColor, className, GEAR_SLOTS, QUALITY_COLORS, QUALITY_NAMES, STAT_LABELS, timeAgo } from "../wow";
import { talentBuild } from "../talents";
import { Panel } from "./ui";

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const SOURCES: Record<string, string> = {
  self: "from their own addon",
  inspect: "inspected in game",
  comm: "shared by their addon",
};

function Gear({ character }: { character: Character }) {
  const gear = character.detail?.gear;
  if (!gear || Object.keys(gear).length === 0) {
    return <p className="empty">No gear recorded yet. It is captured when its player uses the addon, or when a guild mate running the addon is near this character.</p>;
  }
  return (
    <ul className="gear">
      {GEAR_SLOTS.map((slot) => {
        const item = gear[String(slot.id)];
        const quality = item?.quality ?? 1;
        return (
          <li key={slot.id} className={item ? "" : "gear-empty"}>
            <span className="gear-slot">{slot.label}</span>
            {item ? (
              <>
                <span className="gear-name" style={{ color: QUALITY_COLORS[quality] ?? QUALITY_COLORS[1] }} title={QUALITY_NAMES[quality]}>
                  {item.name ?? `Item ${item.id ?? "?"}`}
                </span>
                {item.ilvl ? <span className="gear-ilvl">{item.ilvl}</span> : null}
              </>
            ) : (
              <span className="gear-name none">Empty</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Professions({ character }: { character: Character }) {
  const profs = character.detail?.professions;
  if (!profs) {
    return <p className="empty">Not known yet. Professions cannot be inspected; they appear once this character's player runs the addon.</p>;
  }
  if (profs.length === 0) return <p className="empty">No professions learned.</p>;
  const missing = profs.some((p) => !p.recipes);
  return (
    <>
    <ul className="professions">
      {profs.map((p) => (
        <li key={p.name}>
          <div className="prof-head">
            {p.recipes ? (
              <Link className="prof-name" to={`/character/${encodeURIComponent(character.key)}/profession/${encodeURIComponent(p.name)}`}>
                {p.name}
                <span className="prof-recipes">
                  {p.recipes} {p.recipes === 1 ? "recipe" : "recipes"} ›
                </span>
              </Link>
            ) : (
              <span className="prof-name">{p.name}</span>
            )}
            <span className="prof-rank">
              {p.rank}
              {p.max ? <span className="subtle"> / {p.max}</span> : null}
            </span>
          </div>
          <div className="bar" role="img" aria-label={`${p.name} ${p.rank} of ${p.max}`}>
            <div className="bar-fill" style={{ width: `${p.max ? Math.min(100, (p.rank / p.max) * 100) : 0}%` }} />
          </div>
        </li>
      ))}
    </ul>
    {missing && (
      <p className="prof-hint subtle">Recipes appear once this character's player opens the profession window in game with the addon running.</p>
    )}
    </>
  );
}

function Talents({ code, nodes, classFile }: { code?: string; nodes?: string; classFile: string | null }) {
  const build = talentBuild(classFile, nodes);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code ?? "");
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable; the text is selectable.
    }
  };
  return (
    <div className="talents">
      {build ? (
        <p className="talents-build">
          <span className="talents-points" title="Points in each talent tree">
            {build.points.join(" / ")}
          </span>
          <a href={build.url} target="_blank" rel="noopener noreferrer">
            Open in Wowhead's talent calculator <span aria-hidden="true">↗</span>
          </a>
        </p>
      ) : (
        <p className="subtle talents-hint">
          A link to Wowhead's talent calculator appears here once this character's player has logged in with addon 1.2.2 or newer.
        </p>
      )}
      {code && (
        <button type="button" className="btn btn-quiet" onClick={copy} title="The game's own code for this build: in game, open your talents and choose Import under Loadouts">
          {copied ? "Copied" : "Copy in-game loadout code"}
        </button>
      )}
    </div>
  );
}

export function CharacterSheet({ character, isMain, mainName, actions }: { character: Character; isMain?: boolean; mainName?: string; actions?: ReactNode }) {
  const hover = noteTitle(character.name, character.note, isMain === false ? mainName : undefined);
  const d = character.detail;
  const identity = [d?.race, d?.spec, className(character.class)].filter(Boolean).join(" ");
  const stats = d?.stats ? Object.entries(STAT_LABELS).filter(([k]) => d.stats![k] !== undefined) : [];

  return (
    <Panel className="sheet">
      <header className="sheet-head">
        <div className="sheet-title">
          <span className="sheet-level">{character.level ?? "?"}</span>
          <div>
            <h2 style={{ color: classColor(character.class) }} title={hover}>
              {character.name}
              {isMain !== undefined && <span className={`tag ${isMain ? "tag-main" : ""}`}>{isMain ? "Main" : "Alt"}</span>}
            </h2>
            <p className="sheet-identity">
              Level {character.level ?? "?"} {identity || "character"}
              {character.realm && <span className="subtle"> · {character.realm}</span>}
            </p>
            <a className="armory-link" href={armoryUrl(character.name)} target="_blank" rel="noopener noreferrer">
              View on the Blizzard Armory <span aria-hidden="true">↗</span>
            </a>
          </div>
        </div>
        {actions && <div className="sheet-actions">{actions}</div>}
      </header>

      <dl className="facts">
        <Fact label="Guild rank">{character.rank ?? "—"}</Fact>
        <Fact label="Item level">{d?.ilvl ?? "—"}</Fact>
        <Fact label="Last online">{timeAgo(character.lastOnline)}</Fact>
        <Fact label="Last seen in">{character.zone || "—"}</Fact>
      </dl>

      {/* The guild note is hover text on the name. Officer notes are sent to the super user only. */}
      {character.officerNote && (
        <div className="sheet-notes">
          <blockquote className="officer">
            <span className="label">Officer note</span>
            {character.officerNote}
          </blockquote>
        </div>
      )}

      <div className="sheet-columns">
        <section>
          <h3>
            Gear
            {d?.gearTs ? <span className="subtle"> · {timeAgo(d.gearTs)}</span> : null}
          </h3>
          <Gear character={character} />
        </section>
        <div className="sheet-side">
          <section>
            <h3>
              Professions
              {d?.profTs ? <span className="subtle"> · {timeAgo(d.profTs)}</span> : null}
            </h3>
            <Professions character={character} />
          </section>
          {stats.length > 0 && (
            <section>
              <h3>Attributes</h3>
              <dl className="stats">
                {stats.map(([key, label]) => (
                  <div key={key}>
                    <dt>{label}</dt>
                    <dd>{d!.stats![key].toLocaleString()}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
          {(d?.talents || d?.talentNodes) && (
            <section>
              <h3>Talents</h3>
              <Talents code={d.talents} nodes={d.talentNodes} classFile={character.class} />
            </section>
          )}
        </div>
      </div>

      <footer className="sheet-foot subtle">
        {d?.source ? `Character sheet ${SOURCES[d.source] ?? "recorded"} ${timeAgo(d.ts)}.` : "Only guild roster information so far."} Roster entry seen{" "}
        {timeAgo(character.seenAt)}.
      </footer>
    </Panel>
  );
}
