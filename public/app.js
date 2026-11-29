const $ = (s) => document.querySelector(s);
let token = localStorage.getItem("adyamove_token") || "";
let me = JSON.parse(localStorage.getItem("adyamove_user") || "null");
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
  if (token) headers.Authorization = `Bearer ${token}`;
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

function updateAccount() {
  const isAdmin = me?.role === "admin";
  if ($("#who")) $("#who").textContent = isAdmin ? `Admin: ${me.name}` : "";
  if ($("#authBtn")) $("#authBtn").textContent = isAdmin ? "Sign out" : "Admin Login";
  if ($("#bnavAuthLabel")) $("#bnavAuthLabel").textContent = isAdmin ? "Sign out" : "Admin";
  if ($("#adminNav")) $("#adminNav").hidden = !isAdmin;
  if ($("#bnavAdmin")) $("#bnavAdmin").hidden = !isAdmin;
  if ($("#admin")) $("#admin").hidden = !isAdmin;
  if ($("#themeDots")) $("#themeDots").hidden = !isAdmin;
  if (isAdmin) {
    if ($("#adminCredUsername")) $("#adminCredUsername").value = me.name || "";
    if ($("#adminCredEmail")) $("#adminCredEmail").value = me.email || "";
  }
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
function renderOfflineDownloads() {
  const row = $("#downloadsRow");
  if (!row) return;
  const items = Object.values(getOfflineMap());
  row.innerHTML = items.length
    ? items.map((t) => card(t)).join("")
    : `<p class="muted">No downloaded videos yet. Click Download on any title to watch offline.</p>`;
}

function card(t, opts = {}) {
  const prog = progressMap.get(t.id);
  const pct = prog && prog.duration_sec > 0 ? Math.min(100, Math.round((prog.position_sec / prog.duration_sec) * 100)) : 0;
  const inList = opts.saved || savedIds.has(t.id);
  const isOffline = Boolean(getOfflineMap()[String(t.id)]);
  return `
    <article class="movie" data-open="${t.id}">
      <div class="poster" ${posterStyle(t)}>
        <span class="type-tag">${t.type === "series" ? "SERIES" : "MOVIE"}</span>
        ${t.poster_url ? "" : `<strong>${esc(t.name)}</strong>`}
        ${pct > 0 ? `<div class="progress-bar-wrap"><div class="progress-bar-fill" style="width:${pct}%"></div></div>` : ""}
      </div>
      <div class="movie-info">
        <b>${esc(t.name)}</b>
        <div class="meta">${esc(t.language)}${t.year ? ` · ${esc(t.year)}` : ""}${t.genre ? ` · ${esc(t.genre)}` : ""}</div>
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
    : `<p class="muted">No titles yet. Sign in as admin to add content.</p>`;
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
  if (me) {
    try {
      const d = await api("/api/progress");
      (d.progress || []).forEach((p) => {
        progressMap.set(p.id, { position_sec: p.position_sec, duration_sec: p.duration_sec, updated_at: p.updated_at });
      });
    } catch {
      /* ignore if session expired */
    }
  }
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
  if (!me) {
    const localIds = new Set(getLocalSaved());
    const savedTitles = allTitles.filter((t) => localIds.has(t.id));
    savedTitles.forEach((t) => savedIds.add(t.id));
    $("#saved").innerHTML = savedTitles.length
      ? savedTitles.map((t) => card(t, { saved: true })).join("")
      : '<p class="muted">Your watchlist is empty.</p>';
    return;
  }
  try {
    const d = await api("/api/watchlist");
    (d.titles || []).forEach((t) => savedIds.add(t.id));
    $("#saved").innerHTML = d.titles.length
      ? d.titles.map((t) => card(t, { saved: true })).join("")
      : '<p class="muted">Your watchlist is empty.</p>';
  } catch (e) {
    $("#saved").innerHTML = `<p class="muted">${esc(e.message)}</p>`;
  }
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

function showAuth() {
  $("#modalBody").innerHTML = `
    <h3>Admin Login</h3>
    <p class="muted" style="margin-top:0">Sign in with your admin username and password.</p>
    <form id="authForm">
      <input name="username" type="text" placeholder="Admin username or email" required autocomplete="username">
      <input name="password" type="password" placeholder="Password" required autocomplete="current-password">
      <button class="primary" type="submit">Login</button>
      <p class="muted" id="authError"></p>
    </form>`;
  $("#authForm").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      const d = await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username: f.get("username"), password: f.get("password") }),
      });
      token = d.token;
      me = d.user;
      localStorage.setItem("adyamove_token", token);
      localStorage.setItem("adyamove_user", JSON.stringify(me));
      closeModal();
      updateAccount();
      await Promise.all([loadCatalogAll(), loadSaved(), loadProgress(), loadTitles()]);
      if (me?.role === "admin") loadAdmin();
      toast("Admin signed in");
    } catch (err) {
      $("#authError").textContent = err.message;
    }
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
  if (me) {
    api(`/api/progress/${currentPlaying.id}`, {
      method: "PUT",
      body: JSON.stringify({ position_sec: pos, duration_sec: dur }),
    }).catch(() => {});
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
  $("#playingTitle").textContent = t.name;
  $("#playingMeta").textContent = [t.language, t.year, t.genre].filter(Boolean).join(" · ");
  $("#playerSpinner").hidden = false;
  $("#speedSelect").value = "1";
  v.playbackRate = 1;
  let playSrc = t.video_url;
  if ("caches" in window) {
    const cache = await caches.open("adyamove-offline-v1");
    const cached = await cache.match(`/offline-video/${id}`);
    if (cached) playSrc = URL.createObjectURL(await cached.blob());
  }
  v.src = playSrc;
  $("#player").classList.add("open");
  $("#player").setAttribute("aria-hidden", "false");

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
}

function closePlayer() {
  savePlaybackProgress(true);
  const v = $("#video");
  v.pause();
  v.removeAttribute("src");
  v.load();
  currentPlaying = null;
  $("#player").classList.remove("open");
  $("#player").setAttribute("aria-hidden", "true");
  renderContinue();
  renderTrending();
  loadTitles();
}

function setupPlayerControls() {
  const v = $("#video");
  const seekBar = $("#seekBar");
  const playBtn = $("#btnPlayPause");

  const syncPlayBtn = () => {
    playBtn.textContent = v.paused ? "▶" : "⏸";
  };

  playBtn.onclick = () => (v.paused ? v.play().catch(() => {}) : v.pause());
  v.onclick = () => (v.paused ? v.play().catch(() => {}) : v.pause());
  $("#btnBack10").onclick = () => {
    v.currentTime = Math.max(0, v.currentTime - 10);
  };
  $("#btnFwd10").onclick = () => {
    v.currentTime = Math.min(v.duration || v.currentTime + 10, v.currentTime + 10);
  };
  $("#btnMute").onclick = () => {
    v.muted = !v.muted;
    $("#btnMute").textContent = v.muted ? "🔇" : "🔊";
  };
  $("#speedSelect").onchange = (e) => {
    v.playbackRate = Number(e.target.value || 1);
  };
  $("#btnPip").hidden = !document.pictureInPictureEnabled;
  $("#btnPip").onclick = () => {
    if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
    else v.requestPictureInPicture?.().catch(() => {});
  };
  $("#btnFullscreen").onclick = () => {
    const el = $("#player");
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else el.requestFullscreen?.().catch(() => {});
  };

  v.onplay = syncPlayBtn;
  v.onpause = () => {
    syncPlayBtn();
    savePlaybackProgress(true);
  };
  v.onwaiting = () => {
    $("#playerSpinner").hidden = false;
  };
  v.oncanplay = () => {
    $("#playerSpinner").hidden = true;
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
  };

  // Volume slider
  const volRange = document.getElementById('volRange');
  if (volRange) {
    volRange.oninput = (e) => {
      v.volume = Number(e.target.value);
      v.muted = v.volume === 0;
      const btnMute = document.getElementById('btnMute');
      if (btnMute) btnMute.textContent = v.volume === 0 ? '🔇' : '🔊';
    };
  }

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
      btnCC.textContent = on ? 'CC ✓' : 'CC';
      toast(on ? 'Subtitles ON' : 'Subtitles OFF');
    };
  }
}

async function toggleSaved(id, wasSaved) {
  if (!me) {
    const localIds = new Set(getLocalSaved());
    if (wasSaved) localIds.delete(id);
    else localIds.add(id);
    setLocalSaved(localIds);
    await loadSaved();
    renderHero();
    renderTrending();
    await loadTitles();
    toast(wasSaved ? "Removed from My List" : "Added to My List");
    return;
  }
  try {
    if (wasSaved) await api(`/api/watchlist/${id}`, { method: "DELETE" });
    else await api(`/api/watchlist/${id}`, { method: "POST" });
    await loadSaved();
    renderHero();
    renderTrending();
    await loadTitles();
    toast(wasSaved ? "Removed from My List" : "Added to My List");
  } catch (e) {
    toast(e.message);
  }
}

async function loadAdmin() {
  if (me?.role !== "admin") return;
  try {
    const d = await api("/api/admin/titles");
    $("#adminTitles").innerHTML =
      `<h3>Manage titles (${d.titles.length})</h3>` +
      d.titles
        .map(
          (t) => `
          <div class="admin-row">
            <div>
              <b>${esc(t.name)}</b>
              <div class="meta">${esc(t.type)} · ${esc(t.language)}${t.year ? ` · ${t.year}` : ""} · ${t.published ? "Published" : "Hidden"}</div>
            </div>
            <div class="admin-row-actions">
              <button class="outline" data-play="${t.id}">▶ Play</button>
              <button class="outline" data-toggle-pub="${t.id}" data-pub="${t.published}">${t.published ? "Unpublish" : "Publish"}</button>
              <button class="outline" data-delete="${t.id}">Delete</button>
            </div>
          </div>`
        )
        .join("");
  } catch (e) {
    toast(e.message);
  }
}

$("#authBtn").onclick = () => {
  if (me) {
    token = "";
    me = null;
    localStorage.removeItem("adyamove_token");
    localStorage.removeItem("adyamove_user");
    updateAccount();
    loadSaved();
    loadProgress();
    loadCatalogAll();
    loadTitles();
    toast("Signed out");
  } else showAuth();
};
$("#bnavAuth").onclick = () => $("#authBtn").click();
$("#closeModal").onclick = closeModal;
$("#closePlayer").onclick = closePlayer;
$("#modal").onclick = (e) => {
  if (e.target === $("#modal")) closeModal();
};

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
  el.onclick = () => {
    document.querySelectorAll("[data-bnav]").forEach((x) => x.classList.toggle("active", x === el));
  };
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
  const pub = e.target.closest("[data-toggle-pub]");
  if (pub) {
    const nextPub = pub.dataset.pub !== "1";
    api(`/api/admin/titles/${pub.dataset.togglePub}`, {
      method: "PUT",
      body: JSON.stringify({ published: nextPub }),
    })
      .then(async () => {
        toast(nextPub ? "Title published" : "Title unpublished");
        await Promise.all([loadAdmin(), loadCatalogAll(), loadTitles(), loadSaved()]);
      })
      .catch((x) => toast(x.message));
    return;
  }
  const d = e.target.closest("[data-delete]");
  if (d) {
    api(`/api/admin/titles/${d.dataset.delete}`, { method: "DELETE" })
      .then(async () => {
        toast("Title deleted");
        await Promise.all([loadAdmin(), loadCatalogAll(), loadTitles(), loadSaved(), loadProgress()]);
      })
      .catch((x) => toast(x.message));
    return;
  }
  const cardEl = e.target.closest("[data-open]");
  if (cardEl) showDetails(Number(cardEl.dataset.open));
});

$("#uploadForm").onsubmit = async (e) => {
  e.preventDefault();
  const msg = $("#uploadMsg");
  msg.textContent = "Uploading…";
  try {
    const form = new FormData(e.target);
    await api("/api/admin/titles", { method: "POST", body: form });
    e.target.reset();
    msg.textContent = "Published successfully.";
    toast("Title published");
    await Promise.all([loadAdmin(), loadCatalogAll(), loadTitles()]);
  } catch (err) {
    msg.textContent = err.message;
  }
};

if ($("#adminCredsForm")) {
  $("#adminCredsForm").onsubmit = async (e) => {
    e.preventDefault();
    const msg = $("#credsMsg");
    msg.textContent = "Saving…";
    const f = new FormData(e.target);
    try {
      const d = await api("/api/admin/credentials", {
        method: "PUT",
        body: JSON.stringify({
          username: f.get("username"),
          email: f.get("email"),
          current_password: f.get("current_password"),
          new_password: f.get("new_password"),
        }),
      });
      token = d.token;
      me = d.user;
      localStorage.setItem("adyamove_token", token);
      localStorage.setItem("adyamove_user", JSON.stringify(me));
      e.target.querySelector('[name="current_password"]').value = "";
      e.target.querySelector('[name="new_password"]').value = "";
      updateAccount();
      msg.textContent = "Admin credentials updated.";
      toast("Admin credentials updated");
    } catch (err) {
      msg.textContent = err.message;
    }
  };
}

function renderSeriesShelf() {
  const row = document.getElementById('seriesRow');
  if (!row) return;
  const series = allTitles.filter(t => t.type === 'series');
  row.innerHTML = series.length
    ? series.slice(0, 10).map(t => card(t)).join('')
    : `<p style="color:var(--muted);padding:12px;">No web series yet. Admin can add them.</p>`;
}

function initTheme() {
  // Permanent White + Purple theme
  document.documentElement.removeAttribute('data-theme');
  localStorage.removeItem('adyamove_theme');
}

async function init() {
  initTheme();
  renderOfflineDownloads();
  setupPlayerControls();
  if (token) {
    try {
      const d = await api("/api/auth/me");
      if (d.user?.role === "admin") {
        me = d.user;
        localStorage.setItem("adyamove_user", JSON.stringify(me));
      } else {
        throw new Error("Admin only");
      }
    } catch {
      token = "";
      me = null;
      localStorage.removeItem("adyamove_token");
      localStorage.removeItem("adyamove_user");
    }
  } else if (me && me.role !== "admin") {
    me = null;
    localStorage.removeItem("adyamove_user");
  }
  updateAccount();
  await loadCatalogAll();
  await loadSaved();
  await loadProgress();
  await loadTitles();
  if (me?.role === "admin") loadAdmin();
}
init().catch((e) => toast(e.message));
