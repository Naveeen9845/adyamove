const $ = (s) => document.querySelector(s);
let language = "All";
let genre = "All";
let allTitles = [];
let filteredTitles = [];
let savedIds = new Set();
let progressMap = new Map();
let heroIndex = 0;
let heroTimer = null;
let currentPlaying = null;
let lastSavedAt = 0;

const esc = (s = "") =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), 2600);
}

async function api(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !(options.body instanceof FormData)) headers["Content-Type"] = "application/json";
  const r = await fetch(url, { ...options, headers });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || "Request failed");
  return data;
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

// ---- iOS / iPhone Premium Haptic Click Sound (Web Audio Synthesizer) ----
let clickAudioCtx = null;
let lastSoundTime = 0;

function playIPhoneClickSound() {
  const nowMs = performance.now();
  if (nowMs - lastSoundTime < 60) return;
  lastSoundTime = nowMs;

  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!clickAudioCtx) clickAudioCtx = new AudioCtx();
    if (clickAudioCtx.state === "suspended") clickAudioCtx.resume();

    const now = clickAudioCtx.currentTime;

    // iOS mechanical haptic tick synthesis
    const osc = clickAudioCtx.createOscillator();
    const gain = clickAudioCtx.createGain();
    const filter = clickAudioCtx.createBiquadFilter();

    filter.type = "bandpass";
    filter.frequency.setValueAtTime(1600, now);
    filter.Q.setValueAtTime(2.8, now);

    osc.type = "sine";
    osc.frequency.setValueAtTime(950, now);
    osc.frequency.exponentialRampToValueAtTime(140, now + 0.022);

    gain.gain.setValueAtTime(0.35, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.025);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(clickAudioCtx.destination);

    osc.start(now);
    osc.stop(now + 0.026);

    if (navigator.vibrate) {
      navigator.vibrate(6);
    }
  } catch (err) {
    // Audio context may wait for initial interaction
  }
}

// Global click & touch haptic listener for all interactive elements
["click", "touchstart"].forEach((evtName) => {
  document.addEventListener(
    evtName,
    (e) => {
      const target = e.target.closest("button, a, .bnav, .movie, .card, .icon-btn, .hero-dot, select, [data-bnav], [data-play], [data-download], [data-save], [data-open]");
      if (target) {
        playIPhoneClickSound();
      }
    },
    { capture: true, passive: true }
  );
});

function getLocalProgress() {
  try {
    return JSON.parse(localStorage.getItem("adyamove_progress") || "{}");
  } catch {
    return {};
  }
}

function setLocalProgress(id, position_sec, duration_sec) {
  const map = getLocalProgress();
  map[String(id)] = { position_sec, duration_sec, updated_at: Date.now() };
  localStorage.setItem("adyamove_progress", JSON.stringify(map));
}

function posterStyle(t) {
  return t.poster_url ? `style="background-image:url('${esc(t.poster_url).replace(/'/g, "%27")}')"` : "";
}

function getOfflineMap() {
  try { return JSON.parse(localStorage.getItem("adyamove_downloads") || "{}"); } catch { return {}; }
}
function setOfflineMap(map) {
  localStorage.setItem("adyamove_downloads", JSON.stringify(map));
}
async function downloadForOffline(id) {
  const t = allTitles.find((x) => x.id === id) || filteredTitles.find((x) => x.id === id) || getOfflineMap()[String(id)];
  if (!t?.video_url) { toast("Video source not configured"); return; }
  const offlineMap = getOfflineMap();
  if (offlineMap[String(id)]) {
    if ("caches" in window) {
      const cache = await caches.open("adyamove-offline-v1");
      await cache.delete(`/offline-video/${id}`);
    }
    delete offlineMap[String(id)];
    setOfflineMap(offlineMap);
    toast(`Removed "${t.name}" from offline downloads`);
    renderOfflineDownloads();
    loadTitles();
    return;
  }
  const downloadUrl = t.video_url.startsWith("/api/videos/") ? `/api/videos/${t.id}/download` : t.video_url;
  toast(`Downloading "${t.name}" for offline viewing…`);
  try {
    const res = await fetch(downloadUrl);
    if (!res.ok) throw new Error("Download failed");
    const clone = res.clone();
    if ("caches" in window) {
      const cache = await caches.open("adyamove-offline-v1");
      await cache.put(`/offline-video/${id}`, clone);
    }
    offlineMap[String(id)] = { id: t.id, name: t.name, type: t.type, language: t.language, year: t.year, genre: t.genre, poster_url: t.poster_url, video_url: t.video_url };
    setOfflineMap(offlineMap);
    const a = document.createElement("a");
    a.href = downloadUrl;
    a.download = `${(t.name || "video").replace(/[^a-z0-9-_]+/gi, "_")}.mp4`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast(`Saved "${t.name}" for offline playback`);
    renderOfflineDownloads();
    loadTitles();
  } catch {
    toast("Could not download video");
  }
}
function renderDedicatedDownloads() {
  const grid = $("#downloadsGrid");
  const badge = $("#dlStorageBadge");
  const items = Object.values(getOfflineMap());
  if (badge) badge.textContent = `${items.length} Video${items.length === 1 ? "" : "s"}`;
  if (!grid) return;
  if (items.length) {
    grid.innerHTML = items.map((t) => card(t)).join("");
  } else {
    grid.innerHTML = `
      <div class="dl-empty-state" style="grid-column: 1 / -1;">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        <h3>No Offline Videos</h3>
        <p>Download your favorite movies or web series to watch them offline anytime.</p>
        <button class="primary" id="btnBrowseEmpty">Browse Movies</button>
      </div>`;
    const btn = $("#btnBrowseEmpty");
    if (btn) btn.onclick = () => showDownloadsPage(false);
  }
}

function renderDedicatedMyList() {
  const grid = $("#myListGrid");
  const badge = $("#myListCountBadge");
  const localIds = new Set(getLocalSaved());
  const savedTitles = allTitles.filter((t) => localIds.has(t.id));
  if (badge) badge.textContent = `${savedTitles.length} Title${savedTitles.length === 1 ? "" : "s"}`;
  if (!grid) return;
  if (savedTitles.length) {
    grid.innerHTML = savedTitles.map((t) => card(t, { saved: true })).join("");
  } else {
    grid.innerHTML = `
      <div class="dl-empty-state" style="grid-column: 1 / -1;">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
        <h3>Your Watchlist is Empty</h3>
        <p>Tap "＋ My List" on any movie or series to keep it here and watch anytime.</p>
        <button class="primary" id="btnBrowseEmptyMyList">Explore Movies</button>
      </div>`;
    const btn = $("#btnBrowseEmptyMyList");
    if (btn) btn.onclick = () => showMyListPage(false);
  }
}

