/* EmmTube - a single-page app over web/data/site.json. No build step. */
"use strict";

const S = {
  site: null,
  byId: new Map(),
  topics: new Map(),       // slug -> {slug, name, description, count, area}
  areas: new Map(),        // slug -> area
  details: new Map(),      // video id -> {mentions, related} (lazy)
  semantic: null,          // null = unknown, false = unavailable, true = available
};
const UI = {
  blind: false,
  compassOpen: false,
  compassFocus: 0,         // -1 (Rest) .. +1 (Focus)
  compassEdge: 0,          // -1 (Quiet) .. +1 (WTF)
  compassLen: "any",       // any | short | mid | long
  compassReg: "any",       // any | play | awe | ache | uncanny | lucid
  tonightIdx: 0,
  pairingIdx: null,        // seeded once per day
  queue: null,             // { ids: string[], label: string } | null
  theater: false,
};

/* ---------------- storage (per browser, never required) ---------------- */
const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem("ht." + key); return v ? JSON.parse(v) : fallback; }
    catch (e) { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem("ht." + key, JSON.stringify(value)); } catch (e) { /* private mode etc. */ }
  },
};
const settings = Object.assign({ thumbs: "mid", theme: "system", hideWatched: false }, store.get("settings", {}));
const saveSettings = () => store.set("settings", settings);
/* ---------------- feedback ----------------
 * Every action (like, dislike, rating, comment, tag, open, ...) is an event.
 * Events are appended to data/feedback.jsonl through serve.py and mirrored in
 * localStorage. The current state is computed by replaying events in order.
 */
const TAGS = ["Hit a nerve", "Great craft", "Good WTF", "More like this", "Too slow / preamble", "Felt moralizing", "Too pretentious", "Already seen", "Too long"];
const FB = {
  events: [],
  server: false,  // true once /api/feedback answered
  liked: new Map(), disliked: new Map(), later: new Map(), history: new Map(),
  rating: new Map(),    // id -> {value, t}
  comments: new Map(),  // id -> [{id, text, t}]
  tags: new Map(),      // id -> Set
  dwell: new Map(),     // id -> total seconds stayed
  passes: new Map(),    // id -> count of "Not tonight" passes
  peeks: new Map(),     // id -> count of hover peeks
  answers: new Map(),   // id -> Map(qid -> {qid, question, text, t})
};
// lists of {id, t}, newest first (derived from FB)
const lists = { liked: [], history: [], later: [], disliked: [] };
const newestFirst = m => [...m].map(([id, t]) => ({ id, t })).sort((a, b) => b.t - a.t);

function fold() {
  for (const k of ["liked", "disliked", "later", "history", "rating", "comments", "tags", "dwell", "passes", "peeks", "answers"]) FB[k] = new Map();
  for (const e of FB.events) {
    const v = e.video, t = e.t || Date.parse(e.at) || 0;
    switch (e.type) {
      case "like": FB.liked.set(v, t); FB.disliked.delete(v); break;
      case "unlike": FB.liked.delete(v); break;
      case "dislike": FB.disliked.set(v, t); FB.liked.delete(v); break;
      case "undislike": FB.disliked.delete(v); break;
      case "later": FB.later.set(v, t); break;
      case "unlater": FB.later.delete(v); break;
      case "open": FB.history.set(v, t); break;
      case "mark_watched": if (v) FB.history.set(v, t); break;
      case "mark_unwatched": if (v) FB.history.delete(v); break;
      case "clear_history": FB.history.clear(); break;
      case "rate": if (e.value > 0) FB.rating.set(v, { value: e.value, t }); else FB.rating.delete(v); break;
      case "comment": FB.comments.set(v, [...(FB.comments.get(v) || []), { id: e.id, text: e.text, t }]); break;
      case "uncomment": FB.comments.set(v, (FB.comments.get(v) || []).filter(c => c.id !== e.value)); break;
      case "tag": FB.tags.set(v, new Set([...(FB.tags.get(v) || []), e.value])); break;
      case "untag": { const s = new Set(FB.tags.get(v) || []); s.delete(e.value); FB.tags.set(v, s); break; }
      case "dwell": if (v && e.seconds > 0) FB.dwell.set(v, (FB.dwell.get(v) || 0) + Number(e.seconds)); break;
      case "pass": if (v) FB.passes.set(v, (FB.passes.get(v) || 0) + 1); break;
      case "peek": if (v) FB.peeks.set(v, (FB.peeks.get(v) || 0) + 1); break;
      case "answer": {
        if (!v || !e.qid) break;
        const m = FB.answers.get(v) || new Map();
        const txt = (e.text || "").trim();
        if (txt) m.set(e.qid, { qid: e.qid, question: e.question || "", text: txt, t });
        else m.delete(e.qid);
        FB.answers.set(v, m);
        break;
      }
    }
  }
  lists.liked = newestFirst(FB.liked);
  lists.disliked = newestFirst(FB.disliked);
  lists.later = newestFirst(FB.later);
  lists.history = newestFirst(FB.history);
}

async function postEvents(evs) {
  const res = await fetch("api/feedback", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(evs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}
function record(type, video, extra = {}, { beacon = false } = {}) {
  const v = video && S.byId.get(video);
  const ev = {
    id: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)),
    type, t: Date.now(), ...(video ? { video } : {}),
    ...(v ? { title: v.title, channel: v.channel, url: videoUrl(v) } : {}),
    ...(v && v.register ? { register: v.register } : {}),
    ...(v && v.medium_mode ? { mode: v.medium_mode } : {}),
    ...extra,
  };
  FB.events.push(ev);
  fold();
  store.set("events", FB.events);
  if (beacon && navigator.sendBeacon) {
    try {
      const ok = navigator.sendBeacon("api/feedback", new Blob([JSON.stringify([ev])], { type: "application/json" }));
      if (ok) return ev;
    } catch (e) {}
  }
  postEvents([ev]).catch(() => {
    FB.server = false;
    store.set("pending", [...store.get("pending", []), ev]);  // retried on next load
  });
  return ev;
}

/* ---- behavioral telemetry: dwell, surface attribution, hover peek ---- */
let pendingSurface = "";
let dwellSession = null; // { video, startedAt, source }
const peekedThisView = new Set();

function detectSurface(el) {
  if (!el) return "";
  if (el.closest(".tonight")) return UI.blind ? "tonight_blind" : "tonight";
  if (el.closest(".pairing")) return "pairing";
  if (el.closest(".compass-panel")) return "compass";
  if (el.closest(".side-block.antidote")) return "antidote";
  if (el.closest(".side-block.in-conv")) return "in_conversation";
  if (el.closest(".side-block.same-vein")) return "same_vein";
  if (el.closest(".card-blind")) return "blind";
  if (el.closest(".side")) return "side";
  if (el.closest(".shelf")) return "grid";
  return "";
}
function flushDwell(beacon = false) {
  if (!dwellSession) return;
  const sec = Math.round((Date.now() - dwellSession.startedAt) / 1000);
  const { video, source } = dwellSession;
  dwellSession = null;
  if (sec < 3) return;
  const v = S.byId.get(video);
  const dur = v?.duration || null;
  const ratio = dur ? Math.min(1, +(sec / dur).toFixed(3)) : undefined;
  record("dwell", video, { seconds: sec, ...(dur ? { duration: dur } : {}), ...(ratio != null ? { ratio } : {}), ...(source ? { source } : {}) }, { beacon });
}
function startDwell(id, source) {
  flushDwell(false);
  if (id) dwellSession = { video: id, startedAt: Date.now(), source: source || "" };
}
async function loadFeedback() {
  const local = store.get("events", []);
  const pending = store.get("pending", []);
  try {
    const res = await fetch("api/feedback", { cache: "no-store" });
    if (!res.ok) throw new Error();
    const { events } = await res.json();
    FB.server = true;
    if (pending.length) { await postEvents(pending); store.set("pending", []); }
    const ids = new Set(events.map(e => e.id));
    FB.events = [...events, ...pending.filter(e => !ids.has(e.id))];
    // One-time migration of likes/history/later saved before the feedback log existed.
    if (!events.length && !store.get("migrated", false)) {
      const old = [];
      for (const [key, type] of [["liked", "like"], ["later", "later"], ["history", "open"]])
        for (const x of store.get(key, [])) old.push({ id: `${type}-${x.id}-${x.t}`, type, video: x.id, t: x.t });
      old.sort((a, b) => a.t - b.t);
      if (old.length) { await postEvents(old); FB.events = [...old, ...FB.events]; }
      store.set("migrated", true);
    }
  } catch (e) {
    FB.server = false;  // static hosting or server down: browser copy only
    FB.events = local;
  }
  FB.events.sort((a, b) => (a.t || 0) - (b.t || 0));
  store.set("events", FB.events);
  fold();
}

const inList = (name, id) => (name === "liked" ? FB.liked : name === "later" ? FB.later : name === "disliked" ? FB.disliked : FB.history).has(id);
function toggleList(name, id) {
  const on = !inList(name, id);
  const type = { liked: "like", later: "later", disliked: "dislike" }[name];
  record(on ? type : "un" + type, id);
  return on;
}
function pushHistory(id, source = "") {
  // Log an open at most once per 10 minutes per video so intentional revisits are visible.
  const last = FB.history.get(id);
  if (!last || Date.now() - last > 600e3) record("open", id, source ? { source } : {});
}
const isHidden = v => FB.disliked.has(v.id);

/* ---------------- helpers ---------------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? "" : "s"}`;

function fmtDuration(s) {
  if (!s && s !== 0) return "";
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}
function linkifyTimestamps(text, vid) {
  return esc(text).replace(/\b(?:(\d{1,2}):)?([0-5]?\d):([0-5]\d)\b/g, (match, h, m, s) => {
    const secs = (h ? +h * 3600 : 0) + (+m * 60) + (+s);
    return `<button type="button" class="ts-link" data-seek="${secs}" data-vid="${esc(vid)}" title="Jump to ${match}">${match}</button>`;
  });
}
function fmtViews(n) {
  if (n == null) return "";
  if (n >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, "") + "B views";
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M views";
  if (n >= 1e3) return Math.round(n / 1e3) + "K views";
  return n + " views";
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmtMonth(ym) {
  if (!ym) return "";
  const [y, m] = ym.split("-");
  return `${MONTHS[+m - 1]} ${y}`;
}
function monthsAgo(ym) {
  const now = new Date();
  const [y, m] = ym.split("-").map(Number);
  return (now.getUTCFullYear() - y) * 12 + (now.getUTCMonth() + 1 - m);
}
function hue(str) { let h = 0; for (const c of str) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; }
function avatar(name, cls = "avatar") {
  const ch = (name || "?").replace(/^[^A-Za-z0-9]+/, "").charAt(0).toUpperCase() || "?";
  return `<span class="${cls}" style="background:hsl(${hue(name || "")} 45% 45%)" aria-hidden="true">${esc(ch)}</span>`;
}
function platformOf(v) { return (v && v.platform) || "youtube"; }
function platformLabel(v) {
  if (v && v.platform_label) return v.platform_label;
  return { youtube: "YouTube", vimeo: "Vimeo", archive: "Internet Archive", nfb: "NFB", arte: "ARTE", ccc: "media.ccc.de", direct: "Source" }[platformOf(v)] || "Watch";
}
function videoUrl(v) {
  if (!v) return "";
  if (v.url) return v.url;
  const sid = v.source_id || v.id;
  switch (platformOf(v)) {
    case "vimeo": return `https://vimeo.com/${encodeURIComponent(sid)}`;
    case "archive": return `https://archive.org/details/${encodeURIComponent(sid)}`;
    default: return `https://www.youtube.com/watch?v=${encodeURIComponent(sid)}`;
  }
}
function thumbUrl(v) {
  const obj = typeof v === "string" ? S.byId.get(v) : v;
  const sid = (obj && (obj.source_id || obj.id)) || (typeof v === "string" ? v : "");
  const plat = platformOf(obj);
  if (plat === "youtube") {
    if (obj && obj.thumb && settings.thumbs === "original") return obj.thumb;
    return `https://i.ytimg.com/vi/${encodeURIComponent(sid)}/${settings.thumbs === "original" ? "hqdefault" : "hq2"}.jpg`;
  }
  if (obj && obj.thumb) return obj.thumb;
  if (plat === "archive") return `https://archive.org/services/img/${encodeURIComponent(sid)}`;
  return "";
}
function thumbFallbackAttr(v) {
  if (platformOf(v) === "youtube") {
    const sid = v.source_id || v.id;
    return ` onerror="this.onerror=null;this.src='https://i.ytimg.com/vi/${esc(sid)}/hqdefault.jpg'"`;
  }
  // Other hosts (media.ccc.de resets connections): try the local copy in data/thumbs/, then hide the image.
  return ` onerror="if(!this.dataset.local){this.dataset.local=1;this.src='data/thumbs/${esc(v.id)}.jpg'}else{this.onerror=null;this.style.visibility='hidden'}"`;
}
function embedHtml(v) {
  if (v.embeddable === false) {
    const th = thumbUrl(v);
    const bg = th ? ` style="background:linear-gradient(rgba(0,0,0,.62),rgba(0,0,0,.78)),url('${esc(th)}') center/cover no-repeat"` : "";
    return `<div class="noembed"${bg}><div>The uploader disabled embedding for this video.</div><a class="btn primary" href="${esc(videoUrl(v))}" target="_blank" rel="noopener">Watch on ${esc(platformLabel(v))} ↗</a></div>`;
  }
  const plat = platformOf(v);
  const sid = v.source_id || v.id;
  if (plat === "direct") {
    return `<video controls preload="metadata" src="${esc(v.stream_url || v.url)}"${v.thumb ? ` poster="${esc(v.thumb)}"` : ""}></video>`;
  }
  let src = v.embed_url || "";
  if (!src) {
    if (plat === "vimeo") src = `https://player.vimeo.com/video/${encodeURIComponent(sid)}?dnt=1`;
    else if (plat === "archive") src = `https://archive.org/embed/${encodeURIComponent(sid)}`;
    else src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(sid)}?rel=0`;
  }
  return `<iframe src="${esc(src)}" title="${esc(v.title)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
}
function toast(msg) {
  const el = document.createElement("div");
  el.className = "toast"; el.textContent = msg;
  document.body.append(el);
  setTimeout(() => el.remove(), 1800);
}
// Deterministic PRNG so the home feed is stable within a day.
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const daySeed = () => Math.floor(Date.now() / 864e5);

/* ---------------- data ---------------- */
async function loadSite() {
  const res = await fetch("data/site.json", { cache: "no-cache" });
  if (!res.ok) throw new Error(`data/site.json: HTTP ${res.status}`);
  const site = await res.json();
  S.site = site;
  for (const v of site.videos) S.byId.set(v.id, v);
  for (const a of site.areas) {
    S.areas.set(a.slug, a);
    for (const t of a.topics) S.topics.set(t.slug, { ...t, area: a.slug });
  }
}
async function loadDetails(id) {
  if (S.details.has(id)) return S.details.get(id);
  if (S.site?.mode === "curated" && !(S.site?.stats?.mentions > 0)) {
    const empty = { mentions: [], related: [] };
    S.details.set(id, empty);
    return empty;
  }
  try {
    const res = await fetch(`data/v/${encodeURIComponent(id)}.json`);
    const d = res.ok ? await res.json() : { mentions: [], related: [] };
    S.details.set(id, d);
    return d;
  } catch (e) { return { mentions: [], related: [] }; }
}
const vids = ids => ids.map(x => S.byId.get(typeof x === "string" ? x : x.id)).filter(Boolean);
const watched = () => new Set(lists.history.map(x => x.id));

