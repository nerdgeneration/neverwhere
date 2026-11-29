// The live roster: loaded once over HTTP, then kept current by the websocket,
// which only ever sends the rows and columns that changed.

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, type DiffMessage, type PlayerRow, type RosterMeta, type UnlinkedRow } from "./api";

export type Connection = "connecting" | "live" | "offline";

interface RosterState {
  loaded: boolean;
  error: string | null;
  players: Record<string, PlayerRow>;
  unlinked: Record<string, UnlinkedRow>;
  meta: RosterMeta;
  connection: Connection;
  /** "rowId:column" -> cells that just changed, for a brief highlight. */
  flashes: Set<string>;
  /** Bumps whenever a character's sheet changed; detail pages reload on it. */
  characterVersion: (keys: string[]) => string;
  /** Bumps whenever any sheet changed (or the roster reloaded). */
  sheetsVersion: number;
  refresh: () => void;
}

const RosterContext = createContext<RosterState | null>(null);

export function useRoster(): RosterState {
  const ctx = useContext(RosterContext);
  if (!ctx) throw new Error("useRoster outside RosterProvider");
  return ctx;
}

function applyRows<T>(rows: Record<string, T>, changes: Record<string, Partial<T> | null>): Record<string, T> {
  const next = { ...rows };
  for (const [id, change] of Object.entries(changes)) {
    if (change === null) delete next[id];
    else next[id] = { ...(next[id] ?? {}), ...change } as T;
  }
  return next;
}

const FLASH_MS = 2600;

export function RosterProvider({ children, onForbidden }: { children: ReactNode; onForbidden: () => void }) {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [players, setPlayers] = useState<Record<string, PlayerRow>>({});
  const [unlinked, setUnlinked] = useState<Record<string, UnlinkedRow>>({});
  const [meta, setMeta] = useState<RosterMeta>({ guild: null, lastUpload: null, lastSync: null });
  const [connection, setConnection] = useState<Connection>("connecting");
  const [flashes, setFlashes] = useState<Set<string>>(new Set());
  const [versions, setVersions] = useState<Record<string, number>>({});
  const [reload, setReload] = useState(0);
  const [sheetsVersion, setSheetsVersion] = useState(0);
  const forbidden = useRef(onForbidden);
  forbidden.current = onForbidden;

  // Initial load (and reload after the socket reconnects, to catch up).
  useEffect(() => {
    let cancelled = false;
    api<{ players: PlayerRow[]; unlinked: UnlinkedRow[]; meta: RosterMeta }>("/api/roster")
      .then((data) => {
        if (cancelled) return;
        setPlayers(Object.fromEntries(data.players.map((p) => [p.id, p])));
        setUnlinked(Object.fromEntries(data.unlinked.map((c) => [c.key, c])));
        setMeta(data.meta);
        setError(null);
        setLoaded(true);
      })
      .catch((e) => {
        if (cancelled) return;
        if (e.status === 401 || e.status === 403) forbidden.current();
        else setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [reload]);

  // Websocket with keep-alive and automatic reconnect.
  useEffect(() => {
    let ws: WebSocket | null = null;
    let closed = false;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ping: ReturnType<typeof setInterval> | undefined;
    let everConnected = false;

    const flash = (keys: string[]) => {
      if (keys.length === 0) return;
      setFlashes((prev) => new Set([...prev, ...keys]));
      setTimeout(() => {
        setFlashes((prev) => {
          const next = new Set(prev);
          keys.forEach((k) => next.delete(k));
          return next;
        });
      }, FLASH_MS);
    };

    const onDiff = (msg: DiffMessage) => {
      setPlayers((rows) => applyRows(rows, msg.players));
      setUnlinked((rows) => applyRows(rows, msg.unlinked));
      setMeta((m) => ({ ...m, lastUpload: Math.floor(Date.now() / 1000) }));
      const cells: string[] = [];
      for (const [id, change] of Object.entries({ ...msg.players, ...msg.unlinked })) {
        if (change) Object.keys(change).forEach((col) => cells.push(`${id}:${col}`));
      }
      flash(cells);
      if (msg.characters?.length) {
        setSheetsVersion((n) => n + 1);
        setVersions((v) => {
          const next = { ...v };
          msg.characters.forEach((k) => (next[k] = (next[k] ?? 0) + 1));
          return next;
        });
      }
    };

    const open = () => {
      if (closed) return;
      setConnection(everConnected ? "offline" : "connecting");
      const scheme = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${scheme}://${location.host}/api/ws`);
      ws.onopen = () => {
        retry = 0;
        setConnection("live");
        if (everConnected) setReload((n) => n + 1);
        everConnected = true;
        ping = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send("ping"), 30000);
      };
      ws.onmessage = (ev) => {
        if (ev.data === "pong") return;
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "diff") onDiff(msg);
        } catch {
          // Ignore anything we do not understand.
        }
      };
      ws.onclose = (ev) => {
        clearInterval(ping);
        if (closed) return;
        if (ev.code === 4403) return forbidden.current();
        setConnection("offline");
        retry = Math.min(retry + 1, 6);
        timer = setTimeout(open, 500 * 2 ** retry);
      };
    };
    open();

    return () => {
      closed = true;
      clearTimeout(timer);
      clearInterval(ping);
      ws?.close();
    };
  }, []);

  const value = useMemo<RosterState>(
    () => ({
      loaded,
      error,
      players,
      unlinked,
      meta,
      connection,
      flashes,
      characterVersion: (keys) => keys.map((k) => versions[k] ?? 0).join("."),
      sheetsVersion: sheetsVersion + reload,
      refresh: () => setReload((n) => n + 1),
    }),
    [loaded, error, players, unlinked, meta, connection, flashes, versions, sheetsVersion, reload],
  );

  return <RosterContext.Provider value={value}>{children}</RosterContext.Provider>;
}
