"use client";

import { useCallback, useEffect, useState } from "react";
import samples from "@/data/sample-tive-payloads.json";
import { FLEET, generateJourney, generatePayload, PLACES, PROFILES } from "@/lib/generator";
import { generateLoggerUpload, nextUpload, type LoggerUpload } from "@/lib/logger";
import { meetsExpectation, SCENARIOS, type Expectation, type Scenario } from "@/lib/scenarios";

/* --------------------------------- types --------------------------------- */

interface Issue {
  code: string;
  severity: "error" | "warning";
  scope: string;
  field: string;
  message: string;
}

interface SendResult {
  http_status: number;
  latency_ms: number;
  request_id: string | null;
  response: unknown;
  sent_at: string;
  error?: string;
}

type Provider = "tive" | "elpro";

interface LogEntry extends SendResult {
  id: number;
  label: string;
  provider: Provider;
  group?: string;
  request: string;
  expect?: Expectation;
  pass?: boolean;
}

interface EventRow {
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

interface LoadStats {
  payloads: number;
  requests: number;
  concurrency: number;
  batch_size: number;
  wall_ms: number;
  payloads_per_sec: number;
  latency_ms: { min: number; p50: number; p95: number; p99: number; max: number };
  http: Record<string, number>;
  ingest_status: Record<string, number>;
  errors: string[];
}

type Tab = "samples" | "generate" | "scenarios" | "journey" | "logger" | "load";

let nextId = 1;
const pretty = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v, null, 2));

/* ---------------------------------- app ---------------------------------- */