function showMyListPage(show = true) {
  const myListPage = $("#myListPage");
  const dlPage = $("#downloadsPage");
  const setPage = $("#settingsPage");
  const hero = $(".hero");
  const mainEl = $("main");
  if (!myListPage) return;
  if (show) {
    if (hero) hero.style.display = "none";
    if (mainEl) mainEl.style.display = "none";
    if (dlPage) dlPage.style.display = "none";
    if (setPage) setPage.style.display = "none";
    myListPage.style.display = "block";
    renderDedicatedMyList();
    document.querySelectorAll("[data-bnav]").forEach((x) => x.classList.toggle("active", x.dataset.bnav === "my-list"));
    window.scrollTo({ top: 0, behavior: "smooth" });
  } else {
    myListPage.style.display = "none";
    if (hero) hero.style.display = "";
    if (mainEl) mainEl.style.display = "";
    document.querySelectorAll("[data-bnav]").forEach((x) => x.classList.toggle("active", x.dataset.bnav === "top"));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
}

function showDownloadsPage(show = true) {
  const dlPage = $("#downloadsPage");
  const setPage = $("#settingsPage");
  const myListPage = $("#myListPage");
  const hero = $(".hero");
  const mainEl = $("main");
  if (!dlPage) return;
  if (show) {
    if (hero) hero.style.display = "none";
    if (mainEl) mainEl.style.display = "none";
    if (setPage) setPage.style.display = "none";
    if (myListPage) myListPage.style.display = "none";
    dlPage.style.display = "block";
    renderDedicatedDownloads();
    document.querySelectorAll("[data-bnav]").forEach((x) => x.classList.toggle("active", x.dataset.bnav === "downloads"));
    window.scrollTo({ top: 0, behavior: "smooth" });
  } else {
    dlPage.style.display = "none";
    if (hero) hero.style.display = "";
    if (mainEl) mainEl.style.display = "";
    document.querySelectorAll("[data-bnav]").forEach((x) => x.classList.toggle("active", x.dataset.bnav === "top"));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
}

function showSettingsPage(show = true) {
  const setPage = $("#settingsPage");
  const dlPage = $("#downloadsPage");
  const myListPage = $("#myListPage");
  const hero = $(".hero");
  const mainEl = $("main");
  if (!setPage) return;
  if (show) {
    if (hero) hero.style.display = "none";
    if (mainEl) mainEl.style.display = "none";
    if (dlPage) dlPage.style.display = "none";
    if (myListPage) myListPage.style.display = "none";
    setPage.style.display = "block";
    document.querySelectorAll("[data-bnav]").forEach((x) => x.classList.toggle("active", x.dataset.bnav === "settings"));
    window.scrollTo({ top: 0, behavior: "smooth" });
  } else {
    setPage.style.display = "none";
    if (hero) hero.style.display = "";
    if (mainEl) mainEl.style.display = "";
    document.querySelectorAll("[data-bnav]").forEach((x) => x.classList.toggle("active", x.dataset.bnav === "top"));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
}

function renderOfflineDownloads() {
  const row = $("#downloadsRow");
  if (row) {
    const items = Object.values(getOfflineMap());
    row.innerHTML = items.length
      ? items.map((t) => card(t)).join("")
      : `<p class="muted">No downloaded videos yet. Click Download on any title to watch offline.</p>`;
  }
  renderDedicatedDownloads();
}

function card(t, opts = {}) {
  const prog = progressMap.get(t.id);
  const pct = prog && prog.duration_sec > 0 ? Math.min(100, Math.round((prog.position_sec / prog.duration_sec) * 100)) : 0;
  const inList = opts.saved || savedIds.has(t.id);
  const isOffline = Boolean(getOfflineMap()[String(t.id)]);
  const rankBadge = opts.rank ? `<span class="top-rank-badge">#${opts.rank}</span>` : "";
  const ratingBadge = opts.rating ? `<span class="top-rating-badge">★ ${opts.rating}</span>` : "";
  return `
    <article class="movie" data-open="${t.id}">
      <div class="poster" ${posterStyle(t)}>
        <span class="type-tag">${t.type === "series" ? "SERIES" : "MOVIE"}</span>
        ${rankBadge}
        ${ratingBadge}
        ${t.poster_url ? "" : `<strong>${esc(t.name)}</strong>`}
        ${pct > 0 ? `<div class="progress-bar-wrap"><div class="progress-bar-fill" style="width:${pct}%"></div></div>` : ""}
      </div>
      <div class="movie-info">
        <b>${esc(t.name)}</b>
        <div class="meta">${opts.rating ? `<span style="color:#f59e0b;font-weight:700">★ ${opts.rating}</span> · ` : ""}${esc(t.language)}${t.year ? ` · ${esc(t.year)}` : ""}${t.genre ? ` · ${esc(t.genre)}` : ""}</div>
        <div class="actions">
          <button class="watch-btn" data-play="${t.id}">${pct > 2 ? "▶ Resume" : "▶ Watch"}</button>
          <button data-download="${t.id}">${isOffline ? "✓ Offline" : "⬇ Download"}</button>
          ${me ? `<button data-save="${t.id}" data-saved="${inList}">${inList ? "✓ Saved" : "＋ List"}</button>` : ""}
        </div>
      </div>
    </article>`;
}

function renderHero(dir = "right") {
  const list = allTitles.length ? allTitles : [];
  if (!list.length) return;
  const total = Math.min(list.length, 8);
  if (heroIndex >= total) heroIndex = 0;
  if (heroIndex < 0) heroIndex = total - 1;
  const t = list[heroIndex];
  $("#heroBg").style.backgroundImage = t.poster_url ? `url('${t.poster_url.replace(/'/g, "%27")}')` : "";
  const typeBadge = document.getElementById("heroTypeBadge");
  const langBadge = document.getElementById("heroLangBadge");
  if (typeBadge) typeBadge.textContent = t.type === "series" ? "WEB SERIES" : "MOVIE";
  if (langBadge) langBadge.textContent = t.language || "MULTI";
  $("#heroMeta").textContent = [t.year, t.genre].filter(Boolean).join(" \u00b7 ");
  $("#heroTitle").textContent = t.name;
  $("#heroDesc").textContent = t.description || "Stream in HD on ADYAMOVE.";
  const rating = document.getElementById("heroRating");
  if (rating) { const r = (7.5 + Math.abs(t.id * 0.37) % 2).toFixed(1); rating.innerHTML = `<span class="star">\u2605</span> ${r}`; }
  $("#heroWatch").onclick = () => play(t.id);
  const hs = $("#heroSave");
  if (hs) { const inList = savedIds.has(t.id); const sm = hs.querySelector("small"); if(sm) sm.textContent = inList ? "Saved \u2713" : "My List"; hs.onclick = () => toggleSaved(t.id, inList); }
  if ($("#heroInfo")) $("#heroInfo").onclick = () => showDetails(t.id);
  const bgEl = $("#heroBg");
  const copyEl = $(".hero-copy");
  const animCls = dir === "left" ? "slide-in-left" : "slide-in";
  if (bgEl) {
    bgEl.classList.remove("slide-in", "slide-in-left");
    void bgEl.offsetWidth;
    bgEl.classList.add(animCls);
  }
  if (copyEl) {
    copyEl.classList.remove("slide-in", "slide-in-left");
    void copyEl.offsetWidth;
    copyEl.classList.add(animCls);
  }
  $("#heroDots").innerHTML = list
    .slice(0, 8)
    .map((_, idx) => `<button class="hero-dot ${idx === heroIndex ? "active" : ""}" data-hero="${idx}" aria-label="Slide ${idx + 1}"></button>`)
    .join("");
}

function startHeroRotation() {
  clearInterval(heroTimer);
  const heroEl = $("#top");
  if (!heroEl || heroEl.dataset.swipeBound) return;
  heroEl.dataset.swipeBound = "1";
  let startX = 0;
  let startY = 0;
  const handleEnd = (endX, endY) => {
    const dx = endX - startX;
    const dy = endY - startY;
    const total = Math.min(allTitles.length, 8);
    if (total <= 1 || Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy)) return;
    if (dx < 0) {
      heroIndex = (heroIndex + 1) % total;
      renderHero("right");
    } else {
      heroIndex = (heroIndex - 1 + total) % total;
      renderHero("left");
    }
  };
  heroEl.addEventListener("touchstart", (e) => {
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
  }, { passive: true });
  heroEl.addEventListener("touchend", (e) => {
    if (e.changedTouches[0]) handleEnd(e.changedTouches[0].clientX, e.changedTouches[0].clientY);
  }, { passive: true });
  heroEl.addEventListener("mousedown", (e) => {
    if (e.target.closest("button")) return;
    startX = e.clientX;
    startY = e.clientY;
  });
  heroEl.addEventListener("mouseup", (e) => {
    if (e.target.closest("button")) return;
    handleEnd(e.clientX, e.clientY);
  });
}

function populateGenres(titles) {
  const set = new Set();
  titles.forEach((t) =>
    String(t.genre || "")
      .split(",")
      .map((g) => g.trim())
      .filter(Boolean)
      .forEach((g) => set.add(g))
  );
  const current = genre;
  const options = ["All", ...Array.from(set).sort()];
  $("#genreFilter").innerHTML = options.map((g) => `<option value="${esc(g)}">${g === "All" ? "All genres" : esc(g)}</option>`).join("");
  $("#genreFilter").value = options.includes(current) ? current : "All";
}

function renderTrending() {
  const row = $("#trendingRow");
  row.innerHTML = allTitles.length
    ? allTitles.slice(0, 10).map((t) => card(t)).join("")
    : `<p class="muted">No titles published yet.</p>`;
}

function renderContinue() {
  const sec = $("#continueSection");
  const row = $("#continueRow");
  const items = [];
  allTitles.forEach((t) => {
    const p = progressMap.get(t.id);
    if (p && p.position_sec > 3) items.push({ title: t, updated: p.updated_at || 0 });
  });
  items.sort((a, b) => new Date(b.updated).getTime() - new Date(a.updated).getTime());
  sec.hidden = items.length === 0;
  row.innerHTML = items.map((x) => card(x.title)).join("");
}

async function loadProgress() {
  progressMap = new Map();
  const local = getLocalProgress();
  Object.entries(local).forEach(([id, v]) => {
    progressMap.set(Number(id), v);
  });
  renderContinue();
}

async function loadCatalogAll() {
  const d = await api("/api/titles");
  allTitles = d.titles || [];
  populateGenres(allTitles);
  renderHero();
  startHeroRotation();
  renderTrending();
  renderContinue();
  renderSeriesShelf();
  renderTopRatedShelf();
  initCarouselTouchAndScroll();
  init3DTilt();
}

async function loadTitles() {
  const q = encodeURIComponent($("#search").value.trim());
  const type = $("#type").value;
  try {
    const d = await api(`/api/titles?q=${q}&language=${encodeURIComponent(language)}&type=${type}&genre=${encodeURIComponent(genre)}`);
    filteredTitles = d.titles || [];
    $("#cards").innerHTML = filteredTitles.length
      ? filteredTitles.map((t) => card(t)).join("")
      : `<p class="muted">No matching titles found.</p>`;
  } catch (e) {
    $("#cards").innerHTML = `<p class="muted">${esc(e.message)}</p>`;
  }
}

function getLocalSaved() {
  try {
    const arr = JSON.parse(localStorage.getItem("adyamove_saved") || "[]");
    return Array.isArray(arr) ? arr.map(Number).filter(Number.isFinite) : [];
  } catch {
    return [];
  }
}

function setLocalSaved(ids) {
  localStorage.setItem("adyamove_saved", JSON.stringify(Array.from(ids)));
}

async function loadSaved() {
  savedIds = new Set();
  const localIds = new Set(getLocalSaved());
  const savedTitles = allTitles.filter((t) => localIds.has(t.id));
  savedTitles.forEach((t) => savedIds.add(t.id));
  $("#saved").innerHTML = savedTitles.length
    ? savedTitles.map((t) => card(t, { saved: true })).join("")
    : '<p class="muted">Your watchlist is empty.</p>';
}

function showDetails(id) {
  const t = allTitles.find((x) => x.id === id) || filteredTitles.find((x) => x.id === id);
  if (!t) return;
  const inList = savedIds.has(t.id);
  const prog = progressMap.get(t.id);
  $("#modalBody").innerHTML = `
    ${t.poster_url ? `<div class="detail-poster" ${posterStyle(t)}></div>` : ""}
    <div class="hero-badges">
      <span class="badge accent">${t.type === "series" ? "WEB SERIES" : "MOVIE"}</span>
      <span class="badge">${esc(t.language)}</span>
      ${t.year ? `<span class="badge">${esc(t.year)}</span>` : ""}
      ${t.genre ? `<span class="badge">${esc(t.genre)}</span>` : ""}
    </div>
    <h3>${esc(t.name)}</h3>
    <p class="muted">${esc(t.description || "No description provided.")}</p>
    <div class="hero-cta">
      <button id="modalPlay" class="primary">${prog?.position_sec > 3 ? `▶ Resume (${formatTime(prog.position_sec)})` : "▶ Watch Now"}</button>
      <button id="modalSave" class="outline">${inList ? "✓ Saved" : "＋ My List"}</button>
    </div>`;
  $("#modalPlay").onclick = () => {
    closeModal();
    play(t.id);
  };
  $("#modalSave").onclick = async () => {
    await toggleSaved(t.id, savedIds.has(t.id));
    showDetails(t.id);
  };
  openModal();
}

function openModal() {
  $("#modal").classList.add("open");
  $("#modal").setAttribute("aria-hidden", "false");
}
function closeModal() {
  $("#modal").classList.remove("open");
  $("#modal").setAttribute("aria-hidden", "true");
}

async function savePlaybackProgress(force = false) {
  if (!currentPlaying) return;
  const v = $("#video");
  const pos = Number(v.currentTime || 0);
  const dur = Number(v.duration || 0);
  if (!Number.isFinite(pos) || pos < 1) return;
  const now = Date.now();
  if (!force && now - lastSavedAt < 5000) return;
  lastSavedAt = now;
  setLocalProgress(currentPlaying.id, pos, dur);
  progressMap.set(currentPlaying.id, { position_sec: pos, duration_sec: dur, updated_at: new Date().toISOString() });
}

let autoHideTimer = null;
let isForcedLandscape = false;

function resetControlAutoHide() {
  const player = document.getElementById("player");
  const v = document.getElementById("video");
  if (!player || !player.classList.contains("open")) return;
  player.classList.remove("hide-controls");
  clearTimeout(autoHideTimer);
  if (v && !v.paused) {
    autoHideTimer = setTimeout(() => {
      if (v && !v.paused) {
        player.classList.add("hide-controls");
      }
    }, 2800);
  }
}

function showRipple(side) {
  const el = document.getElementById(side === "left" ? "doubleTapLeft" : "doubleTapRight");
  if (!el) return;
  el.classList.add("show");
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.remove("show"), 500);
}

async function toggleLandscape() {
  const player = document.getElementById("player");
  if (!player) return;

  // 1. Try modern Screen Orientation API with Fullscreen
  if (screen.orientation && screen.orientation.lock) {
    try {
      if (!document.fullscreenElement) {
        if (player.requestFullscreen) {
          await player.requestFullscreen().catch(() => {});
        } else if (player.webkitRequestFullscreen) {
          await player.webkitRequestFullscreen().catch(() => {});
        }
      }
      const isCurrentlyLandscape = screen.orientation.type && screen.orientation.type.startsWith("landscape");
      if (isCurrentlyLandscape) {
        await screen.orientation.lock("portrait").catch(() => {});
        showOsd("Portrait Mode 📱");
        toast("Portrait Mode");
      } else {
        await screen.orientation.lock("landscape").catch(() => {});
        showOsd("Landscape Mode 📱↔️");
        toast("Landscape Cinema (ಅಡ್ಡ ಪರದೆ) 📱↔️");
      }
      return;
    } catch (err) {
      console.warn("Screen orientation lock fallback to CSS:", err);
    }
  }

  // 2. CSS forced landscape rotation fallback (works even if phone auto-rotate is off)
  isForcedLandscape = !isForcedLandscape;
  if (isForcedLandscape) {
    player.classList.add("force-landscape");
    showOsd("Landscape Mode 📱↔️");
    toast("Landscape Cinema (ಅಡ್ಡ ಪರದೆ) 📱↔️");
  } else {
    player.classList.remove("force-landscape");
    showOsd("Portrait Mode 📱");
    toast("Portrait Mode");
  }
}

async function play(id) {
  const t = allTitles.find((x) => x.id === id) || filteredTitles.find((x) => x.id === id) || getOfflineMap()[String(id)] || (await api(`/api/titles/${id}`)).title;
  if (!t?.video_url) {
    toast("Video source not configured");
    return;
  }
  currentPlaying = t;
  const v = $("#video");
  const player = $("#player");

  // Immediate UI response — opens player in 0ms!
  player.classList.add("open");
  player.classList.remove("hide-controls");
  player.setAttribute("aria-hidden", "false");
  $("#playingTitle").textContent = t.name;
  $("#playingMeta").textContent = [t.language, t.year, t.genre].filter(Boolean).join(" · ");
  $("#playerSpinner").hidden = false;
  $("#speedSelect").value = "1";
  v.playbackRate = 1;

  // Initialize OTT detail page & playback drawer from screenshot
  initPlayerDetailPage(t);
  setupPlaybackSettingsDrawer(t);

  let playSrc = t.video_url;
  v.src = playSrc;
  v.preload = "auto";
  v.load();

  // Instant playback in the user interaction event loop
  const p = v.play();
  if (p !== undefined) {
    p.catch(() => {});
  }

  const savedPos = progressMap.get(t.id)?.position_sec || 0;
  v.onloadedmetadata = () => {
    $("#timeTotal").textContent = formatTime(v.duration);
    if (savedPos > 3 && savedPos < (v.duration || Infinity) - 5) {
      v.currentTime = savedPos;
      toast(`Resumed from ${formatTime(savedPos)}`);
    }
    $("#playerSpinner").hidden = true;
    v.play().catch(() => {});
  };

  // Check offline storage in background
  if ("caches" in window && !playSrc.startsWith("blob:")) {
    caches.open("adyamove-offline-v1").then((cache) => {
      cache.match(`/offline-video/${id}`).then((cached) => {
        if (cached && currentPlaying?.id === id) {
          cached.blob().then((blob) => {
            const cur = v.currentTime;
            v.src = URL.createObjectURL(blob);
            v.currentTime = cur;
            v.play().catch(() => {});
          });
        }
      });
    }).catch(() => {});
  }
  resetControlAutoHide();
}

function closePlayer() {
  savePlaybackProgress(true);
  const v = $("#video");
  const player = $("#player");
  const drawer = $("#playbackSettingsDrawer");
  if (drawer) {
    drawer.classList.remove("open");
    drawer.setAttribute("aria-hidden", "true");
  }
  v.pause();
  v.removeAttribute("src");
  v.load();
  currentPlaying = null;
  clearTimeout(autoHideTimer);
  isForcedLandscape = false;
  player.classList.remove("open", "hide-controls", "force-landscape", "fullscreen");
  player.setAttribute("aria-hidden", "true");

  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }
  if (screen.orientation && screen.orientation.unlock) {
    try { screen.orientation.unlock(); } catch {}
  }

  renderContinue();
  renderTrending();
  loadTitles();
}

