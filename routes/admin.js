const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { db, UPLOAD_DIR, JWT_SECRET, titleRow } = require("../db");

const router = express.Router();

const uploadLimit = Math.max(1, Number(process.env.MAX_UPLOAD_MB || 1500)) * 1024 * 1024;
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, "");
    cb(null, `${Date.now()}-${crypto.randomBytes(8).toString("hex")}${ext}`);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: uploadLimit },
  fileFilter: (_req, file, cb) => {
    const allowed = new Set(["video/mp4", "video/webm", "video/ogg", "video/quicktime"]);
    cb(allowed.has(file.mimetype) ? null : new Error("Only MP4, WebM, OGG or MOV video files are accepted."), allowed.has(file.mimetype));
  }
});

function signAdminToken(adminUser) {
  return jwt.sign({ id: adminUser.id || 1, role: "admin" }, JWT_SECRET, { expiresIn: "7d" });
}

function authAdmin(req, res, next) {
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) return res.status(401).json({ error: "Admin entry code required." });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded?.role !== "admin") return res.status(403).json({ error: "Admin access required." });
    req.user = decoded;
    next();
  } catch {
    return res.status(401).json({ error: "Admin session expired. Re-enter entry code." });
  }
}

function validHttpUrl(value) {
  if (!value) return true;
  try { const u = new URL(value); return ["http:", "https:"].includes(u.protocol); } catch { return false; }
}

async function verifyEntryCode(req, res) {
  const code = String(req.body?.code ?? req.body?.entry_code ?? req.body?.password ?? "").trim();
  if (!code) {
    return res.status(400).json({ error: "Entry code is required." });
  }
  let row = db.prepare("SELECT value FROM settings WHERE key='admin_code_hash'").get();
  if (!row?.value) {
    const defaultCode = (process.env.ADMIN_CODE || process.env.ADMIN_ENTRY_CODE || process.env.ADMIN_PASSWORD || "adyamove9845").trim();
    const hash = bcrypt.hashSync(defaultCode, 12);
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('admin_code_hash',?)").run(hash);
    row = { value: hash };
  }
  if (!(await bcrypt.compare(code, row.value))) {
    return res.status(401).json({ error: "Incorrect entry code." });
  }
  const adminUser = db.prepare("SELECT id,role FROM users WHERE role='admin' ORDER BY id ASC LIMIT 1").get() || { id: 1, role: "admin" };
  res.json({ token: signAdminToken(adminUser), user: { id: adminUser.id, name: "Admin", role: "admin" } });
}

router.post("/api/auth/register", (_req, res) => {
  res.status(403).json({ error: "Public registration is disabled. Admin entry code only." });
});
router.post("/api/admin/login", verifyEntryCode);
router.post("/api/auth/login", verifyEntryCode);

function sendAdminMe(req, res) {
  res.json({ user: { id: req.user.id || 1, name: "Admin", role: "admin" } });
}
router.get("/api/admin/me", authAdmin, sendAdminMe);
router.get("/api/auth/me", authAdmin, sendAdminMe);

router.put("/api/admin/code", authAdmin, async (req, res) => {
  const currentCode = String(req.body?.current_code || "").trim();
  const newCode = String(req.body?.new_code || "").trim();
  if (!currentCode || !newCode) {
    return res.status(400).json({ error: "Current and new entry code are required." });
  }
  if (newCode.length < 4) {
    return res.status(400).json({ error: "New entry code must be at least 4 characters." });
  }
  const row = db.prepare("SELECT value FROM settings WHERE key='admin_code_hash'").get();
  if (!row?.value || !(await bcrypt.compare(currentCode, row.value))) {
    return res.status(401).json({ error: "Current entry code is incorrect." });
  }
  const nextHash = await bcrypt.hash(newCode, 12);
  db.prepare(`INSERT INTO settings(key,value,updated_at) VALUES('admin_code_hash',?,CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP`).run(nextHash);
  res.json({ ok: true });
});

router.get("/api/admin/titles", authAdmin, (_req, res) => {
  res.json({ titles: db.prepare("SELECT * FROM titles ORDER BY created_at DESC, id DESC").all().map(titleRow) });
});

router.post("/api/admin/titles", authAdmin, upload.single("video"), (req, res) => {
  const b = req.body || {};
  if (!b.name?.trim() || !["movie", "series"].includes(b.type) ||
      !["Kannada", "Telugu", "Tamil", "Hindi", "English"].includes(b.language))
    return res.status(400).json({ error: "Title, type and supported language are required." });
  if (!validHttpUrl(b.poster_url) || !validHttpUrl(b.video_url))
    return res.status(400).json({ error: "Poster and video URLs must be valid HTTP(S) links." });
  if (!req.file && !b.video_url) return res.status(400).json({ error: "Upload a video file or provide an official video URL." });
  const result = db.prepare(`INSERT INTO titles(name,type,language,genre,year,description,poster_url,video_url,video_file,source_type,published)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
      b.name.trim().slice(0, 160), b.type, b.language, (b.genre || "").slice(0, 100),
      b.year ? Number(b.year) : null, (b.description || "").slice(0, 3000),
      b.poster_url || "", b.video_url || "", req.file?.filename || "",
      req.file ? "upload" : "external", b.published === "false" ? 0 : 1
    );
  res.status(201).json({ ok: true, id: result.lastInsertRowid });
});

router.put("/api/admin/titles/:id", authAdmin, (req, res) => {
  const b = req.body || {}, id = Number(req.params.id);
  const exists = db.prepare("SELECT id FROM titles WHERE id=?").get(id);
  if (!exists) return res.status(404).json({ error: "Title not found." });
  if (b.video_url && !validHttpUrl(b.video_url)) return res.status(400).json({ error: "Invalid video URL." });
  if (b.poster_url && !validHttpUrl(b.poster_url)) return res.status(400).json({ error: "Invalid poster URL." });
  db.prepare(`UPDATE titles SET name=COALESCE(?,name), description=COALESCE(?,description),
    published=COALESCE(?,published), video_url=COALESCE(?,video_url), poster_url=COALESCE(?,poster_url) WHERE id=?`)
    .run(b.name ?? null, b.description ?? null, b.published === undefined ? null : (b.published ? 1 : 0), b.video_url ?? null, b.poster_url ?? null, id);
  res.json({ ok: true });
});

router.delete("/api/admin/titles/:id", authAdmin, (req, res) => {
  const row = db.prepare("SELECT video_file FROM titles WHERE id=?").get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: "Title not found." });
  db.prepare("DELETE FROM titles WHERE id=?").run(Number(req.params.id));
  if (row.video_file) { const p = path.join(UPLOAD_DIR, path.basename(row.video_file)); if (fs.existsSync(p)) fs.unlinkSync(p); }
  res.json({ ok: true });
});

module.exports = router;