/* ---------------- why-labels ---------------- */
// Split a hypothesis into short points at sentence ends, colons, semicolons and dashes.
function hypothesisPoints(text) {
  return String(text).split(/(?<=[.!?])\s+|:\s+|;\s+|\s+—\s+/)
    .map(s => s.trim().replace(/\.$/, ""))
    .filter(Boolean)
    .map(s => s[0].toUpperCase() + s.slice(1));
}
function isCurated(v) { return Boolean((v && v.curated) || S.site?.mode === "curated"); }
function whyLabel(v) {
  if (v.why) return v.why;
  if (v.strong >= 3) return `${v.strong} people call it a must-watch`;
  const years = v.first && v.last ? (+v.last.slice(0, 4)) - (+v.first.slice(0, 4)) : 0;
  if (years >= 5) return `Recommended over ${years} years`;
  if (v.last_rec && monthsAgo(v.last_rec) <= 6) return `Recommended ${fmtMonth(v.last_rec)}`;
  return v.recommenders ? `${plural(v.recommenders, "recommendation")}` : "";
}

/* ---------------- components ---------------- */
function cardMetaLine(v) {
  if (isCurated(v)) {
    return [v.year || (v.published ? v.published.slice(0, 4) : ""), v.language, platformLabel(v)].filter(Boolean).join(" · ");
  }
  return [plural(v.people, "HNer"), v.views != null ? fmtViews(v.views) : "", v.published ? v.published.slice(0, 4) : ""].filter(Boolean).join(" · ");
}
function card(v, why) {
  const w = watched().has(v.id);
  if (UI.blind && isCurated(v)) {
    const hook = v.hypothesis || v.why || v.summary || "";
    const meta = [v.duration ? fmtDuration(v.duration) : "", v.language].filter(Boolean).join(" · ");
    return `<article class="card card-blind${w ? " is-watched" : ""}" data-id="${esc(v.id)}">
      <a class="blind-box" href="#/v/${esc(v.id)}">
        <span class="blind-meta">${esc(meta || "Blind pick")}</span>
        <span class="blind-hook">${esc(hook)}</span>
        <span class="blind-open">Open blind ↗</span>
      </a>
      <div class="card-actions">
        <button data-act="later" class="${inList("later", v.id) ? "on" : ""}" title="Watch later (w)">⏱</button>
        <button data-act="dislike" class="${inList("disliked", v.id) ? "on" : ""}" title="Dislike (d)">✕</button>
        <button data-act="like" class="${inList("liked", v.id) ? "on" : ""}" title="Like (l)">♥</button>
      </div>
    </article>`;
  }
  // On hover (or keyboard selection), reveal an editorial card with what it's about and why it's for you.
  const about = v.summary || "";
  const reason = v.hypothesis || why || (!about ? whyLabel(v) : "");
  const hasOverlay = about || reason;
  const overlay = hasOverlay ? `<a class="card-hover" href="#/v/${esc(v.id)}" tabindex="-1">
      <span class="card-hover-title">${esc(v.title)}</span>
      ${about ? `<span class="thumb-why-block"><span class="thumb-why-kicker muted">About</span><span class="thumb-why-text">${esc(about)}</span></span>` : ""}
      ${reason ? `<span class="thumb-why-block${about ? " rule" : ""}"><span class="thumb-why-kicker">Why</span><span class="thumb-why-text">${esc(reason)}</span></span>` : ""}
    </a>` : "";
  return `<article class="card${w ? " is-watched" : ""}" data-id="${esc(v.id)}">
    <a class="thumb" href="#/v/${esc(v.id)}" tabindex="-1">
      <img loading="lazy" src="${esc(thumbUrl(v))}" alt=""${thumbFallbackAttr(v)}>
      ${v.duration ? `<span class="badge-dur">${fmtDuration(v.duration)}</span>` : ""}
      ${(() => { const p = window.Player ? Player.progress(v.id) : 0; return p > 0 ? `<span class="watched-bar" style="--p:${Math.round(p * 100)}%" title="${p >= 1 ? "Watched" : `${Math.round(p * 100)}% watched`}"></span>` : ""; })()}
    </a>
    ${overlay}
    <div class="card-actions">
      <button data-act="later" class="${inList("later", v.id) ? "on" : ""}" title="Watch later (w)">⏱</button>
      <button data-act="dislike" class="${inList("disliked", v.id) ? "on" : ""}" title="Dislike: hide and show fewer like it (d)">✕</button>
      <button data-act="like" class="${inList("liked", v.id) ? "on" : ""}" title="Like (l)">♥</button>
    </div>
    <div class="card-body">
      ${avatar(v.channel || v.title)}
      <div class="card-text">
        <a href="#/v/${esc(v.id)}" class="card-title" title="${esc(v.title)}">${esc(v.title)}</a>
        <div class="card-meta">${esc([v.channel, cardMetaLine(v)].filter(Boolean).join(" · "))}</div>
      </div>
    </div>
  </article>`;
}
function grid(list, why) {
  if (!list.length) return `<div class="empty">Nothing here yet.</div>`;
  return `<div class="grid">${list.map(v => card(v, typeof why === "function" ? why(v) : why)).join("")}</div>`;
}
function shelf(title, list, { sub = "", more = "", why } = {}) {
  if (!list.length) return "";
  return `<section class="shelf">
    <div class="shelf-head"><h2>${esc(title)}</h2>${sub ? `<span class="sub">${esc(sub)}</span>` : ""}${more ? `<a class="more" href="${more}">See all</a>` : ""}</div>
    ${grid(list, why)}
  </section>`;
}
function miniCard(v, why) {
  const sub = why || (isCurated(v) ? cardMetaLine(v) : plural(v.people, "HNer"));
  const tip = [v.summary ? `About: ${v.summary}` : "", v.hypothesis ? `Why: ${v.hypothesis}` : (v.why || "")].filter(Boolean).join("\n\n");
  return `<a class="mini card" data-id="${esc(v.id)}" href="#/v/${esc(v.id)}"${tip ? ` title="${esc(tip)}"` : ""}>
    <span class="thumb"><img loading="lazy" src="${esc(thumbUrl(v))}" alt=""${thumbFallbackAttr(v)}>${v.duration ? `<span class="badge-dur">${fmtDuration(v.duration)}</span>` : ""}</span>
    <span class="card-text"><span class="card-title">${esc(v.title)}</span><span class="card-meta" style="display:block">${esc(v.channel)}</span><span class="card-meta" style="display:block">${esc(sub)}</span></span>
  </a>`;
}
function topicChip(slug, active) {
  const t = S.topics.get(slug);
  return t ? `<a class="chip small${active ? " active" : ""}" href="#/t/${esc(slug)}">${esc(t.name)}</a>` : "";
}
function placeholderBanner() {
  if (!S.site.placeholder) return "";
  return `<div class="banner"><b>Placeholder data.</b> The videos are real, but every HN comment, username and score is synthetic.
    Run the pipeline to build real recommendations: <code>uv run pipeline/00_download.py --since 2020</code>, then steps 01-04 (see <a href="#/about">About</a>).</div>`;
}

/* ---------------- sorting & filtering ---------------- */
const SORTS = {
  score: ["Most recommended", (a, b) => b.score - a.score],
  recent: ["Recently recommended", (a, b) => (b.last_rec || b.last || "").localeCompare(a.last_rec || a.last || "") || b.score - a.score],
  people: ["Most people", (a, b) => b.people - a.people || b.score - a.score],
  span: ["Longest-lasting", (a, b) => b.months - a.months || b.score - a.score],
  newest: ["Newest upload", (a, b) => (b.published || "").localeCompare(a.published || "")],
  oldest: ["Oldest upload", (a, b) => (a.published || "9999").localeCompare(b.published || "9999")],
  views_asc: ["Least viewed", (a, b) => (a.views ?? Infinity) - (b.views ?? Infinity)],
  long: ["Longest", (a, b) => (b.duration || 0) - (a.duration || 0)],
  short: ["Shortest", (a, b) => (a.duration ?? Infinity) - (b.duration ?? Infinity)],
};
const CURATED_SORTS = {
  score: ["Curated order", (a, b) => b.score - a.score],
  newest: ["Newest", (a, b) => (b.published || "").localeCompare(a.published || "")],
  oldest: ["Oldest", (a, b) => (a.published || "9999").localeCompare(b.published || "9999")],
  views_asc: ["Least viewed", (a, b) => (a.views ?? Infinity) - (b.views ?? Infinity)],
  short: ["Shortest", (a, b) => (a.duration ?? Infinity) - (b.duration ?? Infinity)],
  long: ["Longest", (a, b) => (b.duration || 0) - (a.duration || 0)],
};
const PLATFORMS = { any: "All hosts", youtube: "YouTube", vimeo: "Vimeo", ccc: "media.ccc.de", archive: "Internet Archive" };
const MOODS = { any: "Any mood", play: "Play", awe: "Awe", ache: "Ache", uncanny: "Uncanny", lucid: "Lucid" };
const WINDOWS = { any: ["Any time", Infinity], "1y": ["Recommended in the last year", 12], "3y": ["… last 3 years", 36], "5y": ["… last 5 years", 60] };
const LENGTHS = { any: ["Any length", 0, Infinity], short: ["Under 20 min", 0, 1200], mid: ["20-60 min", 1200, 3600], long: ["Over 1 hour", 3600, Infinity] };

