const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const ADMIN_TOKEN_KEY = "adyamove_admin_token";
let token = localStorage.getItem(ADMIN_TOKEN_KEY) || "";
let adminTitles = [];
let selectedTitleIds = new Set();
let bulkSelectedFiles = [];

const esc = (s = "") =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function toast(msg) {
  const t = $("#toast");
  if (!t) return;
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), 2600);
}

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i];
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

function setUnlocked(unlocked) {
  $("#adminGate").hidden = unlocked;
  $("#adminGate").style.display = unlocked ? "none" : "flex";
  $("#adminStudio").hidden = !unlocked;
  $("#signOutBtn").hidden = !unlocked;
  if (!unlocked) {
    setTimeout(() => $("#entryCodeInput")?.focus(), 50);
  }
}

// ---- TAB SWITCHING ----
function initTabs() {
  $$(".admin-tab-btn").forEach((btn) => {
    btn.onclick = () => {
      $$(".admin-tab-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const target = btn.dataset.tab;
      $$(".tab-pane").forEach((p) => (p.style.display = "none"));
      const pane = document.getElementById(target);
      if (pane) pane.style.display = "block";

      if (target === "tabLibrary") loadAdminTitles();
      if (target === "tabSettings") loadSettings();
    };
  });
}

// ---- LOAD & RENDER TITLES ----
async function loadAdminTitles() {
  const listEl = $("#adminTitlesList");
  const q = encodeURIComponent($("#adminSearchInput")?.value.trim() || "");
  const lang = encodeURIComponent($("#adminLangFilter")?.value || "All");
  const type = encodeURIComponent($("#adminTypeFilter")?.value || "");
  const pub = encodeURIComponent($("#adminPubFilter")?.value || "");

  try {
    const d = await api(`/api/admin/titles?q=${q}&language=${lang}&type=${type}&published=${pub}`);
    adminTitles = d.titles || [];

    // Update stats chips
    if (d.stats) {
      if ($("#statTotal")) $("#statTotal").textContent = d.stats.total;
      if ($("#statMovies")) $("#statMovies").textContent = d.stats.movies;
      if ($("#statSeries")) $("#statSeries").textContent = d.stats.series;
    }

    if (!adminTitles.length) {
      listEl.innerHTML = `<div class="upload-form" style="text-align:center;padding:32px 16px"><p class="muted" style="margin:0">No matching titles found.</p></div>`;
      updateBatchBar();
      return;
    }

    listEl.innerHTML = adminTitles
      .map((t) => {
        const isChecked = selectedTitleIds.has(t.id);
        const posterSrc = t.poster_url || "/posters/default.png";
        return `
          <div class="admin-card-row" data-row-id="${t.id}">
            <input type="checkbox" class="title-select-box" data-id="${t.id}" ${isChecked ? "checked" : ""} style="cursor:pointer;width:18px;height:18px;accent-color:var(--accent)">
            <img class="admin-thumb" src="${esc(posterSrc)}" alt="${esc(t.name)}" onerror="this.src='/posters/default.png'">
            <div class="admin-info">
              <b>${esc(t.name)}</b>
              <div class="admin-badges">
                <span class="badge-pill">${esc(t.type === "series" ? "Web Series" : "Movie")}</span>
                <span class="badge-pill lang">${esc(t.language)}</span>
                ${t.year ? `<span class="badge-pill">${esc(t.year)}</span>` : ""}
                ${t.rating ? `<span class="badge-pill rating">★ ${esc(t.rating)}</span>` : ""}
                ${t.genre ? `<span class="badge-pill">${esc(t.genre)}</span>` : ""}
                <span class="badge-pill ${t.published ? "pub" : "hid"}">${t.published ? "Published ✓" : "Hidden ✕"}</span>
                ${t.source_type === "upload" ? `<span class="badge-pill">Local Video</span>` : ""}
                ${t.source_type === "cloud" ? `<span class="badge-pill" style="color:#60a5fa">Cloud S3</span>` : ""}
              </div>
            </div>
            <div class="admin-row-actions">
              <button class="outline" data-preview="${t.id}" title="Watch / Preview video stream">▶ Preview</button>
              <button class="outline" data-edit="${t.id}" title="Edit movie metadata">✏️ Edit</button>
              <button class="outline" data-toggle-pub="${t.id}" data-pub="${t.published}">
                ${t.published ? "Hide" : "Publish"}
              </button>
              <button class="outline" style="color:var(--danger);border-color:var(--danger)" data-delete="${t.id}" title="Delete title">🗑️</button>
            </div>
          </div>`;
      })
      .join("");

    updateBatchBar();
  } catch (err) {
    listEl.innerHTML = `<p class="muted" style="color:var(--danger);padding:16px">${esc(err.message)}</p>`;
  }
}

function updateBatchBar() {
  const bar = $("#batchBar");
  const count = selectedTitleIds.size;
  if (!bar) return;
  if (count > 0) {
    bar.style.display = "flex";
    $("#batchCount").textContent = count;
  } else {
    bar.style.display = "none";
  }
}

// ---- DUPLICATE DETECTION ----
let dupDebounceTimer = null;
async function checkDuplicate(title, year, language) {
  if (!title || title.trim().length < 2) {
    $("#singleDupWarning").style.display = "none";
    return;
  }
  clearTimeout(dupDebounceTimer);
  dupDebounceTimer = setTimeout(async () => {
    try {
      const q = encodeURIComponent(title.trim());
      const y = year ? `&year=${year}` : "";
      const l = language ? `&language=${encodeURIComponent(language)}` : "";
      const res = await api(`/api/admin/titles/check-duplicate?name=${q}${y}${l}`);
      const warnBox = $("#singleDupWarning");
      if (res.isDuplicate && res.duplicate) {
        $("#singleDupText").textContent = `Duplicate Alert: "${res.duplicate.name}" (${res.duplicate.year || "Year N/A"}) already exists in ${res.duplicate.language} library!`;
        warnBox.style.display = "flex";
      } else {
        warnBox.style.display = "none";
      }
    } catch {}
  }, 350);
}

// ---- AUTO-FETCH METADATA (TMDB / OMDB) ----
async function autoFetchSingle(query) {
  const name = query || $("#titleInput").value.trim();
  if (!name) return toast("Enter a movie title to search TMDB");

  const btn = $("#btnAutoFetchSingle");
  btn.disabled = true;
  btn.textContent = "Fetching…";

  try {
    const year = $("#yearInput").value ? Number($("#yearInput").value) : null;
    const type = $("#typeInput").value;
    const res = await api(`/api/admin/tmdb/search?query=${encodeURIComponent(name)}${year ? `&year=${year}` : ""}&type=${type}`);

    if (res.results && res.results.length > 0) {
      const best = res.results[0];
      $("#titleInput").value = best.name;
      if (best.year) $("#yearInput").value = best.year;
      if (best.genre) $("#genreInput").value = best.genre;
      if (best.poster_url) $("#posterInput").value = best.poster_url;
      if (best.description) $("#descInput").value = best.description;
      if (best.rating) $("#ratingInput").value = best.rating;
      if (best.language && Array.from($("#langInput").options).some((o) => o.value === best.language)) {
        $("#langInput").value = best.language;
      }
      toast(`Auto-fetched details for "${best.name}" ✓`);
      checkDuplicate(best.name, best.year, best.language);
    } else {
      toast("No metadata found on TMDB. Please enter details manually.");
    }
  } catch (err) {
    toast("Auto-fetch error: " + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "⚡ Auto-Fetch (TMDB)";
  }
}

// ---- SINGLE UPLOAD WITH PROGRESS BAR ----
function uploadSingleWithProgress(formEl) {
  const progressBox = $("#singleProgressBox");
  const progressBar = $("#singleProgressBar");
  const progressPct = $("#singleProgressPct");
  const progressSpeed = $("#singleProgressSpeed");
  const progressBytes = $("#singleProgressBytes");
  const progressStatus = $("#singleProgressStatus");
  const msg = $("#uploadMsg");

  progressBox.style.display = "block";
  progressBar.style.width = "0%";
  progressPct.textContent = "0%";
  msg.textContent = "";

  const formData = new FormData(formEl);
  if ($("#checkAllowDuplicate").checked) {
    formData.append("allow_duplicate", "true");
  }

  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/api/admin/titles");
  if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);

  let startTime = performance.now();
  let lastLoaded = 0;

  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) {
      const pct = Math.round((e.loaded / e.total) * 100);
      progressBar.style.width = `${pct}%`;
      progressPct.textContent = `${pct}%`;
      progressBytes.textContent = `${formatBytes(e.loaded)} / ${formatBytes(e.total)}`;

      const elapsedSec = (performance.now() - startTime) / 1000;
      if (elapsedSec > 0.5) {
        const speed = e.loaded / elapsedSec;
        progressSpeed.textContent = `${formatBytes(speed)}/s`;
      }
      progressStatus.textContent = pct < 100 ? "Uploading video file…" : "Processing video & auto-fetching metadata…";
    }
  };

  xhr.onload = () => {
    try {
      const res = JSON.parse(xhr.responseText || "{}");
      if (xhr.status >= 200 && xhr.status < 300) {
        progressBar.style.width = "100%";
        progressPct.textContent = "100%";
        progressStatus.textContent = "Completed ✓";
        msg.textContent = "Published successfully.";
        toast("Title published ✓");
        formEl.reset();
        $("#singleDupWarning").style.display = "none";
        setTimeout(() => (progressBox.style.display = "none"), 3000);
        loadAdminTitles();
      } else {
        progressStatus.textContent = "Error";
        msg.textContent = res.error || "Upload failed.";
        toast(res.error || "Upload failed.");
      }
    } catch (e) {
      msg.textContent = "Server response error";
    }
  };

  xhr.onerror = () => {
    progressStatus.textContent = "Network Error";
    msg.textContent = "Network error during upload.";
  };

  xhr.send(formData);
}

