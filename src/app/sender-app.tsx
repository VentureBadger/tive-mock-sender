"use client";

import { useEffect, useState } from "react";
import samples from "@/data/sample-tive-payloads.json";
import { meetsExpectation, scenariosFor, type Expectation, type Scenario } from "@/lib/scenarios";
import type { ProviderSlug, SendResult } from "@/lib/target";
import type { EventRow, EventsPage, IngestStatus } from "@/lib/api-types";
import { EventsTable, LogItem, parseOrRaw, pretty, type LogEntry } from "./ui/results";
import { GenerateTab, JourneyTab, LoadTab, LoggerTab, SamplesTab, ScenariosTab } from "./ui/tabs";

const TABS = {
  samples: "Samples",
  generate: "Generate",
  scenarios: "Edge cases",
  journey: "Journey",
  logger: "Logger (2nd provider)",
  load: "Load test",
};
type Tab = keyof typeof TABS;

const STATUSES: IngestStatus[] = ["accepted", "partial", "duplicate", "conflict", "rejected"];

let nextId = 1;

function probeHealth(): Promise<"ok" | "down"> {
  return fetch("/api/proxy?path=health", { cache: "no-store" })
    .then((res) => (res.ok ? "ok" : "down"))
    .catch(() => "down");
}

function failed(error: string, response: string | null = null): SendResult {
  return { http_status: 0, latency_ms: 0, request_id: null, response, sent_at: new Date().toISOString(), error };
}