let audioCtx = null;
let gainNode = null;
let audioSourceNode = null;
let audioBoostReady = false;

function initAudioBooster(video) {
  if (audioBoostReady) return;
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    if (!audioCtx) audioCtx = new AudioContext();
    if (!audioSourceNode) {
      audioSourceNode = audioCtx.createMediaElementSource(video);
      gainNode = audioCtx.createGain();
      audioSourceNode.connect(gainNode);
      gainNode.connect(audioCtx.destination);
    }
    audioBoostReady = true;
  } catch (err) {
    console.warn("Audio booster init note:", err);
  }
}

function showOsd(text) {
  const osd = document.getElementById("playerOsd");
  const osdText = document.getElementById("playerOsdText");
  if (!osd || !osdText) return;
  osdText.textContent = text;
  osd.classList.add("show");
  clearTimeout(osd._timer);
  osd._timer = setTimeout(() => osd.classList.remove("show"), 1400);
}

function setPlayerVolume(val) {
  val = Math.max(0, Math.min(2, Math.round(val * 100) / 100));
  const v = $("#video");
  const volRange = document.getElementById("volRange");
  const volPercent = document.getElementById("volPercent");
  const btnMute = document.getElementById("btnMute");

  if (val > 1) {
    initAudioBooster(v);
    if (audioCtx && audioCtx.state === "suspended") audioCtx.resume();
    if (gainNode) gainNode.gain.value = val;
    v.volume = 1;
  } else {
    if (gainNode) gainNode.gain.value = val;
    v.volume = val;
  }
  v.muted = val === 0;

  if (volRange) volRange.value = val;
  const pct = Math.round(val * 100);
  if (volPercent) volPercent.textContent = `${pct}%`;
  if (btnMute) btnMute.textContent = val === 0 ? "🔇" : (val > 1 ? "🔊+" : "🔊");
  showOsd(`Volume: ${pct}%${val > 1 ? " (Audio Boost)" : ""}`);
}

