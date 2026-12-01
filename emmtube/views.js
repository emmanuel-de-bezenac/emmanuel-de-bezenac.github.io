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

  /* ======================== CATEGORY HOME SHELVES (+ TO EXPAND) ======================== */
  const CAT_STEP = 3;
  const catShown = new Map();     // topic slug -> count shown
  let catCache = new Map();       // topic slug -> { topic, ordered }

  function strHash(s) {
    let h = 0;
    for (const c of String(s || "")) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return h;
  }

  function renderCatShelf(slug) {
    const entry = catCache.get(slug);
    if (!entry || !entry.ordered.length) return "";
    const { topic, ordered } = entry;
    const live = ordered.filter(v => !isHidden(v));
    if (!live.length) return "";
    const count = Math.min(live.length, catShown.get(slug) || CAT_STEP);
    const slice = live.slice(0, count);
    const rem = live.length - slice.length;

    return `<section class="shelf shelf-cat" data-cat="${esc(slug)}">
      <div class="shelf-head">
        <h2><a href="#/t/${esc(slug)}">${esc(topic.name)}</a></h2>
        ${topic.description ? `<span class="sub">${esc(topic.description)}</span>` : ""}
        <span class="shelf-tools">
          <span class="shelf-count">${slice.length} / ${live.length}</span>
          ${slice.length > CAT_STEP ? `<button class="shelf-step-btn" data-views-act="cat-less" data-cat="${esc(slug)}" title="Collapse to ${CAT_STEP}" aria-label="Show fewer in ${esc(topic.name)}">−</button>` : ""}
          ${rem > 0 ? `<button class="shelf-plus-btn" data-views-act="cat-more" data-cat="${esc(slug)}" title="Show ${Math.min(CAT_STEP, rem)} more in ${esc(topic.name)}" aria-label="Show more in ${esc(topic.name)}">+</button>` : ""}
        </span>
      </div>
      ${grid(slice)}
      ${rem > 0 ? `<div class="shelf-more-row">
        <button class="shelf-plus-wide" data-views-act="cat-more" data-cat="${esc(slug)}">
          <span class="plus-glyph">+</span> More ${esc(topic.name)} <span class="shelf-rem">(${rem} more)</span>
        </button>
      </div>` : ""}
    </section>`;
  }

  function homeShelves(vis, seen, areaSlug = "") {
    if (!vis.length) return `<div class="empty">Nothing left to watch here.</div>`;
    const areas = areaSlug && S.areas.get(areaSlug) ? [S.areas.get(areaSlug)] : (S.site.areas || []);
    const topics = areas.flatMap(a => a.topics || []);

    catCache = new Map();
    const usedInTopRow = new Set();
    let html = "";

    for (const t of topics) {
      const matching = vis.filter(v => (v.topics || []).includes(t.slug));
      if (!matching.length) continue;

      const r = rng(daySeed() * 31 + (strHash(t.slug) % 997));
      const unwatched = spread(matching.filter(v => !seen.has(v.id)), r);
      const watchedList = spread(matching.filter(v => seen.has(v.id)), r);
      const base = [...unwatched, ...watchedList];

      // Keep the initial 3 cards per category fresh (no duplicates across top rows when possible),
      // while keeping every video in the category available as the user presses +.
      const fresh = base.filter(v => !usedInTopRow.has(v.id));
      const dupes = base.filter(v => usedInTopRow.has(v.id));
      const ordered = [...fresh, ...dupes];
      for (const v of ordered.slice(0, CAT_STEP)) usedInTopRow.add(v.id);

      catCache.set(t.slug, { topic: t, ordered });
      html += renderCatShelf(t.slug);
    }

    return html || `<div class="empty">Nothing left to watch here.</div>`;
  }

  /* ======================== PRINTED INDEX (#/index) ======================== */
  function viewIndex(q) {
    const pool = visiblePool();
    const seen = watched();
    const sort = q.sort || "year";
    const langFilter = q.lang || "";
    const platFilter = q.plat || "";

    const years = pool.map(yearNum).filter(y => y > 1900 && y < 2100);
    const minYr = years.length ? Math.min(...years) : 1920;
    const maxYr = years.length ? Math.max(...years) : 2026;

    let items = [...pool];
    if (langFilter === "fr") items = items.filter(v => /\bFR\b/i.test(v.language || ""));
    else if (langFilter === "silent") items = items.filter(v => /no dialogue|silent|instrumental/i.test(v.language || ""));
    else if (langFilter === "other") items = items.filter(v => v.language && !/^EN$/i.test(v.language) && !/\bFR\b/i.test(v.language) && !/no dialogue|silent|instrumental/i.test(v.language));

    if (platFilter) items = items.filter(v => platformOf(v) === platFilter);

    if (sort === "year") items.sort((a, b) => yearNum(a) - yearNum(b));
    else if (sort === "newest") items.sort((a, b) => yearNum(b) - yearNum(a));
    else if (sort === "rarest") items.sort((a, b) => rarityScore(a) - rarityScore(b));
    else if (sort === "short") items.sort((a, b) => (a.duration || 99999) - (b.duration || 99999));
    else if (sort === "long") items.sort((a, b) => (b.duration || 0) - (a.duration || 0));

    const mkLink = (s, l, p) => {
      const sp = new URLSearchParams();
      if (s) sp.set("sort", s);
      if (l) sp.set("lang", l);
      if (p) sp.set("plat", p);
      return "#/index?" + sp.toString();
    };
    const sortLinks = [
      ["year", `${minYr}→${maxYr}`],
      ["newest", "Newest"],
      ["rarest", "Rarest"],
      ["short", "Shortest"],
      ["long", "Longest"],
    ].map(([k, lbl]) => `<a href="${mkLink(k, langFilter, platFilter)}" class="${sort === k ? "active" : ""}">${lbl}</a>`).join("");

    const langLinks = [
      ["", "All"],
      ["fr", "FR"],
      ["silent", "Wordless"],
      ["other", "World"],
    ].map(([k, lbl]) => `<a href="${mkLink(sort, k, platFilter)}" class="${langFilter === k ? "active" : ""}">${lbl}</a>`).join("");

    const platLinks = [
      ["", "All hosts"],
      ["youtube", "YouTube"],
      ["vimeo", "Vimeo"],
      ["ccc", "CCC"],
      ["archive", "Archive"],
    ].map(([k, lbl]) => `<a href="${mkLink(sort, langFilter, k)}" class="${platFilter === k ? "active" : ""}">${lbl}</a>`).join("");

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
      <div class="idx-bar">${sortLinks}<span class="idx-sep">·</span>${langLinks}<span class="idx-sep">·</span>${platLinks}</div>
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

  function activeVideo() {
    if (parseHash().parts[0] !== "channel") return null;
    const pool = visiblePool();
    ensureChanQueue(pool);
    return S.byId.get(chanQueue[chanPos]) || null;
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
      <div class="chan-stage player" id="player-slot"></div>
      <div class="chan-foot">
        ${chanReveal
          ? `<div><h1>${esc(v.title)}</h1><div class="sub">${esc(v.channel)}${meta ? ` · ${esc(meta)}` : ""}</div></div>`
          : `<div class="chan-blind-note">${esc(v.hypothesis || v.why || "Watch 20 seconds before deciding.")}</div>`}
        <div class="chan-controls">
          <button class="btn${inList("liked", v.id) ? " on" : ""}" data-act="like" data-id="${esc(v.id)}">♥ ${inList("liked", v.id) ? "Liked" : "Like"}</button>
          <button class="btn${inList("later", v.id) ? " on" : ""}" data-act="later" data-id="${esc(v.id)}">⏱ ${inList("later", v.id) ? "Saved" : "Later"}</button>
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
        <button class="btn" data-act="play-queue" data-ids="${esc(p.vids.map(v => v.id).join(","))}" data-label="Double feature: ${esc(p.title)}">▶ Play both</button>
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

  function zapNext(recordPass = true) {
    if (!chanQueue.length) return;
    const prevId = chanQueue[chanPos];
    if (recordPass && prevId && typeof record === "function") {
      record("pass", prevId, { source: "channel" });
    }
    chanPos = (chanPos + 1) % chanQueue.length;
    chanReveal = false;
    render();
  }

  function onDislike(id) {
    if (parseHash().parts[0] !== "channel") return false;
    const idx = chanQueue.indexOf(id);
    if (idx !== -1) {
      chanQueue.splice(idx, 1);
      if (chanPos >= chanQueue.length) chanPos = 0;
    }
    chanReveal = false;
    render();
    return true;
  }

  // Hover thumbnail preview on #/index (with local fallback for non-YouTube hosts)
  document.addEventListener("mouseover", e => {
    const row = e.target.closest && e.target.closest(".idx-row");
    const box = $("#idx-preview");
    if (!box) return;
    if (!row) { box.classList.remove("show"); return; }
    const v = S.byId.get(row.dataset.idxId);
    if (!v) return;
    const img = box.querySelector("img");
    img.style.visibility = "visible";
    delete img.dataset.local;
    img.onerror = () => {
      if (platformOf(v) === "youtube") {
        img.onerror = null;
        img.src = `https://i.ytimg.com/vi/${encodeURIComponent(v.source_id || v.id)}/hqdefault.jpg`;
      } else if (!img.dataset.local) {
        img.dataset.local = "1";
        img.src = `data/thumbs/${encodeURIComponent(v.id)}.jpg`;
      } else {
        img.onerror = null;
        img.style.visibility = "hidden";
      }
    };
    img.src = thumbUrl(v);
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
    const act = btn.dataset.viewsAct;
    if (act === "zap") zapNext(true);
    else if (act === "chan-reveal") { chanReveal = !chanReveal; render(); }
    else if (act === "cat-more" || act === "cat-less") {
      e.preventDefault();
      const slug = btn.dataset.cat;
      if (!slug || !catCache.has(slug)) return;
      const cur = catShown.get(slug) || CAT_STEP;
      catShown.set(slug, act === "cat-more" ? cur + CAT_STEP : CAT_STEP);
      const sec = document.querySelector(`.shelf-cat[data-cat="${CSS.escape(slug)}"]`);
      if (sec) sec.outerHTML = renderCatShelf(slug);
    }
  });

  document.addEventListener("keydown", e => {
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "n" && parseHash().parts[0] === "channel") {
      e.preventDefault();
      zapNext(true);
    }
  });

  return { homeShelves, route, activeVideo, onDislike };
})();
window.Views = Views;
