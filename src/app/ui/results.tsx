import { countBy, type EventRow, type IngestResponse, type Issue } from "@/lib/api-types";
import type { Expectation } from "@/lib/scenarios";
import type { SendResult } from "@/lib/target";

export interface LogEntry extends SendResult {
  id: number;
  label: string;
  request: string;
  expect?: Expectation;
  pass?: boolean;
}

type ResponseBody = Partial<IngestResponse & { summary: Record<string, number>; message: string }>;

export const pretty = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v, null, 2));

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

function readingsSummary(readings: NonNullable<ResponseBody["readings"]>) {
  const outcomes = (kind: "sensor" | "location") => {
    const kept = readings.map((r) => r[kind].outcome).filter((o) => o !== "dropped");
    const parts = Object.entries(countBy(kept)).map(([outcome, n]) => `${n} ${outcome}`);
    if (parts.length === 0) return "none";
    return parts.join(", ");
  };
  const noun = readings.length === 1 ? "reading" : "readings";
  return `${readings.length} ${noun} · sensor: ${outcomes("sensor")} · location: ${outcomes("location")}`;
}

export function expectationText(e?: Expectation) {
  if (!e) return "";
  const parts = [`HTTP ${e.http.join("/")}`];
  if (e.status) parts.push(`status ${e.status}`);
  if (e.issue) parts.push(`issue ${e.issue}`);
  if (e.inserted !== undefined) parts.push(`${e.inserted} new readings`);
  return parts.join(", ");
}

export function LogItem({ entry }: { entry: LogEntry }) {
  const body = (entry.response && typeof entry.response === "object" ? entry.response : {}) as ResponseBody;
  return (
    <li className="entry">
      <div className="entry-head">
        <span className={`badge ${httpClass(entry.http_status)}`}>{entry.http_status || "ERR"}</span>
        {body.status && <span className={`badge status-${body.status}`}>{body.status}</span>}
        <span className="entry-label">{entry.label}</span>
        <span className="muted small nowrap">{entry.latency_ms} ms</span>
        {entry.pass !== undefined && (
          <span className={entry.pass ? "pass small nowrap" : "fail small nowrap"} title={expectationText(entry.expect)}>
            {entry.pass ? "✓ expected" : "✗ unexpected"}
          </span>
        )}
      </div>
      {entry.error && <div className="fail small">{entry.error}</div>}
      {body.message && !body.status && <div className="small">{body.message}</div>}
      {body.summary && <div className="small muted">batch: {Object.entries(body.summary).map(([k, v]) => `${k} × ${v}`).join(" · ")}</div>}
      {body.readings && body.readings.length > 0 && <div className="small muted">{readingsSummary(body.readings)}</div>}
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
    </li>
  );
}

function codeSummary(issues: Issue[]) {
  return Object.entries(countBy(issues.map((i) => i.code)))
    .map(([code, n]) => (n > 1 ? `${code} ×${n}` : code))
    .join(", ");
}

export function EventsTable({ events }: { events: EventRow[] }) {
  if (events.length === 0) return <p className="muted small">No events yet.</p>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {["Received", "Provider", "Status", "Device", "Reading time", "Issues", "ms"].map((h) => <th key={h}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {events.map((e) => (
            <tr key={e.id}>
              <td className="nowrap">{new Date(e.received_at).toLocaleTimeString()}</td>
              <td className="small">{e.provider}</td>
              <td><span className={`badge status-${e.status}`}>{e.status}</span></td>
              <td className="nowrap">{e.device_name ?? "—"} <span className="muted small">{e.device_imei ?? ""}</span></td>
              <td className="nowrap small">{e.reading_at ? new Date(e.reading_at).toISOString().replace(".000Z", "Z") : "—"}</td>
              <td className="small">{codeSummary(e.issues) || "—"}</td>
              <td className="small">{e.processing_ms ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
