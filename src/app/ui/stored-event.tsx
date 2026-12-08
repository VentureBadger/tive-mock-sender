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

  async function load() {
    if (detail) return;
    const qs = new URLSearchParams({ path: `events/${eventId}` });
    const res = await fetch(`/api/proxy?${qs}`, { cache: "no-store" });
    const body = await res.json();
    if (!res.ok) {
      setError(body.message ?? `HTTP ${res.status}`);
      return;
    }
    setError(null);
    setDetail(body as StoredDetail);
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
      {!detail && !error && <div className="small muted">Loading…</div>}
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
