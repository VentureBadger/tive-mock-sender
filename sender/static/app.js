const $ = (id) => document.getElementById(id);
const SAMPLES = JSON.parse($("samples").textContent);
const MAX_LOG = 200;
let log = [];
let lastUpload = null;
let busy = false;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pretty = (v) => (typeof v === "string" ? v : JSON.stringify(v, null, 2));

function parseOrRaw(s) {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

function validationMessage(detail) {
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) return detail.map((d) => `${d.loc.at(-1)}: ${d.msg}`).join("; ");
  return null;
}

async function post(url, data) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(validationMessage(body?.detail) ?? body?.error ?? `HTTP ${res.status}`);
  return body;
}

function formData(form) {
  const data = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    data[el.name] = el.type === "checkbox" ? el.checked : el.type === "number" ? Number(el.value) : el.value;
  }
  return data;
}

function countBy(values) {
  const counts = {};
  for (const v of values) counts[v] = (counts[v] ?? 0) + 1;
  return counts;
}

const tally = (counts, sep = " · ") => Object.entries(counts).map(([k, n]) => `${k} × ${n}`).join(sep);

function expectationText(e) {
  if (!e) return "";
  const parts = [`HTTP ${e.http.join("/")}`];
  if (e.status) parts.push(`status ${e.status}`);
  if (e.issue) parts.push(`issue ${e.issue}`);
  if (e.inserted != null) parts.push(`${e.inserted} new readings`);
  return parts.join(", ");
}

function readingsSummary(readings) {
  const outcomes = (kind) => {
    const counts = countBy(readings.map((r) => r[kind].outcome).filter((o) => o !== "dropped"));
    return Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(", ") || "none";
  };
  return `${readings.length} reading${readings.length === 1 ? "" : "s"} · sensor: ${outcomes("sensor")} · location: ${outcomes("location")}`;
}

function issueList(issues) {
  const groups = new Map();
  for (const issue of issues) {
    const message = issue.message.replace(/^Row \d+ /, "");
    const key = `${issue.severity}|${issue.code}|${message}`;
    const group = groups.get(key) ?? { ...issue, message, count: 0 };
    group.count++;
    groups.set(key, group);
  }
  const items = [...groups.values()].map(
    (g) => `<li class="${esc(g.severity)}"><code>${esc(g.code)}</code>${g.count > 1 ? `<span class="count"> ×${g.count}</span>` : ""} ${esc(g.message)}</li>`,
  );
  return `<ul class="issues">${items.join("")}</ul>`;
}

function httpClass(code) {
  if (code === 0 || code >= 500) return "bad";
  return code < 300 ? "ok" : "warn";
}

function renderEntry(e) {
  const body = e.response && typeof e.response === "object" ? e.response : {};
  const verdict = e.pass === undefined ? "" : `<span class="${e.pass ? "pass" : "fail"} small nowrap" title="${esc(expectationText(e.expect))}">${e.pass ? "✓ expected" : "✗ unexpected"}</span>`;
  return `<li class="entry">
    <div class="entry-head">
      <span class="badge ${httpClass(e.http_status)}">${e.http_status || "ERR"}</span>
      ${body.status ? `<span class="badge status-${esc(body.status)}">${esc(body.status)}</span>` : ""}
      <span class="badge provider">${esc(e.provider)}</span>
      <span class="entry-label">${esc(e.label)}</span>
      <span class="muted small nowrap">${e.latency_ms} ms</span>
      ${verdict}
    </div>
    ${e.error ? `<div class="fail small">${esc(e.error)}</div>` : ""}
    ${body.message && !body.status ? `<div class="small">${esc(body.message)}</div>` : ""}
    ${body.summary ? `<div class="small muted">batch: ${esc(tally(body.summary))}</div>` : ""}
    ${body.readings?.length ? `<div class="small muted">${esc(readingsSummary(body.readings))}</div>` : ""}
    ${body.issues?.length ? issueList(body.issues) : ""}
    ${e.pass === false ? `<div class="fail small">Expected ${esc(expectationText(e.expect))}</div>` : ""}
    <details>
      <summary class="small muted">request / response</summary>
      <div class="io"><pre>${esc(pretty(parseOrRaw(e.request)))}</pre><pre>${esc(pretty(e.response))}</pre></div>
    </details>
  </li>`;
}