/* ---- curated filters: one definition, used by grid lists and the Index ---- */
const CUR_LENGTHS = { u5: ["Under 5 min", 0, 300], s: ["5-15 min", 300, 900], m: ["15-30 min", 900, 1800], l: ["30-60 min", 1800, 3600], xl: ["Over 1 hour", 3600, Infinity] };
const ERAS = { pre1960: ["Before 1960", 0, 1960], "1960s": ["1960-1989", 1960, 1990], "1990s": ["1990-2009", 1990, 2010], "2010s": ["2010-2019", 2010, 2020], "2020s": ["2020 and later", 2020, 9999] };
const REGIONS = { europe: "Europe", "north-america": "North America", "latin-america": "Latin America", africa: "Africa", "middle-east": "Middle East & Central Asia", "south-asia": "South Asia", "east-asia": "East Asia", oceania: "Oceania" };
const KINDS = { film: "Fiction & experimental film", doc: "Documentary", animation: "Animation", talk: "Talk or lecture", performance: "Music, dance, performance" };
const MODES = { sensory: "Image & sound", relational: "People", verbal: "Words & ideas", nonhuman: "Nonhuman" };
const LANGS = { en: "English", fr: "French", other: "Other languages", silent: "No words" };
const VIEW_CAPS = { u10k: ["Under 10K views", 1e4], u100k: ["Under 100K views", 1e5] };
const FACET_KEYS = ["len", "era", "kind", "theme", "reg", "mode", "region", "lang", "who", "views", "plat", "seen", "batch"];
function langMatch(v, k) {
  const raw = v.language || "";
  if (/no dialogue|silent|instrumental|no words/i.test(raw)) return k === "silent";
  // "FR / EN subs" is a French film: drop subtitle languages before testing.
  const spoken = raw.replace(/\b[A-Z]{2}\s+(subs|CC)\b/g, "").split("/").map(x => x.trim()).filter(Boolean);
  if (k === "en") return spoken.includes("EN");
  if (k === "fr") return spoken.includes("FR");
  if (k === "other") return spoken.some(x => x !== "EN" && x !== "FR");
  return false;
}
function curatedFacets() {
  const seen = watched();
  const pairs = (obj, skip) => Object.entries(obj).filter(([k]) => k !== skip).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]);
  const inRange = (map, get) => (v, k) => { const r = map[k]; if (!r) return true; const x = get(v); return x != null && !Number.isNaN(x) && x >= r[1] && x < r[2]; };
  const areaOf = new Map();
  for (const a of S.site.areas || []) for (const t of a.topics) areaOf.set(t.slug, a.slug);
  const batches = [...new Set((S.site.videos || []).map(v => v.batch).filter(Boolean))];
  return [
    { key: "len", any: "Any length", opts: pairs(CUR_LENGTHS), test: inRange({ ...LENGTHS, ...CUR_LENGTHS }, v => v.duration) },
    { key: "era", any: "Any year", opts: pairs(ERAS), test: inRange(ERAS, v => parseInt(v.year, 10)) },
    { key: "kind", any: "Any kind", opts: pairs(KINDS), test: (v, k) => v.kind === k },
    { key: "theme", any: "Any theme", groups: (S.site.areas || []).map(a => [a.name, [["a:" + a.slug, "All of: " + a.name], ...a.topics.map(t => [t.slug, t.name])]]),
      test: (v, k) => k.startsWith("a:") ? (v.topics || []).some(t => areaOf.get(t) === k.slice(2)) : (v.topics || []).includes(k) },
    { key: "reg", any: "Any mood", opts: pairs(MOODS, "any"), test: (v, k) => v.register === k },
    { key: "mode", any: "Any focus", opts: pairs(MODES), test: (v, k) => v.medium_mode === k },
    { key: "region", any: "Anywhere", opts: pairs(REGIONS), test: (v, k) => v.region === k },
    { key: "lang", any: "Any language", opts: pairs(LANGS), test: langMatch },
    { key: "who", any: "Any maker", opts: [["women", "Made or led by women"]], test: (v, k) => k !== "women" || !!v.women },
    { key: "views", any: "Any view count", opts: pairs(VIEW_CAPS), test: (v, k) => !VIEW_CAPS[k] || (v.views != null && v.views < VIEW_CAPS[k][1]) },
    { key: "plat", any: "All hosts", opts: pairs(PLATFORMS, "any"), test: (v, k) => platformOf(v) === k },
    { key: "seen", any: "Watched or not", opts: [["no", "Not watched yet"], ["yes", "Watched"]], test: (v, k) => seen.has(v.id) === (k === "yes") },
    ...(batches.length > 1 ? [{ key: "batch", any: "All batches", opts: batches.map(b => [b, b]), test: (v, k) => v.batch === k }] : []),
  ];
}
function matchFacets(v, q, facets, skipKey) {
  for (const f of facets) {
    const val = q[f.key];
    if (!val || val === "any" || f.key === skipKey) continue;
    if (!f.test(v, val)) return false;
  }
  return true;
}
const hasFacets = q => FACET_KEYS.some(k => q[k] && q[k] !== "any");
// One <select> per facet. Each option shows how many videos it would leave, given the other active filters.
function facetControls(q, list) {
  const facets = curatedFacets();
  const base = (list || S.site.videos || []).filter(v => q.showHidden || !isHidden(v));
  const selects = facets.map(f => {
    const pool = base.filter(v => matchFacets(v, q, facets, f.key));
    const cur = q[f.key] || "any";
    const option = ([k, label]) => {
      const n = pool.filter(v => f.test(v, k)).length;
      return `<option value="${esc(k)}"${k === cur ? " selected" : ""}${n || k === cur ? "" : " disabled"}>${esc(label)} (${n})</option>`;
    };
    const body = f.groups ? f.groups.map(([g, os]) => `<optgroup label="${esc(g)}">${os.map(option).join("")}</optgroup>`).join("") : f.opts.map(option).join("");
    return `<select data-q="${f.key}" aria-label="${esc(f.any)}"${cur !== "any" ? ' class="on"' : ""}><option value="any">${esc(f.any)}</option>${body}</select>`;
  }).join("");
  if (!hasFacets(q)) return selects;
  const { parts, q: hq } = parseHash();
  const keep = Object.fromEntries(Object.entries(hq).filter(([k]) => !FACET_KEYS.includes(k)));
  const left = base.filter(v => matchFacets(v, q, facets)).length;
  return `${selects}<a class="clear-filters" href="#/${parts.map(encodeURIComponent).join("/")}?${new URLSearchParams(keep)}">Clear filters (${left} left)</a>`;
}

function sortControls(q, list) {
  const opt = (obj, cur) => Object.entries(obj).filter(([k]) => k !== "none" || cur === "none").map(([k, v]) => `<option value="${esc(k)}"${k === cur ? " selected" : ""}>${esc(Array.isArray(v) ? v[0] : v)}</option>`).join("");
  if (S.site?.mode === "curated") {
    const sortMap = q.sort === "none" ? { none: SORTS.none, ...CURATED_SORTS } : CURATED_SORTS;
    return `<div class="controls">
      <select data-q="sort" aria-label="Sort">${opt(sortMap, q.sort || "score")}</select>
      ${facetControls(q, list)}
    </div>`;
  }
  return `<div class="controls">
    <select data-q="sort" aria-label="Sort">${opt(SORTS, q.sort || "score")}</select>
    <select data-q="when" aria-label="Recommended within">${opt(WINDOWS, q.when || "any")}</select>
    <select data-q="len" aria-label="Length">${opt(LENGTHS, q.len || "any")}</select>
  </div>`;
}
function applyControls(list, q) {
  const win = WINDOWS[q.when || "any"] || WINDOWS.any;
  const curated = S.site?.mode === "curated";
  const facets = curated ? curatedFacets() : null;
  const len = LENGTHS[q.len || "any"] || LENGTHS.any;
  let out = list.filter(v => {
    if (win[1] !== Infinity && !(v.last_rec && monthsAgo(v.last_rec) <= win[1])) return false;
    if (curated) return matchFacets(v, q, facets);
    if (len[1] > 0 || len[2] !== Infinity) { if (v.duration == null) return false; if (v.duration < len[1] || v.duration >= len[2]) return false; }
    return true;
  });
  if (settings.hideWatched && q.seen !== "yes") { const w = watched(); out = out.filter(v => !w.has(v.id)); }
  if (!q.showHidden) out = out.filter(v => !isHidden(v));
  const sortFn = (SORTS[q.sort] || CURATED_SORTS[q.sort] || SORTS.score)[1];
  return out.sort(sortFn);
}