// ---- BULK MULTI-VIDEO UPLOAD WITH PROGRESS ----
function startBulkUpload() {
  if (!bulkSelectedFiles.length) return toast("Select at least one video file first.");

  const progressBox = $("#bulkProgressBox");
  const progressBar = $("#bulkProgressBar");
  const progressPct = $("#bulkProgressPct");
  const progressSpeed = $("#bulkProgressSpeed");
  const progressFiles = $("#bulkProgressFiles");
  const progressStatus = $("#bulkProgressStatus");
  const startBtn = $("#btnStartBulkUpload");
  const msg = $("#bulkUploadMsg");

  progressBox.style.display = "block";
  progressBar.style.width = "0%";
  progressPct.textContent = "0%";
  startBtn.disabled = true;

  const formData = new FormData();
  bulkSelectedFiles.forEach((f) => formData.append("videos", f));
  formData.append("default_language", $("#bulkDefaultLang").value);
  formData.append("default_type", $("#bulkDefaultType").value);
  formData.append("auto_tmdb", $("#checkBulkAutoTmdb").checked ? "true" : "false");
  formData.append("skip_duplicates", $("#checkBulkSkipDups").checked ? "true" : "false");

  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/api/admin/titles/bulk-upload");
  if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);

  const startTime = performance.now();

  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) {
      const pct = Math.round((e.loaded / e.total) * 100);
      progressBar.style.width = `${pct}%`;
      progressPct.textContent = `${pct}%`;

      const elapsedSec = (performance.now() - startTime) / 1000;
      if (elapsedSec > 0.5) {
        const speed = e.loaded / elapsedSec;
        progressSpeed.textContent = `${formatBytes(speed)}/s`;
      }
      progressStatus.textContent = pct < 100 ? `Uploading ${bulkSelectedFiles.length} video files…` : "Processing files & fetching TMDB details…";
    }
  };

  xhr.onload = () => {
    startBtn.disabled = false;
    try {
      const res = JSON.parse(xhr.responseText || "{}");
      if (xhr.status >= 200 && xhr.status < 300) {
        progressBar.style.width = "100%";
        progressPct.textContent = "100%";
        progressStatus.textContent = `Completed! ${res.uploaded} uploaded, ${res.duplicatesCount} skipped duplicates.`;
        progressFiles.textContent = `${res.uploaded} / ${res.totalFiles} uploaded successfully`;
        msg.textContent = `Uploaded ${res.uploaded} titles successfully.`;
        toast(`Bulk upload complete: ${res.uploaded} titles added!`);
        bulkSelectedFiles = [];
        renderBulkFileList();
        loadAdminTitles();
      } else {
        progressStatus.textContent = "Upload failed";
        msg.textContent = res.error || "Failed to process bulk upload.";
        toast(res.error || "Upload failed");
      }
    } catch {
      msg.textContent = "Server response error";
    }
  };

  xhr.onerror = () => {
    startBtn.disabled = false;
    progressStatus.textContent = "Network error";
    msg.textContent = "Network error during upload.";
  };

  xhr.send(formData);
}