export default function SenderApp({ targetUrl, keyConfigured }: { targetUrl: string; keyConfigured: boolean }) {
  const [tab, setTab] = useState<Tab>("samples");
  const [editor, setEditor] = useState(() => pretty(samples.payloads[0].payload));
  const [editorLabel, setEditorLabel] = useState(samples.payloads[0].name);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [health, setHealth] = useState<"unknown" | "ok" | "down">("unknown");
  const [events, setEvents] = useState<EventRow[]>([]);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [eventFilter, setEventFilter] = useState("");

  const checkHealth = useCallback(async () => {
    try {
      const res = await fetch("/api/proxy?path=health", { cache: "no-store" });
      setHealth(res.ok ? "ok" : "down");
    } catch {
      setHealth("down");
    }
  }, []);

  const refreshEvents = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ path: "events", limit: "30" });
      if (eventFilter) qs.set("status", eventFilter);
      const res = await fetch(`/api/proxy?${qs}`, { cache: "no-store" });
      const body = await res.json();
      if (!res.ok) throw new Error(body.message ?? body.error ?? `HTTP ${res.status}`);
      setEvents(body.events);
      setEventsError(null);
    } catch (err) {
      setEventsError((err as Error).message);
    }
  }, [eventFilter]);

  useEffect(() => {
    // Initial health probe and event list. Their setState calls happen after an
    // await (i.e. in a callback), which this rule cannot see through.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void checkHealth();
    void refreshEvents();
  }, [checkHealth, refreshEvents]);

  async function send(
    label: string,
    body: string,
    opts: { invalidKey?: boolean; expect?: Expectation; group?: string; provider?: Provider } = {},
  ) {
    const provider = opts.provider ?? "tive";
    let result: SendResult;
    try {
      const res = await fetch("/api/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body, invalidKey: opts.invalidKey, provider }),
      });
      result = await res.json();
      if (!res.ok) result = { http_status: 0, latency_ms: 0, request_id: null, response: result, sent_at: new Date().toISOString(), error: "Sender rejected the request" };
    } catch (err) {
      result = { http_status: 0, latency_ms: 0, request_id: null, response: null, sent_at: new Date().toISOString(), error: String(err) };
    }
    const entry: LogEntry = {
      ...result,
      id: nextId++,
      label,
      provider,
      group: opts.group,
      request: body,
      expect: opts.expect,
      pass: opts.expect ? meetsExpectation(opts.expect, result.http_status, result.response) : undefined,
    };
    setLog((prev) => [entry, ...prev].slice(0, 200));
    return entry;
  }

  async function withBusy(what: string, fn: () => Promise<void>) {
    setBusy(what);
    try {
      await fn();
    } finally {
      setBusy(null);
      void refreshEvents();
    }
  }

  async function runScenario(s: Scenario) {
    const seed = Date.now() + Math.floor(Math.random() * 1e6);
    const steps = s.build(seed);
    let allPass = true;
    for (const step of steps) {
      const body = step.kind === "raw" ? step.body : JSON.stringify(step.payload);
      const entry = await send(`${s.label}: ${step.label}`, body, {
        expect: step.expect,
        invalidKey: s.id === "bad-auth",
        group: s.id,
        provider: step.provider,
      });
      allPass &&= entry.pass === true;
    }
    return allPass;
  }

  const sendEditor = () =>
    withBusy("send", async () => {
      let body = editor;
      try {
        body = JSON.stringify(JSON.parse(editor)); // compact valid JSON; invalid JSON is sent verbatim on purpose
      } catch {
        /* send as-is */
      }
      await send(editorLabel || "Editor payload", body);
    });

  const passCount = log.filter((e) => e.pass === true).length;
  const failCount = log.filter((e) => e.pass === false).length;

  return (
    <div className="shell">
      <header className="top">
        <div>
          <h1>Tive Mock Sender</h1>
          <p className="muted">Generates Tive webhook payloads and sends them to the PAXAFE integration API.</p>
        </div>
        <div className="target">
          <span className={`dot ${health}`} aria-hidden />
          <div>
            <div className="target-url">{targetUrl}</div>
            <div className="muted small">
              {health === "ok" ? "API healthy" : health === "down" ? "API unreachable" : "checking…"}
              {!keyConfigured && " · no API key configured"}
              {" · "}
              <button className="link" onClick={checkHealth}>recheck</button>
            </div>
          </div>
        </div>
      </header>

      <div className="grid">
        {/* ------------------------------ composer ------------------------------ */}
        <section className="panel">
          <nav className="tabs" role="tablist">
            {(
              [
                ["samples", "Samples"],
                ["generate", "Generate"],
                ["scenarios", "Edge cases"],
                ["journey", "Journey"],
                ["logger", "Logger (2nd provider)"],
                ["load", "Load test"],
              ] as [Tab, string][]
            ).map(([id, label]) => (
              <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "tab active" : "tab"} onClick={() => setTab(id)}>
                {label}
              </button>
            ))}
          </nav>

          {tab === "samples" && (
            <SamplesTab
              onLoad={(name, payload) => {
                setEditor(pretty(payload));
                setEditorLabel(name);
              }}
              onSendAll={() =>
                withBusy("samples", async () => {
                  for (const s of samples.payloads) await send(s.name, JSON.stringify(s.payload), { group: "samples" });
                })
              }
              busy={busy !== null}
            />
          )}
          {tab === "generate" && (
            <GenerateTab
              onGenerate={(p, label) => {
                setEditor(pretty(p));
                setEditorLabel(label);
              }}
            />
          )}
          {tab === "scenarios" && (
            <ScenariosTab
              busy={busy}
              onRun={(s) => withBusy(s.id, async () => void (await runScenario(s)))}
              onRunAll={() =>
                withBusy("all", async () => {
                  for (const s of SCENARIOS) await runScenario(s);
                })
              }
            />
          )}
          {tab === "journey" && (
            <JourneyTab
              busy={busy !== null}
              onSend={(payloads, asBatch, label) =>
                withBusy("journey", async () => {
                  if (asBatch) await send(`${label} (batch of ${payloads.length})`, JSON.stringify(payloads), { group: "journey" });
                  else for (const [i, p] of payloads.entries()) await send(`${label} ${i + 1}/${payloads.length}`, JSON.stringify(p), { group: "journey" });
                })
              }
            />
          )}
          {tab === "logger" && (
            <LoggerTab
              busy={busy !== null}
              onSend={(upload, label) =>
                withBusy("logger", async () => void (await send(label, JSON.stringify(upload), { provider: "elpro", group: "logger" })))
              }
            />
          )}
          {tab === "load" && <LoadTab busy={busy !== null} setBusy={setBusy} onDone={refreshEvents} />}

          {(tab === "samples" || tab === "generate") && (
            <div className="editor">
              <div className="editor-head">
                <input className="label-input" value={editorLabel} onChange={(e) => setEditorLabel(e.target.value)} aria-label="Request label" />
                <button className="ghost" onClick={() => setEditor((t) => { try { return pretty(JSON.parse(t)); } catch { return t; } })}>Format</button>
              </div>
              <textarea spellCheck={false} value={editor} onChange={(e) => setEditor(e.target.value)} aria-label="Payload JSON" />
              <div className="row">
                <button className="primary" disabled={busy !== null} onClick={sendEditor}>
                  {busy === "send" ? "Sending…" : "Send to webhook"}
                </button>
                <span className="muted small">Edit freely; invalid JSON is sent as-is to exercise error handling.</span>
              </div>
            </div>
          )}
        </section>

        {/* ------------------------------- results ------------------------------ */}
        <section className="panel">
          <div className="panel-head">
            <h2>Responses</h2>
            <div className="row small">
              {passCount + failCount > 0 && (
                <span>
                  <span className="pass">{passCount} as expected</span>
                  {failCount > 0 && <span className="fail"> · {failCount} unexpected</span>}
                </span>
              )}
              {log.length > 0 && <button className="link" onClick={() => setLog([])}>clear</button>}
            </div>
          </div>
          {log.length === 0 && <p className="muted empty">Send something: responses from the integration API appear here.</p>}
          <ol className="log">
            {log.map((e) => (
              <LogItem key={e.id} entry={e} />
            ))}
          </ol>
        </section>
      </div>

      {/* ------------------------------ stored data ----------------------------- */}
      <section className="panel stored">
        <div className="panel-head">
          <h2>Ingestion log (read back from the API)</h2>
          <div className="row small">
            <select value={eventFilter} onChange={(e) => setEventFilter(e.target.value)} aria-label="Filter by status">
              <option value="">all statuses</option>
              <option value="accepted">accepted</option>
              <option value="partial">partial</option>
              <option value="duplicate">duplicate</option>
              <option value="rejected">rejected</option>
            </select>
            <button className="ghost" onClick={refreshEvents}>Refresh</button>
          </div>
        </div>
        {eventsError && <p className="fail small">Could not load events: {eventsError}</p>}
        <EventsTable events={events} />
      </section>
    </div>
  );
}