/* ---------------- curated recommendation engines ---------------- */
function timeSlot() {
  const h = new Date().getHours();
  if (h >= 20 || h < 5) return { label: "Tonight", isNight: true };
  if (h < 12) return { label: "This morning", isNight: false };
  return { label: "This afternoon", isNight: false };
}
function psychicDist(a, b) {
  const df = (a.focus || 0) - (b.focus || 0);
  const de = (a.edge || 0) - (b.edge || 0);
  const regBonus = (a.register && b.register && a.register !== b.register) ? 0.55 : 0;
  const modeBonus = (a.medium_mode && b.medium_mode && a.medium_mode !== b.medium_mode) ? 0.45 : 0;
  return Math.hypot(df, de) + regBonus + modeBonus;
}
function coordDist(a, b) {
  return Math.hypot((a.focus || 0) - (b.focus || 0), (a.edge || 0) - (b.edge || 0));
}
/* ---- live self-reassessment: question our own patterns from real attention ---- */
function reassess(pool = S.site?.videos || []) {
  const stayed = new Set(), bounced = new Set();
  for (const v of pool) {
    const sec = FB.dwell.get(v.id) || 0;
    const ratio = v.duration ? sec / v.duration : 0;
    const ratedHigh = (FB.rating.get(v.id)?.value || 0) >= 4;
    if (FB.liked.has(v.id) || ratedHigh || sec >= 180 || ratio >= 0.30) stayed.add(v.id);
    else if (FB.history.has(v.id) && sec > 0 && sec < 45 && !FB.later.has(v.id)) bounced.add(v.id);
  }
  const recentIds = lists.history.slice(0, 6).map(x => x.id);
  const regRecent = new Map(), modeRecent = new Map();
  for (const id of recentIds) {
    const v = S.byId.get(id);
    if (!v) continue;
    if (v.register) regRecent.set(v.register, (regRecent.get(v.register) || 0) + 1);
    if (v.medium_mode) modeRecent.set(v.medium_mode, (modeRecent.get(v.medium_mode) || 0) + 1);
  }
  const topReg = [...regRecent.entries()].sort((a, b) => b[1] - a[1])[0];
  const topMode = [...modeRecent.entries()].sort((a, b) => b[1] - a[1])[0];
  const notes = [];
  let avoidReg = "", avoidMode = "";
  if (topReg && topReg[1] >= 3) {
    avoidReg = topReg[0];
    notes.push(`Recent streak leans "${avoidReg}" (${topReg[1]} of last ${recentIds.length}) — counterbalancing tonight.`);
  }
  if (topMode && topMode[1] >= 4) {
    avoidMode = topMode[0];
    notes.push(`Heavy on "${avoidMode}" pieces lately — tilting toward a different sensory channel.`);
  }
  if (bounced.size >= 2) {
    notes.push(`Quick bounce (<45s) on ${bounced.size} recent opens — testing shorter / immediate-entry picks.`);
  }
  // Catalog bias checks
  const warnings = [];
  if (pool.length >= 10) {
    const pre1990 = pool.filter(v => v.year && +v.year < 1990).length;
    const post2010 = pool.filter(v => v.year && +v.year >= 2010).length;
    if (pre1990 / pool.length > 0.65) warnings.push(`Era skew: ${Math.round(pre1990 / pool.length * 100)}% pre-1990 (${post2010} post-2010) — add more contemporary voices.`);
    const regCounts = new Map();
    for (const v of pool) if (v.register) regCounts.set(v.register, (regCounts.get(v.register) || 0) + 1);
    const minReg = [...regCounts.entries()].sort((a, b) => a[1] - b[1])[0];
    if (minReg && minReg[1] / pool.length < 0.14) warnings.push(`Mood gap: "${minReg[0]}" is only ${minReg[1]} of ${pool.length} picks.`);
  }
  return { stayed, bounced, avoidReg, avoidMode, notes, warnings };
}
function tonightQueue(pool, seen) {
  const { isNight } = timeSlot();
  const ra = reassess(pool);
  const r = rng(daySeed() * 17 + (isNight ? 3 : 1));
  const scored = pool.map(v => {
    const unwatched = seen.has(v.id) ? 0 : 10;
    const clockFit = (Boolean(v.late_night) === isNight) ? 3 : 0;
    const passPen = (FB.passes.get(v.id) || 0) * -4;
    const bouncePen = ra.bounced.has(v.id) ? -5 : 0;
    const regPen = (ra.avoidReg && v.register === ra.avoidReg) ? -2.5 : 0;
    const modePen = (ra.avoidMode && v.medium_mode === ra.avoidMode) ? -2.5 : 0;
    return [unwatched + clockFit + passPen + bouncePen + regPen + modePen + r() * 2.5, v];
  }).sort((a, b) => b[0] - a[0]).map(x => x[1]);
  // Reorder so clicking "Not tonight" steps into contrasting moods instead of near-duplicates.
  const ordered = [];
  const left = [...scored];
  while (left.length) {
    if (!ordered.length) { ordered.push(left.shift()); continue; }
    const prev = ordered[ordered.length - 1];
    let bestI = 0, bestS = -1;
    const windowSize = Math.min(left.length, 6);
    for (let i = 0; i < windowSize; i++) {
      const s = psychicDist(prev, left[i]) + (seen.has(left[i].id) ? -2 : 0);
      if (s > bestS) { bestS = s; bestI = i; }
    }
    ordered.push(left.splice(bestI, 1)[0]);
  }
  return ordered;
}
function compassMatches(pool, seen) {
  const lens = { any: [0, Infinity], short: [0, 960], mid: [960, 2700], long: [2700, Infinity] };
  const [lo, hi] = lens[UI.compassLen] || lens.any;
  const target = { focus: UI.compassFocus, edge: UI.compassEdge };
  let filtered = pool.filter(v => (v.duration == null || (v.duration >= lo && v.duration < hi))
    && (UI.compassReg === "any" || v.register === UI.compassReg));
  if (!filtered.length) filtered = pool;
  return [...filtered].sort((a, b) => {
    const da = coordDist(a, target) + (seen.has(a.id) ? 0.35 : 0);
    const db = coordDist(b, target) + (seen.has(b.id) ? 0.35 : 0);
    return da - db;
  }).slice(0, 3);
}
function renderCompassResults(pool, seen) {
  const picks = compassMatches(pool, seen);
  const fWord = UI.compassFocus < -0.25 ? "Rest" : UI.compassFocus > 0.25 ? "Focus" : "Balanced";
  const eWord = UI.compassEdge < -0.25 ? "Quiet" : UI.compassEdge > 0.25 ? "WTF" : "Mid";
  const rWord = UI.compassReg !== "any" ? ` · ${UI.compassReg}` : "";
  return `<div class="compass-picks-head"><span class="kicker">${esc(fWord)} · ${esc(eWord)}${esc(rWord)}</span><span class="sub">Closest 3 picks</span></div>
    <div class="compass-list">${picks.map(v => miniCard(v, v.why || "")).join("")}</div>`;
}
function compassSection(pool, seen) {
  if (!UI.compassOpen) return "";
  const x = ((UI.compassFocus + 1) / 2) * 100;
  const y = ((1 - UI.compassEdge) / 2) * 100;
  const lenBtns = [["any", "Any length"], ["short", "< 15m"], ["mid", "15–45m"], ["long", "45m+"]]
    .map(([k, lbl]) => `<button class="chip small${UI.compassLen === k ? " active" : ""}" data-act="compass-len" data-value="${k}">${lbl}</button>`).join("");
  const regBtns = [["any", "Any mood"], ["play", "Play"], ["awe", "Awe"], ["ache", "Ache"], ["uncanny", "Uncanny"], ["lucid", "Lucid"]]
    .map(([k, lbl]) => `<button class="chip small${UI.compassReg === k ? " active" : ""}" data-act="compass-reg" data-value="${k}">${lbl}</button>`).join("");
  return `<section class="compass-panel" id="compass-panel">
    <div class="compass-left">
      <div class="compass-pad-wrap">
        <span class="axis-lbl top">Weird / WTF</span>
        <span class="axis-lbl bottom">Quiet / Austere</span>
        <span class="axis-lbl left">Rest</span>
        <span class="axis-lbl right">Focus</span>
        <div class="compass-pad" id="compass-pad" role="slider" aria-label="State compass">
          <span class="axis-h"></span><span class="axis-v"></span>
          <span class="compass-dot" id="compass-dot" style="left:${x.toFixed(1)}%;top:${y.toFixed(1)}%"></span>
        </div>
      </div>
      <div class="compass-lens">${lenBtns}</div>
      <div class="compass-lens">${regBtns}</div>
    </div>
    <div class="compass-right" id="compass-results">${renderCompassResults(pool, seen)}</div>
  </section>`;
}
function tonightSection(pool, seen) {
  const queue = tonightQueue(pool, seen);
  if (!queue.length) return "";
  const v = queue[UI.tonightIdx % queue.length];
  const ra = reassess(pool);
  const { label } = timeSlot();
  const meta = [v.duration ? fmtDuration(v.duration) : "", v.year, v.language, platformLabel(v)].filter(Boolean).join(" · ");
  const media = UI.blind
    ? `<a class="tonight-blind" href="#/v/${esc(v.id)}"><span class="blind-meta">${esc([v.duration ? fmtDuration(v.duration) : "", v.language].filter(Boolean).join(" · "))}</span><span class="blind-hook">${esc(v.hypothesis || v.why || "")}</span><span class="blind-open">Open blind ↗</span></a>`
    : `<a class="thumb" href="#/v/${esc(v.id)}"><img src="${esc(thumbUrl(v))}" alt=""${thumbFallbackAttr(v)}>${v.duration ? `<span class="badge-dur">${fmtDuration(v.duration)}</span>` : ""}</a>`;
  return `<section class="tonight" data-tonight-id="${esc(v.id)}">
    <div class="tonight-media">${media}</div>
    <div class="tonight-body">
      <div class="kicker">${esc(label)} · One pick${!UI.blind && meta ? ` · ${esc(meta)}` : ""}</div>
      ${UI.blind ? `<h2>Hidden until you press play</h2>` : `<h2><a href="#/v/${esc(v.id)}">${esc(v.title)}</a></h2><div class="tonight-who">${esc(v.channel)}</div>`}
      ${!UI.blind && v.summary ? `<p class="tonight-about">${esc(v.summary)}</p>` : ""}
      ${v.hypothesis ? `<p class="tonight-why"><b>Why</b> ${esc(v.hypothesis)}</p>` : ""}
      ${ra.notes.length ? `<div class="tonight-reassess">${esc(ra.notes[0])}</div>` : ""}
      <div class="tonight-actions">
        <a class="btn primary" href="#/v/${esc(v.id)}">Watch</a>
        <button class="btn" data-act="next-tonight" data-id="${esc(v.id)}">Not tonight ↻</button>
        <button class="btn${inList("later", v.id) ? " on" : ""}" data-act="later" data-id="${esc(v.id)}">⏱ ${inList("later", v.id) ? "Saved" : "Later"}</button>
      </div>
    </div>
  </section>`;
}
function continueWatchingSection() {
  if (!window.Player) return "";
  const items = Player.inProgress()
    .map(p => ({ p, v: S.byId.get(p.id) }))
    .filter(x => x.v && !isHidden(x.v))
    .slice(0, 3);
  if (!items.length) return "";
  return shelf("Continue watching", items.map(x => x.v), {
    sub: "Pick up right where you paused",
    why: v => {
      const m = items.find(x => x.v.id === v.id);
      return m ? `Resume at ${fmtDuration(Math.floor(m.p.t))}` : "";
    },
  });
}
function pairingSection(pool) {
  const valid = (S.site.pairings || [])
    .map(p => ({ ...p, vids: (p.ids || []).map(id => S.byId.get(id)).filter(v => v && !isHidden(v)) }))
    .filter(p => p.vids.length === 2);
  if (!valid.length) return "";
  if (UI.pairingIdx == null) UI.pairingIdx = Math.floor(rng(daySeed() + 41)() * valid.length);
  const p = valid[UI.pairingIdx % valid.length];
  return `<section class="pairing">
    <div class="shelf-head">
      <span class="kicker">Double feature</span>
      <h2>${esc(p.title)}</h2>
      <span class="sub">${esc(p.thesis)}</span>
      <span class="pairing-actions">
        <button class="more link-btn" data-act="play-queue" data-ids="${esc(p.vids.map(v => v.id).join(","))}" data-label="Double feature: ${esc(p.title)}">▶ Play both</button>
        ${valid.length > 1 ? `<button class="more link-btn" data-act="next-pairing">Another ↻</button>` : ""}
        <a class="more" href="#/pairings">All ${valid.length} →</a>
      </span>
    </div>
    <div class="pairing-grid">${p.vids.map(v => card(v)).join("")}</div>
  </section>`;
}

/* ---------------- views ---------------- */
function viewHome(q) {
  const all = S.site.videos;
  const area = q.area && S.areas.get(q.area);
  const pool = (area ? all.filter(v => v.topics.some(t => S.topics.get(t)?.area === area.slug)) : all).filter(v => !isHidden(v));
  const seen = watched();
  const modeToggles = S.site.mode === "curated"
    ? `<span class="chips-right"><button class="chip${UI.compassOpen ? " active" : ""}" data-act="toggle-compass">Compass</button><button class="chip${UI.blind ? " active" : ""}" data-act="toggle-blind">Blind</button></span>`
    : "";
  const chips = `<div class="chips"><a class="chip${!area ? " active" : ""}" href="#/">All</a>${S.site.areas.filter(a => a.topics.some(t => t.count)).map(a => `<a class="chip${area && area.slug === a.slug ? " active" : ""}" href="#/?area=${esc(a.slug)}">${esc(a.name)}</a>`).join("")}${modeToggles}</div>`;

  if (S.site.mode === "curated") {
    const vis = settings.hideWatched ? pool.filter(v => !seen.has(v.id)) : pool;
    let html = placeholderBanner() + chips + compassSection(vis, seen);
    if (area) {
      html += window.Views
        ? Views.homeShelves(vis, seen, area.slug)
        : shelf(area.name, vis, { sub: area.description || "" });
      return html;
    }
    html += continueWatchingSection();
    html += tonightSection(vis, seen);
    html += pairingSection(vis);
    if (window.Views) {
      html += Views.homeShelves(vis, seen);
    } else {
      const shorter = vis.filter(v => v.duration != null && v.duration < 1500);
      const longer = vis.filter(v => v.duration == null || v.duration >= 1500);
      if (shorter.length) html += shelf("Shorter", shorter, { sub: "Under 25 min · in medias res" });
      if (longer.length) html += shelf("Longer", longer, { sub: "25 min+ · deep immersion" });
      if (!shorter.length && !longer.length) html += `<div class="empty">Nothing left to watch here.</div>`;
    }
    return html;
  }

  const used = new Set();
  const take = (list, n) => { const out = []; for (const v of list) { if (out.length >= n) break; if (used.has(v.id)) continue; if (settings.hideWatched && seen.has(v.id)) continue; out.push(v); used.add(v.id); } return out; };

  // Topic affinity from likes (weight 3) and history (weight 1).
  const affinity = new Map();
  for (const [name, w] of [["liked", 3], ["history", 1]]) for (const v of vids(lists[name].slice(0, 200))) for (const t of v.topics) affinity.set(t, (affinity.get(t) || 0) + w);

  let html = placeholderBanner() + chips;
  const top = take([...pool].sort(SORTS.score[1]), 8);
  html += shelf("Most recommended", top, { sub: "By the number of people who recommend them" });

  const lastLiked = vids(lists.liked)[0];
  if (lastLiked) {
    const rel = pool.filter(v => v.id !== lastLiked.id && v.topics.some(t => lastLiked.topics.includes(t))).sort(SORTS.score[1]);
    html += shelf(`Because you liked “${lastLiked.title}”`, take(rel, 4));
  }

  const recent = take(pool.filter(v => v.last_rec && monthsAgo(v.last_rec) <= 24).sort(SORTS.recent[1]), 4);
  html += shelf("Recently recommended on HN", recent, { why: v => `Recommended ${fmtMonth(v.last_rec)}`, more: "#/search?q=&sort=recent&when=1y" });

  const hasViews = pool.some(v => v.views != null);
  const gems = hasViews
    ? pool.filter(v => v.views != null && v.views < 200000 && v.recommenders >= 2).sort(SORTS.score[1])
    : pool.filter(v => v.people <= 6 && v.strong >= 1).sort((a, b) => b.strong / b.people - a.strong / a.people);
  html += shelf("Less-watched picks", take(gems, 4), { why: v => hasViews ? `Only ${fmtViews(v.views)}` : `${v.strong} strong of ${v.people}` });

  // A topic the viewer has not watched yet.
  const r = rng(daySeed());
  const fresh = [...S.topics.values()].filter(t => t.count >= 2 && !affinity.has(t.slug) && (!area || t.area === area.slug));
  if (fresh.length) {
    const t = fresh[Math.floor(r() * fresh.length)];
    html += shelf(`Explore: ${t.name}`, take(pool.filter(v => v.topics.includes(t.slug)).sort(SORTS.score[1]), 4), { more: `#/t/${t.slug}`, why: "A topic you have not explored" });
  }

  // For you: score-weighted random order, boosted by topic affinity.
  const rest = pool.filter(v => !used.has(v.id) && !(settings.hideWatched && seen.has(v.id)));
  const keyed = rest.map(v => {
    const aff = v.topics.reduce((s, t) => s + (affinity.get(t) || 0), 0);
    const weight = Math.max(v.score, 0.5) * (1 + Math.min(aff, 10) / 5) * (seen.has(v.id) ? 0.2 : 1);
    return [Math.pow(r(), 1 / weight), v, aff];
  }).sort((a, b) => b[0] - a[0]);
  html += shelf("For you", keyed.slice(0, 48).map(x => x[1]), { why: v => { const aff = keyed.find(k => k[1] === v)[2]; return aff ? "Similar to what you watched" : whyLabel(v); } });
  return html;
}

function viewList(title, list, q, { sub = "", emptyMsg = "Nothing here yet." } = {}) {
  const shown = applyControls(list, q);
  return `${placeholderBanner()}<div class="page-head"><h1>${esc(title)}</h1>${sortControls(q, list)}${sub ? `<div class="sub">${sub}</div>` : ""}</div>
    ${shown.length ? grid(shown) : `<div class="empty">${esc(emptyMsg)}</div>`}`;
}

function viewTopics() {
  return `<div class="page-head"><h1>Topics</h1><div class="sub">${plural(S.topics.size, "topic")} in ${plural(S.areas.size, "area")}</div></div>
  <div class="areas">${S.site.areas.map(a => `<section class="area"><h2><a href="#/?area=${esc(a.slug)}">${esc(a.name)}</a></h2><ul>
    ${a.topics.map(t => `<li class="${t.count ? "" : "zero"}"><a href="#/t/${esc(t.slug)}" title="${esc(t.description)}"><span>${esc(t.name)}</span><span>${t.count}</span></a></li>`).join("")}
  </ul></section>`).join("")}</div>`;
}