function renderBulkFileList() {
  const container = $("#bulkFileList");
  const startBtn = $("#btnStartBulkUpload");
  const msg = $("#bulkUploadMsg");

  if (!bulkSelectedFiles.length) {
    container.innerHTML = "";
    startBtn.disabled = true;
    msg.textContent = "No files chosen yet.";
    return;
  }

  startBtn.disabled = false;
  msg.textContent = `${bulkSelectedFiles.length} file(s) selected (${formatBytes(bulkSelectedFiles.reduce((acc, f) => acc + f.size, 0))})`;

  container.innerHTML = bulkSelectedFiles
    .map(
      (f, idx) => `
      <div class="file-progress-row">
        <span>🎬 <strong>${esc(f.name)}</strong> (${formatBytes(f.size)})</span>
        <button type="button" class="outline" style="font-size:11px;padding:2px 8px;color:var(--danger);border-color:var(--danger)" onclick="removeBulkFile(${idx})">✕</button>
      </div>`
    )
    .join("");
}

window.removeBulkFile = (idx) => {
  bulkSelectedFiles.splice(idx, 1);
  renderBulkFileList();
};

// ---- EDIT TITLE MODAL ----
function openEditModal(id) {
  const t = adminTitles.find((x) => x.id === id);
  if (!t) return toast("Title not found");

  $("#editId").value = t.id;
  $("#editName").value = t.name || "";
  $("#editType").value = t.type || "movie";
  if ($("#editLanguage")) $("#editLanguage").value = t.language || "Kannada";
  $("#editYear").value = t.year || "";
  $("#editRating").value = t.rating || "";
  $("#editGenre").value = t.genre || "";
  $("#editPoster").value = t.poster_url || "";
  $("#editVideoUrl").value = t.video_url || "";
  $("#editDesc").value = t.description || "";
  $("#editMsg").textContent = "";

  $("#editModal").classList.add("open");
  $("#editModal").setAttribute("aria-hidden", "false");
}

