/* EmmTube views:
 *   - Clean Home shelves (Eye & ear, People unfiltered, Minds at work, Strange objects)
 *   - #/index     Dense typographic film catalog (sort by year, rarest, length, language)
 *   - #/channel   Late-night TV zapping: straight into the player, hit Zap (or n) to flip
 *   - #/pairings  All Double Features
 */
"use strict";

const Views = (() => {
  function visiblePool() {
    const all = (S.site && S.site.videos) || [];
    const seen = watched();
    return all.filter(v => !isHidden(v) && (!settings.hideWatched || !seen.has(v.id)));
  }

  function yearNum(v) {
    const y = parseInt(v.year || (v.published || "").slice(0, 4), 10);
    return Number.isFinite(y) ? y : 2000;
  }

  function rarityScore(v) {
    if (v.platform && v.platform !== "youtube") {
      return v.platform === "archive" ? 100 : v.platform === "ccc" ? 250 : 400;
    }
    return v.views != null ? v.views : 50000;
  }

  /** Interleave a shelf so adjacent items don't share the same year/channel/mood. */
  function spread(list, r) {
    const left = [...list];
    if (left.length <= 2) return left;
    const out = [left.shift()];
    while (left.length) {
      const prev = out[out.length - 1];
      let bestI = 0, bestSc = -Infinity;
      for (let i = 0; i < left.length; i++) {
        const c = left[i];
        const sc = psychicDist(prev, c) + (Math.abs(yearNum(prev) - yearNum(c)) >= 15 ? 0.3 : 0) + (r() * 0.25);
        if (sc > bestSc) { bestSc = sc; bestI = i; }
      }
      out.push(left.splice(bestI, 1)[0]);
    }
    return out;
  }

  /* ======================== CLEAN HOME SHELVES ======================== */
  function homeShelves(vis, seen) {
    if (!vis.length) return `<div class="empty">Nothing left to watch here.</div>`;
    const r = rng(daySeed() * 23 + 3);
    const unwatchedFirst = [...vis].sort((a, b) => (seen.has(a.id) ? 1 : 0) - (seen.has(b.id) ? 1 : 0));

    // Bucket every video into one of 4 human, zero-jargon shelves (no duplicates)
    const buckets = { eye: [], people: [], minds: [], strange: [] };
    for (const v of unwatchedFirst) {
      const fmt = (v.format || "").toLowerCase();
      const lang = (v.language || "").toLowerCase();
      const isStrange = v.register === "uncanny" || (v.edge || 0) >= 0.65 || (v.topics || []).includes("dark-uncanny-wtf");
      const isMind = v.register === "lucid" || /lecture|seminar|talk|debate|essay|demo/.test(fmt) || (v.focus || 0) >= 0.65;
      const isEye = v.medium_mode === "sensory" || v.medium_mode === "nonhuman" || lang.includes("no dialogue") || /process|climbing|performance|deep-sea/.test(fmt);

      if (isStrange && !isMind) buckets.strange.push(v);
      else if (isMind) buckets.minds.push(v);
      else if (isEye) buckets.eye.push(v);
      else buckets.people.push(v);
    }

    let html = "";
    if (buckets.eye.length) {
      html += shelf("Eye & ear", spread(buckets.eye, r), {
        sub: "Craft, body, sound, movement, non-human life — minimal explaining",
        more: "#/index?sort=rarest",
      });
    }
    if (buckets.people.length) {
      html += shelf("People, unfiltered", spread(buckets.people, r), {
        sub: "Real humans on camera without narration or moralizing",
        more: "#/index?sort=year",
      });
    }
    if (buckets.minds.length) {
      html += shelf("Minds at work", spread(buckets.minds, r), {
        sub: "Researchers, builders, and thinkers inside their actual subject",
        more: "#/index?sort=long",
      });
    }
    if (buckets.strange.length) {
      html += shelf("Strange objects", spread(buckets.strange, r), {
        sub: "Uncanny, deadpan, surreal, or unclassifiable corners of the archive",
        more: "#/channel",
      });
    }
    return html;
  }

  /* ======================== PRINTED INDEX (#/index) ======================== */
  function viewIndex(q) {
    const pool = visiblePool();
    const seen = watched();
    const sort = q.sort || "year";
    const langFilter = q.lang || "";

    let items = [...pool];
    if (langFilter === "fr") items = items.filter(v => /\bFR\b/i.test(v.language || ""));
    else if (langFilter === "silent") items = items.filter(v => /no dialogue|silent/i.test(v.language || ""));
    else if (langFilter === "other") items = items.filter(v => v.language && !/^EN$/i.test(v.language) && !/\bFR\b/i.test(v.language) && !/no dialogue|silent/i.test(v.language));

    if (sort === "year") items.sort((a, b) => yearNum(a) - yearNum(b));
    else if (sort === "newest") items.sort((a, b) => yearNum(b) - yearNum(a));
    else if (sort === "rarest") items.sort((a, b) => rarityScore(a) - rarityScore(b));
    else if (sort === "short") items.sort((a, b) => (a.duration || 99999) - (b.duration || 99999));
    else if (sort === "long") items.sort((a, b) => (b.duration || 0) - (a.duration || 0));

    const mkLink = (s, l) => {
      const p = new URLSearchParams();
      if (s) p.set("sort", s);
      if (l) p.set("lang", l);
      return "#/index?" + p.toString();
    };
    const sortLinks = [
      ["year", "1928→2026"],
      ["newest", "Newest"],
      ["rarest", "Rarest"],
      ["short", "Shortest"],
      ["long", "Longest"],
    ].map(([k, lbl]) => `<a href="${mkLink(k, langFilter)}" class="${sort === k ? "active" : ""}">${lbl}</a>`).join("");

    const langLinks = [
      ["", "All"],
      ["fr", "FR"],
      ["silent", "Wordless"],
      ["other", "World"],
    ].map(([k, lbl]) => `<a href="${mkLink(sort, k)}" class="${langFilter === k ? "active" : ""}">${lbl}</a>`).join("");

    const rows = items.map(v => {
      const src = v.platform && v.platform !== "youtube" ? platformLabel(v) : (v.views != null ? fmtViews(v.views) : "YouTube");
      return `<a class="idx-row${seen.has(v.id) ? " seen" : ""}" href="#/v/${esc(v.id)}" data-idx-id="${esc(v.id)}">
        <span class="idx-yr">${esc(v.year || "—")}</span>
        <span class="idx-title">${esc(v.title)}</span>
        <span class="idx-who">${esc(v.channel || "")}</span>
        <span class="idx-lang">${esc(v.language || "")}</span>
        <span class="idx-dur">${v.duration ? fmtDuration(v.duration) : "—"}</span>
        <span class="idx-src">${esc(src)}</span>
      </a>`;
    }).join("");

    return `<div class="page-head">
        <h1>Index</h1>
        <div class="sub">${items.length} free films · scan fast, hover for frame</div>
      </div>
      <div class="idx-bar">${sortLinks}<span class="idx-sep">·</span>${langLinks}</div>
      <div class="idx-list">${rows || `<div class="empty">Nothing matches.</div>`}</div>
      <div class="idx-preview" id="idx-preview"><img alt=""><div class="idx-preview-cap"></div></div>`;
  }

  /* ======================== CHANNEL ZAPPING (#/channel) ======================== */
  let chanQueue = [];
  let chanPos = 0;
  let chanReveal = false;

  function ensureChanQueue(pool) {
    const embeddable = pool.filter(v => v.embeddable !== false);
    if (!chanQueue.length || !embeddable.some(v => v.id === chanQueue[chanPos])) {
      const seen = watched();
      const unwatched = embeddable.filter(v => !seen.has(v.id));
      const base = unwatched.length >= 5 ? unwatched : embeddable;
      // Random start + max-contrast ordering so every zap jumps somewhere genuinely different
      const seed = Math.floor(Math.random() * 10000);
      const r = rng(seed);
      const shuffled = [...base].sort(() => r() - 0.5);
      chanQueue = spread(shuffled, r).map(v => v.id);
      chanPos = 0;
    }
  }

  function viewChannel() {
    const pool = visiblePool();
    ensureChanQueue(pool);
    const v = S.byId.get(chanQueue[chanPos]);
    if (!v) return `<div class="empty">No embeddable videos available.</div>`;
    const meta = [v.duration ? fmtDuration(v.duration) : "", v.year, v.language, platformLabel(v)].filter(Boolean).join(" · ");

    return `<div class="chan-wrap">
      <div class="chan-top">
        <span class="chan-num">Channel ${String(chanPos + 1).padStart(2, "0")} / ${String(chanQueue.length).padStart(2, "0")} · press n to zap</span>
        <div class="chan-controls">
          <button class="btn primary" data-views-act="zap">Next channel ↻</button>
          <button class="btn" data-views-act="chan-reveal">${chanReveal ? "Hide title" : "Reveal title"}</button>
          <a class="btn" href="#/v/${esc(v.id)}">Open full page ↗</a>
        </div>
      </div>
      <div class="chan-stage">${embedHtml(v)}</div>
      <div class="chan-foot">
        ${chanReveal
          ? `<div><h1>${esc(v.title)}</h1><div class="sub">${esc(v.channel)}${meta ? ` · ${esc(meta)}` : ""}</div></div>`
          : `<div class="chan-blind-note">${esc(v.hypothesis || v.why || "Watch 20 seconds before deciding.")}</div>`}
        <div class="chan-controls">
          <button class="btn${inList("liked", v.id) ? " on" : ""}" data-act="like" data-id="${esc(v.id)}">♥ Like</button>
          <button class="btn${inList("later", v.id) ? " on" : ""}" data-act="later" data-id="${esc(v.id)}">⏱ Later</button>
          <button class="btn" data-act="dislike" data-id="${esc(v.id)}">✕ Skip</button>
        </div>
      </div>
    </div>`;
  }

  /* ======================== DOUBLE FEATURES (#/pairings) ======================== */
  function viewPairings() {
    const curated = (S.site.pairings || [])
      .map(p => ({ ...p, vids: (p.ids || []).map(id => S.byId.get(id)).filter(v => v && !isHidden(v)) }))
      .filter(p => p.vids.length === 2);

    const listHtml = curated.map((p, i) => `<section class="pair-item">
      <div class="pair-head">
        <span class="pair-idx">${String(i + 1).padStart(2, "0")}</span>
        <h2>${esc(p.title)}</h2>
        <span class="pair-thesis">${esc(p.thesis)}</span>
      </div>
      <div class="pairing-grid">${p.vids.map(v => card(v)).join("")}</div>
    </section>`).join("");

    return `<div class="page-head">
        <h1>Double Features</h1>
        <div class="sub">${curated.length} paired screenings.</div>
      </div>${listHtml}`;
  }

  function route(p0, p1, q) {
    switch (p0) {
      case "index": return { html: viewIndex(q), nav: "index" };
      case "channel": return { html: viewChannel(), nav: "channel" };
      case "pairings": return { html: viewPairings(), nav: "pairings" };
      default: return null;
    }
  }

  function zapNext() {
    if (!chanQueue.length) return;
    chanPos = (chanPos + 1) % chanQueue.length;
    chanReveal = false;
    render();
  }

  // Hover thumbnail preview on #/index
  document.addEventListener("mouseover", e => {
    const row = e.target.closest && e.target.closest(".idx-row");
    const box = $("#idx-preview");
    if (!box) return;
    if (!row) { box.classList.remove("show"); return; }
    const v = S.byId.get(row.dataset.idxId);
    if (!v) return;
    box.querySelector("img").src = thumbUrl(v);
    box.querySelector(".idx-preview-cap").textContent = v.why || v.summary || "";
    box.classList.add("show");
  });
  document.addEventListener("mouseout", e => {
    if (e.target.closest && e.target.closest(".idx-list") && (!e.relatedTarget || !e.relatedTarget.closest?.(".idx-list"))) {
      const box = $("#idx-preview");
      if (box) box.classList.remove("show");
    }
  });

  document.addEventListener("click", e => {
    const btn = e.target.closest && e.target.closest("[data-views-act]");
    if (!btn) return;
    if (btn.dataset.viewsAct === "zap") zapNext();
    else if (btn.dataset.viewsAct === "chan-reveal") { chanReveal = !chanReveal; render(); }
  });

  document.addEventListener("keydown", e => {
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "n" && parseHash().parts[0] === "channel") {
      e.preventDefault();
      zapNext();
    }
  });

  return { homeShelves, route };
})();
window.Views = Views;
