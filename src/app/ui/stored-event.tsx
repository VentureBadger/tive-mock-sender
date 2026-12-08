import { useState } from "react";
import { pretty } from "./results";

interface StoredDetail {
  event: { raw_payload: unknown; raw_body: string | null };
  sensor: unknown[];
  location: unknown[];
}

export function StoredEvent({ eventId, startOpen = false }: { eventId: string; startOpen?: boolean }) {
  const [detail, setDetail] = useState<StoredDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function load() {
    if (detail || loading) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ path: `events/${eventId}` });
      const res = await fetch(`/api/proxy?${qs}`, { cache: "no-store" });
      const text = await res.text();
      let body: { message?: string; error?: string } = {};
      try {
        body = JSON.parse(text);
      } catch {
        body = {};
      }
      if (!res.ok) {
        let reason = body.message ?? body.error;
        if (!reason) reason = `HTTP ${res.status}`;
        setError(reason);
        return;
      }
      setDetail(body as unknown as StoredDetail);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  function onToggle(open: boolean) {
    if (open) load();
  }

  let raw: unknown = null;
  if (detail) {
    raw = detail.event.raw_payload;
    if (raw === null) raw = detail.event.raw_body;
  }

  return (
    <details open={startOpen} onToggle={(e) => onToggle(e.currentTarget.open)}>
      <summary className="small muted">stored in the database</summary>
      {error && <div className="fail small">{error}</div>}
      {loading && <div className="small muted">Loading…</div>}
      {detail && (
        <div className="io">
          <div>
            <div className="small muted">Raw payload as received</div>
            <pre>{pretty(raw)}</pre>
          </div>
          <div>
            <div className="small muted">PAXAFE sensor records ({detail.sensor.length})</div>
            <pre>{pretty(detail.sensor)}</pre>
            <div className="small muted">PAXAFE location records ({detail.location.length})</div>
            <pre>{pretty(detail.location)}</pre>
          </div>
        </div>
      )}
    </details>
  );
}