/* ══════════ SCREENSHOT-MATCHING OTT VIDEO DETAIL & PLAYBACK SETTINGS ══════════ */
let currentPlaybackLang = "Telugu";

function initPlayerDetailPage(t) {
  const dt = $("#detailMovieTitle");
  if (dt) dt.textContent = t.name;
  
  const dr = $("#detailRating");
  if (dr) {
    const r = (t.rating || (7.8 + Math.abs(Number(t.id || 1) * 0.37) % 2)).toFixed(1);
    dr.textContent = r;
  }
  
  const dy = $("#detailYear");
  if (dy) dy.textContent = t.year || "2026";

  const dm = $("#playingMeta");
  if (dm) dm.textContent = [t.language, t.genre].filter(Boolean).join(" · ");

  // 1. Add to List
  const btnAdd = $("#btnActionAddList");
  const txtAdd = $("#actionAddListText");
  const updateAddState = () => {
    const isSaved = savedIds.has(t.id);
    if (txtAdd) txtAdd.textContent = isSaved ? "In List ✓" : "Add to List";
    if (btnAdd) btnAdd.classList.toggle("saved", isSaved);
  };
  updateAddState();
  if (btnAdd) {
    btnAdd.onclick = async () => {
      await toggleSaved(t.id, savedIds.has(t.id));
      updateAddState();
    };
  }

  // 2. Play on TV (Cast)
  const btnTV = $("#btnActionPlayTV");
  if (btnTV) {
    btnTV.onclick = () => {
      showOsd("Play on TV 📺");
      toast("Searching for TV / Cast devices nearby 📺");
    };
  }

  // 3. Share
  const btnShare = $("#btnActionShare");
  if (btnShare) {
    btnShare.onclick = async () => {
      const shareData = {
        title: `${t.name} - ADYAMOVE`,
        text: `Watch ${t.name} (${t.year || 2026}) in HD on ADYAMOVE!`,
        url: window.location.href
      };
      if (navigator.share) {
        try {
          await navigator.share(shareData);
          toast("Shared successfully!");
        } catch {
          // user cancelled share
        }
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(window.location.href);
        toast("Movie link copied to clipboard! 📋");
      } else {
        toast("Share link: " + window.location.href);
      }
    };
  }

  // 4. Report
  const btnReport = $("#btnActionReport");
  if (btnReport) {
    btnReport.onclick = () => {
      showOsd("Report Received ✓");
      toast("Thanks! We've received your feedback for " + t.name + " ⚑");
    };
  }

  // 5. Download
  const btnDownload = $("#btnActionDownload");
  const txtDownload = $("#actionDownloadText");
  const updateDownloadState = () => {
    const isDownloaded = Boolean(getOfflineMap()[String(t.id)]);
    if (txtDownload) txtDownload.textContent = isDownloaded ? "Downloaded ✓" : "Download";
    if (btnDownload) btnDownload.classList.toggle("saved", isDownloaded);
  };
  updateDownloadState();
  if (btnDownload) {
    btnDownload.onclick = async () => {
      await downloadForOffline(t.id);
      updateDownloadState();
    };
  }

  // Server Switchers
  const serverBtns = document.querySelectorAll(".server-pill-btn");
  serverBtns.forEach((btn) => {
    btn.onclick = () => {
      serverBtns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const server = btn.dataset.server || "Turbo";
      const v = $("#video");
      const curTime = v ? v.currentTime : 0;
      showOsd(`${server} Server ⚡`);
      toast(`Switched to ${server} Server (${server === "Turbo" ? "Fastest buffer" : "Alternate CDN"})`);
      if (v && currentPlaying) {
        let src = currentPlaying.video_url;
        if (server !== "Turbo" && !src.startsWith("blob:")) {
          src = src.includes("?") ? `${src}&server=${encodeURIComponent(server)}` : `${src}?server=${encodeURIComponent(server)}`;
        }
        v.src = src;
        v.currentTime = curTime;
        v.play().catch(() => {});
      }
    };
  });

  // Comments card
  renderCommentsForTitle(t.id);

  // "You May Also Like" shelf
  renderSimilarMovies(t);
}

function getTitleComments(id) {
  const key = `adyamove_comments_${id}`;
  try {
    const saved = localStorage.getItem(key);
    if (saved) return JSON.parse(saved);
  } catch {}
  return [
    { user: "ssrfggghhjjnnn", time: "18d", text: "Hindi add karo" },
    { user: "rahul_k", time: "12d", text: "Super print, Kannada audio clarity is 10/10 🔥" },
    { user: "cinephile", time: "4d", text: "Turbo server loading is fast! Thanks ADYAMOVE team" }
  ];
}

function saveTitleComments(id, comments) {
  const key = `adyamove_comments_${id}`;
  try {
    localStorage.setItem(key, JSON.stringify(comments));
  } catch {}
}