function closeEditModal() {
  $("#editModal").classList.remove("open");
  $("#editModal").setAttribute("aria-hidden", "true");
}

$("#editTitleForm").onsubmit = async (e) => {
  e.preventDefault();
  const id = $("#editId").value;
  const msg = $("#editMsg");
  msg.textContent = "Saving…";

  try {
    await api(`/api/admin/titles/${id}`, {
      method: "PUT",
      body: JSON.stringify({
        name: $("#editName").value.trim(),
        type: $("#editType").value,
        language: $("#editLanguage").value,
        year: $("#editYear").value ? Number($("#editYear").value) : null,
        rating: $("#editRating").value ? Number($("#editRating").value) : null,
        genre: $("#editGenre").value.trim(),
        poster_url: $("#editPoster").value.trim(),
        video_url: $("#editVideoUrl").value.trim(),
        description: $("#editDesc").value.trim(),
      }),
    });
    toast("Title updated successfully ✓");
    closeEditModal();
    loadAdminTitles();
  } catch (err) {
    msg.textContent = err.message;
  }
};

$("#closeEditModal").onclick = closeEditModal;

// ---- PREVIEW MODAL ----
function openPreview(id) {
  const t = adminTitles.find((x) => x.id === id);
  if (!t?.video_url) return toast("No video source configured");

  $("#previewTitle").textContent = t.name;
  $("#previewVideo").src = t.video_url;
  $("#previewModal").classList.add("open");
  $("#previewModal").setAttribute("aria-hidden", "false");
  $("#previewVideo").play().catch(() => {});
}