function viewTopic(slug, q) {
  const t = S.topics.get(slug);
  if (!t) return `<div class="empty">Unknown topic.</div>`;
  const area = S.areas.get(t.area);
  const siblings = `<div class="chips">${area.topics.filter(x => x.count).map(x => topicChip(x.slug, x.slug === slug).replace("chip small", "chip")).join("")}</div>`;
  return siblings + viewList(t.name, S.site.videos.filter(v => v.topics.includes(slug)), q, { sub: `${esc(area.name)} · ${esc(t.description)}` });
}

function fmtTime(t) {
  const d = new Date(t);
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) + " " + d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}
function stars(id) {
  const r = FB.rating.get(id)?.value || 0;
  return `<span class="stars" role="group" aria-label="Rating">${[1, 2, 3, 4, 5].map(n =>
    `<button data-act="rate" data-value="${n}" data-id="${esc(id)}" class="${n <= r ? "on" : ""}" title="${n} star${n > 1 ? "s" : ""} (${n})">★</button>`).join("")}</span>`;
}
/* ---- open-ended reflection prompts (per-video + register-aware) ---- */
const PROMPT_BANK = {
  ache: [
    "Did anyone in this feel uncomfortably like a version of you twenty or thirty years from now?",
    "Which quiet moment lingered after the video ended — and what did it stir up?",
    "If you had to sit across from one person here for an hour with no phone, who — and what would you ask them?",
  ],
  awe: [
    "What is the version of this obsession or stillness you'd secretly give years to — if nobody was watching?",
    "Did this leave you calmer, or quietly restless about how you spend your week?",
    "Which single image or sound from this is going to stick in your head tomorrow?",
  ],
  play: [
    "Where did this actually catch you off guard and make you smile — and did it feel earned?",
    "What made this feel alive instead of cute or trying too hard?",
    "If you handed this to a friend at midnight, what would you tell them in one honest sentence?",
  ],
  uncanny: [
    "Was this 'good weird' or 'trying too hard weird' — and what exact moment tipped it?",
    "Which 5-second image is going to randomly resurface in your head at 2am?",
    "Did this scratch a strange itch in you, or push you away — and why?",
  ],
  lucid: [
    "Did this break an assumption you didn't realize you were carrying — or did you catch yourself arguing back?",
    "Did the speaker feel genuinely open and unselfed, or did you spot a defense mechanism sneaking in?",
    "What's one thing in your own life or work this unexpectedly reframed?",
  ],
};
const PROMPT_FALLBACK = [
  "What part of human life did this remind you is still possible — that a normal week completely hides?",
  "If you stopped early or stayed all the way through, what was the exact second that decided it?",
  "Did this feel like it was made out of necessity, or made to be watched?",
];
const promptIdxByVideo = new Map();

function questionsFor(v) {
  const out = [];
  const add = q => { if (q && !out.includes(q)) out.push(q); };
  for (const q of (v.questions || [])) add(q);
  for (const q of (PROMPT_BANK[v.register] || [])) add(q);
  for (const q of PROMPT_FALLBACK) add(q);
  return out;
}
function questionId(vid, idx) { return `${vid}::q${idx}`; }
function allAnswersFlat() {
  const out = [];
  for (const [vid, m] of FB.answers) {
    for (const a of m.values()) out.push({ video: vid, ...a });
  }
  return out.sort((a, b) => (b.t || 0) - (a.t || 0));
}
function promptBox(v) {
  const qs = questionsFor(v);
  if (!qs.length) return "";
  const idx = (promptIdxByVideo.get(v.id) || 0) % qs.length;
  const qText = qs[idx];
  const qid = questionId(v.id, idx);
  const savedMap = FB.answers.get(v.id) || new Map();
  const cur = savedMap.get(qid);
  const others = [...savedMap.values()].filter(a => a.qid !== qid).sort((a, b) => (b.t || 0) - (a.t || 0));
  return `<section class="prompt-box" id="prompt-box" data-id="${esc(v.id)}" data-qid="${esc(qid)}" data-question="${esc(qText)}">
    <div class="prompt-head">
      <p class="prompt-q">${esc(qText)}</p>
      <button class="prompt-next" data-act="next-prompt" data-id="${esc(v.id)}" title="Another question" aria-label="Another question">↻</button>
    </div>
    <textarea id="prompt-text" rows="1" placeholder="Your answer" aria-label="Your answer">${esc(cur ? cur.text : "")}</textarea>
    <div class="prompt-foot">
      <span class="prompt-status" id="prompt-status">${cur ? `Saved · ${esc(fmtTime(cur.t))}` : "Saves as you type"}</span>
      <a href="#/journal">All answers</a>
    </div>
    ${others.length ? `<div class="prompt-past">${others.map(a => `<div class="prompt-past-item"><div class="prompt-past-q">${esc(a.question)}</div><div class="prompt-past-a">${linkifyTimestamps(a.text, v.id)}</div></div>`).join("")}</div>` : ""}
  </section>`;
}
function viewJournal() {
  const items = allAnswersFlat();
  return `<div class="page-head">
      <h1>Journal</h1>
      <div class="sub">${plural(items.length, "saved answer")} · ${FB.server ? "saved automatically to <code>data/feedback.jsonl</code>" : "saved automatically in this browser"}</div>
    </div>
    ${items.length ? `<div class="journal-list">${items.map(a => {
      const v = S.byId.get(a.video);
      const vTitle = v ? v.title : a.video;
      const vMeta = v ? [v.channel, v.year].filter(Boolean).join(" · ") : "";
      return `<article class="journal-entry">
        <div class="journal-meta">
          <a class="journal-vid" href="#/v/${esc(a.video)}">${esc(vTitle)}</a>
          ${vMeta ? `<span class="journal-who">${esc(vMeta)}</span>` : ""}
          <span class="journal-when">${esc(fmtTime(a.t))}</span>
        </div>
        <div class="journal-q">${esc(a.question)}</div>
        <div class="journal-a">${linkifyTimestamps(a.text, a.video)}</div>
      </article>`;
    }).join("")}</div>` : `<div class="empty">No answers yet. Open any video and answer the open-ended question below the player — it saves automatically here.</div>`}`;
}

function feedbackPanel(id) {
  const tags = FB.tags.get(id) || new Set();
  const comments = FB.comments.get(id) || [];
  return `<section class="feedback" id="feedback-panel">
    <div class="fb-row"><b>Your rating</b>${stars(id)}${FB.rating.has(id) ? `<button class="linkish" data-act="rate" data-value="0" data-id="${esc(id)}">clear</button>` : ""}</div>
    <div class="fb-row"><b>Tags</b><span class="tags">${TAGS.map(t => `<button class="chip small${tags.has(t) ? " active" : ""}" data-act="tag" data-value="${esc(t)}" data-id="${esc(id)}">${esc(t)}</button>`).join("")}</span></div>
    <form class="fb-comment" data-id="${esc(id)}">
      <textarea id="fb-text" rows="2" placeholder="Note to yourself or to the recommender — timestamps like 12:34 become clickable links (c)"></textarea>
      <button class="btn primary" type="submit">Save note</button>
    </form>
    ${comments.length ? `<ul class="fb-notes">${comments.slice().reverse().map(c => `<li><span class="when">${esc(fmtTime(c.t))}</span> ${linkifyTimestamps(c.text, id)} <button class="linkish" data-act="uncomment" data-value="${esc(c.id)}" data-id="${esc(id)}" title="Delete note">delete</button></li>`).join("")}</ul>` : ""}
    <div class="fb-where">${FB.server ? "Saved to data/feedback.jsonl" : "Saved in this browser"}</div>
  </section>`;
}
function viewFeedback(q) {
  const label = {
    like: "♥ Liked", unlike: "Removed like", dislike: "✕ Disliked", undislike: "Removed dislike",
    later: "⏱ Saved", unlater: "Unsaved", rate: "★ Rated", comment: "✎ Note", uncomment: "Deleted note",
    answer: "✦ Answered", tag: "# Tagged", untag: "Removed tag", open: "▶ Opened", dwell: "◷ Stayed", peek: "◉ Peeked",
    pass: "↷ Passed", compass: "⌖ Compass", mode: "◐ Mode",
    mark_watched: "✓ Marked watched", mark_unwatched: "Marked unwatched", clear_history: "Cleared history",
  };
  const showAll = q.opens === "1";
  const quietTypes = new Set(["open", "dwell", "peek", "pass", "compass", "mode"]);
  const evs = FB.events.filter(e => showAll || !quietTypes.has(e.type)).slice().reverse();
  const title = e => { const v = S.byId.get(e.video); return v ? v.title : (e.title || e.video || ""); };
  const detail = e => {
    if (e.type === "rate") return e.value ? "★".repeat(e.value) : "cleared";
    if (e.type === "comment") return `“${esc(e.text)}”`;
    if (e.type === "answer") return `${e.question ? `<i>${esc(e.question)}</i> — ` : ""}“${esc(e.text)}”`;
    if (e.type === "tag" || e.type === "untag" || e.type === "mode") return esc(e.value);
    if (e.type === "dwell") return `${fmtDuration(Math.round(e.seconds || 0))}${e.ratio ? ` (${Math.round(e.ratio * 100)}%)` : ""}${e.source ? ` · ${esc(e.source)}` : ""}`;
    if (e.type === "open" || e.type === "pass" || e.type === "peek") return e.source ? esc(e.source) : "";
    if (e.type === "compass") return `focus ${e.focus ?? 0}, edge ${e.edge ?? 0}${e.value ? ` · ${esc(e.value)}` : ""}`;
    return "";
  };
  const nComments = [...FB.comments.values()].reduce((n, c) => n + c.length, 0);
  const rated = [...FB.rating].sort((a, b) => b[1].value - a[1].value || b[1].t - a[1].t);
  const ra = reassess(S.site?.videos || []);
  const totalPasses = [...FB.passes.values()].reduce((a, b) => a + b, 0);
  const totalPeeks = [...FB.peeks.values()].reduce((a, b) => a + b, 0);
  return `<div class="page-head"><h1>Feedback & Patterns</h1>
      <div class="controls"><a class="btn" href="#/feedback${showAll ? "" : "?opens=1"}">${showAll ? "Hide" : "Show"} attention log</a>${FB.server ? `<a class="btn" href="api/feedback" download="feedback.json">Download</a>` : ""}</div>
      <div class="sub">${plural(lists.liked.length, "like")} · ${plural(lists.disliked.length, "dislike")} · ${plural(FB.rating.size, "rating")} · ${plural(nComments, "note")} · ${FB.server ? "stored in <code>data/feedback.jsonl</code>" : "stored in this browser"}</div></div>
    <section class="reassess-box">
      <div class="kicker">Self-assessment · live attention</div>
      <div class="statgrid">
        <div class="stat"><b>${ra.stayed.size}</b><span>stayed / resonated</span></div>
        <div class="stat"><b>${ra.bounced.size}</b><span>quick bounce (&lt;45s)</span></div>
        <div class="stat"><b>${totalPasses}</b><span>passed ("not tonight")</span></div>
        <div class="stat"><b>${totalPeeks}</b><span>hover peeks</span></div>
      </div>
      ${(ra.notes.length || ra.warnings.length) ? `<ul class="reassess-list">${[...ra.notes, ...ra.warnings].map(n => `<li>${esc(n)}</li>`).join("")}</ul>` : `<p class="muted">Keep watching and reacting — patterns and blind-spot warnings will appear here${FB.server ? " and in <code>python3 pipeline/reflect.py</code>" : ""}.</p>`}
    </section>
    ${rated.length ? `<h2 class="fb-h">Rated</h2><div class="side-list">${rated.map(([id, r]) => { const v = S.byId.get(id); return v ? miniCard(v, "★".repeat(r.value)) : ""; }).join("")}</div>` : ""}
    ${lists.disliked.length ? `<h2 class="fb-h">Disliked (hidden everywhere else)</h2>${grid(vids(lists.disliked))}` : ""}
    <h2 class="fb-h">Log</h2>
    ${evs.length ? `<table class="fb-log"><tbody>${evs.map(e => `<tr><td class="when">${esc(fmtTime(e.t || Date.parse(e.at)))}</td><td>${esc(label[e.type] || e.type)}</td><td>${e.video ? `<a href="#/v/${esc(e.video)}">${esc(title(e))}</a>` : ""}</td><td>${detail(e)}</td></tr>`).join("")}</tbody></table>` : `<div class="empty">No feedback yet. Like, dislike, rate, tag or write a note on any video.</div>`}`;
}