function renderLog() {
  $("log").innerHTML = log.map(renderEntry).join("");
  $("log-empty").hidden = log.length > 0;
  $("clear-log").hidden = log.length === 0;
  const passed = log.filter((e) => e.pass === true).length;
  const failed = log.filter((e) => e.pass === false).length;
  $("tally").innerHTML =
    passed + failed === 0 ? "" : `<span class="pass">${passed} as expected</span>${failed ? `<span class="fail"> · ${failed} unexpected</span>` : ""}`;
}

async function send(label, body, { provider = "tive", invalid_key = false, expect = null } = {}) {
  let result;
  try {
    result = await post("/api/send", { body, provider, invalid_key, expect });
  } catch (err) {
    result = { http_status: 0, latency_ms: 0, response: null, error: `Sender rejected the request: ${err.message}` };
  }
  log = [{ ...result, label, provider, request: body, expect }, ...log].slice(0, MAX_LOG);
  renderLog();
}

async function run(work) {
  if (busy) return;
  busy = true;
  document.querySelectorAll("button.primary, button.ghost").forEach((b) => (b.disabled = true));
  try {
    await work();
  } catch (err) {
    log = [{ http_status: 0, latency_ms: 0, label: "Sender error", provider: "-", request: "", response: null, error: err.message }, ...log];
    renderLog();
  } finally {
    busy = false;
    document.querySelectorAll("button.primary, button.ghost").forEach((b) => (b.disabled = false));
    $("logger-reupload").disabled = !lastUpload;
    loadEvents();
  }
}

async function runScenario(id) {
  for (const step of await post(`/api/scenarios/${id}`, {})) {
    await send(step.label, step.body, step);
  }
}

function loadIntoEditor(label, payload) {
  $("editor-label").value = label;
  $("editor-body").value = pretty(payload);
}

function eventRow(e) {
  const codes = Object.entries(countBy(e.issues.map((i) => i.code))).map(([c, n]) => (n > 1 ? `${c} ×${n}` : c)).join(", ");
  return `<tr>
    <td class="nowrap">${esc(new Date(e.received_at).toLocaleTimeString())}</td>
    <td class="small">${esc(e.provider)}</td>
    <td><span class="badge status-${esc(e.status)}">${esc(e.status)}</span></td>
    <td class="nowrap">${esc(e.device_name ?? "—")} <span class="muted small">${esc(e.device_imei ?? "")}</span></td>
    <td class="nowrap small">${e.reading_at ? esc(new Date(e.reading_at).toISOString().replace(".000Z", "Z")) : "—"}</td>
    <td class="small">${esc(codes || "—")}</td>
    <td class="small">${esc(e.processing_ms ?? "")}</td>
  </tr>`;
}

async function loadEvents() {
  const params = new URLSearchParams({ path: "events", limit: "30" });
  if ($("event-filter").value) params.set("status", $("event-filter").value);
  try {
    const res = await fetch(`/api/proxy?${params}`, { cache: "no-store" });
    const body = await res.json();
    if (!res.ok) throw new Error(body.message ?? body.error ?? `HTTP ${res.status}`);
    const headers = ["Received", "Provider", "Status", "Device", "Reading time", "Issues", "ms"].map((h) => `<th>${h}</th>`).join("");
    $("events").innerHTML = body.events.length
      ? `<div class="table-wrap"><table><thead><tr>${headers}</tr></thead><tbody>${body.events.map(eventRow).join("")}</tbody></table></div>`
      : `<p class="muted small">No events yet.</p>`;
    $("events-error").hidden = true;
  } catch (err) {
    $("events-error").textContent = `Could not load events: ${err.message}`;
    $("events-error").hidden = false;
  }
}

async function checkHealth() {
  const ok = await fetch("/api/proxy?path=health", { cache: "no-store" }).then((r) => r.ok).catch(() => false);
  $("health-dot").className = `dot ${ok ? "ok" : "down"}`;
  $("health-text").textContent = ok ? "API healthy" : "API unreachable";
}

function showTab(id) {
  document.querySelectorAll("[data-tab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === id);
    b.setAttribute("aria-selected", b.dataset.tab === id);
  });
  document.querySelectorAll("[data-panel]").forEach((p) => (p.hidden = p.dataset.panel !== id));
  $("editor").hidden = id !== "samples" && id !== "generate";
}