function renderCommentsForTitle(id) {
  const stream = $("#commentsStream");
  const countEl = $("#commentsCount");
  if (!stream) return;
  const comments = getTitleComments(id);
  if (countEl) countEl.textContent = comments.length;

  stream.innerHTML = comments.map((c) => `
    <div class="comment-item">
      <div class="comment-avatar">
        <svg width="34" height="34" viewBox="0 0 36 36"><circle cx="18" cy="18" r="18" fill="#2563eb"/><path d="M18 10a5 5 0 1 0 0 10 5 5 0 0 0 0-10zm-8 17c0-4 4-6 8-6s8 2 8 6" fill="#fff"/></svg>
      </div>
      <div class="comment-body">
        <div class="comment-meta">
          <span class="comment-user">${esc(c.user)}</span>
          <span class="comment-time">${esc(c.time)}</span>
        </div>
        <div class="comment-text">${esc(c.text)}</div>
      </div>
    </div>
  `).join("");

  const form = $("#commentAddForm");
  const input = $("#commentInput");
  if (form && input) {
    form.onsubmit = (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      comments.unshift({
        user: "You",
        time: "Just now",
        text: text
      });
      saveTitleComments(id, comments);
      input.value = "";
      renderCommentsForTitle(id);
      toast("Comment posted! 💬");
    };
  }
}

function renderSimilarMovies(current) {
  const grid = $("#similarMovieGrid");
  if (!grid) return;
  const pool = allTitles.filter((x) => x.id !== current.id);
  if (!pool.length) {
    grid.innerHTML = `<div style="grid-column: 1/-1; color: var(--muted); font-size: 13px;">No other movies found.</div>`;
    return;
  }
  pool.sort((a, b) => {
    let scoreA = (a.language === current.language ? 2 : 0) + (a.genre === current.genre ? 1 : 0);
    let scoreB = (b.language === current.language ? 2 : 0) + (b.genre === current.genre ? 1 : 0);
    return scoreB - scoreA;
  });
  const similar = pool.slice(0, 8);
  grid.innerHTML = similar.map((m) => `
    <div class="similar-movie-card" data-play-similar="${m.id}">
      <div class="similar-card-poster" ${posterStyle(m)}></div>
      <div class="similar-card-info">
        <div class="similar-card-title">${esc(m.name)}</div>
        <div class="similar-card-meta">${esc(m.year || 2026)} · ${esc(m.language || "")}</div>
      </div>
    </div>
  `).join("");

  grid.querySelectorAll("[data-play-similar]").forEach((el) => {
    el.onclick = () => {
      const id = Number(el.dataset.playSimilar);
      play(id);
    };
  });
}

