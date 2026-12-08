import { countBy, type EventRow, type IngestResponse, type Issue } from "@/lib/api-types";
import type { Expectation } from "@/lib/scenarios";
import { queueTiming, storedEventId } from "@/lib/stored";
import type { SendResult } from "@/lib/target";
import { useState } from "react";
import { StoredEvent } from "./stored-event";

export interface LogEntry extends SendResult {
  id: number;
  label: string;
  request: string;
  expect?: Expectation;
  pass?: boolean;
}

type ResponseBody = Partial<IngestResponse & { message: string }>;

export function pretty(v: unknown) {
  if (typeof v === "string") return v;
  return JSON.stringify(v, null, 2);
}

function responseBody(response: unknown): ResponseBody {
  if (response && typeof response === "object") return response as ResponseBody;
  return {};
}

function readingTime(readingAt: string | null) {
  if (!readingAt) return "—";
  const iso = new Date(readingAt).toISOString();
  return iso.replace(".000Z", "Z");
}

export function parseOrRaw(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

function httpClass(code: number) {
  if (code === 0 || code >= 500) return "bad";
  if (code < 300) return "ok";
  return "warn";
}

function groupIssues(issues: Issue[]) {
  const groups = new Map<string, Issue & { count: number }>();
  for (const issue of issues) {
    const key = `${issue.severity}|${issue.code}|${issue.message}`;
    const group = groups.get(key) ?? { ...issue, count: 0 };
    group.count++;
    groups.set(key, group);
  }
  return [...groups.entries()];
}

function readingSummary(reading: NonNullable<ResponseBody["reading"]>) {
  return `sensor: ${reading.sensor.outcome} · location: ${reading.location.outcome}`;
}

function expectationText(e?: Expectation) {
  if (!e) return "";
  const parts = [`HTTP ${e.http.join("/")}`];
  if (e.status) parts.push(`status ${e.status}`);
  if (e.issue) parts.push(`issue ${e.issue}`);
  return parts.join(", ");
}

export function LogItem({ entry }: { entry: LogEntry }) {
  const body = responseBody(entry.response);
  const timing = queueTiming(entry);
  const eventId = storedEventId(entry);
  return (
    <li className="entry">
      <div className="entry-head">
        <span className={`badge ${httpClass(entry.http_status)}`}>{entry.http_status || "ERR"}</span>
        {body.status && <span className={`badge status-${body.status}`}>{body.status}</span>}
        <span className="entry-label">{entry.label}</span>
        {entry.path === "queue" && <span className="badge">queued</span>}
        {!timing && <span className="muted small nowrap">{entry.latency_ms} ms</span>}
        {entry.pass !== undefined && (
          <span className={entry.pass ? "pass small nowrap" : "fail small nowrap"} title={expectationText(entry.expect)}>
            {entry.pass ? "✓ expected" : "✗ unexpected"}
          </span>
        )}
      </div>
      {timing && <div className="small muted">{timing}</div>}
      {entry.error && <div className="fail small">{entry.error}</div>}
      {entry.note && <div className="small muted">{entry.note}</div>}
      {body.message && !body.status && <div className="small">{body.message}</div>}
      {body.reading && <div className="small muted">{readingSummary(body.reading)}</div>}
      {body.issues && body.issues.length > 0 && (
        <ul className="issues">
          {groupIssues(body.issues).map(([key, g]) => (
            <li key={key} className={g.severity}>
              <code>{g.code}</code>
              {g.count > 1 && <span className="count"> ×{g.count}</span>} {g.message}
            </li>
          ))}
        </ul>
      )}
      {entry.pass === false && entry.expect && <div className="fail small">Expected {expectationText(entry.expect)}</div>}
      <details>
        <summary className="small muted">request / response</summary>
        <div className="io">
          <pre>{pretty(parseOrRaw(entry.request))}</pre>
          <pre>{pretty(entry.response)}</pre>
        </div>
      </details>
      {eventId && <StoredEvent key={eventId} eventId={eventId} />}
    </li>
  );
}

function codeSummary(issues: Issue[]) {
  const codes = issues.map((i) => i.code);
  const counts = countBy(codes);
  const parts: string[] = [];
  for (const [code, n] of Object.entries(counts)) {
    if (n > 1) parts.push(`${code} ×${n}`);
    else parts.push(code);
  }
  return parts.join(", ");
}

export function EventsTable({ events }: { events: EventRow[] }) {
  const [selected, setSelected] = useState<string | null>(null);
  if (events.length === 0) return <p className="muted small">No events yet.</p>;

  function toggle(id: string) {
    if (selected === id) setSelected(null);
    else setSelected(id);
  }

  return (
    <div className="table-wrap">
      <p className="muted small">Click a row to see what was stored for it.</p>
      <table>
        <thead>
          <tr>
            {["Received", "Provider", "Status", "Device", "Reading time", "Issues", "ms"].map((h) => <th key={h}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {events.map((e) => (
            <tr key={e.id} className="clickable" onClick={() => toggle(e.id)}>
              <td className="nowrap">{new Date(e.received_at).toLocaleTimeString()}</td>
              <td className="small">{e.provider}</td>
              <td><span className={`badge status-${e.status}`}>{e.status}</span></td>
              <td className="nowrap">{e.device_name ?? "—"} <span className="muted small">{e.device_imei ?? ""}</span></td>
              <td className="nowrap small">{readingTime(e.reading_at)}</td>
              <td className="small">{codeSummary(e.issues) || "—"}</td>
              <td className="small">{e.processing_ms ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {selected && <StoredEvent key={selected} eventId={selected} startOpen />}
    </div>
  );
}