function closePreview() {
  const v = $("#previewVideo");
  v.pause();
  v.removeAttribute("src");
  v.load();
  $("#previewModal").classList.remove("open");
  $("#previewModal").setAttribute("aria-hidden", "true");
}

$("#closePreview").onclick = closePreview;
$("#previewModal").onclick = (e) => {
  if (e.target === $("#previewModal")) closePreview();
};

// ---- SETTINGS LOAD & SAVE ----
async function loadSettings() {
  try {
    const d = await api("/api/admin/settings");
    if (d.tmdb_api_key_masked) {
      $("#tmdbKeyInput").placeholder = d.tmdb_api_key_masked;
      $("#statTmdbStatus").textContent = "Configured ✓";
      $("#statTmdbStatus").style.color = "#4ade80";
    }
    if (d.storage) {
      if ($("#storageDriverSelect")) $("#storageDriverSelect").value = d.storage.driver || "local";
      if ($("#s3BucketInput")) $("#s3BucketInput").value = d.storage.bucket || "";
      if ($("#s3EndpointInput")) $("#s3EndpointInput").value = d.storage.endpoint || "";
      if ($("#s3AccessKeyInput")) $("#s3AccessKeyInput").value = d.storage.accessKey || "";
      if ($("#s3PublicUrlInput")) $("#s3PublicUrlInput").value = d.storage.publicUrl || "";
    }
  } catch {}
}

$("#tmdbConfigForm").onsubmit = async (e) => {
  e.preventDefault();
  const val = $("#tmdbKeyInput").value.trim();
  const msg = $("#tmdbKeyMsg");
  msg.textContent = "Saving…";

  try {
    await api("/api/admin/settings", {
      method: "PUT",
      body: JSON.stringify({ tmdb_api_key: val }),
    });
    msg.textContent = "TMDB Key saved ✓";
    toast("TMDB API Key updated");
    loadSettings();
  } catch (err) {
    msg.textContent = err.message;
  }
};

$("#btnTestTmdb").onclick = async () => {
  const msg = $("#tmdbKeyMsg");
  msg.textContent = "Testing…";
  try {
    const res = await api("/api/admin/tmdb/search?query=Inception");
    if (res.results && res.results.length > 0) {
      msg.textContent = "Connection Successful! (" + res.results[0].name + " found)";
      toast("TMDB connection verified ✓");
    } else {
      msg.textContent = "Connected, but no results returned.";
    }
  } catch (err) {
    msg.textContent = "Test failed: " + err.message;
  }
};

$("#storageConfigForm").onsubmit = async (e) => {
  e.preventDefault();
  const msg = $("#storageMsg");
  msg.textContent = "Saving storage config…";

  try {
    await api("/api/admin/settings", {
      method: "PUT",
      body: JSON.stringify({
        storage_driver: $("#storageDriverSelect").value,
        s3_bucket: $("#s3BucketInput").value.trim(),
        s3_endpoint: $("#s3EndpointInput").value.trim(),
        s3_access_key: $("#s3AccessKeyInput").value.trim(),
        s3_secret_key: $("#s3SecretKeyInput").value.trim(),
        s3_public_url: $("#s3PublicUrlInput").value.trim(),
      }),
    });
    msg.textContent = "Storage configuration saved ✓";
    toast("Cloud storage updated");
  } catch (err) {
    msg.textContent = err.message;
  }
};