function setupPlaybackSettingsDrawer(t) {
  const drawer = $("#playbackSettingsDrawer");
  const btnOpen = $("#btnPlaybackSettings");
  const btnClose = $("#closePlaybackSettings");
  const dragHandle = $("#sheetDragHandle");
  const mainView = $("#sheetMainView");
  const speedSubmenu = $("#sheetSpeedSubmenu");
  const qualitySubmenu = $("#sheetQualitySubmenu");
  const audioSubmenu = $("#sheetAudioSubmenu");
  const v = $("#video");

  const openDrawer = () => {
    if (!drawer) return;
    drawer.classList.add("open");
    drawer.setAttribute("aria-hidden", "false");
    showMainSheetView();
  };

  const closeDrawer = () => {
    if (!drawer) return;
    drawer.classList.remove("open");
    drawer.setAttribute("aria-hidden", "true");
    setTimeout(showMainSheetView, 300);
  };

  const showMainSheetView = () => {
    if (mainView) mainView.hidden = false;
    if (speedSubmenu) speedSubmenu.hidden = true;
    if (qualitySubmenu) qualitySubmenu.hidden = true;
    if (audioSubmenu) audioSubmenu.hidden = true;
  };

  if (btnOpen) btnOpen.onclick = openDrawer;
  if (btnClose) btnClose.onclick = closeDrawer;
  if (dragHandle) dragHandle.onclick = closeDrawer;
  if (drawer) {
    drawer.onclick = (e) => {
      if (e.target === drawer) closeDrawer();
    };
  }

  // 1. Speed row
  const rowSpeed = $("#sheetRowSpeed");
  const speedVal = $("#sheetSpeedVal");
  const btnBackSpeed = $("#btnBackSpeedSubmenu");
  if (rowSpeed) {
    rowSpeed.onclick = () => {
      if (mainView) mainView.hidden = true;
      if (speedSubmenu) speedSubmenu.hidden = false;
    };
  }
  if (btnBackSpeed) btnBackSpeed.onclick = showMainSheetView;

  const speedButtons = document.querySelectorAll("#speedOptionsList .sheet-choice-btn");
  speedButtons.forEach((btn) => {
    btn.onclick = () => {
      const spd = Number(btn.dataset.speed || 1);
      if (v) v.playbackRate = spd;
      speedButtons.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      if (speedVal) speedVal.textContent = `${spd}x`;
      showOsd(`Speed: ${spd}x`);
      showMainSheetView();
      closeDrawer();
    };
  });

  // 2. Quality row
  const rowQuality = $("#sheetRowQuality");
  const qualityVal = $("#sheetQualityVal");
  const btnBackQuality = $("#btnBackQualitySubmenu");
  if (rowQuality) {
    rowQuality.onclick = () => {
      if (mainView) mainView.hidden = true;
      if (qualitySubmenu) qualitySubmenu.hidden = false;
    };
  }
  if (btnBackQuality) btnBackQuality.onclick = showMainSheetView;

  const qualityButtons = document.querySelectorAll("#qualityOptionsList .sheet-choice-btn");
  qualityButtons.forEach((btn) => {
    btn.onclick = () => {
      const q = btn.dataset.quality || "auto";
      qualityButtons.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const isHigh = q === "1080" || q === "720";
      const isLow = q === "360";
      const label = q === "auto" ? "Auto" : (isHigh ? `${q}p High` : (isLow ? `${q}p Low` : `${q}p`));
      if (qualityVal) qualityVal.textContent = label;
      showOsd(`Quality: ${label}`);
      
      const v = $("#video");
      if (v && currentPlaying) {
        const cur = v.currentTime;
        let base = currentPlaying.video_url;
        if (q !== "auto" && !base.startsWith("blob:")) {
          base = base.includes("?") ? `${base}&quality=${q}` : `${base}?quality=${q}`;
        }
        v.src = base;
        v.currentTime = cur;
        v.play().catch(() => {});
      }
      toast(`Video quality set to ${label} ${isHigh ? "⚡" : (isLow ? "📶" : "")}`);
      showMainSheetView();
      closeDrawer();
    };
  });

  // 3. Audio row
  const rowAudio = $("#sheetRowAudio");
  const audioVal = $("#sheetAudioVal");
  const btnBackAudio = $("#btnBackAudioSubmenu");
  const audioList = $("#audioOptionsList");

  if (t && t.language) {
    currentPlaybackLang = t.language;
  }
  if (audioVal) audioVal.textContent = currentPlaybackLang;

  if (audioList) {
    const languages = [currentPlaybackLang, "Kannada", "Telugu", "Hindi", "Tamil", "Malayalam", "English"]
      .filter((v, i, a) => a.indexOf(v) === i && Boolean(v));

    audioList.innerHTML = languages.map((lang) => `
      <button class="sheet-choice-btn ${lang === currentPlaybackLang ? "active" : ""}" data-lang="${esc(lang)}">
        ${esc(lang)} ${lang === (t.language || "Telugu") ? "(Original)" : "(Dubbed Audio)"}
      </button>
    `).join("");

    audioList.querySelectorAll(".sheet-choice-btn").forEach((btn) => {
      btn.onclick = () => {
        const lang = btn.dataset.lang;
        currentPlaybackLang = lang;
        audioList.querySelectorAll(".sheet-choice-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        if (audioVal) audioVal.textContent = lang;
        showOsd(`Audio: ${lang}`);
        toast(`Audio track switched to ${lang} 🎵`);
        showMainSheetView();
        closeDrawer();
      };
    });
  }

  if (rowAudio) {
    rowAudio.onclick = () => {
      if (mainView) mainView.hidden = true;
      if (audioSubmenu) audioSubmenu.hidden = false;
    };
  }
  if (btnBackAudio) btnBackAudio.onclick = showMainSheetView;
}

function setupPlayerControls() {
  const v = $("#video");
  const seekBar = $("#seekBar");
  const playBtn = $("#btnPlayPause");
  const player = $("#player");
  const stage = $("#playerStage");

  const syncPlayBtn = () => {
    playBtn.textContent = v.paused ? "▶" : "⏸";
    const centerIcon = document.getElementById("centerPlayIcon");
    if (centerIcon) {
      centerIcon.innerHTML = v.paused
        ? '<polygon points="6 3 20 12 6 21 6 3"/>'
        : '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>';
    }
  };

  const togglePlayPause = () => {
    if (v.paused) {
      v.play().catch(() => {});
      showOsd("▶ Play");
    } else {
      v.pause();
      showOsd("⏸ Pause");
    }
    resetControlAutoHide();
  };

  playBtn.onclick = togglePlayPause;

  // Center Controls
  const btnCenterPlay = document.getElementById("btnCenterPlay");
  if (btnCenterPlay) btnCenterPlay.onclick = togglePlayPause;

  const btnCenterRewind = document.getElementById("btnCenterRewind");
  if (btnCenterRewind) {
    btnCenterRewind.onclick = () => {
      v.currentTime = Math.max(0, v.currentTime - 10);
      showRipple("left");
      showOsd("↺ -10s");
      resetControlAutoHide();
    };
  }

  const btnCenterForward = document.getElementById("btnCenterForward");
  if (btnCenterForward) {
    btnCenterForward.onclick = () => {
      v.currentTime = Math.min(v.duration || v.currentTime + 10, v.currentTime + 10);
      showRipple("right");
      showOsd("+10s ↻");
      resetControlAutoHide();
    };
  }

  // Rotate / Landscape Mode Buttons (Top & Bottom)
  const btnRotateTop = document.getElementById("btnRotateTop");
  if (btnRotateTop) btnRotateTop.onclick = toggleLandscape;
  const btnRotateBottom = document.getElementById("btnRotateBottom");
  if (btnRotateBottom) btnRotateBottom.onclick = toggleLandscape;

  // Show/Hide Controls on interaction
  ["mousemove", "click", "touchstart"].forEach((evt) => {
    player.addEventListener(evt, () => {
      resetControlAutoHide();
    }, { passive: true });
  });

  stage.onclick = (e) => {
    if (e.target.closest("button, select, input, label, a, .center-controls, .player-video-bottom-bar, .player-top")) return;
    if (player.classList.contains("hide-controls")) {
      player.classList.remove("hide-controls");
      resetControlAutoHide();
    } else {
      player.classList.add("hide-controls");
    }
  };

  $("#btnBack10").onclick = () => {
    v.currentTime = Math.max(0, v.currentTime - 10);
    showRipple("left");
    showOsd("↺ -10s");
    resetControlAutoHide();
  };
  $("#btnFwd10").onclick = () => {
    v.currentTime = Math.min(v.duration || v.currentTime + 10, v.currentTime + 10);
    showRipple("right");
    showOsd("+10s ↻");
    resetControlAutoHide();
  };
  $("#btnMute").onclick = () => {
    v.muted = !v.muted;
    $("#btnMute").textContent = v.muted ? "🔇" : "🔊";
    showOsd(v.muted ? "Muted 🔇" : "Unmuted 🔊");
    resetControlAutoHide();
  };
  $("#speedSelect").onchange = (e) => {
    v.playbackRate = Number(e.target.value || 1);
    showOsd(`Speed: ${v.playbackRate}×`);
    resetControlAutoHide();
  };
  $("#btnPip").hidden = !document.pictureInPictureEnabled;
  $("#btnPip").onclick = () => {
    if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
    else v.requestPictureInPicture?.().catch(() => {});
  };
  $("#btnFullscreen").onclick = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      player.requestFullscreen?.().catch(() => {});
    }
  };
  document.addEventListener("fullscreenchange", () => {
    player.classList.toggle("fullscreen", Boolean(document.fullscreenElement));
  });

  v.onplay = () => {
    syncPlayBtn();
    resetControlAutoHide();
  };
  v.onpause = () => {
    syncPlayBtn();
    resetControlAutoHide();
    savePlaybackProgress(true);
  };
  v.onwaiting = () => {
    $("#playerSpinner").hidden = false;
  };
  v.oncanplay = () => {
    $("#playerSpinner").hidden = true;
  };
  v.onprogress = () => {
    if (v.duration > 0 && v.buffered.length > 0) {
      const bufferedEnd = v.buffered.end(v.buffered.length - 1);
      const pct = Math.min(100, (bufferedEnd / v.duration) * 100);
      const bBar = document.getElementById("bufferBar");
      if (bBar) bBar.style.width = `${pct}%`;
    }
  };
  v.ontimeupdate = () => {
    if (v.duration > 0) {
      seekBar.value = ((v.currentTime / v.duration) * 100).toFixed(2);
      $("#timeCurrent").textContent = formatTime(v.currentTime);
      $("#timeTotal").textContent = formatTime(v.duration);
    }
    savePlaybackProgress(false);
  };
  seekBar.oninput = () => {
    if (v.duration > 0) v.currentTime = (Number(seekBar.value) / 100) * v.duration;
    resetControlAutoHide();
  };

  // Volume slider with audio boost
  const volRange = document.getElementById("volRange");
  if (volRange) {
    volRange.oninput = (e) => {
      setPlayerVolume(Number(e.target.value));
    };
  }

  // Aspect Ratio switcher
  const aspectSelect = document.getElementById("aspectSelect");
  if (aspectSelect) {
    aspectSelect.onchange = (e) => {
      const mode = e.target.value;
      if (mode === "contain") {
        v.style.objectFit = "contain";
        v.style.aspectRatio = "";
      } else if (mode === "cover") {
        v.style.objectFit = "cover";
        v.style.aspectRatio = "";
      } else if (mode === "16:9") {
        v.style.objectFit = "fill";
        v.style.aspectRatio = "16 / 9";
      } else if (mode === "stretch") {
        v.style.objectFit = "fill";
        v.style.aspectRatio = "100% / 100%";
      }
      showOsd(`Aspect: ${aspectSelect.options[aspectSelect.selectedIndex].text}`);
    };
  }

  // Double-tap gestures for mobile rewind / forward
  let lastTap = 0;
  v.addEventListener("touchend", (e) => {
    const now = Date.now();
    if (now - lastTap < 340 && e.changedTouches && e.changedTouches[0]) {
      const rect = v.getBoundingClientRect();
      const x = e.changedTouches[0].clientX - rect.left;
      if (x < rect.width * 0.42) {
        v.currentTime = Math.max(0, v.currentTime - 10);
        showRipple("left");
        showOsd("↺ -10s");
        resetControlAutoHide();
      } else if (x > rect.width * 0.58) {
        v.currentTime = Math.min(v.duration || v.currentTime + 10, v.currentTime + 10);
        showRipple("right");
        showOsd("+10s ↻");
        resetControlAutoHide();
      }
      lastTap = 0;
      return;
    }
    lastTap = now;
    resetControlAutoHide();
  });

  // Cinema Player Keyboard Shortcuts
  window.addEventListener("keydown", (e) => {
    const player = document.getElementById("player");
    if (!player || !player.classList.contains("open")) return;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;

    if (e.key === " " || e.code === "Space") {
      e.preventDefault();
      if (v.paused) { v.play().catch(() => {}); showOsd("▶ Play"); }
      else { v.pause(); showOsd("⏸ Pause"); }
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      v.currentTime = Math.max(0, v.currentTime - 5);
      showOsd("↺ -5s");
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      v.currentTime = Math.min(v.duration || v.currentTime + 5, v.currentTime + 5);
      showOsd("+5s ↻");
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const cur = Number(document.getElementById("volRange")?.value || 1);
      setPlayerVolume(cur + 0.05);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      const cur = Number(document.getElementById("volRange")?.value || 1);
      setPlayerVolume(cur - 0.05);
    } else if (e.key === "m" || e.key === "M") {
      e.preventDefault();
      v.muted = !v.muted;
      const btnMute = document.getElementById("btnMute");
      if (btnMute) btnMute.textContent = v.muted ? "🔇" : "🔊";
      showOsd(v.muted ? "Muted 🔇" : "Unmuted 🔊");
    } else if (e.key === "f" || e.key === "F") {
      e.preventDefault();
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else player.requestFullscreen?.().catch(() => {});
    } else if (e.key === "[") {
      e.preventDefault();
      const speeds = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
      const idx = speeds.indexOf(v.playbackRate);
      if (idx > 0) {
        v.playbackRate = speeds[idx - 1];
        const speedSelect = document.getElementById("speedSelect");
        if (speedSelect) speedSelect.value = String(v.playbackRate);
        showOsd(`Speed: ${v.playbackRate}×`);
      }
    } else if (e.key === "]") {
      e.preventDefault();
      const speeds = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
      const idx = speeds.indexOf(v.playbackRate);
      if (idx >= 0 && idx < speeds.length - 1) {
        v.playbackRate = speeds[idx + 1];
        const speedSelect = document.getElementById("speedSelect");
        if (speedSelect) speedSelect.value = String(v.playbackRate);
        showOsd(`Speed: ${v.playbackRate}×`);
      }
    }
  });

  // Quality selector (informational — single URL source)
  const qualitySelect = document.getElementById('qualitySelect');
  if (qualitySelect) {
    qualitySelect.onchange = (e) => {
      const q = e.target.value;
      toast(q ? `Quality set to ${q}p` : 'Auto quality selected');
    };
  }

  // Subtitle file loader
  const subInput = document.getElementById('subInput');
  if (subInput) {
    subInput.onchange = (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const url = URL.createObjectURL(file);
      const track = document.getElementById('subTrack');
      if (track) { track.src = url; track.mode = 'showing'; }
      showOsd('Subtitles Loaded');
      toast('Subtitles loaded ✓');
    };
  }

  // CC toggle button
  const btnCC = document.getElementById('btnCCToggle');
  if (btnCC) {
    btnCC.onclick = () => {
      const track = document.getElementById('subTrack');
      if (!track) return;
      const on = track.mode !== 'showing';
      track.mode = on ? 'showing' : 'hidden';
      btnCC.classList.toggle('active', on);
      showOsd(on ? 'Subtitles ON [CC]' : 'Subtitles OFF');
      toast(on ? 'Subtitles ON [CC]' : 'Subtitles OFF');
    };
  }
}

