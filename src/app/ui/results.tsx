import type { Expectation } from "@/lib/scenarios";
import type { ProviderSlug, SendResult } from "@/lib/target";

export interface Issue {
  code: string;
  severity: "error" | "warning";
  message: string;
  reading_index?: number;
}

export interface LogEntry extends SendResult {
  id: number;
  label: string;
  provider: ProviderSlug;
  request: string;
  expect?: Expectation;
  pass?: boolean;
}

export interface EventRow {
  id: string;
  received_at: string;
  provider: string;
  status: string;
  device_imei: string | null;
  device_name: string | null;
  reading_at: string | null;
  issues: Issue[];
  processing_ms: number | null;
}

interface ResponseBody {
  status?: string;
  issues?: Issue[];
  summary?: Record<string, number>;
  message?: string;
  readings?: { sensor: { outcome: string }; location: { outcome: string } }[];
}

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
  return code < 300 ? "ok" : "warn";
}

function groupIssues(issues: Issue[]) {
  const groups = new Map<string, Issue & { count: number }>();
  for (const issue of issues) {
    const message = issue.message.replace(/^Row \d+ /, "");
    const key = `${issue.severity}|${issue.code}|${message}`;
    const group = groups.get(key) ?? { ...issue, message, count: 0 };
    group.count++;
    groups.set(key, group);
  }
  return [...groups.entries()];
}

function countBy(values: string[]) {
  const counts: Record<string, number> = {};
  for (const v of values) counts[v] = (counts[v] ?? 0) + 1;
  return Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(", ") || "none";
}

function readingsSummary(readings: NonNullable<ResponseBody["readings"]>) {
  const outcomes = (kind: "sensor" | "location") => countBy(readings.map((r) => r[kind].outcome).filter((o) => o !== "dropped"));
  return `${readings.length} reading${readings.length === 1 ? "" : "s"} · sensor: ${outcomes("sensor")} · location: ${outcomes("location")}`;
}

export function expectationText(e?: Expectation) {
  if (!e) return "";
  return [`HTTP ${e.http.join("/")}`, e.status && `status ${e.status}`, e.issue && `issue ${e.issue}`, e.inserted !== undefined && `${e.inserted} new readings`]
    .filter(Boolean)
    .join(", ");
}

export function LogItem({ entry }: { entry: LogEntry }) {
  const body = (entry.response ?? {}) as ResponseBody;
  return (
    <li className="entry">
      <div className="entry-head">
        <span className={`badge ${httpClass(entry.http_status)}`}>{entry.http_status || "ERR"}</span>
        {body.status && <span className={`badge status-${body.status}`}>{body.status}</span>}
        <span className="badge provider">{entry.provider}</span>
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
  const counts = new Map<string, number>();
  for (const i of issues) counts.set(i.code, (counts.get(i.code) ?? 0) + 1);
  return [...counts].map(([code, n]) => (n > 1 ? `${code} ×${n}` : code)).join(", ");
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