// ---- BATCH JSON IMPORTER ----
$("#btnLoadSampleJson").onclick = () => {
  $("#bulkJsonInput").value = JSON.stringify(
    [
      {
        name: "Sintel (Open Movie)",
        type: "movie",
        language: "English",
        genre: "Animation, Fantasy",
        year: 2010,
        video_url: "https://archive.org/download/Sintel/sintel-2048-surround_512kb.mp4",
        poster_url: "/posters/sintel.jpg",
        description: "Blender open-movie project about a lonely girl searching for a pet dragon.",
      },
      {
        name: "Big Buck Bunny",
        type: "movie",
        language: "English",
        genre: "Animation, Comedy",
        year: 2008,
        video_url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4",
        poster_url: "/posters/big-buck-bunny.png",
        description: "Blender comedy animated short featuring forest animals.",
      },
      {
        name: "Tears of Steel",
        type: "movie",
        language: "English",
        genre: "Sci-Fi, Action",
        year: 2012,
        video_url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4",
        poster_url: "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a2/Tears_of_Steel_poster.jpg/800px-Tears_of_Steel_poster.jpg",
        description: "Open-source sci-fi short film set in a dystopian future Amsterdam.",
      },
    ],
    null,
    2
  );
  toast("Sample JSON loaded");
};

$("#btnImportJson").onclick = async () => {
  const raw = $("#bulkJsonInput").value.trim();
  const msg = $("#importJsonMsg");
  if (!raw) return toast("Paste JSON array first");

  try {
    const titles = JSON.parse(raw);
    if (!Array.isArray(titles)) throw new Error("JSON must be an array of title objects");
    msg.textContent = "Importing batch…";

    const res = await api("/api/admin/titles/bulk-import", {
      method: "POST",
      body: JSON.stringify({ titles, auto_tmdb: true }),
    });

    msg.textContent = `Imported ${res.importedCount} titles (${res.duplicatesCount} skipped duplicates).`;
    toast(`Batch import complete: ${res.importedCount} added!`);
    loadAdminTitles();
  } catch (err) {
    msg.textContent = "JSON error: " + err.message;
    toast(err.message);
  }
};

// ---- EVENT LISTENERS ----
$("#titleInput").oninput = (e) => {
  checkDuplicate(e.target.value, $("#yearInput").value, $("#langInput").value);
};
$("#yearInput").oninput = () => {
  checkDuplicate($("#titleInput").value, $("#yearInput").value, $("#langInput").value);
};
$("#langInput").onchange = () => {
  checkDuplicate($("#titleInput").value, $("#yearInput").value, $("#langInput").value);
};

$("#btnAutoFetchSingle").onclick = () => autoFetchSingle();

$("#uploadForm").onsubmit = (e) => {
  e.preventDefault();
  uploadSingleWithProgress(e.target);
};

// Bulk Dropzone
const dropzone = $("#bulkDropzone");
const bulkInput = $("#bulkFileInput");

dropzone.onclick = () => bulkInput.click();
dropzone.ondragover = (e) => {
  e.preventDefault();
  dropzone.classList.add("dragover");
};
dropzone.ondragleave = () => dropzone.classList.remove("dragover");
dropzone.ondrop = (e) => {
  e.preventDefault();
  dropzone.classList.remove("dragover");
  if (e.dataTransfer.files?.length) {
    Array.from(e.dataTransfer.files).forEach((f) => bulkSelectedFiles.push(f));
    renderBulkFileList();
  }
};
bulkInput.onchange = (e) => {
  if (e.target.files?.length) {
    Array.from(e.target.files).forEach((f) => bulkSelectedFiles.push(f));
    renderBulkFileList();
  }
};
$("#btnStartBulkUpload").onclick = startBulkUpload;

// Filters in Library
$("#adminSearchInput").oninput = () => loadAdminTitles();
$("#adminLangFilter").onchange = () => loadAdminTitles();
$("#adminTypeFilter").onchange = () => loadAdminTitles();
$("#adminPubFilter").onchange = () => loadAdminTitles();
$("#btnRefreshList").onclick = () => loadAdminTitles();

// Batch actions
$("#btnBatchPublish").onclick = async () => {
  if (!selectedTitleIds.size) return;
  await api("/api/admin/titles/batch-action", {
    method: "POST",
    body: JSON.stringify({ action: "publish", ids: Array.from(selectedTitleIds) }),
  });
  selectedTitleIds.clear();
  toast("Published selected titles");
  loadAdminTitles();
};