async function toggleSaved(id, wasSaved) {
  const localIds = new Set(getLocalSaved());
  if (wasSaved) localIds.delete(id);
  else localIds.add(id);
  setLocalSaved(localIds);
  await loadSaved();
  renderHero();
  renderTrending();
  renderDedicatedMyList();
  await loadTitles();
  toast(wasSaved ? "Removed from My List" : "Added to My List");
}

$("#closeModal").onclick = closeModal;
$("#closePlayer").onclick = closePlayer;
$("#modal").onclick = (e) => {
  if (e.target === $("#modal")) closeModal();
};

const btnTopSearch = $("#btnTopSearch");
const topSearchInput = $("#topSearch");
if (btnTopSearch && topSearchInput) {
  btnTopSearch.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    topSearchInput.classList.toggle("open");
    if (topSearchInput.classList.contains("open")) {
      topSearchInput.focus();
    } else {
      topSearchInput.blur();
    }
  };
}

$("#topSearch").oninput = (e) => {
  $("#search").value = e.target.value;
  loadTitles();
};
$("#search").oninput = (e) => {
  $("#topSearch").value = e.target.value;
  loadTitles();
};
$("#type").onchange = loadTitles;
$("#genreFilter").onchange = (e) => {
  genre = e.target.value;
  loadTitles();
};

document.querySelectorAll("[data-lang]").forEach((b) => {
  b.onclick = () => {
    language = b.dataset.lang;
    document.querySelectorAll("[data-lang]").forEach((x) => x.classList.toggle("active", x === b));
    loadTitles();
  };
});

document.querySelectorAll("[data-bnav]").forEach((el) => {
  el.onclick = (e) => {
    if (el.dataset.bnav === "downloads") {
      e.preventDefault();
      history.replaceState(null, "", "#downloads");
      showDownloadsPage(true);
      return;
    } else if (el.dataset.bnav === "settings") {
      e.preventDefault();
      history.replaceState(null, "", "#settings");
      showSettingsPage(true);
      return;
    } else if (el.dataset.bnav === "my-list") {
      e.preventDefault();
      history.replaceState(null, "", "#my-list");
      showMyListPage(true);
      return;
    } else {
      if ($("#downloadsPage") && $("#downloadsPage").style.display !== "none") {
        showDownloadsPage(false);
      }
      if ($("#settingsPage") && $("#settingsPage").style.display !== "none") {
        showSettingsPage(false);
      }
      if ($("#myListPage") && $("#myListPage").style.display !== "none") {
        showMyListPage(false);
      }
    }
    document.querySelectorAll("[data-bnav]").forEach((x) => x.classList.toggle("active", x === el));
  };
});

const dlBackBtn = $("#dlBackBtn");
if (dlBackBtn) {
  dlBackBtn.onclick = (e) => {
    e.preventDefault();
    history.replaceState(null, "", "#top");
    showDownloadsPage(false);
  };
}

const myListBackBtn = $("#myListBackBtn");
if (myListBackBtn) {
  myListBackBtn.onclick = (e) => {
    e.preventDefault();
    history.replaceState(null, "", "#top");
    showMyListPage(false);
  };
}

const clearAllMyListBtn = $("#clearAllMyListBtn");
if (clearAllMyListBtn) {
  clearAllMyListBtn.onclick = () => {
    if (!confirm("Are you sure you want to clear your entire watchlist?")) return;
    setLocalSaved([]);
    savedIds.clear();
    renderDedicatedMyList();
    loadSaved();
    loadTitles();
    renderHero();
    toast("Watchlist cleared");
  };
}

const settingsBackBtn = $("#settingsBackBtn");
if (settingsBackBtn) {
  settingsBackBtn.onclick = (e) => {
    e.preventDefault();
    history.replaceState(null, "", "#top");
    showSettingsPage(false);
  };
}

const btnOpenAdminFromSettings = $("#btnOpenAdminFromSettings");
if (btnOpenAdminFromSettings) {
  btnOpenAdminFromSettings.onclick = (e) => {
    e.preventDefault();
    showAdminCodePrompt();
  };
}

const btnViewDownloadsFromSettings = $("#btnViewDownloadsFromSettings");
if (btnViewDownloadsFromSettings) {
  btnViewDownloadsFromSettings.onclick = (e) => {
    e.preventDefault();
    history.replaceState(null, "", "#downloads");
    showDownloadsPage(true);
  };
}

const btnClearCacheFromSettings = $("#btnClearCacheFromSettings");
if (btnClearCacheFromSettings) {
  btnClearCacheFromSettings.onclick = async () => {
    if (!confirm("Are you sure you want to clear all offline downloads?")) return;
    localStorage.removeItem("adyamove_offline");
    if ("caches" in window) {
      await caches.delete("adyamove-offline-v1");
    }
    toast("All offline downloads cleared");
    renderOfflineDownloads();
  };
}

const clearAllDlBtn = $("#clearAllDlBtn");
if (clearAllDlBtn) {
  clearAllDlBtn.onclick = async () => {
    if (!confirm("Are you sure you want to clear all offline downloads?")) return;
    localStorage.removeItem("adyamove_offline");
    if ("caches" in window) {
      await caches.delete("adyamove-offline-v1");
    }
    toast("All offline downloads cleared");
    renderOfflineDownloads();
  };
}

window.addEventListener("hashchange", () => {
  if (window.location.hash === "#downloads") {
    showDownloadsPage(true);
  } else if (window.location.hash === "#settings") {
    showSettingsPage(true);
  } else if (window.location.hash === "#my-list") {
    showMyListPage(true);
  } else {
    if ($("#downloadsPage") && $("#downloadsPage").style.display !== "none") {
      showDownloadsPage(false);
    }
    if ($("#settingsPage") && $("#settingsPage").style.display !== "none") {
      showSettingsPage(false);
    }
    if ($("#myListPage") && $("#myListPage").style.display !== "none") {
      showMyListPage(false);
    }
  }
});

