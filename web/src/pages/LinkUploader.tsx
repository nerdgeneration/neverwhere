import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, type Me } from "../api";
import { Button, Loading, Notice, Panel } from "../components/ui";

export default function LinkUploader({ me }: { me: Me }) {
  const [params] = useSearchParams();
  const code = (params.get("code") ?? "").toUpperCase();
  const [state, setState] = useState<"loading" | "ready" | "done" | "error">("loading");
  const [device, setDevice] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ device: string | null; approved: boolean }>(`/api/uploader/link/${encodeURIComponent(code)}`)
      .then((r) => {
        setDevice(r.device);
        setState(r.approved ? "done" : "ready");
      })
      .catch((e) => {
        setError(e.message);
        setState("error");
      });
  }, [code]);

  const approve = async () => {
    setBusy(true);
    try {
      await api("/api/uploader/link/approve", { method: "POST", body: { code } });
      setState("done");
    } catch (e) {
      setError((e as Error).message);
      setState("error");
    }
  };

  if (state === "loading") return <Loading />;
  return (
    <div className="page narrow">
      {state === "error" && <Notice title="This link request is no longer valid" tone="error">{error}</Notice>}
      {state === "done" && (
        <Notice title="Uploader linked">
          You can close this tab. The uploader will send your guild data whenever you close WoW. <Link to="/">Open the roster</Link>
        </Notice>
      )}
      {state === "ready" && (
        <Panel title="Link the uploader?">
          <p className="lead">
            The Neverwhere Uploader on <strong>{device ?? "a PC"}</strong> wants to upload guild data as <strong>{me.user.name}</strong>.
          </p>
          <p className="code-check">
            Code <code>{code}</code>
          </p>
          <p className="subtle">Only approve this if you just started the uploader yourself.</p>
          <div className="assign">
            <Button disabled={busy} onClick={approve}>
              {busy ? "Linking…" : "Approve"}
            </Button>
            <Link className="btn btn-quiet" to="/">
              Cancel
            </Link>
          </div>
        </Panel>
      )}
    </div>
  );
}