export default function SenderApp({ targetUrl, keyConfigured, edgeConfigured }: { targetUrl: string; keyConfigured: boolean; edgeConfigured: boolean }) {
  const scenarios = scenariosFor(edgeConfigured);
  const [tab, setTab] = useState<Tab>("samples");
  const [editor, setEditor] = useState(() => pretty(samples.payloads[0].payload));
  const [editorLabel, setEditorLabel] = useState(samples.payloads[0].name);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [health, setHealth] = useState<"unknown" | "ok" | "down">("unknown");
  const [events, setEvents] = useState<EventRow[]>([]);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [eventFilter, setEventFilter] = useState("");
  const [refreshes, setRefreshes] = useState(0);
  const refreshEvents = () => setRefreshes((n) => n + 1);

  const checkHealth = () => probeHealth().then(setHealth);

  useEffect(() => {
    let stale = false;
    const qs = new URLSearchParams({ path: "events", limit: "30", ...(eventFilter && { status: eventFilter }) });
    fetch(`/api/proxy?${qs}`, { cache: "no-store" })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.message ?? body.error ?? `HTTP ${res.status}`);
        if (stale) return;
        setEvents((body as EventsPage).events);
        setEventsError(null);
      })
      .catch((err: Error) => stale || setEventsError(err.message));
    return () => {
      stale = true;
    };
  }, [eventFilter, refreshes]);

  useEffect(() => {
    probeHealth().then(setHealth);
  }, []);

  async function send(label: string, body: string, opts: { provider?: ProviderSlug; invalidKey?: boolean; viaEdge?: boolean; expect?: Expectation } = {}) {
    const provider = opts.provider ?? "tive";
    const res = await fetch("/api/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body, invalidKey: opts.invalidKey, viaEdge: opts.viaEdge, provider }),
    }).catch((err: Error) => err);
    const result = res instanceof Error ? failed(String(res)) : res.ok ? ((await res.json()) as SendResult) : failed("Sender rejected the request", await res.text());
    const pass = opts.expect ? meetsExpectation(opts.expect, result.http_status, result.response) : undefined;
    const entry: LogEntry = { ...result, id: nextId++, label, provider, request: body, expect: opts.expect, pass };
    setLog((prev) => [entry, ...prev].slice(0, 200));
    return entry;
  }

  async function run(what: string, work: () => Promise<void>) {
    setBusy(what);
    try {
      await work();
    } catch (err) {
      const entry: LogEntry = { ...failed(String(err)), id: nextId++, label: "Sender error", provider: "tive", request: "" };
      setLog((prev) => [entry, ...prev]);
    } finally {
      setBusy(null);
      refreshEvents();
    }
  }

  async function runScenario(s: Scenario) {
    for (const step of s.build(Date.now() + Math.floor(Math.random() * 1e6))) {
      const body = typeof step.body === "string" ? step.body : JSON.stringify(step.body);
      await send(`${s.label}: ${step.label}`, body, { provider: step.provider, invalidKey: step.invalidKey, viaEdge: step.viaEdge, expect: step.expect });
    }
  }

  const loadIntoEditor = (label: string, payload: unknown) => {
    setEditor(pretty(payload));
    setEditorLabel(label);
  };

  const sendEditor = () =>
    run("send", async () => {
      const parsed = parseOrRaw(editor);
      await send(editorLabel || "Editor payload", typeof parsed === "string" ? editor : JSON.stringify(parsed));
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
        <section className="panel">
          <nav className="tabs" role="tablist">
            {(Object.entries(TABS) as [Tab, string][]).map(([id, label]) => (
              <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "tab active" : "tab"} onClick={() => setTab(id)}>
                {label}
              </button>
            ))}
          </nav>

          <div hidden={tab !== "samples"}>
            <SamplesTab
              busy={busy !== null}
              onLoad={loadIntoEditor}
              onSendAll={() =>
                run("samples", async () => {
                  for (const s of samples.payloads) await send(s.name, JSON.stringify(s.payload));
                })
              }
            />
          </div>
          <div hidden={tab !== "generate"}><GenerateTab onGenerate={(p, label) => loadIntoEditor(label, p)} /></div>
          <div hidden={tab !== "scenarios"}>
            <ScenariosTab
              scenarios={scenarios}
              busy={busy}
              onRun={(s) => run(s.id, () => runScenario(s))}
              onRunAll={() =>
                run("all", async () => {
                  for (const s of scenarios) await runScenario(s);
                })
              }
            />
          </div>
          <div hidden={tab !== "journey"}>
            <JourneyTab
              busy={busy !== null}
              onSend={(payloads, asBatch, label) =>
                run("journey", async () => {
                  if (asBatch) await send(`${label} (batch of ${payloads.length})`, JSON.stringify(payloads));
                  else for (const [i, p] of payloads.entries()) await send(`${label} ${i + 1}/${payloads.length}`, JSON.stringify(p));
                })
              }
            />
          </div>
          <div hidden={tab !== "logger"}>
            <LoggerTab busy={busy !== null} onSend={(upload, label) =>
              run("logger", async () => {
                await send(label, JSON.stringify(upload), { provider: "elpro" });
              })
            } />
          </div>
          <div hidden={tab !== "load"}><LoadTab busy={busy !== null} run={run} /></div>

          {(tab === "samples" || tab === "generate") && (
            <div className="editor">
              <div className="editor-head">
                <input className="label-input" value={editorLabel} onChange={(e) => setEditorLabel(e.target.value)} aria-label="Request label" />
                <button className="ghost" onClick={() => setEditor((t) => pretty(parseOrRaw(t)))}>Format</button>
              </div>
              <textarea spellCheck={false} value={editor} onChange={(e) => setEditor(e.target.value)} aria-label="Payload JSON" />
              <div className="row">
                <button className="primary" disabled={busy !== null} onClick={sendEditor}>{busy === "send" ? "Sending…" : "Send to webhook"}</button>
                <span className="muted small">Edit freely; invalid JSON is sent as-is to exercise error handling.</span>
              </div>
            </div>
          )}
        </section>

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
            {log.map((e) => <LogItem key={e.id} entry={e} />)}
          </ol>
        </section>
      </div>

      <section className="panel stored">
        <div className="panel-head">
          <h2>Ingestion log (read back from the API)</h2>
          <div className="row small">
            <select value={eventFilter} onChange={(e) => setEventFilter(e.target.value)} aria-label="Filter by status">
              <option value="">all statuses</option>
              {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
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