function renderLoadStats(s) {
  const stat = (label, value) => `<div class="stat"><div class="muted small">${label}</div><div class="stat-value">${esc(value)}</div></div>`;
  $("load-result").innerHTML = `<div class="stats">
    ${stat("Throughput", `${s.payloads_per_sec}/s`)}
    ${stat("p50", `${s.latency_ms.p50} ms`)}
    ${stat("p95", `${s.latency_ms.p95} ms`)}
    ${stat("p99", `${s.latency_ms.p99} ms`)}
    ${stat("Wall time", `${(s.wall_ms / 1000).toFixed(1)} s`)}
    <div class="stat wide">
      <div class="muted small">HTTP</div><div>${esc(tally(s.http, "  ·  "))}</div>
      <div class="muted small" style="margin-top: 6px">Ingest status</div><div>${esc(tally(s.ingest_status, "  ·  ") || "n/a")}</div>
      ${s.errors.length ? `<div class="fail small">${esc(s.errors.join("; "))}</div>` : ""}
    </div>
  </div>`;
}

document.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
document.querySelectorAll("[data-sample]").forEach((b) =>
  b.addEventListener("click", () => {
    const s = SAMPLES[Number(b.dataset.sample)];
    loadIntoEditor(s.name, s.payload);
  }),
);
document.querySelectorAll("[data-scenario]").forEach((b) => b.addEventListener("click", () => run(() => runScenario(b.dataset.scenario))));

$("recheck").addEventListener("click", checkHealth);
$("format").addEventListener("click", () => ($("editor-body").value = pretty(parseOrRaw($("editor-body").value))));
$("clear-log").addEventListener("click", () => {
  log = [];
  renderLog();
});
$("event-filter").addEventListener("change", loadEvents);
$("refresh-events").addEventListener("click", loadEvents);

$("send-editor").addEventListener("click", () =>
  run(async () => {
    const text = $("editor-body").value;
    const parsed = parseOrRaw(text);
    await send($("editor-label").value || "Editor payload", typeof parsed === "string" ? text : JSON.stringify(parsed));
  }),
);
$("send-samples").addEventListener("click", () =>
  run(async () => {
    for (const s of SAMPLES) await send(s.name, JSON.stringify(s.payload));
  }),
);
$("generate").addEventListener("click", () =>
  run(async () => {
    const p = await post("/api/generate", { device: $("gen-device").value, profile: $("gen-profile").value });
    loadIntoEditor(`Generated ${p.DeviceName}`, p);
  }),
);
$("surprise").addEventListener("click", () =>
  run(async () => {
    const p = await post("/api/generate", {});
    loadIntoEditor(`Random ${p.DeviceName}`, p);
  }),
);
$("run-all").addEventListener("click", () =>
  run(async () => {
    for (const b of document.querySelectorAll("[data-scenario]")) await runScenario(b.dataset.scenario);
  }),
);
$("send-journey").addEventListener("click", () =>
  run(async () => {
    const form = $("journey-form");
    const { as_batch, ...input } = formData(form);
    const payloads = await post("/api/journey", input);
    const label = `${payloads[0].DeviceName} ${form.origin.selectedOptions[0].text} → ${form.destination.selectedOptions[0].text}`;
    if (as_batch) await send(`${label} (batch of ${payloads.length})`, JSON.stringify(payloads));
    else for (const [i, p] of payloads.entries()) await send(`${label} ${i + 1}/${payloads.length}`, JSON.stringify(p));
  }),
);
$("logger-upload").addEventListener("click", () =>
  run(async () => {
    lastUpload = await post("/api/logger", formData($("logger-form")));
    await send(`Logger ${lastUpload.loggerSerial}: ${lastUpload.series.values.length} rows`, JSON.stringify(lastUpload), { provider: "elpro" });
  }),
);
$("logger-reupload").addEventListener("click", () =>
  run(async () => {
    const before = lastUpload.series.values.length;
    const profile = $("logger-form").profile.value;
    lastUpload = await post("/api/logger/next", { upload: lastUpload, extra: Number($("logger-extra").value), profile });
    const rows = lastUpload.series.values.length;
    await send(`Logger ${lastUpload.loggerSerial}: re-upload, ${rows} rows (${rows - before} new)`, JSON.stringify(lastUpload), { provider: "elpro" });
  }),
);
$("run-load").addEventListener("click", () =>
  run(async () => {
    $("load-result").innerHTML = `<p class="muted small">Running…</p>`;
    try {
      renderLoadStats(await post("/api/load", formData($("load-form"))));
    } catch (err) {
      $("load-result").innerHTML = `<p class="fail small">${esc(err.message)}</p>`;
    }
  }),
);

loadIntoEditor(SAMPLES[0].name, SAMPLES[0].payload);
showTab("samples");
renderLog();
checkHealth();
loadEvents();