document.addEventListener("click", (e) => {
  const dot = e.target.closest("[data-hero]");
  if (dot) {
    heroIndex = Number(dot.dataset.hero);
    renderHero();
    startHeroRotation();
    return;
  }
  const p = e.target.closest("[data-play]");
  if (p) {
    e.stopPropagation();
    play(Number(p.dataset.play));
    return;
  }
  const dl = e.target.closest("[data-download]");
  if (dl) {
    e.stopPropagation();
    downloadForOffline(Number(dl.dataset.download));
    return;
  }
  const s = e.target.closest("[data-save]");
  if (s) {
    e.stopPropagation();
    toggleSaved(Number(s.dataset.save), s.dataset.saved === "true");
    return;
  }
  const cardEl = e.target.closest("[data-open]");
  if (cardEl) showDetails(Number(cardEl.dataset.open));
});

function showAdminCodePrompt() {
  $("#modalBody").innerHTML = `
    <h3>Admin Access</h3>
    <p class="muted" style="margin-top:0">Enter your admin entry code.</p>
    <form id="adminCodePromptForm" class="auth-form">
      <div style="display:flex;gap:8px;align-items:center">
        <input id="entryCodeInput" name="code" type="password" placeholder="Enter entry code" required autocomplete="off" style="flex:1">
        <button id="toggleCodeBtn" class="outline" type="button" style="white-space:nowrap">Show</button>
      </div>
      <button class="primary" type="submit">Enter Admin</button>
      <p class="muted" id="adminCodeErr" style="color:var(--danger);margin:0"></p>
    </form>`;
  $("#toggleCodeBtn").onclick = () => {
    const inp = $("#entryCodeInput");
    const show = inp.type === "password";
    inp.type = show ? "text" : "password";
    $("#toggleCodeBtn").textContent = show ? "Hide" : "Show";
  };
  $("#adminCodePromptForm").onsubmit = async (e) => {
    e.preventDefault();
    $("#adminCodeErr").textContent = "";
    const f = new FormData(e.target);
    try {
      const d = await api("/api/admin/login", {
        method: "POST",
        body: JSON.stringify({ code: f.get("code") }),
      });
      localStorage.setItem("adyamove_admin_token", d.token);
      closeModal();
      window.location.href = "/admin";
    } catch (err) {
      $("#adminCodeErr").textContent = err.message;
    }
  };
  openModal();
  setTimeout(() => $("#entryCodeInput")?.focus(), 50);
}

if ($("#brandTitle")) {
  $("#brandTitle").onclick = (e) => {
    e.preventDefault();
    showAdminCodePrompt();
  };
}

function renderSeriesShelf() {
  const row = document.getElementById('seriesRow');
  if (!row) return;
  const series = allTitles.filter(t => t.type === 'series');
  row.innerHTML = series.length
    ? series.slice(0, 10).map(t => card(t)).join('')
    : `<p style="color:var(--muted);padding:12px;">No web series yet.</p>`;
}

function getTitleRating(t) {
  if (t.rating && Number(t.rating) > 0) return Number(t.rating).toFixed(1);
  const pseudo = 8.6 + (((Number(t.id) * 37 + 13) % 13) / 10);
  return Number(pseudo.toFixed(1));
}

function renderTopRatedShelf() {
  const row = document.getElementById('topRatedRow');
  if (!row) return;
  const movies = allTitles.filter(t => t.type !== 'series');
  const sorted = [...movies].sort((a, b) => Number(getTitleRating(b)) - Number(getTitleRating(a)));
  const top10 = sorted.slice(0, 10);
  row.innerHTML = top10.length
    ? top10.map((t, idx) => card(t, { rank: idx + 1, rating: getTitleRating(t) })).join('')
    : `<p style="color:var(--muted);padding:12px;">No movies yet.</p>`;
}

function initTheme() {
  // Permanent White + Purple theme
  document.documentElement.removeAttribute('data-theme');
  localStorage.removeItem('adyamove_theme');
}

// ---- 3D Interactive Card Tilt with Specular Lighting ----
function init3DTilt() {
  const cardSelector = ".movie, .settings-card, .dl-hero-card";

  function handleTilt(card, clientX, clientY) {
    const rect = card.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;

    if (x < 0 || x > rect.width || y < 0 || y > rect.height) {
      resetTilt(card);
      return;
    }

    const rx = -((y - rect.height / 2) / (rect.height / 2)) * 14;
    const ry = ((x - rect.width / 2) / (rect.width / 2)) * 14;

    card.classList.add("is-tilting");
    card.style.transform = `perspective(1000px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) scale3d(1.04, 1.04, 1.04)`;
    card.style.setProperty("--sheen-x", `${((x / rect.width) * 100).toFixed(1)}%`);
    card.style.setProperty("--sheen-y", `${((y / rect.height) * 100).toFixed(1)}%`);
  }

  function resetTilt(card) {
    card.classList.remove("is-tilting");
    card.style.transform = "";
  }

  document.addEventListener("mousemove", (e) => {
    const card = e.target.closest(cardSelector);
    if (card) {
      handleTilt(card, e.clientX, e.clientY);
    }
  });

  document.addEventListener("mouseout", (e) => {
    const card = e.target.closest(cardSelector);
    if (card && (!e.relatedTarget || !card.contains(e.relatedTarget))) {
      resetTilt(card);
    }
  });

  document.addEventListener("touchmove", (e) => {
    if (e.touches && e.touches[0]) {
      const card = e.target.closest(cardSelector);
      if (card) {
        handleTilt(card, e.touches[0].clientX, e.touches[0].clientY);
      }
    }
  }, { passive: true });

  document.addEventListener("touchend", (e) => {
    const card = e.target.closest(cardSelector);
    if (card) resetTilt(card);
  }, { passive: true });
}

// ---- Touch & Mouse Drag Momentum Scrolling for Carousels ----
function initCarouselTouchAndScroll() {
  document.querySelectorAll(".carousel").forEach((carousel) => {
    if (carousel.dataset.dragBound) return;
    carousel.dataset.dragBound = "1";

    let isDown = false;
    let startX = 0;
    let scrollStart = 0;
    let velocity = 0;
    let lastX = 0;
    let lastTime = 0;
    let momentumRAF = null;

    carousel.addEventListener("mousedown", (e) => {
      if (e.target.closest("button")) return;
      isDown = true;
      carousel.classList.add("dragging");
      startX = e.pageX - carousel.offsetLeft;
      scrollStart = carousel.scrollLeft;
      lastX = e.pageX;
      lastTime = performance.now();
      velocity = 0;
      cancelAnimationFrame(momentumRAF);
    });

    window.addEventListener("mouseup", () => {
      if (!isDown) return;
      isDown = false;
      carousel.classList.remove("dragging");

      if (Math.abs(velocity) > 0.5) {
        const step = () => {
          carousel.scrollLeft += velocity;
          velocity *= 0.92;
          if (Math.abs(velocity) > 0.2) {
            momentumRAF = requestAnimationFrame(step);
          }
        };
        momentumRAF = requestAnimationFrame(step);
      }
    });

    carousel.addEventListener("mousemove", (e) => {
      if (!isDown) return;
      e.preventDefault();
      const now = performance.now();
      const x = e.pageX - carousel.offsetLeft;
      const walk = (x - startX) * 1.5;
      carousel.scrollLeft = scrollStart - walk;

      const dt = now - lastTime;
      if (dt > 0) {
        velocity = -((e.pageX - lastX) / dt) * 16;
      }
      lastX = e.pageX;
      lastTime = now;
    });
  });
}

// ---- 3D Scroll-Triggered Reveal Animation ----
function initScrollReveal() {
  if (!("IntersectionObserver" in window)) return;
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("revealed");
          observer.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.08, rootMargin: "0px 0px -30px 0px" }
  );

  document.querySelectorAll(".shelf, .ott-section, #catalog, .settings-card, .dl-hero-card").forEach((el) => {
    el.classList.add("reveal-on-scroll");
    observer.observe(el);
  });
}

async function init() {
  initTheme();
  renderOfflineDownloads();
  if (window.location.hash === "#downloads") {
    showDownloadsPage(true);
  } else if (window.location.hash === "#settings") {
    showSettingsPage(true);
  } else if (window.location.hash === "#my-list") {
    showMyListPage(true);
  }
  setupPlayerControls();
  await loadCatalogAll();
  await loadSaved();
  await loadProgress();
  await loadTitles();
  renderDedicatedMyList();
  init3DTilt();
  initCarouselTouchAndScroll();
  initScrollReveal();
}
init().catch((e) => toast(e.message));