async function viewVideo(id) {
  const v = S.byId.get(id);
  if (!v) return `<div class="empty">Video not in the index. <a href="https://www.youtube.com/watch?v=${esc(id)}" target="_blank" rel="noopener">Open on YouTube</a></div>`;
  const src = pendingSurface;
  pendingSurface = "";
  pushHistory(id, src);
  startDwell(id, src);
  const d = await loadDetails(id);
  const ph = S.site.placeholder;
  const hnItem = cid => `https://news.ycombinator.com/item?id=${encodeURIComponent(cid)}`;
  const stanceName = { strong_rec: "Must watch", rec: "Recommends", reference: "Cites", joke: "Joke", critical: "Critical" };

  const comments = d.mentions.map(m => `<div class="comment">
      ${avatar(m.author)}
      <div class="comment-main">
        <div class="comment-head">
          ${ph ? `<span class="author">${esc(m.author)}</span>` : `<a class="author" href="https://news.ycombinator.com/user?id=${encodeURIComponent(m.author)}" target="_blank" rel="noopener">${esc(m.author)}</a>`}
          <span class="stance ${esc(m.stance)}">${esc(stanceName[m.stance] || m.stance)}</span>
          ${ph ? `<span>${esc(fmtMonth(m.month))}</span>` : `<a href="${hnItem(m.id)}" target="_blank" rel="noopener">${esc(fmtMonth(m.month))}</a>`}
          ${m.story_title ? `<span>in ${ph || !m.story_id ? esc(m.story_title) : `<a href="${hnItem(m.story_id)}" target="_blank" rel="noopener">${esc(m.story_title)}</a>`}</span>` : ""}
        </div>
        ${m.quote ? `<blockquote>${esc(m.quote)}</blockquote>` : ""}
        ${m.reason ? `<div class="reason">${esc(m.reason)}</div>` : ""}
        <details><summary>Full comment</summary><div class="full">${esc(m.text)}</div></details>
      </div>
    </div>`).join("");

  const relIds = (d.related || []).map(([rid, n]) => [S.byId.get(rid), n]).filter(x => x[0]);
  const relSet = new Set([id, ...relIds.map(x => x[0].id)]);
  const sameTopic = S.site.videos.filter(o => !relSet.has(o.id) && o.topics.some(t => v.topics.includes(t))).sort(SORTS.score[1]).slice(0, Math.max(0, 16 - relIds.length));
  const otherPicks = isCurated(v) ? S.site.videos.filter(o => o.id !== id && !isHidden(o)) : [];
  const seen = watched();
  const pairing = isCurated(v) ? (S.site.pairings || []).find(p => (p.ids || []).includes(id)) : null;
  const partner = pairing ? S.byId.get(pairing.ids.find(x => x !== id)) : null;
  const sidePool = otherPicks.filter(o => !partner || o.id !== partner.id);
  const sameVein = [...sidePool].sort((a, b) => (psychicDist(v, a) + (seen.has(a.id) ? 0.35 : 0)) - (psychicDist(v, b) + (seen.has(b.id) ? 0.35 : 0))).slice(0, 2);
  const usedSide = new Set([id, ...(partner ? [partner.id] : []), ...sameVein.map(x => x.id)]);
  const antidote = [...otherPicks].filter(o => !usedSide.has(o.id)).sort((a, b) => (psychicDist(v, b) - (seen.has(b.id) ? 0.4 : 0)) - (psychicDist(v, a) - (seen.has(a.id) ? 0.4 : 0)))[0];
  const restSide = otherPicks.filter(o => !usedSide.has(o.id) && (!antidote || o.id !== antidote.id)).slice(0, 4);

  const years = v.first && v.last ? (+v.last.slice(0, 4)) - (+v.first.slice(0, 4)) : 0;
  const embed = embedHtml(v);
  const extUrl = videoUrl(v);
  const extLabel = platformLabel(v);
  const batchLink = v.batch ? `<a class="batch-link" href="#/search?batch=${encodeURIComponent(v.batch)}">${esc(v.batch)}</a>` : "";
  const descStats = isCurated(v)
    ? (batchLink ? `${batchLink}${v.why ? ` · ${esc(v.why)}` : ""}` : esc(v.why || ""))
    : `Recommended by ${v.recommenders === 1 ? "1 person" : `${v.recommenders.toLocaleString()} people`}${v.strong ? ` (${v.strong} emphatically)` : ""} · mentioned by ${plural(v.people, "HNer")} across ${plural(v.months, "month")}${years >= 1 ? `, ${fmtMonth(v.first)} – ${fmtMonth(v.last)}` : ""} · score ${v.score}`;
  const showComments = !isCurated(v) || d.mentions.length > 0;
  const isWatched = watched().has(id);
  const qIdx = UI.queue ? UI.queue.ids.indexOf(id) : -1;
  const qNextId = (qIdx !== -1 && qIdx + 1 < UI.queue.ids.length) ? UI.queue.ids[qIdx + 1] : null;
  const qNextVid = qNextId ? S.byId.get(qNextId) : null;
  const queueBar = qIdx !== -1 ? `<div class="queue-bar">
      <span class="queue-lbl">${esc(UI.queue.label || "Queue")} · ${qIdx + 1} / ${UI.queue.ids.length}</span>
      <span class="queue-next">
        ${qNextVid ? `<a class="btn primary" href="#/v/${esc(qNextVid.id)}">Next: ${esc(qNextVid.title.slice(0, 42))}${qNextVid.title.length > 42 ? "…" : ""} ▸</a>` : `<span>End of queue</span>`}
        <button class="linkish" data-act="queue-clear">Clear</button>
      </span>
    </div>` : "";

  return `<div class="watch">
    <div>
      <div class="player" id="player-slot"></div>
      ${queueBar}
      <h1>${esc(v.title)}</h1>
      <div class="watch-row">
        <div class="channel">${avatar(v.channel || v.title)}<div><div class="channel-name">${esc(v.channel)}</div><div class="card-meta">${[v.year || (v.published ? v.published.slice(0, 4) : ""), v.language || "", v.views != null ? fmtViews(v.views) : "", v.duration ? fmtDuration(v.duration) : ""].filter(Boolean).join(" · ")}</div></div></div>
        <button class="btn${inList("liked", id) ? " on" : ""}" data-act="like" data-id="${esc(id)}">♥ ${inList("liked", id) ? "Liked" : "Like"}</button>
        <button class="btn${inList("disliked", id) ? " on" : ""}" data-act="dislike" data-id="${esc(id)}">✕ ${inList("disliked", id) ? "Disliked" : "Dislike"}</button>
        <button class="btn${inList("later", id) ? " on" : ""}" data-act="later" data-id="${esc(id)}">⏱ ${inList("later", id) ? "Saved" : "Watch later"}</button>
        <button class="btn${isWatched ? " on" : ""}" data-act="toggle-watched" data-id="${esc(id)}" title="Toggle watched state">✓ ${isWatched ? "Watched" : "Mark watched"}</button>
        <button class="btn" data-act="share" data-id="${esc(id)}" title="Copy link (with current timestamp if playing)">↗ Share</button>
        <button class="btn${UI.theater ? " on" : ""}" data-act="theater" title="Theater mode (f)">⬒ Theater</button>
        <a class="btn" href="${esc(extUrl)}" target="_blank" rel="noopener">${esc(extLabel)} ↗</a>
      </div>
      <div class="desc">
        ${descStats ? `<div class="stats">${descStats}</div>` : ""}
        ${v.summary ? `<p>${esc(v.summary)}</p>` : ""}
        ${v.hypothesis ? `<div class="hypothesis"><b>Why</b><ul>${hypothesisPoints(v.hypothesis).map(s => `<li>${esc(s)}</li>`).join("")}</ul></div>` : ""}
        <p class="muted">${[v.format, v.level && v.level !== "general" ? v.level : (v.level ? "no background needed" : "")].filter(Boolean).map(esc).join(" · ")}${v.relevance ? ` · ${esc(v.relevance)}` : ""}</p>
        <div class="tags">${v.topics.map(t => topicChip(t)).join("")}</div>
      </div>
      ${promptBox(v)}
      ${feedbackPanel(id)}
      ${showComments ? `<section class="comments">
        <h2>${plural(d.mentions.length, "HN comment")}</h2>
        <div class="sub">${ph ? "Placeholder comments (synthetic)." : "Comments on Hacker News that link this video, with the model's reading of each."}</div>
        ${comments || `<div class="empty">No comments stored.</div>`}
      </section>` : ""}
    </div>
    <aside class="side">
      ${isCurated(v)
        ? `${partner && !isHidden(partner) ? `<div class="side-block in-conv"><h3>In conversation · ${esc(pairing.title)}</h3><p class="side-thesis">${esc(pairing.thesis)}</p><div class="side-list">${miniCard(partner, partner.why)}</div></div>` : ""}
           ${sameVein.length ? `<div class="side-block same-vein"><h3>Same vein</h3><div class="side-list">${sameVein.map(o => miniCard(o, o.why)).join("")}</div></div>` : ""}
           ${antidote ? `<div class="side-block antidote"><h3>The antidote</h3><p class="side-thesis">Break the mood — opposite temperature.</p><div class="side-list">${miniCard(antidote, antidote.why)}</div></div>` : ""}
           ${restSide.length ? `<div class="side-block"><h3>Elsewhere in EmmTube</h3><div class="side-list">${restSide.map(o => miniCard(o)).join("")}</div></div>` : ""}`
        : `${relIds.length ? `<h3>Recommended by the same people</h3><div class="side-list">${relIds.map(([o, n]) => miniCard(o, `${plural(n, "shared recommender")}`)).join("")}</div>` : ""}
           ${sameTopic.length ? `<h3>More on ${esc(S.topics.get(v.topics[0])?.name || "this topic")}</h3><div class="side-list">${sameTopic.map(o => miniCard(o)).join("")}</div>` : ""}`}
    </aside>
  </div>`;
}