/* ---------------------------------- tabs --------------------------------- */

function SamplesTab({ onLoad, onSendAll, busy }: { onLoad: (name: string, p: unknown) => void; onSendAll: () => void; busy: boolean }) {
  return (
    <div className="tab-body">
      <div className="row between">
        <p className="muted small">The 13 sample payloads from the exercise, several deliberately broken. Click one to load it.</p>
        <button className="ghost" disabled={busy} onClick={onSendAll}>Send all 13</button>
      </div>
      <ul className="chips">
        {samples.payloads.map((s) => (
          <li key={s.name}>
            <button className="chip" title={s.description} onClick={() => onLoad(s.name, s.payload)}>
              {s.name}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function GenerateTab({ onGenerate }: { onGenerate: (p: unknown, label: string) => void }) {
  const [profile, setProfile] = useState(PROFILES[0].id);
  const [device, setDevice] = useState(FLEET[0].imei);
  return (
    <div className="tab-body">
      <p className="muted small">A realistic reading from the simulated fleet, following tive-incoming-schema.json.</p>
      <div className="form">
        <label>
          Device
          <select value={device} onChange={(e) => setDevice(e.target.value)}>
            {FLEET.map((d) => (
              <option key={d.imei} value={d.imei}>{d.name} · {d.imei}</option>
            ))}
          </select>
        </label>
        <label>
          Product profile
          <select value={profile} onChange={(e) => setProfile(e.target.value as typeof profile)}>
            {PROFILES.map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="row">
        <button
          className="ghost"
          onClick={() => {
            const seed = Date.now();
            const [p] = generateJourney({
              seed,
              readings: 1,
              device: FLEET.find((d) => d.imei === device),
              profile: PROFILES.find((p) => p.id === profile),
              start: Date.now() - 60_000,
            });
            onGenerate(p, `Generated ${p.DeviceName}`);
          }}
        >
          Generate reading
        </button>
        <button className="ghost" onClick={() => { const p = generatePayload(); onGenerate(p, `Random ${p.DeviceName}`); }}>
          Surprise me
        </button>
      </div>
    </div>
  );
}

function ScenariosTab({ busy, onRun, onRunAll }: { busy: string | null; onRun: (s: Scenario) => void; onRunAll: () => void }) {
  return (
    <div className="tab-body">
      <div className="row between">
        <p className="muted small">Each case states what a correct integration should return; responses are checked against it.</p>
        <button className="primary" disabled={busy !== null} onClick={onRunAll}>
          {busy === "all" ? "Running…" : `Run all ${SCENARIOS.length}`}
        </button>
      </div>
      <ul className="scenarios">
        {SCENARIOS.map((s) => (
          <li key={s.id}>
            <div>
              <strong>{s.label}</strong>
              <div className="muted small">{s.description}</div>
            </div>
            <button className="ghost" disabled={busy !== null} onClick={() => onRun(s)}>
              {busy === s.id ? "…" : "Run"}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function JourneyTab({ busy, onSend }: { busy: boolean; onSend: (p: unknown[], asBatch: boolean, label: string) => void }) {
  const [device, setDevice] = useState(FLEET[1].imei);
  const [from, setFrom] = useState(2);
  const [to, setTo] = useState(5);
  const [profile, setProfile] = useState(PROFILES[0].id);
  const [readings, setReadings] = useState(12);
  const [interval, setInterval_] = useState(30);
  const [excursion, setExcursion] = useState(10);
  const [asBatch, setAsBatch] = useState(false);

  return (
    <div className="tab-body">
      <p className="muted small">A device travelling a lane, reporting at a fixed interval (ending now). Temperature excursions are injected at the chosen rate.</p>
      <div className="form">
        <label>
          Device
          <select value={device} onChange={(e) => setDevice(e.target.value)}>
            {FLEET.map((d) => <option key={d.imei} value={d.imei}>{d.name}</option>)}
          </select>
        </label>
        <label>
          Profile
          <select value={profile} onChange={(e) => setProfile(e.target.value as typeof profile)}>
            {PROFILES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </label>
        <label>
          From
          <select value={from} onChange={(e) => setFrom(Number(e.target.value))}>
            {PLACES.map((p, i) => <option key={p.name} value={i}>{p.name}</option>)}
          </select>
        </label>
        <label>
          To
          <select value={to} onChange={(e) => setTo(Number(e.target.value))}>
            {PLACES.map((p, i) => <option key={p.name} value={i}>{p.name}</option>)}
          </select>
        </label>
        <label>
          Readings
          <input type="number" min={1} max={100} value={readings} onChange={(e) => setReadings(Number(e.target.value))} />
        </label>
        <label>
          Interval (min)
          <input type="number" min={1} max={1440} value={interval} onChange={(e) => setInterval_(Number(e.target.value))} />
        </label>
        <label>
          Excursion rate (%)
          <input type="number" min={0} max={100} value={excursion} onChange={(e) => setExcursion(Number(e.target.value))} />
        </label>
        <label className="check">
          <input type="checkbox" checked={asBatch} onChange={(e) => setAsBatch(e.target.checked)} />
          Send as one batch request
        </label>
      </div>
      <button
        className="primary"
        disabled={busy}
        onClick={() => {
          const d = FLEET.find((x) => x.imei === device)!;
          const payloads = generateJourney({
            seed: Date.now(),
            device: d,
            from: PLACES[from],
            to: PLACES[to],
            profile: PROFILES.find((p) => p.id === profile),
            readings: Math.min(Math.max(readings, 1), 100),
            intervalMin: Math.max(interval, 1),
            excursionRate: excursion / 100,
          });
          onSend(payloads, asBatch, `${d.name} ${PLACES[from].name} → ${PLACES[to].name}`);
        }}
      >
        Generate & send journey
      </button>
    </div>
  );
}

function LoggerTab({ busy, onSend }: { busy: boolean; onSend: (u: LoggerUpload, label: string) => void }) {
  const [profile, setProfile] = useState(PROFILES[0].id);
  const [readings, setReadings] = useState(24);
  const [interval, setInterval_] = useState(15);
  const [unit, setUnit] = useState<"°C" | "°F">("°F");
  const [extra, setExtra] = useState(6);
  const [last, setLast] = useState<LoggerUpload | null>(null);

  return (
    <div className="tab-body">
      <p className="muted small">
        A second, very different provider, showing the API&apos;s adapter design: a passive data logger that uploads a
        whole time series at once (serial number instead of IMEI, per-channel units, explicit UTC offsets, location only
        at upload). Sent to <code>/api/webhook/elpro</code>. The format is illustrative, defined by the API&apos;s adapter.
      </p>
      <div className="form">
        <label>
          Profile
          <select value={profile} onChange={(e) => setProfile(e.target.value as typeof profile)}>
            {PROFILES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </label>
        <label>
          Rows
          <input type="number" min={1} max={2000} value={readings} onChange={(e) => setReadings(Number(e.target.value))} />
        </label>
        <label>
          Interval (min)
          <input type="number" min={1} max={1440} value={interval} onChange={(e) => setInterval_(Number(e.target.value))} />
        </label>
        <label>
          Temperature unit
          <select value={unit} onChange={(e) => setUnit(e.target.value as "°C" | "°F")}>
            <option>°F</option>
            <option>°C</option>
          </select>
        </label>
      </div>
      <div className="row">
        <button
          className="primary"
          disabled={busy}
          onClick={() => {
            const u = generateLoggerUpload({
              seed: Date.now(),
              profile: PROFILES.find((p) => p.id === profile),
              readings: Math.min(Math.max(readings, 1), 2000),
              intervalMin: Math.max(interval, 1),
              unit,
            });
            setLast(u);
            onSend(u, `Logger ${u.loggerSerial}: ${u.series.values.length} rows`);
          }}
        >
          New logger upload
        </button>
        <label className="row small">
          then re-upload with
          <input type="number" min={1} max={500} value={extra} style={{ width: 64 }} onChange={(e) => setExtra(Number(e.target.value))} />
          new rows
        </label>
        <button
          className="ghost"
          disabled={busy || !last}
          onClick={() => {
            const u = nextUpload(last!, Math.max(extra, 1));
            setLast(u);
            onSend(u, `Logger ${u.loggerSerial}: re-upload, ${u.series.values.length} rows (${extra} new)`);
          }}
        >
          Re-upload memory
        </button>
      </div>
      <p className="muted small">Loggers typically re-send their whole memory, so a correct integration stores only the new rows.</p>
    </div>
  );
}

function LoadTab({ busy, setBusy, onDone }: { busy: boolean; setBusy: (b: string | null) => void; onDone: () => void }) {
  const [count, setCount] = useState(100);
  const [concurrency, setConcurrency] = useState(10);
  const [batchSize, setBatchSize] = useState(1);
  const [stats, setStats] = useState<LoadStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy("load");
    setError(null);
    try {
      const res = await fetch("/api/load", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ count, concurrency, batchSize }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setStats(await res.json());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
      onDone();
    }
  }

  return (
    <div className="tab-body">
      <p className="muted small">A burst of generated readings sent from the sender&apos;s server, with latency measured sender → API.</p>
      <div className="form">
        <label>
          Payloads (≤300)
          <input type="number" min={1} max={300} value={count} onChange={(e) => setCount(Number(e.target.value))} />
        </label>
        <label>
          Concurrency (≤20)
          <input type="number" min={1} max={20} value={concurrency} onChange={(e) => setConcurrency(Number(e.target.value))} />
        </label>
        <label>
          Payloads per request
          <input type="number" min={1} max={100} value={batchSize} onChange={(e) => setBatchSize(Number(e.target.value))} />
        </label>
      </div>
      <button className="primary" disabled={busy} onClick={run}>{busy ? "Running…" : "Run load test"}</button>
      {error && <p className="fail small">{error}</p>}
      {stats && (
        <div className="stats">
          <Stat label="Throughput" value={`${stats.payloads_per_sec}/s`} />
          <Stat label="p50" value={`${stats.latency_ms.p50} ms`} />
          <Stat label="p95" value={`${stats.latency_ms.p95} ms`} />
          <Stat label="p99" value={`${stats.latency_ms.p99} ms`} />
          <Stat label="Wall time" value={`${(stats.wall_ms / 1000).toFixed(1)} s`} />
          <div className="stat wide">
            <div className="muted small">HTTP</div>
            <div>{Object.entries(stats.http).map(([k, v]) => `${k} × ${v}`).join("  ·  ")}</div>
            <div className="muted small" style={{ marginTop: 6 }}>Ingest status</div>
            <div>{Object.entries(stats.ingest_status).map(([k, v]) => `${k} × ${v}`).join("  ·  ") || "n/a"}</div>
            {stats.errors.length > 0 && <div className="fail small">{stats.errors.join("; ")}</div>}
          </div>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <div className="muted small">{label}</div>
      <div className="stat-value">{value}</div>
    </div>
  );
}

/* --------------------------------- results ------------------------------- */

function httpClass(code: number) {
  if (code === 0) return "neutral-bad";
  if (code < 300) return "ok";
  if (code < 500) return "warn";
  return "bad";
}

function LogItem({ entry }: { entry: LogEntry }) {
  const body = (entry.response ?? {}) as {
    status?: string;
    issues?: Issue[];
    results?: { status: string; issues: Issue[] }[];
    summary?: Record<string, number>;
    message?: string;
    readings?: { sensor: { stored: boolean; outcome: string }; location: { stored: boolean; outcome: string } }[];
  };
  const issues = body.issues ?? [];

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
      {body.summary && (
        <div className="small muted">batch: {Object.entries(body.summary).map(([k, v]) => `${k} × ${v}`).join(" · ")}</div>
      )}
      {body.readings && body.readings.length > 0 && <div className="small muted">{readingsSummary(body.readings)}</div>}
      {issues.length > 0 && (
        <ul className="issues">
          {groupIssues(issues).map((g) => (
            <li key={g.key} className={g.severity}>
              <code>{g.code}</code>
              {g.count > 1 && <span className="count"> ×{g.count}{g.rows && ` (rows ${g.rows})`}</span>} {g.message}
            </li>
          ))}
        </ul>
      )}
      {entry.pass === false && entry.expect && <div className="fail small">Expected {expectationText(entry.expect)}</div>}
      <details>
        <summary className="small muted">request / response</summary>
        <div className="io">
          <pre>{pretty(safeParse(entry.request))}</pre>
          <pre>{pretty(entry.response)}</pre>
        </div>
      </details>
    </li>
  );
}

/** Multi-reading deliveries repeat the same issue per row: show it once with a count and row range. */
function groupIssues(issues: (Issue & { reading_index?: number })[]) {
  const groups = new Map<string, { key: string; code: string; severity: string; message: string; count: number; idx: number[] }>();
  for (const i of issues) {
    const message = i.reading_index === undefined ? i.message : i.message.replace(/^Row \d+ /, "");
    const key = `${i.severity}|${i.code}|${message}`;
    const g = groups.get(key) ?? { key, code: i.code, severity: i.severity, message, count: 0, idx: [] };
    g.count++;
    if (i.reading_index !== undefined) g.idx.push(i.reading_index);
    groups.set(key, g);
  }
  return [...groups.values()].map((g) => {
    const idx = [...g.idx].sort((a, b) => a - b);
    const contiguous = idx.length > 1 && idx[idx.length - 1] - idx[0] === idx.length - 1;
    const rows = idx.length > 1 ? (contiguous ? `${idx[0]}–${idx[idx.length - 1]}` : idx.slice(0, 6).join(", ") + (idx.length > 6 ? ", …" : "")) : null;
    return { ...g, rows };
  });
}

function readingsSummary(readings: { sensor: { outcome: string }; location: { outcome: string } }[]) {
  const tally = (kind: "sensor" | "location") => {
    const counts: Record<string, number> = {};
    for (const r of readings) if (r[kind].outcome !== "dropped") counts[r[kind].outcome] = (counts[r[kind].outcome] ?? 0) + 1;
    const parts = Object.entries(counts).map(([k, v]) => `${v} ${k}`);
    return parts.length ? parts.join(", ") : "none";
  };
  return `${readings.length} reading${readings.length === 1 ? "" : "s"} · sensor: ${tally("sensor")} · location: ${tally("location")}`;
}

function expectationText(e?: Expectation) {
  if (!e) return "";
  return [
    `HTTP ${e.http.join("/")}`,
    e.status && `status ${e.status}`,
    e.issue && `issue ${e.issue}`,
    e.inserted !== undefined && `${e.inserted} new readings`,
  ]
    .filter(Boolean)
    .join(", ");
}

function safeParse(s: string) {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

function codeSummary(issues: Issue[]) {
  const counts = new Map<string, number>();
  for (const i of issues) counts.set(i.code, (counts.get(i.code) ?? 0) + 1);
  return [...counts].map(([code, n]) => (n > 1 ? `${code} ×${n}` : code)).join(", ");
}

function EventsTable({ events }: { events: EventRow[] }) {
  if (events.length === 0) return <p className="muted small">No events yet.</p>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Received</th>
            <th>Provider</th>
            <th>Status</th>
            <th>Device</th>
            <th>Reading time</th>
            <th>Issues</th>
            <th>ms</th>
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
