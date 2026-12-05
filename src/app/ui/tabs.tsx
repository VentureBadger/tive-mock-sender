"use client";

import { useState } from "react";
import samples from "@/data/sample-tive-payloads.json";
import { FLEET, generateJourney, generatePayload, PLACES, PROFILES, type TivePayload } from "@/lib/generator";
import { generateLoggerUpload, nextUpload, type LoggerUpload } from "@/lib/logger";
import type { Scenario } from "@/lib/scenarios";
import { clamp, NumberField, Select, Stat } from "./fields";

type ProfileId = (typeof PROFILES)[number]["id"];
const PROFILE_OPTIONS = PROFILES.map((p) => [p.id, p.label] as const);
const PLACE_OPTIONS = PLACES.map((p, i) => [i, p.name] as const);
const profileById = (id: ProfileId) => PROFILES.find((p) => p.id === id)!;

export function SamplesTab({ onLoad, onSendAll, busy }: { onLoad: (name: string, p: unknown) => void; onSendAll: () => void; busy: boolean }) {
  return (
    <div className="tab-body">
      <div className="row between">
        <p className="muted small">The {samples.payloads.length} sample payloads from the exercise, several deliberately broken. Click one to load it.</p>
        <button className="ghost" disabled={busy} onClick={onSendAll}>Send all {samples.payloads.length}</button>
      </div>
      <ul className="chips">
        {samples.payloads.map((s) => (
          <li key={s.name}>
            <button className="chip" title={s.description} onClick={() => onLoad(s.name, s.payload)}>{s.name}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function GenerateTab({ onGenerate }: { onGenerate: (p: TivePayload, label: string) => void }) {
  const [profile, setProfile] = useState<ProfileId>(PROFILES[0].id);
  const [device, setDevice] = useState(FLEET[0].imei);
  const generate = () => {
    const [p] = generateJourney({ readings: 1, device: FLEET.find((d) => d.imei === device), profile: profileById(profile), startMs: Date.now() - 60_000 });
    onGenerate(p, `Generated ${p.DeviceName}`);
  };
  const surprise = () => {
    const p = generatePayload();
    onGenerate(p, `Random ${p.DeviceName}`);
  };
  return (
    <div className="tab-body">
      <p className="muted small">A realistic reading from the simulated fleet, following tive-incoming-schema.json.</p>
      <div className="form">
        <Select label="Device" value={device} options={FLEET.map((d) => [d.imei, `${d.name} · ${d.imei}`] as const)} onChange={setDevice} />
        <Select label="Product profile" value={profile} options={PROFILE_OPTIONS} onChange={setProfile} />
      </div>
      <div className="row">
        <button className="ghost" onClick={generate}>Generate reading</button>
        <button className="ghost" onClick={surprise}>Surprise me</button>
      </div>
    </div>
  );
}

export function ScenariosTab({ scenarios, busy, onRun, onRunAll }: { scenarios: Scenario[]; busy: string | null; onRun: (s: Scenario) => void; onRunAll: () => void }) {
  return (
    <div className="tab-body">
      <div className="row between">
        <p className="muted small">Each case states what a correct integration should return; responses are checked against it.</p>
        <button className="primary" disabled={busy !== null} onClick={onRunAll}>{busy === "all" ? "Running…" : `Run all ${scenarios.length}`}</button>
      </div>
      <ul className="scenarios">
        {scenarios.map((s) => (
          <li key={s.id}>
            <div>
              <strong>{s.label}</strong>
              <div className="muted small">{s.description}</div>
            </div>
            <button className="ghost" disabled={busy !== null} onClick={() => onRun(s)}>{busy === s.id ? "…" : "Run"}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function JourneyTab({ busy, onSend }: { busy: boolean; onSend: (p: TivePayload[], asBatch: boolean, label: string) => void }) {
  const [device, setDevice] = useState(FLEET[1].imei);
  const [from, setFrom] = useState(2);
  const [to, setTo] = useState(5);
  const [profile, setProfile] = useState<ProfileId>(PROFILES[0].id);
  const [readings, setReadings] = useState(12);
  const [intervalMin, setIntervalMin] = useState(30);
  const [excursion, setExcursion] = useState(10);
  const [asBatch, setAsBatch] = useState(false);

  const send = () => {
    const d = FLEET.find((x) => x.imei === device)!;
    const payloads = generateJourney({
      device: d,
      from: PLACES[from],
      to: PLACES[to],
      profile: profileById(profile),
      readings: clamp(readings, 1, 100),
      intervalMin: clamp(intervalMin, 1, 1440),
      excursionRate: clamp(excursion, 0, 100) / 100,
    });
    onSend(payloads, asBatch, `${d.name} ${PLACES[from].name} → ${PLACES[to].name}`);
  };

  return (
    <div className="tab-body">
      <p className="muted small">A device travelling a lane, reporting at a fixed interval (ending now). Temperature excursions are injected at the chosen rate.</p>
      <div className="form">
        <Select label="Device" value={device} options={FLEET.map((d) => [d.imei, d.name] as const)} onChange={setDevice} />
        <Select label="Profile" value={profile} options={PROFILE_OPTIONS} onChange={setProfile} />
        <Select label="From" value={from} options={PLACE_OPTIONS} onChange={setFrom} />
        <Select label="To" value={to} options={PLACE_OPTIONS} onChange={setTo} />
        <NumberField label="Readings" value={readings} min={1} max={100} onChange={setReadings} />
        <NumberField label="Interval (min)" value={intervalMin} min={1} max={1440} onChange={setIntervalMin} />
        <NumberField label="Excursion rate (%)" value={excursion} min={0} max={100} onChange={setExcursion} />
        <label className="check">
          <input type="checkbox" checked={asBatch} onChange={(e) => setAsBatch(e.target.checked)} />
          Send as one batch request
        </label>
      </div>
      <button className="primary" disabled={busy} onClick={send}>Generate & send journey</button>
    </div>
  );
}

export function LoggerTab({ busy, onSend }: { busy: boolean; onSend: (u: LoggerUpload, label: string) => void }) {
  const [profile, setProfile] = useState<ProfileId>(PROFILES[0].id);
  const [readings, setReadings] = useState(24);
  const [intervalMin, setIntervalMin] = useState(15);
  const [unit, setUnit] = useState<"°C" | "°F">("°F");
  const [extra, setExtra] = useState(6);
  const [last, setLast] = useState<LoggerUpload | null>(null);

  const upload = () => {
    const u = generateLoggerUpload({ profile: profileById(profile), readings: clamp(readings, 1, 2000), intervalMin: clamp(intervalMin, 1, 1440), unit });
    setLast(u);
    onSend(u, `Logger ${u.loggerSerial}: ${u.series.values.length} rows`);
  };
  const reupload = () => {
    const u = nextUpload(last!, { extra: clamp(extra, 1, 500), profile: profileById(profile) });
    const added = u.series.values.length - last!.series.values.length;
    setLast(u);
    onSend(u, `Logger ${u.loggerSerial}: re-upload, ${u.series.values.length} rows (${added} new)`);
  };

  return (
    <div className="tab-body">
      <p className="muted small">
        A second, very different provider, showing the API&apos;s adapter design: a passive data logger that uploads a whole time series at
        once (serial number instead of IMEI, per-channel units, explicit UTC offsets, location only at upload). Sent to{" "}
        <code>/api/webhook/elpro</code>. The format is illustrative, defined by the API&apos;s adapter.
      </p>
      <div className="form">
        <Select label="Profile" value={profile} options={PROFILE_OPTIONS} onChange={setProfile} />
        <NumberField label="Rows" value={readings} min={1} max={2000} onChange={setReadings} />
        <NumberField label="Interval (min)" value={intervalMin} min={1} max={1440} onChange={setIntervalMin} />
        <Select label="Temperature unit" value={unit} options={[["°F", "°F"], ["°C", "°C"]] as const} onChange={setUnit} />
      </div>
      <div className="row">
        <button className="primary" disabled={busy} onClick={upload}>New logger upload</button>
        <label className="row small">
          then re-upload with
          <input type="number" min={1} max={500} value={extra} style={{ width: 64 }} onChange={(e) => setExtra(Number(e.target.value))} />
          new rows
        </label>
        <button className="ghost" disabled={busy || !last} onClick={reupload}>Re-upload memory</button>
      </div>
      <p className="muted small">Loggers re-send their whole memory, so a correct integration stores only the new rows and reports the rest as duplicates.</p>
    </div>
  );
}

interface LoadStats {
  payloads_per_sec: number;
  wall_ms: number;
  latency_ms: { p50: number; p95: number; p99: number };
  http: Record<string, number>;
  ingest_status: Record<string, number>;
  errors: string[];
}

const tally = (counts: Record<string, number>) => Object.entries(counts).map(([k, v]) => `${k} × ${v}`).join("  ·  ");

export function LoadTab({ busy, run }: { busy: boolean; run: (label: string, work: () => Promise<void>) => void }) {
  const [count, setCount] = useState(100);
  const [concurrency, setConcurrency] = useState(10);
  const [batchSize, setBatchSize] = useState(1);
  const [stats, setStats] = useState<LoadStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  const start = () =>
    run("load", async () => {
      setError(null);
      const res = await fetch("/api/load", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ count, concurrency, batchSize }),
      });
      if (res.ok) setStats(await res.json());
      else setError(`HTTP ${res.status}`);
    });

  return (
    <div className="tab-body">
      <p className="muted small">A burst of generated readings sent from the sender&apos;s server, with latency measured sender → API.</p>
      <div className="form">
        <NumberField label="Payloads (≤300)" value={count} min={1} max={300} onChange={setCount} />
        <NumberField label="Concurrency (≤20)" value={concurrency} min={1} max={20} onChange={setConcurrency} />
        <NumberField label="Payloads per request" value={batchSize} min={1} max={100} onChange={setBatchSize} />
      </div>
      <button className="primary" disabled={busy} onClick={start}>{busy ? "Running…" : "Run load test"}</button>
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
            <div>{tally(stats.http)}</div>
            <div className="muted small" style={{ marginTop: 6 }}>Ingest status</div>
            <div>{tally(stats.ingest_status) || "n/a"}</div>
            {stats.errors.length > 0 && <div className="fail small">{stats.errors.join("; ")}</div>}
          </div>
        </div>
      )}
    </div>
  );
}
