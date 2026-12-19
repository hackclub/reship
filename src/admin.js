// Reship admin: slot count, queue state, and the hand-offs Ari and Airtable
// can't do on their own (fulfil, send to Unified, resync).
const app = document.getElementById("app");
let state = null;
let busy = false;

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const date = (t) => (t ? new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "—");
const hrs = (h) => (h == null ? "—" : `${Math.round(h * 10) / 10}h`);

async function api(path, opts = {}) {
  const res = await fetch(`/api/admin${path}`, {
    ...opts,
    headers: opts.body ? { "content-type": "application/json" } : undefined,
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function toast(text, bad = false) {
  document.querySelector(".toast")?.remove();
  const el = document.createElement("div");
  el.className = `toast${bad ? " bad" : ""}`;
  el.setAttribute("role", "status");
  el.textContent = text;
  document.body.append(el);
  setTimeout(() => el.remove(), 3200);
}

async function act(fn, ok) {
  if (busy) return;
  busy = true;
  render();
  try {
    state = await fn();
    if (ok) toast(ok);
  } catch (err) {
    toast(err.message, true);
  } finally {
    busy = false;
    render();
  }
}

function dueCell(r) {
  if (!r.dueAt || !["review", "changes", "approved"].includes(r.status)) return "—";
  const left = Math.ceil((r.dueAt - Date.now()) / 86400000);
  const label = left < 0 ? `${-left}d late` : left === 0 ? "today" : `${left}d left`;
  return `${date(r.dueAt)}<div class="${left < 0 ? "late" : "who"}">${label}</div>`;
}

function statusCell(r) {
  const label = state.statusLabels?.[r.status] || r.status;
  const pos = r.status === "queued" && r.position ? ` #${r.position}` : "";
  return `<span class="status s-${esc(r.status)}">${esc(label)}${pos}</span>${
    r.phase && r.status === "review" ? `<div class="who">${esc(r.phase)}</div>` : ""
  }`;
}

function syncCell(r) {
  const bits = [];
  bits.push(r.ariId ? `Ari ${esc(r.ariState || "sent")}` : r.status === "queued" ? "Ari: waits for a slot" : "Ari: not sent");
  if (r.ariError) bits.push(`<div class="err">Ari: ${esc(r.ariError)}</div>`);
  bits.push(
    r.airtable
      ? `<div><a href="${esc(r.airtable)}" target="_blank" rel="noopener">Airtable</a>${r.airtablePending ? " · syncing" : ""}</div>`
      : `<div class="who">${r.airtablePending ? "Airtable: pending" : "Airtable: none"}</div>`,
  );
  if (r.airtableError) bits.push(`<div class="err">Airtable: ${esc(r.airtableError)}</div>`);
  return bits.join("");
}

function actionsCell(r) {
  const b = [];
  if (r.status === "approved")
    b.push(`<button class="btn btn-sm" data-act="fulfill" data-id="${r.id}" ${busy ? "disabled" : ""}>Mark fulfilled</button>`);
  if ((r.status === "approved" || r.status === "fulfilled") && !r.unifiedRequestedAt)
    b.push(
      `<button class="btn btn-sm btn-ghost" data-act="unified" data-id="${r.id}" ${busy || r.approvedHours == null ? "disabled" : ""}>Send to Unified</button>`,
    );
  if (r.unifiedRequestedAt) b.push(`<span class="done">Unified ${date(r.unifiedRequestedAt)}</span>`);
  b.push(`<button class="btn btn-sm btn-ghost" data-act="resync" data-id="${r.id}" ${busy ? "disabled" : ""}>Resync</button>`);
  return `<div class="actions">${b.join("")}</div>`;
}

function row(r) {
  const links = [
    r.codeUrl && `<a href="${esc(r.codeUrl)}" target="_blank" rel="noopener">Code</a>`,
    r.playableUrl && `<a href="${esc(r.playableUrl)}" target="_blank" rel="noopener">Demo</a>`,
    r.screenshot && `<a href="${esc(r.screenshot)}" target="_blank" rel="noopener">Screenshot</a>`,
  ].filter(Boolean);
  return `<tr>
    <td><strong>${esc(r.project)}</strong><div class="id">${esc(r.id)}</div><div class="who">${esc(r.maker || "Unknown")} · stuck in ${esc(r.program)}</div>
      ${links.length ? `<div class="links">${links.join("")}</div>` : ""}</td>
    <td>${statusCell(r)}</td>
    <td class="num">${hrs(r.trackedHours)} tracked<div class="who">${hrs(r.hours)} declared</div>${
      r.approvedHours != null ? `<div>${hrs(r.approvedHours)} approved</div>` : ""
    }</td>
    <td class="num">${dueCell(r)}</td>
    <td>${syncCell(r)}</td>
    <td>${actionsCell(r)}</td>
  </tr>`;
}

function render() {
  if (!state) return;
  const { slots, taken, queued, drafts, outbox, services, reships } = state;
  const svc = [
    ["Ari submissions", services.ari],
    ["Ari webhooks", services.ariWebhooks],
    ["Airtable sync", services.airtable],
  ];
  const focused = document.activeElement?.id;
  app.innerHTML = `
    <dl class="summary">
      <div class="stat"><dt>Slots in use</dt><dd>${taken} / ${slots}</dd></div>
      <div class="stat"><dt>In line</dt><dd>${queued}</dd></div>
      <div class="stat"><dt>Saved drafts</dt><dd>${drafts}</dd></div>
      <div class="stat"><dt>Retries waiting</dt><dd>${outbox}</dd></div>
    </dl>
    <form class="slots" id="slots-form">
      <label for="slots">Review slots<input id="slots" name="slots" type="number" min="0" max="500" step="1" value="${slots}" required /></label>
      <button class="btn" type="submit" ${busy ? "disabled" : ""}>Save</button>
      <p class="hint">How many shipped projects can be in review at once. Raising it moves people up from the line right away. Lowering it never pulls anyone out of review.</p>
    </form>
    <h2>Services</h2>
    <ul class="services">${svc
      .map(([name, on]) => `<li class="${on ? "on" : ""}"><span class="dot" aria-hidden="true"></span>${name}: ${on ? "on" : "not set up"}</li>`)
      .join("")}</ul>
    <h2>Shipped projects</h2>
    <div class="table-wrap">${
      reships.length
        ? `<table><thead><tr><th>Project</th><th>Status</th><th>Hours</th><th>Due</th><th>Sync</th><th>Actions</th></tr></thead>
           <tbody>${reships.map(row).join("")}</tbody></table>`
        : `<p class="empty">Nothing shipped yet.</p>`
    }</div>`;
  if (focused) document.getElementById(focused)?.focus();
}

app.addEventListener("submit", (e) => {
  if (e.target.id !== "slots-form") return;
  e.preventDefault();
  const slots = Number(new FormData(e.target).get("slots"));
  act(() => api("/settings", { method: "PUT", body: JSON.stringify({ slots }) }), "Slots saved");
});

app.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-act]");
  if (!btn) return;
  const { act: what, id } = btn.dataset;
  if (what === "fulfill" && !confirm(`Mark ${id} fulfilled? Do this once the reward has been sent.`)) return;
  if (what === "unified" && !confirm(`Tick "Submit to Unified" for ${id}? Airtable's automation sends it to the Unified YSWS DB.`)) return;
  const done = { fulfill: "Marked fulfilled", unified: "Queued for Unified", resync: "Resync queued" }[what];
  act(() => api(`/reships/${id}/${what}`, { method: "POST" }), done);
});

async function load() {
  try {
    state = await api("");
    render();
  } catch (err) {
    app.innerHTML = `<p class="quiet">${esc(err.message)}</p>`;
  }
}

load();
// Ari and the worker change things behind our back; refresh while visible.
setInterval(() => {
  if (!document.hidden && !busy && !document.querySelector("#slots:focus")) load();
}, 15000);