/* ---- search ---- */
function tokenize(s) { return (s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9+#]+/).filter(Boolean); }
let searchIndex = null;
function keywordSearch(query) {
  if (!searchIndex) {
    searchIndex = S.site.videos.map(v => ({
      v,
      fields: [
        [tokenize(v.title), 3], [tokenize(v.channel), 2],
        [tokenize(v.topics.map(t => S.topics.get(t)?.name || t).join(" ")), 2],
        [tokenize(v.summary), 1], [tokenize(v.hypothesis), 1], [tokenize(v.why), 1], [tokenize(v.quote), 0.5],
      ],
    }));
  }
  const terms = tokenize(query);
  if (!terms.length) return [];
  const out = [];
  for (const { v, fields } of searchIndex) {
    let total = 0, matched = 0;
    for (const term of terms) {
      let best = 0;
      for (const [toks, w] of fields) for (const tok of toks) {
        if (tok === term) best = Math.max(best, w);
        else if (term.length >= 3 && tok.startsWith(term)) best = Math.max(best, w * 0.6);
      }
      if (best) matched++;
      total += best;
    }
    if (matched === terms.length) out.push([total + Math.log1p(v.score) * 0.3, v]);
  }
  return out.sort((a, b) => b[0] - a[0]).map(x => x[1]);
}
async function semanticSearch(query) {
  if (S.semantic === false) return null;
  try {
    const res = await fetch(`api/search?q=${encodeURIComponent(query)}&k=60`);
    if (!res.ok) { S.semantic = false; return null; }
    S.semantic = true;
    return (await res.json()).results;
  } catch (e) { S.semantic = false; return null; }
}
async function viewSearch(q) {
  const query = (q.q || "").trim();
  $("#search-input").value = query;
  if (!query) return viewList(q.batch || "All videos", S.site.videos, q);
  const kw = keywordSearch(query);
  const sem = await semanticSearch(query);
  let ranked = kw;
  if (sem && sem.length) {
    // Reciprocal-rank fusion of keyword and semantic results.
    const fused = new Map();
    kw.forEach((v, i) => fused.set(v.id, (fused.get(v.id) || 0) + 1 / (20 + i)));
    sem.forEach((r, i) => fused.set(r.id, (fused.get(r.id) || 0) + 1 / (20 + i)));
    ranked = [...fused.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => S.byId.get(id)).filter(Boolean);
  }
  const shown = (q.sort && q.sort !== "score") || q.when || hasFacets(q) ? applyControls(ranked, q) : ranked.filter(v => !isHidden(v) && !(settings.hideWatched && watched().has(v.id)));
  const how = sem ? "keyword + semantic" : "keyword";
  return `<div class="page-head"><h1>“${esc(query)}”</h1>${sortControls({ sort: "score", ...q }, ranked)}<div class="sub">${plural(shown.length, "result")} (${how} search)</div></div>${grid(shown)}`;
}

function viewSettings() {
  const sel = (key, opts) => `<select data-setting="${key}">${opts.map(([v, l]) => `<option value="${v}"${settings[key] === v ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
  return `<div class="prose"><h1>Settings</h1>
    <div class="setting"><div class="label"><b>Thumbnails</b><span>A frame from the middle of the video, or the uploader's thumbnail.</span></div>${sel("thumbs", [["mid", "Middle frame"], ["original", "Original thumbnail"]])}</div>
    <div class="setting"><div class="label"><b>Theme</b><span>Follows the system setting by default.</span></div>${sel("theme", [["system", "System"], ["light", "Light"], ["dark", "Dark"]])}</div>
    <div class="setting"><div class="label"><b>Hide watched videos</b><span>Leave out videos you have opened.</span></div><input type="checkbox" data-setting="hideWatched"${settings.hideWatched ? " checked" : ""}></div>
    <div class="setting"><div class="label"><b>Your data</b><span>${plural(FB.events.length, "feedback event")}: ${plural(lists.liked.length, "like")}, ${plural(lists.disliked.length, "dislike")}, ${plural(FB.rating.size, "rating")}, ${plural([...FB.comments.values()].reduce((n, c) => n + c.length, 0), "comment")}. ${FB.server ? "Saved to <code>data/feedback.jsonl</code>." : "Stored only in this browser."} See <a href="#/feedback">Feedback</a>.</span></div>
      <span style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" data-act="export">Export</button><button class="btn" data-act="import">Import</button><button class="btn" data-act="clear-history">Clear history</button></span></div>
  </div>`;
}

function viewAbout() {
  const s = S.site.stats || {}, ex = s.extract || {};
  const stat = (n, l) => n == null ? "" : `<div class="stat"><b>${typeof n === "number" ? n.toLocaleString() : esc(n)}</b><span>${esc(l)}</span></div>`;
  if (S.site.mode === "curated") {
    return `<div class="prose"><h1>About</h1>
      <p><b>EmmTube</b> — a quiet, anti-algorithmic video shelf built around a living psychological and aesthetic profile${FB.server ? " (<code>data/psych_profile.md</code>)" : ""}. Less is more.</p>
      <p>Instead of maximizing watch time or trapping you in your past topics, every pick here is chosen as an <b>oblique mirror</b>: works with real craft, negative capability, and an unfiltered human pulse — across YouTube, Internet Archive, NFB, Vimeo, and film archives.</p>
      <div class="statgrid">
        ${stat(s.videos, "curated picks")}${stat(S.areas.size, "entry doors")}${stat(S.topics.size, "lenses")}${stat(s.platforms, "platforms")}
      </div>
      <h2>Feedback loop</h2>
      <p>Rate, like, dislike, tag, or leave a quick gut note on any video. ${FB.server
        ? "Everything saves locally to <code>data/feedback.jsonl</code> and is used to sharpen the psychological profile and future batches."
        : "On this public copy, your likes, notes and positions are kept in your own browser only; nothing is sent anywhere."}</p>
      <p class="muted">Built ${esc(S.site.generated_at)}.</p>
    </div>`;
  }
  return `<div class="prose"><h1>About</h1>
    ${placeholderBanner()}
    <p>EmmTube, by Emmanuel de Bézenac. A local rebuild of the idea behind Andrej Karpathy's HackerTube: a list of YouTube videos that Hacker News commenters recommend, ranked by how many different people recommend them over how long, instead of by an engagement algorithm.</p>
    <div class="statgrid">
      ${stat(s.videos, "videos")}${stat(s.mentions, "labeled comments")}${stat(s.people, "commenters")}
      ${stat(S.topics.size, "topics")}${stat(s.first_month && fmtMonth(s.first_month), "earliest mention")}${stat(s.last_month && fmtMonth(s.last_month), "latest mention")}
      ${stat(ex.comments_linking_video, "comments linking a video")}${stat(ex.distinct_videos, "distinct videos linked")}
    </div>
    <h2>How the list is built</h2>
    <ol>
      <li><b>Download</b> the Hacker News archive (<code>open-index/hacker-news</code> on Hugging Face, one parquet file per month).</li>
      <li><b>Extract</b> comments that link a YouTube video and contain at least 100 characters of the commenter's own text. Keep a video only if at least 3 different people mention it in at least 3 different months.</li>
      <li><b>Fetch metadata</b> from YouTube; drop deleted and private videos.</li>
      <li><b>Label</b> each comment with Claude: stance (must-watch, recommends, cites, joke, critical), topics, a one-line reason and a verbatim quote. Claude also writes each video's summary.</li>
      <li><b>Score</b>: each person counts once, with the weight of their strongest stance (must-watch 2, recommends 1, cites 0.25, joke 0, critical −0.5).</li>
    </ol>
    <pre>uv run pipeline/00_download.py --since 2020
uv run pipeline/01_extract.py
uv run pipeline/02_metadata.py          # set YOUTUBE_API_KEY for durations and views
uv run pipeline/03_label.py             # needs ANTHROPIC_API_KEY
uv run pipeline/04_build.py
uv run --with fastembed --with numpy serve.py</pre>
    <h2>Data</h2>
    <p>Built ${esc(S.site.generated_at)}. Hacker News data from <code>open-index/hacker-news</code> (ODC-By). Video metadata from YouTube. Likes, history and Watch later stay in this browser.</p>
  </div>`;
}

/* ---------------- router ---------------- */
function parseHash() {
  const raw = location.hash.replace(/^#/, "") || "/";
  const [path, qs] = raw.split("?");
  const q = Object.fromEntries(new URLSearchParams(qs || ""));
  return { parts: path.split("/").filter(Boolean).map(decodeURIComponent), q };
}
let renderToken = 0;
async function render() {
  const { parts, q } = parseHash();
  const token = ++renderToken;
  const [p0, p1] = parts;
  flushPromptAnswer(false);
  if (p0 !== "v" && p0 !== "channel") flushDwell(false);
  if (p0 !== "v" && UI.theater) { UI.theater = false; document.body.classList.remove("theater"); }
  peekedThisView.clear();
  let html, nav = p0 || "home";
  switch (p0) {
    case undefined: html = viewHome(q); break;
    case "longs": html = viewList("Longs", S.site.videos.filter(v => v.duration >= 1800), q, { sub: S.site.mode === "curated" ? "Films, lectures, performances & documentaries of 30 minutes or more." : "Videos of 30 minutes or more: talks, lectures, courses, documentaries." }); break;
    case "topics": html = viewTopics(); break;
    case "t": html = viewTopic(p1, q); nav = "topics"; break;
    case "v": html = await viewVideo(p1); nav = ""; break;
    case "search": html = await viewSearch(q); nav = ""; break;
    case "liked": html = viewList("Liked videos", vids(lists.liked), { sort: "none", ...q }, { emptyMsg: "Like videos with ♥ or the l key." }); break;
    case "history": html = viewList("History", vids(lists.history), { sort: "none", showHidden: 1, ...q }, { emptyMsg: "Videos you open appear here." }); break;
    case "later": {
      const laterVids = vids(lists.later);
      const playAll = laterVids.length >= 2
        ? `<button class="btn primary" style="margin-bottom:18px" data-act="play-queue" data-ids="${esc(laterVids.map(v => v.id).join(","))}" data-label="Watch later">▶ Play all (${laterVids.length})</button>`
        : "";
      html = viewList("Watch later", laterVids, { sort: "none", ...q }, { emptyMsg: "Save videos with ⏱ or the w key." });
      if (playAll) html = html.replace(`<div class="grid">`, `${playAll}<div class="grid">`);
      break;
    }
    case "journal": html = viewJournal(); break;
    case "feedback": html = viewFeedback(q); break;
    case "settings": html = viewSettings(); break;
    case "about": html = viewAbout(); break;
    default: {
      const ext = window.Views && Views.route(p0, p1, q);
      if (ext) { html = ext.html; nav = ext.nav; }
      else html = `<div class="empty">Page not found. <a href="#/">Home</a></div>`;
    }
  }
  if (token !== renderToken) return;  // a newer navigation started while we awaited
  $("#main").innerHTML = html;
  const dockVid = p0 === "v" ? (S.byId.get(p1) || null) : (p0 === "channel" && window.Views ? Views.activeVideo() : null);
  if (p0 === "channel" && dockVid) {
    pushHistory(dockVid.id, "channel");
    startDwell(dockVid.id, "channel");
  }
  const startSec = p0 === "v" && q.t ? Number(q.t) || 0 : 0;
  if (window.Player) Player.afterRender(dockVid, startSec);
  $$(".sidebar a").forEach(a => a.classList.toggle("active",
    q.area && p0 === undefined ? a.dataset.area === q.area : a.dataset.nav === nav));
  document.body.classList.remove("nav-open");
  selected = -1;
  if (p0 === "v") window.scrollTo(0, 0);
  const v = p0 === "v" && S.byId.get(p1);
  document.title = v ? `${v.title} - EmmTube` : "EmmTube";
}
// Lists keep their stored order (newest first) unless a sort is picked.
SORTS.none = ["Date added", () => 0];

/* ---------------- events ---------------- */
function startQueue(ids, label = "Queue") {
  const clean = (ids || []).filter(id => S.byId.has(id));
  if (!clean.length) return;
  UI.queue = { ids: clean, label };
  toast(`Queued ${plural(clean.length, "video")}`);
  location.hash = "#/v/" + encodeURIComponent(clean[0]);
}
window.onPlayerEnded = id => {
  if (!UI.queue) return;
  const i = UI.queue.ids.indexOf(id);
  if (i !== -1 && i + 1 < UI.queue.ids.length) {
    const nextId = UI.queue.ids[i + 1];
    const nextV = S.byId.get(nextId);
    toast(nextV ? `Up next: ${nextV.title}` : "Playing next in queue");
    location.hash = "#/v/" + encodeURIComponent(nextId);
  }
};
function toggleTheater() {
  if (parseHash().parts[0] !== "v") return;
  UI.theater = !UI.theater;
  document.body.classList.toggle("theater", UI.theater);
  const b = $('.watch [data-act="theater"]');
  if (b) b.classList.toggle("on", UI.theater);
  if (window.Player && Player.dock) requestAnimationFrame(() => Player.dock());
}
// Update the like/dislike/later/watched buttons on the video page without re-rendering (which would reload the player).
function refreshWatchButtons(id) {
  const set = (act, on, onText, offText) => { const b = $(`.watch [data-act="${act}"]`); if (b) { b.classList.toggle("on", on); b.textContent = on ? onText : offText; } };
  set("like", inList("liked", id), "♥ Liked", "♥ Like");
  set("dislike", inList("disliked", id), "✕ Disliked", "✕ Dislike");
  set("later", inList("later", id), "⏱ Saved", "⏱ Watch later");
  set("toggle-watched", watched().has(id), "✓ Watched", "✓ Mark watched");
}
function onAction(act, id, btn) {
  const rerenderPanel = () => { const p = $("#feedback-panel"); if (p) p.outerHTML = feedbackPanel(id); };
  if (act === "dislike") {
    const on = toggleList("disliked", id);
    toast(on ? "Disliked: hidden from your feeds" : "Dislike removed");
    if (on && window.Views && Views.onDislike && Views.onDislike(id)) return;
    if (btn?.closest(".watch")) refreshWatchButtons(id); else if (on) btn?.closest(".card")?.remove(); else btn?.classList.remove("on");
    return;
  }
  if (act === "toggle-watched") {
    const nowWatched = !watched().has(id);
    record(nowWatched ? "mark_watched" : "mark_unwatched", id);
    if (window.Player) {
      if (nowWatched) Player.markDone(id, S.byId.get(id)?.duration || 0);
      else Player.clearProgress(id);
    }
    toast(nowWatched ? "Marked as watched" : "Marked as unwatched");
    refreshWatchButtons(id);
    return;
  }
  if (act === "share") {
    const t = window.Player && Player.currentId() === id ? Player.currentTime() : 0;
    const base = `${location.origin}${location.pathname}#/v/${encodeURIComponent(id)}`;
    const link = t > 5 ? `${base}?t=${t}` : base;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(link).then(() => toast(t > 5 ? `Copied link at ${fmtDuration(t)}` : "Link copied")).catch(() => toast(link));
    } else {
      prompt("Copy link:", link);
    }
    return;
  }
  if (act === "rate") {
    const value = Number(btn?.dataset.value ?? 0);
    const cur = FB.rating.get(id)?.value || 0;
    const next = value === cur ? 0 : value;  // clicking the current rating clears it
    record("rate", id, { value: next });
    toast(next ? `Rated ${"★".repeat(next)}` : "Rating cleared");
    rerenderPanel(); return;
  }
  if (act === "tag") {
    const tag = btn.dataset.value;
    const on = !(FB.tags.get(id)?.has(tag));
    record(on ? "tag" : "untag", id, { value: tag });
    rerenderPanel(); return;
  }
  if (act === "uncomment") { record("uncomment", id, { value: btn.dataset.value }); toast("Note deleted"); rerenderPanel(); return; }
  if (act === "like" || act === "later") {
    const on = toggleList(act === "like" ? "liked" : "later", id);
    toast(act === "like" ? (on ? "Liked" : "Removed from Liked") : (on ? "Saved to Watch later" : "Removed from Watch later"));
    if (btn?.closest(".watch")) { refreshWatchButtons(id); return; }
    if (btn) {
      btn.classList.toggle("on", on);
      if (btn.classList.contains("btn")) btn.textContent = act === "like" ? `♥ ${on ? "Liked" : "Like"}` : `⏱ ${on ? "Saved" : "Watch later"}`;
    }
  }
}
document.addEventListener("click", e => {
  const seekBtn = e.target.closest("[data-seek]");
  if (seekBtn) {
    e.preventDefault();
    const sec = Number(seekBtn.dataset.seek) || 0;
    const vid = seekBtn.dataset.vid;
    const { parts } = parseHash();
    if (parts[0] === "v" && parts[1] === vid && window.Player && Player.seek(sec)) {
      toast(`Jumped to ${fmtDuration(sec)}`);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else if (vid) {
      location.hash = `#/v/${encodeURIComponent(vid)}?t=${sec}`;
    }
    return;
  }
  const btn = e.target.closest("[data-act]");
  if (!btn) return;
  e.preventDefault();
  const act = btn.dataset.act;
  const id = btn.dataset.id || btn.closest("[data-id]")?.dataset.id;
  if (act === "play-queue") {
    const ids = (btn.dataset.ids || "").split(",").filter(Boolean);
    startQueue(ids, btn.dataset.label || "Queue");
  } else if (act === "queue-clear") {
    UI.queue = null;
    $(".queue-bar")?.remove();
    toast("Queue cleared");
  } else if (act === "theater") {
    toggleTheater();
  } else if (act === "export") {
    const blob = new Blob([JSON.stringify({ events: FB.events, settings }, null, 1)], { type: "application/json" });
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: "emmtube-data.json" });
    a.click(); URL.revokeObjectURL(a.href);
  } else if (act === "import") {
    const input = Object.assign(document.createElement("input"), { type: "file", accept: "application/json" });
    input.onchange = async () => {
      try {
        const d = JSON.parse(await input.files[0].text());
        const have = new Set(FB.events.map(e => e.id));
        const fresh = (Array.isArray(d.events) ? d.events : []).filter(e => e && e.type && !have.has(e.id));
        if (fresh.length) { try { await postEvents(fresh); } catch (err) { store.set("pending", [...store.get("pending", []), ...fresh]); } }
        FB.events = [...FB.events, ...fresh].sort((a, b) => (a.t || 0) - (b.t || 0));
        store.set("events", FB.events); fold();
        toast(`Imported ${plural(fresh.length, "event")}`); render();
      } catch (err) { toast("Could not read that file"); }
    };
    input.click();
  } else if (act === "clear-history") {
    record("clear_history"); toast("History cleared"); render();
  } else if (act === "toggle-blind") {
    UI.blind = !UI.blind;
    record("mode", null, { value: UI.blind ? "blind:on" : "blind:off" });
    render();
  } else if (act === "toggle-compass") {
    UI.compassOpen = !UI.compassOpen; render();
  } else if (act === "next-tonight") {
    if (id) record("pass", id, { source: "tonight" });
    UI.tonightIdx++; render();
  } else if (act === "next-pairing") {
    UI.pairingIdx = (UI.pairingIdx || 0) + 1; render();
  } else if (act === "compass-len") {
    UI.compassLen = btn.dataset.value || "any";
    logCompassSettled();
    render();
  } else if (act === "compass-reg") {
    UI.compassReg = btn.dataset.value || "any";
    logCompassSettled();
    render();
  } else if (act === "next-prompt") {
    flushPromptAnswer();
    if (id) {
      const v = S.byId.get(id);
      if (v) {
        promptIdxByVideo.set(id, (promptIdxByVideo.get(id) || 0) + 1);
        const box = $("#prompt-box");
        if (box) box.outerHTML = promptBox(v);
      }
    }
  } else if (id) onAction(act, id, btn);
});

/* ---- autosave open-ended prompt answers ---- */
let promptSaveTimer = null;
let lastSavedPromptKey = "";
function flushPromptAnswer(beacon = false) {
  clearTimeout(promptSaveTimer);
  const ta = $("#prompt-text");
  const box = $("#prompt-box");
  if (!ta || !box) return;
  const vid = box.dataset.id;
  const qid = box.dataset.qid;
  const question = box.dataset.question;
  const text = ta.value.trim();
  const existing = FB.answers.get(vid)?.get(qid)?.text || "";
  if (text === existing) return;
  const key = `${vid}|${qid}|${text}`;
  if (key === lastSavedPromptKey) return;
  lastSavedPromptKey = key;
  record("answer", vid, { qid, question, text }, { beacon });
  const st = $("#prompt-status");
  if (st) st.textContent = text ? "Saved automatically" : "Cleared";
}
document.addEventListener("input", e => {
  if (e.target.id !== "prompt-text") return;
  const st = $("#prompt-status");
  if (st) st.textContent = "Saving…";
  clearTimeout(promptSaveTimer);
  promptSaveTimer = setTimeout(() => flushPromptAnswer(false), 650);
});
document.addEventListener("focusout", e => {
  if (e.target.id === "prompt-text") flushPromptAnswer(false);
});

/* ---- surface attribution, hover peek, dwell lifecycle & compass logging ---- */
document.addEventListener("click", e => {
  const a = e.target.closest('a[href^="#/v/"]');
  if (a) pendingSurface = detectSurface(a);
}, true);

let peekTimer = null;
document.addEventListener("pointerover", e => {
  const cardEl = e.target.closest(".card[data-id]");
  if (!cardEl || cardEl.classList.contains("mini")) return;
  if (e.relatedTarget && cardEl.contains(e.relatedTarget)) return;
  clearTimeout(peekTimer);
  const vid = cardEl.dataset.id;
  if (!vid || peekedThisView.has(vid)) return;
  const src = detectSurface(cardEl);
  peekTimer = setTimeout(() => {
    peekedThisView.add(vid);
    record("peek", vid, src ? { source: src } : {});
  }, 1800);
});
document.addEventListener("pointerout", e => {
  const cardEl = e.target.closest(".card[data-id]");
  if (!cardEl || (e.relatedTarget && cardEl.contains(e.relatedTarget))) return;
  clearTimeout(peekTimer);
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) flushDwell(true);
  else {
    const { parts } = parseHash();
    if (parts[0] === "v" && parts[1]) startDwell(parts[1], "return");
  }
});
window.addEventListener("pagehide", () => { flushPromptAnswer(true); flushDwell(true); });

let compassLogTimer = null;
function logCompassSettled() {
  clearTimeout(compassLogTimer);
  compassLogTimer = setTimeout(() => {
    record("compass", null, {
      focus: +UI.compassFocus.toFixed(2),
      edge: +UI.compassEdge.toFixed(2),
      value: `${UI.compassLen}/${UI.compassReg}`,
    });
  }, 900);
}

/* ---- interactive 2-axis state compass ---- */
let compassDragging = false;
function updateCompassFromEvent(e) {
  const pad = $("#compass-pad");
  if (!pad) return;
  const r = pad.getBoundingClientRect();
  const nx = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
  const ny = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
  UI.compassFocus = nx * 2 - 1;
  UI.compassEdge = 1 - ny * 2;
  const dot = $("#compass-dot");
  if (dot) { dot.style.left = (nx * 100).toFixed(1) + "%"; dot.style.top = (ny * 100).toFixed(1) + "%"; }
  const res = $("#compass-results");
  if (res && S.site) {
    const { q } = parseHash();
    const area = q.area && S.areas.get(q.area);
    const pool = (area ? S.site.videos.filter(v => v.topics.some(t => S.topics.get(t)?.area === area.slug)) : S.site.videos).filter(v => !isHidden(v));
    const seen = watched();
    const vis = settings.hideWatched ? pool.filter(v => !seen.has(v.id)) : pool;
    res.innerHTML = renderCompassResults(vis, seen);
  }
}
document.addEventListener("pointerdown", e => {
  if (!e.target.closest("#compass-pad")) return;
  compassDragging = true;
  e.preventDefault();
  updateCompassFromEvent(e);
});
document.addEventListener("pointermove", e => { if (compassDragging) updateCompassFromEvent(e); });
document.addEventListener("pointerup", () => {
  if (compassDragging) { compassDragging = false; logCompassSettled(); }
});
document.addEventListener("change", e => {
  const el = e.target;
  if (el.dataset.setting) {
    settings[el.dataset.setting] = el.type === "checkbox" ? el.checked : el.value;
    saveSettings();
    if (el.dataset.setting === "theme") {
      if (settings.theme === "system") delete document.documentElement.dataset.theme;
      else document.documentElement.dataset.theme = settings.theme;
    }
    toast("Saved");
  } else if (el.dataset.q) {
    const { parts, q } = parseHash();
    q[el.dataset.q] = el.value;
    for (const k of Object.keys(q)) if (q[k] === "any" || q[k] === "") delete q[k];
    if (parts[0] === "search") q.q = $("#search-input").value;
    location.hash = "#/" + parts.map(encodeURIComponent).join("/") + "?" + new URLSearchParams(q);
  }
});
document.addEventListener("submit", e => {
  const form = e.target.closest(".fb-comment");
  if (!form) return;
  e.preventDefault();
  const text = form.querySelector("textarea").value.trim();
  if (!text) return;
  const id = form.dataset.id;
  record("comment", id, { text });
  toast("Note saved");
  $("#feedback-panel").outerHTML = feedbackPanel(id);
});
$("#search-form").addEventListener("submit", e => {
  e.preventDefault();
  const v = $("#search-input").value.trim();
  location.hash = "#/search?q=" + encodeURIComponent(v);
  $("#search-input").blur();
});
$("#menu-btn").addEventListener("click", () => {
  if (window.matchMedia("(max-width: 900px)").matches) document.body.classList.toggle("nav-open");
  else document.body.classList.toggle("nav-collapsed");
});
$("#scrim").addEventListener("click", () => document.body.classList.remove("nav-open"));
$("#help-btn").addEventListener("click", () => $("#help").showModal());
// Light/dark toggle: flips whatever is showing now and remembers the choice (Settings can set it back to System).
function toggleTheme() {
  const dark = document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme === "dark"
    : window.matchMedia("(prefers-color-scheme: dark)").matches;
  settings.theme = dark ? "light" : "dark";
  document.documentElement.dataset.theme = settings.theme;
  saveSettings();
  if (parseHash().parts[0] === "settings") render();
}
$("#theme-btn").addEventListener("click", toggleTheme);

/* ---- keyboard ---- */
let selected = -1, pendingG = false;
function cardsOnPage() { return $$("#main .card"); }
function select(i) {
  const cards = cardsOnPage();
  if (!cards.length) return;
  selected = Math.max(0, Math.min(cards.length - 1, i));
  cards.forEach((c, j) => c.classList.toggle("selected", j === selected));
  cards[selected].scrollIntoView({ block: "nearest", behavior: "smooth" });
}
function currentId() {
  const c = cardsOnPage()[selected];
  if (c) return c.dataset.id;
  const { parts } = parseHash();
  if (parts[0] === "v") return parts[1];
  if (parts[0] === "channel" && window.Views && Views.activeVideo) return Views.activeVideo()?.id || null;
  return null;
}
document.addEventListener("keydown", e => {
  const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName);
  if (typing && e.key === "Enter" && (e.metaKey || e.ctrlKey) && document.activeElement.id === "fb-text") {
    e.preventDefault(); document.activeElement.form.requestSubmit(); return;
  }
  if (e.key === "Escape") { document.activeElement?.blur(); document.body.classList.remove("nav-open"); return; }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  if (pendingG) { pendingG = false; if (e.key === "h") { location.hash = "#/"; return; } }
  switch (e.key) {
    case "/": e.preventDefault(); $("#search-input").focus(); $("#search-input").select(); break;
    case "?": $("#help").showModal(); break;
    case "t": toggleTheme(); break;
    case "f": toggleTheater(); break;
    case "j": select(selected + 1); break;
    case "k": select(selected - 1); break;
    case "Enter": { const c = cardsOnPage()[selected]; if (c) location.hash = "#/v/" + c.dataset.id; break; }
    case "l": case "w": {
      const id = currentId(); if (!id) break;
      const act = e.key === "l" ? "like" : "later";
      const btn = cardsOnPage()[selected]?.querySelector(`[data-act="${act}"]`) || $(`.watch [data-act="${act}"]`);
      onAction(act, id, btn); break;
    }
    case "d": {
      const id = currentId(); if (!id) break;
      onAction("dislike", id, cardsOnPage()[selected]?.querySelector('[data-act="dislike"]') || $('.watch [data-act="dislike"]')); break;
    }
    case "1": case "2": case "3": case "4": case "5": {
      const id = currentId(); if (!id) break;
      onAction("rate", id, { dataset: { value: e.key } }); break;
    }
    case "c": { const t = $("#fb-text"); if (t) { e.preventDefault(); t.focus(); } break; }
    case "g": pendingG = true; setTimeout(() => (pendingG = false), 800); break;
  }
});

/* ---------------- boot ---------------- */
(async function boot() {
  try {
    await loadSite();
  } catch (err) {
    $("#main").innerHTML = `<div class="empty"><b>Could not load site data.</b><br>${esc(err.message)}<br><br>Generate it with <code>python3 pipeline/make_placeholder.py</code> and serve the <code>web/</code> folder with <code>python3 serve.py</code>.</div>`;
    return;
  }
  await loadFeedback();
  $("#nav-areas").innerHTML = S.site.areas.map(a => {
    const n = S.site.videos.filter(v => v.topics.some(t => S.topics.get(t)?.area === a.slug)).length;
    return n ? `<a href="#/?area=${esc(a.slug)}" data-area="${esc(a.slug)}" title="${esc(a.name)}"><span>${esc(a.name)}</span><span class="count">${n}</span></a>` : "";
  }).join("");
  window.addEventListener("hashchange", render);
  render();
})();
