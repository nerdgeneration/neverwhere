// The websocket hub: one Durable Object holding every open browser
// connection. The worker authenticates the upgrade, the hub only fans out.

import { DurableObject } from "cloudflare:workers";
import type { Env, RosterDiff } from "./types";
import { isEmptyDiff } from "./view";

export class RosterHub extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keep-alives are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/connect") {
      const userId = url.searchParams.get("user") ?? "";
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1], [userId]);
      pair[1].send(JSON.stringify({ type: "hello" }));
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    if (url.pathname === "/broadcast" && request.method === "POST") {
      const message = await request.text();
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.send(message);
        } catch {
          // Socket already gone; the runtime cleans it up.
        }
      }
      return new Response("ok");
    }

    if (url.pathname === "/kick" && request.method === "POST") {
      const ids = (await request.json()) as string[];
      for (const id of ids) {
        for (const ws of this.ctx.getWebSockets(id)) ws.close(4403, "Forbidden");
      }
      return new Response("ok");
    }

    return new Response("Not found", { status: 404 });
  }

  webSocketMessage(): void {
    // Clients only listen.
  }

  webSocketClose(ws: WebSocket, code: number): void {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {
      // Already closed.
    }
  }
}

function hub(env: Env): DurableObjectStub {
  return env.HUB.get(env.HUB.idFromName("roster"));
}

export function connect(env: Env, request: Request, userId: string): Promise<Response> {
  return hub(env).fetch(`https://hub/connect?user=${encodeURIComponent(userId)}`, request);
}

/**
 * Tell every browser what changed: only the changed rows and columns, plus
 * the keys of characters whose detail page content changed.
 */
export async function broadcast(env: Env, diff: RosterDiff, characters: string[] = []): Promise<void> {
  if (isEmptyDiff(diff) && characters.length === 0) return;
  await hub(env).fetch("https://hub/broadcast", {
    method: "POST",
    body: JSON.stringify({ type: "diff", ts: Date.now(), ...diff, characters }),
  });
}

export async function kick(env: Env, userIds: string[]): Promise<void> {
  await hub(env).fetch("https://hub/kick", { method: "POST", body: JSON.stringify(userIds) });
}