$("#btnBatchUnpublish").onclick = async () => {
  if (!selectedTitleIds.size) return;
  await api("/api/admin/titles/batch-action", {
    method: "POST",
    body: JSON.stringify({ action: "unpublish", ids: Array.from(selectedTitleIds) }),
  });
  selectedTitleIds.clear();
  toast("Hidden selected titles");
  loadAdminTitles();
};

$("#btnBatchDelete").onclick = async () => {
  if (!selectedTitleIds.size) return;
  if (!confirm(`Are you sure you want to delete ${selectedTitleIds.size} title(s)?`)) return;
  await api("/api/admin/titles/batch-action", {
    method: "POST",
    body: JSON.stringify({ action: "delete", ids: Array.from(selectedTitleIds) }),
  });
  selectedTitleIds.clear();
  toast("Deleted selected titles");
  loadAdminTitles();
};

// Row item clicks (delegated)
document.addEventListener("click", (e) => {
  const cb = e.target.closest(".title-select-box");
  if (cb) {
    const id = Number(cb.dataset.id);
    if (cb.checked) selectedTitleIds.add(id);
    else selectedTitleIds.delete(id);
    updateBatchBar();
    return;
  }

  const prev = e.target.closest("[data-preview]");
  if (prev) {
    openPreview(Number(prev.dataset.preview));
    return;
  }

  const edit = e.target.closest("[data-edit]");
  if (edit) {
    openEditModal(Number(edit.dataset.edit));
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
        toast(nextPub ? "Title published" : "Title hidden");
        await loadAdminTitles();
      })
      .catch((err) => toast(err.message));
    return;
  }

  const del = e.target.closest("[data-delete]");
  if (del) {
    if (!confirm("Are you sure you want to delete this title?")) return;
    api(`/api/admin/titles/${del.dataset.delete}`, { method: "DELETE" })
      .then(async () => {
        toast("Title deleted");
        await loadAdminTitles();
      })
      .catch((err) => toast(err.message));
  }
});

// Admin Unlock & Code
$("#toggleCodeBtn").onclick = () => {
  const inp = $("#entryCodeInput");
  const show = inp.type === "password";
  inp.type = show ? "text" : "password";
  $("#toggleCodeBtn").textContent = show ? "Hide" : "Show";
};

$("#adminGateForm").onsubmit = async (e) => {
  e.preventDefault();
  $("#gateError").textContent = "";
  const f = new FormData(e.target);
  try {
    const d = await api("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({ code: f.get("code") }),
    });
    token = d.token;
    localStorage.setItem(ADMIN_TOKEN_KEY, token);
    e.target.reset();
    setUnlocked(true);
    await loadAdminTitles();
    loadSettings();
    toast("Admin Studio unlocked ✓");
  } catch (err) {
    $("#gateError").textContent = err.message;
  }
};

$("#signOutBtn").onclick = () => {
  token = "";
  localStorage.removeItem(ADMIN_TOKEN_KEY);
  setUnlocked(false);
  toast("Signed out");
};

$("#adminCodeForm").onsubmit = async (e) => {
  e.preventDefault();
  const msg = $("#codeMsg");
  msg.textContent = "Saving…";
  const f = new FormData(e.target);
  try {
    await api("/api/admin/code", {
      method: "PUT",
      body: JSON.stringify({
        current_code: f.get("current_code"),
        new_code: f.get("new_code"),
      }),
    });
    e.target.reset();
    msg.textContent = "Entry code updated.";
    toast("Admin entry code updated ✓");
  } catch (err) {
    msg.textContent = err.message;
  }
};

// ---- INITIALIZATION ----
async function initAdmin() {
  initTabs();
  if (token) {
    try {
      await api("/api/admin/me");
      setUnlocked(true);
      await loadAdminTitles();
      loadSettings();
      return;
    } catch {
      token = "";
      localStorage.removeItem(ADMIN_TOKEN_KEY);
    }
  }
  setUnlocked(false);
}

initAdmin().catch((err) => toast(err.message));
