const $ = (s) => document.querySelector(s);
const ADMIN_TOKEN_KEY = "adyamove_admin_token";
let token = localStorage.getItem(ADMIN_TOKEN_KEY) || "";
let adminTitles = [];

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

function setUnlocked(unlocked) {
  $("#adminGate").hidden = unlocked;
  $("#adminGate").style.display = unlocked ? "none" : "flex";
  $("#adminStudio").hidden = !unlocked;
  $("#signOutBtn").hidden = !unlocked;
  if (!unlocked) {
    setTimeout(() => $("#entryCodeInput")?.focus(), 50);
  }
}

async function loadAdminTitles() {
  try {
    const d = await api("/api/admin/titles");
    adminTitles = d.titles || [];
    $("#adminTitles").innerHTML =
      `<h3>Manage titles (${adminTitles.length})</h3>` +
      (adminTitles.length
        ? adminTitles
            .map(
              (t) => `
              <div class="admin-row">
                <div>
                  <b>${esc(t.name)}</b>
                  <div class="meta">${esc(t.type)} · ${esc(t.language)}${t.year ? ` · ${t.year}` : ""} · ${t.published ? "Published" : "Hidden"}</div>
                </div>
                <div class="admin-row-actions">
                  <button class="outline" data-preview="${t.id}">▶ Preview</button>
                  <button class="outline" data-toggle-pub="${t.id}" data-pub="${t.published}">${t.published ? "Unpublish" : "Publish"}</button>
                  <button class="outline" data-delete="${t.id}">Delete</button>
                </div>
              </div>`
            )
            .join("")
        : `<p class="muted">No titles uploaded yet.</p>`);
  } catch (err) {
    toast(err.message);
  }
}

function openPreview(id) {
  const t = adminTitles.find((x) => x.id === id);
  if (!t?.video_url) {
    toast("No video source set");
    return;
  }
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
    toast("Admin unlocked");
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
    await loadAdminTitles();
  } catch (err) {
    msg.textContent = err.message;
  }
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
    toast("Entry code updated");
  } catch (err) {
    msg.textContent = err.message;
  }
};

document.addEventListener("click", (e) => {
  const prev = e.target.closest("[data-preview]");
  if (prev) {
    openPreview(Number(prev.dataset.preview));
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
        await loadAdminTitles();
      })
      .catch((err) => toast(err.message));
    return;
  }
  const del = e.target.closest("[data-delete]");
  if (del) {
    api(`/api/admin/titles/${del.dataset.delete}`, { method: "DELETE" })
      .then(async () => {
        toast("Title deleted");
        await loadAdminTitles();
      })
      .catch((err) => toast(err.message));
  }
});

$("#closePreview").onclick = closePreview;
$("#previewModal").onclick = (e) => {
  if (e.target === $("#previewModal")) closePreview();
};

async function initAdmin() {
  if (token) {
    try {
      await api("/api/admin/me");
      setUnlocked(true);
      await loadAdminTitles();
      return;
    } catch {
      token = "";
      localStorage.removeItem(ADMIN_TOKEN_KEY);
    }
  }
  setUnlocked(false);
}

initAdmin().catch((err) => toast(err.message));
