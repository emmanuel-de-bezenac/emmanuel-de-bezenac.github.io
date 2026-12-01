/* EmmTube player: one persistent player that keeps playing across pages.
 *
 * - On a video page it sits exactly over the page's #player-slot ("docked").
 * - On any other page it shrinks to a mini window in the bottom-right corner and keeps playing.
 *   It is never removed from the DOM or re-parented (that would reload the iframe); only its
 *   position and size change.
 * - It remembers where you stopped in each video (localStorage "ht.pos") and resumes there.
 *   YouTube is tracked through the official IFrame API, Vimeo through its postMessage API, and
 *   direct video files through the <video> element. Other hosts play but are not tracked.
 *
 * Depends on helpers defined in app.js (esc, embedHtml, platformOf, videoUrl, $). Loaded after it.
 */
"use strict";

const Player = (() => {
  const POS_KEY = "ht.pos";
  const FINISHED_MARGIN = 15;  // seconds from the end that count as "finished"
  // id -> {t, d, done, at}. Several tabs can be open, so every write re-reads storage and
  // changes only its own entry; other tabs' entries are never overwritten from a stale copy.
  const readAll = () => { try { return JSON.parse(localStorage.getItem(POS_KEY) || "{}") || {}; } catch (e) { return {}; } };
  let pos = readAll();
  window.addEventListener("storage", e => { if (e.key === POS_KEY) pos = readAll(); });

  let host = null, media = null, titleEl = null;
  let cur = null;              // {v, kind: "yt"|"vimeo"|"video"|"iframe", yt, el}
  let mode = "hidden";         // "hidden" | "docked" | "mini"
  let slotObserver = null, pollTimer = null;

  /* ---------- positions ---------- */
  function savePos(id, t, d) {
    if (!id || !(t >= 0)) return;
    const all = readAll();
    const dur = d || (all[id] && all[id].d) || 0;
    if (dur && t >= dur - FINISHED_MARGIN) all[id] = { t: 0, d: dur, done: 1, at: Date.now() };
    else if (t >= 3) all[id] = { t: Math.floor(t), d: dur, at: Date.now() };
    else return;
    pos = all;
    try { localStorage.setItem(POS_KEY, JSON.stringify(all)); } catch (e) {}
  }
  function resumeAt(id) {
    const p = pos[id];
    return p && !p.done && p.t > 5 ? p.t : 0;
  }
  /** Fraction watched, 0..1 (1 = finished). Used for the red bar on cards. */
  function progress(id) {
    const p = pos[id];
    if (!p) return 0;
    if (p.done) return 1;
    return p.d ? Math.min(1, p.t / p.d) : 0;
  }
  function inProgress() {
    return Object.entries(pos).filter(([, p]) => !p.done && p.t > 5).sort((a, b) => b[1].at - a[1].at).map(([id, p]) => ({ id, ...p }));
  }
  function markDone(id, d = 0) {
    if (!id) return;
    const all = readAll();
    all[id] = { t: 0, d: d || (all[id] && all[id].d) || 0, done: 1, at: Date.now() };
    pos = all;
    try { localStorage.setItem(POS_KEY, JSON.stringify(all)); } catch (e) {}
  }
  function clearProgress(id) {
    if (!id) return;
    const all = readAll();
    delete all[id];
    pos = all;
    try { localStorage.setItem(POS_KEY, JSON.stringify(all)); } catch (e) {}
  }

  /* ---------- host element ---------- */
  function ensureHost() {
    if (host) return;
    host = document.createElement("div");
    host.id = "mp";
    host.className = "mp";
    host.hidden = true;
    host.innerHTML = `<div class="mp-media"></div>
      <button class="mp-over mp-over-expand" data-mp="expand" title="Back to the video (i)" aria-label="Back to the video">⤢</button>
      <button class="mp-over mp-over-close" data-mp="close" title="Close player" aria-label="Close player">×</button>
      <div class="mp-bar">
        <a class="mp-title" href="#/"></a>
        <button class="mp-back" data-mp="expand" title="Back to the video (i)">↩ Back to video</button>
      </div>`;
    document.body.append(host);
    media = host.querySelector(".mp-media");
    titleEl = host.querySelector(".mp-title");
    host.addEventListener("click", e => {
      const b = e.target.closest("[data-mp]");
      if (!b) return;
      e.preventDefault();
      if (b.dataset.mp === "close") close();
      else if (cur) location.hash = "#/v/" + cur.v.id;
    });
    window.addEventListener("resize", () => { if (mode === "docked") dock(); });
    window.addEventListener("message", onVimeoMessage);
    window.addEventListener("pagehide", saveNow);
    // "i" (as on YouTube): from the mini window, go back to the video page.
    document.addEventListener("keydown", e => {
      if (e.key !== "i" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName)) return;
      if (mode === "mini" && cur) location.hash = "#/v/" + cur.v.id;
    });
  }

  /* ---------- loading a video ---------- */
  let ytApi = null;
  function loadYouTubeApi() {
    if (ytApi) return ytApi;
    ytApi = new Promise((resolve, reject) => {
      if (window.YT && window.YT.Player) return resolve(window.YT);
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { if (prev) prev(); resolve(window.YT); };
      const s = document.createElement("script");
      s.src = "https://www.youtube.com/iframe_api";
      s.onerror = () => reject(new Error("YouTube API failed to load"));
      document.head.append(s);
      setTimeout(() => reject(new Error("YouTube API timeout")), 8000);
    });
    return ytApi;
  }

  function destroy() {
    saveNow();
    if (cur && cur.yt && cur.yt.destroy) { try { cur.yt.destroy(); } catch (e) {} }
    if (media) media.innerHTML = "";
    cur = null;
    clearInterval(pollTimer);
  }

  function load(v, startSec = 0) {
    destroy();
    ensureHost();
    const id = v.id, sid = v.source_id || v.id, plat = platformOf(v);
    const start = startSec > 0 ? Math.floor(startSec) : resumeAt(id);
    cur = { v, kind: "iframe" };
    titleEl.textContent = v.title;
    titleEl.href = "#/v/" + id;

    if (plat === "youtube" && !v.embed_url) {
      cur.kind = "yt";
      const div = document.createElement("div");
      media.append(div);
      const mine = cur;
      loadYouTubeApi().then(YT => {
        if (cur !== mine) return;  // another video was loaded meanwhile
        mine.yt = new YT.Player(div, {
          host: "https://www.youtube-nocookie.com",
          videoId: sid,
          playerVars: { rel: 0, start: Math.floor(start), playsinline: 1, origin: location.origin },
          events: {
            onStateChange: e => {
              // 2 = paused, 0 = ended
              if (e.data === 2 || e.data === 0) saveNow();
              if (e.data === 0 && window.onPlayerEnded) window.onPlayerEnded(id);
            },
          },
        });
      }).catch(() => {
        if (cur !== mine) return;
        // Fallback: plain iframe starting at the saved position (position is not tracked).
        mine.kind = "iframe";
        media.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(sid)}?rel=0${start ? `&start=${Math.floor(start)}` : ""}" title="${esc(v.title)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
      });
    } else if (plat === "direct") {
      cur.kind = "video";
      media.innerHTML = embedHtml(v);
      const el = media.querySelector("video");
      cur.el = el;
      if (el) {
        el.addEventListener("loadedmetadata", () => { if (start && start < el.duration) el.currentTime = start; }, { once: true });
        el.addEventListener("pause", saveNow);
        el.addEventListener("ended", () => { saveNow(); if (window.onPlayerEnded) window.onPlayerEnded(id); });
      }
    } else if (plat === "vimeo") {
      cur.kind = "vimeo";
      cur.vimeoTime = start;
      const src = `https://player.vimeo.com/video/${encodeURIComponent(sid)}?dnt=1${start ? `#t=${Math.floor(start)}s` : ""}`;
      media.innerHTML = `<iframe src="${esc(src)}" title="${esc(v.title)}" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen></iframe>`;
      cur.el = media.querySelector("iframe");
    } else {
      media.innerHTML = embedHtml(v);  // archive.org, ARTE, media.ccc.de, ...: plays, not tracked
    }
    if (start && !startSec) toast(`Resuming at ${fmtDuration(Math.floor(start))}`);
    pollTimer = setInterval(poll, 2000);
  }

  function currentTime() {
    if (!cur) return 0;
    try {
      if (cur.kind === "yt" && cur.yt && cur.yt.getCurrentTime) return Math.floor(cur.yt.getCurrentTime() || 0);
      if (cur.kind === "video" && cur.el) return Math.floor(cur.el.currentTime || 0);
      if (cur.kind === "vimeo" && cur.vimeoTime) return Math.floor(cur.vimeoTime || 0);
    } catch (e) {}
    return 0;
  }

  function seek(sec) {
    const t = Math.max(0, Math.floor(Number(sec) || 0));
    if (!cur) return false;
    try {
      if (cur.kind === "yt" && cur.yt && cur.yt.seekTo) {
        cur.yt.seekTo(t, true);
        if (cur.yt.playVideo) cur.yt.playVideo();
        return true;
      }
      if (cur.kind === "video" && cur.el) {
        cur.el.currentTime = t;
        cur.el.play().catch(() => {});
        return true;
      }
      if (cur.kind === "vimeo" && cur.el && cur.el.contentWindow) {
        cur.el.contentWindow.postMessage(JSON.stringify({ method: "setCurrentTime", value: t }), "https://player.vimeo.com");
        cur.el.contentWindow.postMessage(JSON.stringify({ method: "play" }), "https://player.vimeo.com");
        return true;
      }
    } catch (e) {}
    return false;
  }

  /* ---------- tracking ---------- */
  function poll() {
    if (!cur) return;
    if (cur.kind === "yt" && cur.yt && cur.yt.getPlayerState) {
      try {
        if (cur.yt.getPlayerState() === 1) savePos(cur.v.id, cur.yt.getCurrentTime(), cur.yt.getDuration());
      } catch (e) {}
    } else if (cur.kind === "video" && cur.el && !cur.el.paused) {
      savePos(cur.v.id, cur.el.currentTime, cur.el.duration);
    }
  }
  function saveNow() {
    if (!cur) return;
    try {
      if (cur.kind === "yt" && cur.yt && cur.yt.getCurrentTime) savePos(cur.v.id, cur.yt.getCurrentTime(), cur.yt.getDuration());
      else if (cur.kind === "video" && cur.el) savePos(cur.v.id, cur.el.currentTime, cur.el.duration);
      else if (cur.kind === "vimeo" && cur.vimeoTime) savePos(cur.v.id, cur.vimeoTime, cur.vimeoDur);
    } catch (e) {}
  }
  function onVimeoMessage(e) {
    if (!cur || cur.kind !== "vimeo" || !/^https:\/\/player\.vimeo\.com$/.test(e.origin)) return;
    let d = e.data;
    if (typeof d === "string") { try { d = JSON.parse(d); } catch (err) { return; } }
    if (!d) return;
    if (d.event === "ready") {
      for (const ev of ["timeupdate", "pause", "ended"])
        cur.el.contentWindow.postMessage(JSON.stringify({ method: "addEventListener", value: ev }), "https://player.vimeo.com");
    } else if (d.event === "timeupdate" && d.data) {
      cur.vimeoTime = d.data.seconds; cur.vimeoDur = d.data.duration;
      if (Math.floor(d.data.seconds) % 5 === 0) savePos(cur.v.id, d.data.seconds, d.data.duration);
    } else if (d.event === "pause" || d.event === "ended") {
      saveNow();
      if (d.event === "ended" && cur && window.onPlayerEnded) window.onPlayerEnded(cur.v.id);
    }
  }

  /* ---------- layout ---------- */
  function dock() {
    const slot = document.getElementById("player-slot");
    if (!slot || !cur) return;
    const r = slot.getBoundingClientRect();
    Object.assign(host.style, {
      top: `${r.top + window.scrollY}px`, left: `${r.left + window.scrollX}px`,
      width: `${r.width}px`, height: `${r.height}px`,
    });
    host.className = "mp mp-docked";
    host.hidden = false;
    mode = "docked";
  }
  function mini() {
    if (!cur) return hide();
    host.removeAttribute("style");
    host.className = "mp mp-mini";
    host.hidden = false;
    mode = "mini";
  }
  function hide() {
    if (host) { host.hidden = true; host.className = "mp"; }
    mode = "hidden";
  }
  function close() { destroy(); hide(); }

  /** Called by app.js after every page render. `v` is the video to dock, else null. */
  function afterRender(v, startSec = 0) {
    if (slotObserver) { slotObserver.disconnect(); slotObserver = null; }
    const slot = document.getElementById("player-slot");
    if (v && slot) {
      if (v.embeddable === false) {
        slot.innerHTML = embedHtml(v);  // nothing to play here; keep any other video in the mini window
        return cur ? mini() : hide();
      }
      if (!cur || cur.v.id !== v.id) load(v, startSec);
      else if (startSec > 0) seek(startSec);
      dock();
      slotObserver = new ResizeObserver(() => { if (mode === "docked") dock(); });
      slotObserver.observe(slot);
      slotObserver.observe(document.body);
    } else if (cur) {
      mini();
    } else {
      hide();
    }
  }

  return { afterRender, progress, inProgress, markDone, clearProgress, seek, currentTime, dock, close, currentId: () => (cur ? cur.v.id : null) };
})();
window.Player = Player;  // top-level const is not a window property; app.js checks window.Player
