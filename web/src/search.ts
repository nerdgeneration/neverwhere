// Roster search. Every word must match something about a player: names,
// classes and notes from the grid, plus (from the search index) professions,
// worn items and things their characters can make. A number is the minimum
// skill of the profession the other words describe: "tailoring 170".

export interface CharIndex {
  professions: { name: string; rank: number; recipes: string[] }[];
  gear: string[];
}
export type SearchIndex = Record<string, CharIndex>;

export const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

export interface Query {
  words: string[];
  /** Minimum profession skill, when the search contains a number. */
  min: number | null;
}

export function parseQuery(text: string): Query {
  const words: string[] = [];
  let min: number | null = null;
  for (const token of fold(text).split(/\s+/).filter(Boolean)) {
    if (/^\d+$/.test(token)) min = Math.max(min ?? 0, Number(token));
    else words.push(token);
  }
  return { words, min };
}

/** Does this word name a profession somebody has? Then it must match one. */
export function professionWords(index: SearchIndex): (word: string) => boolean {
  const names = new Set<string>();
  for (const c of Object.values(index)) for (const p of c.professions) names.add(fold(p.name));
  const list = [...names];
  return (word) => list.some((n) => n.includes(word));
}

function firstHit(items: string[], word: string): string | null {
  const hits = items.filter((i) => fold(i).includes(word));
  if (!hits.length) return null;
  return hits.length > 1 ? `${hits[0]} (+${hits.length - 1} more)` : hits[0];
}

/**
 * Why a player (or a lone character) matches, or null when they do not.
 * `text` is the folded text of the grid columns; an empty list means the
 * grid columns alone were enough.
 */
export function matchReasons(
  query: Query,
  text: string,
  chars: { key: string; name: string }[],
  index: SearchIndex,
  isProfession: (word: string) => boolean,
): string[] | null {
  const reasons = new Set<string>();
  const sheets = chars.map((c) => ({ name: c.name, idx: index[c.key] })).filter((c) => c.idx);

  if (query.min !== null) {
    // One profession must satisfy the number and every profession word.
    for (const c of sheets) {
      for (const p of c.idx.professions) {
        if (p.rank < query.min) continue;
        const name = fold(p.name);
        const extra: string[] = [];
        const ok = query.words.every((w) => {
          if (name.includes(w)) return true;
          if (isProfession(w)) return false;
          if (text.includes(w)) return true;
          const made = firstHit(p.recipes, w);
          if (made) return extra.push(`${c.name} makes ${made}`), true;
          const worn = firstHit(c.idx.gear, w);
          if (worn) return extra.push(`${c.name} wears ${worn}`), true;
          return false;
        });
        if (!ok) continue;
        reasons.add(`${c.name}: ${p.name} ${p.rank}`);
        extra.forEach((r) => reasons.add(r));
      }
    }
    return reasons.size ? [...reasons].slice(0, 4) : null;
  }

  for (const w of query.words) {
    let found = text.includes(w);
    for (const c of sheets) {
      for (const p of c.idx.professions) {
        if (fold(p.name).includes(w)) {
          reasons.add(`${c.name}: ${p.name} ${p.rank}`);
          found = true;
        }
      }
    }
    if (found) continue;
    for (const c of sheets) {
      const worn = firstHit(c.idx.gear, w);
      if (worn) {
        reasons.add(`${c.name} wears ${worn}`);
        found = true;
        break;
      }
      const made = c.idx.professions.map((p) => firstHit(p.recipes, w)).find(Boolean);
      if (made) {
        reasons.add(`${c.name} makes ${made}`);
        found = true;
        break;
      }
    }
    if (!found) return null;
  }
  return [...reasons].slice(0, 4);
}
