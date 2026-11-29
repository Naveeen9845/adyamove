require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const multer = require("multer");
let Database;
try {
  const B = require("better-sqlite3");
  const _t = new B(":memory:");
  _t.close();
  Database = B;
} catch {
  Database = require("node:sqlite").DatabaseSync;
}
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, "data");
const UPLOAD_DIR = path.join(ROOT, "uploads");
const DOWNLOAD_DIR = path.join(ROOT, "downloads");
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });

const app = express();
app.set("trust proxy", 1);
const PORT = Number(process.env.PORT || 3000);
const SECRET_FILE = path.join(DATA_DIR, ".jwt_secret");
let JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 24) {
  if (fs.existsSync(SECRET_FILE)) {
    JWT_SECRET = fs.readFileSync(SECRET_FILE, "utf8").trim();
  } else {
    JWT_SECRET = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(SECRET_FILE, JWT_SECRET, { mode: 0o600 });
  }
}
const db = new Database(path.join(DATA_DIR, "adyamove.sqlite"));
db.exec("PRAGMA journal_mode = WAL");
db.exec(`
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 name TEXT NOT NULL,
 email TEXT NOT NULL UNIQUE,
 password_hash TEXT NOT NULL,
 role TEXT NOT NULL DEFAULT 'user',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS titles (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 name TEXT NOT NULL,
 type TEXT NOT NULL CHECK(type IN ('movie','series')),
 language TEXT NOT NULL,
 genre TEXT DEFAULT '',
 year INTEGER,
 description TEXT DEFAULT '',
 poster_url TEXT DEFAULT '',
 video_url TEXT DEFAULT '',
 video_file TEXT DEFAULT '',
 source_type TEXT NOT NULL DEFAULT 'external',
 published INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS watchlist (
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 title_id INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(user_id,title_id)
);
CREATE TABLE IF NOT EXISTS progress (
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 title_id INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
 position_sec REAL NOT NULL DEFAULT 0,
 duration_sec REAL NOT NULL DEFAULT 0,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(user_id,title_id)
);
`);
db.exec("PRAGMA foreign_keys = ON");

const adminCount = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role='admin'").get().n;
const seedAdminName = (process.env.ADMIN_USERNAME || process.env.ADMIN_NAME || "Admin").trim();
const seedAdminEmail = (process.env.ADMIN_EMAIL || `${seedAdminName.toLowerCase().replace(/[^a-z0-9._-]+/g, "") || "admin"}@adyamove.local`).trim().toLowerCase();
if (!adminCount && seedAdminEmail && process.env.ADMIN_PASSWORD) {
  const hash = bcrypt.hashSync(process.env.ADMIN_PASSWORD, 12);
  db.prepare("INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,'admin')")
    .run(seedAdminName, seedAdminEmail, hash);
  console.log("Initial admin account created from .env");
}

app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "https:"],
      mediaSrc: ["'self'", "blob:", "https:"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      upgradeInsecureRequests: null
    }
  }
}));
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(ROOT, "public"), {
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html') || filePath.endsWith('.js') || filePath.endsWith('.css')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
  }
}));
app.use("/uploads", express.static(UPLOAD_DIR, { fallthrough: false, setHeaders(res) {
  res.setHeader("Cache-Control", "public, max-age=3600");
}}));
app.use("/api", rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: true, legacyHeaders: false }));

const uploadLimit = Math.max(1, Number(process.env.MAX_UPLOAD_MB || 1500)) * 1024 * 1024;
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, "");
    cb(null, `${Date.now()}-${crypto.randomBytes(8).toString("hex")}${ext}`);
  }
});
const upload = multer({
  storage, limits: { fileSize: uploadLimit },
  fileFilter: (_req, file, cb) => {
    const allowed = new Set(["video/mp4", "video/webm", "video/ogg", "video/quicktime"]);
    cb(allowed.has(file.mimetype) ? null : new Error("Only MP4, WebM, OGG or MOV video files are accepted."), allowed.has(file.mimetype));
  }
});

function signToken(user) {
  return jwt.sign({ id: user.id, role: user.role, email: user.email }, JWT_SECRET, { expiresIn: "7d" });
}
function auth(req, res, next) {
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) return res.status(401).json({ error: "Please sign in." });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch { return res.status(401).json({ error: "Session expired. Please sign in again." }); }
}
function admin(req, res, next) {
  if (req.user?.role !== "admin") return res.status(403).json({ error: "Admin access required." });
  next();
}
function safeUser(user) { return { id: user.id, name: user.name, email: user.email, role: user.role }; }
function validHttpUrl(value) {
  if (!value) return true;
  try { const u = new URL(value); return ["http:", "https:"].includes(u.protocol); } catch { return false; }
}
function titleRow(row) {
  if (!row) return row;
  return { ...row, video_url: row.video_file ? `/api/videos/${row.id}/stream` : row.video_url };
}

app.get("/api/health", (_req, res) => res.json({ ok: true, app: "ADYAMOVE" }));

app.post("/api/auth/register", (_req, res) => {
  res.status(403).json({ error: "Public registration is disabled. Admin login only." });
});
app.post("/api/auth/login", async (req, res) => {
  const { username, email, password } = req.body || {};
  const identifier = String(username || email || "").trim().toLowerCase();
  if (!identifier || !password) {
    return res.status(400).json({ error: "Username and password are required." });
  }
  const user = db
    .prepare("SELECT * FROM users WHERE (LOWER(email)=? OR LOWER(name)=?) AND role='admin'")
    .get(identifier, identifier);
  if (!user || !(await bcrypt.compare(String(password), user.password_hash))) {
    return res.status(401).json({ error: "Incorrect username or password." });
  }
  res.json({ token: signToken(user), user: safeUser(user) });
});
app.get("/api/auth/me", auth, (req, res) => {
  const user = db.prepare("SELECT id,name,email,role FROM users WHERE id=?").get(req.user.id);
  if (!user) return res.status(401).json({ error: "Account not found." });
  res.json({ user });
});

app.get("/api/titles", (req, res) => {
  const { q = "", language = "", type = "", genre = "" } = req.query;
  const where = ["published=1"], args = [];
  if (q) { where.push("(name LIKE ? OR description LIKE ? OR genre LIKE ?)"); args.push(`%${q}%`,`%${q}%`,`%${q}%`); }
  if (language && language !== "All") { where.push("language=?"); args.push(language); }
  if (["movie","series"].includes(type)) { where.push("type=?"); args.push(type); }
  if (genre && genre !== "All") { where.push("genre LIKE ?"); args.push(`%${genre}%`); }
  const rows = db.prepare(`SELECT * FROM titles WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC`).all(...args);
  res.json({ titles: rows.map(titleRow) });
});
app.get("/api/titles/:id", (req, res) => {
  const row = db.prepare("SELECT * FROM titles WHERE id=? AND published=1").get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: "Title not found." });
  res.json({ title: titleRow(row) });
});
app.get("/api/videos/:id/stream", (req, res) => {
  const row = db.prepare("SELECT video_file FROM titles WHERE id=? AND published=1").get(Number(req.params.id));
  if (!row?.video_file) return res.status(404).json({ error: "Video file not found." });
  const filePath = path.join(UPLOAD_DIR, path.basename(row.video_file));
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: "Video file is missing." });
  const stat = fs.statSync(filePath), range = req.headers.range;
  const mimeByExt = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".ogg": "video/ogg", ".ogv": "video/ogg", ".mov": "video/quicktime" };
  const ext = path.extname(filePath).toLowerCase();
  res.setHeader("Content-Type", mimeByExt[ext] || "application/octet-stream");
  res.setHeader("Accept-Ranges", "bytes");
  if (!range) { res.setHeader("Content-Length", stat.size); return fs.createReadStream(filePath).pipe(res); }
  const parts = range.replace(/bytes=/, "").split("-");
  const start = Number(parts[0]), end = parts[1] ? Number(parts[1]) : stat.size - 1;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end >= stat.size || start > end)
    return res.status(416).set("Content-Range", `bytes */${stat.size}`).end();
  res.status(206).set({
    "Content-Range": `bytes ${start}-${end}/${stat.size}`,
    "Content-Length": end - start + 1
  });
  fs.createReadStream(filePath, { start, end }).pipe(res);
});
app.get("/api/videos/:id/download", (req, res) => {
  const row = db.prepare("SELECT name, video_file, video_url FROM titles WHERE id=? AND published=1").get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: "Title not found." });
  if (row.video_file) {
    const filePath = path.join(UPLOAD_DIR, path.basename(row.video_file));
    if (!fs.existsSync(filePath)) return res.status(404).json({ error: "Video file is missing." });
    const ext = path.extname(filePath) || ".mp4";
    const safeName = String(row.name || "video").replace(/[^a-z0-9-_]+/gi, "_") + ext;
    return res.download(filePath, safeName);
  }
  if (row.video_url) return res.redirect(row.video_url);
  return res.status(404).json({ error: "No downloadable video source." });
});

app.get("/api/watchlist", auth, (req, res) => {
  const rows = db.prepare(`SELECT t.* FROM titles t JOIN watchlist w ON w.title_id=t.id
    WHERE w.user_id=? AND t.published=1 ORDER BY w.created_at DESC`).all(req.user.id);
  res.json({ titles: rows.map(titleRow) });
});
app.post("/api/watchlist/:id", auth, (req, res) => {
  const id = Number(req.params.id);
  if (!db.prepare("SELECT id FROM titles WHERE id=? AND published=1").get(id)) return res.status(404).json({ error: "Title not found." });
  db.prepare("INSERT OR IGNORE INTO watchlist(user_id,title_id) VALUES(?,?)").run(req.user.id, id);
  res.json({ ok: true });
});
app.delete("/api/watchlist/:id", auth, (req, res) => {
  db.prepare("DELETE FROM watchlist WHERE user_id=? AND title_id=?").run(req.user.id, Number(req.params.id));
  res.json({ ok: true });
});

app.get("/api/progress", auth, (req, res) => {
  const rows = db.prepare(`SELECT t.*, p.position_sec, p.duration_sec, p.updated_at FROM titles t
    JOIN progress p ON p.title_id=t.id WHERE p.user_id=? AND t.published=1 ORDER BY p.updated_at DESC`).all(req.user.id);
  res.json({ progress: rows.map(r => ({ ...titleRow(r), position_sec: r.position_sec, duration_sec: r.duration_sec, updated_at: r.updated_at })) });
});
app.put("/api/progress/:id", auth, (req, res) => {
  const id = Number(req.params.id);
  const rawPos = Number(req.body?.position_sec);
  const rawDur = Number(req.body?.duration_sec);
  const pos = Math.max(0, Number.isFinite(rawPos) ? rawPos : 0);
  const dur = Math.max(0, Number.isFinite(rawDur) ? rawDur : 0);
  if (!db.prepare("SELECT id FROM titles WHERE id=? AND published=1").get(id)) return res.status(404).json({ error: "Title not found." });
  db.prepare(`INSERT INTO progress(user_id,title_id,position_sec,duration_sec,updated_at) VALUES(?,?,?,?,CURRENT_TIMESTAMP)
    ON CONFLICT(user_id,title_id) DO UPDATE SET position_sec=excluded.position_sec, duration_sec=excluded.duration_sec, updated_at=CURRENT_TIMESTAMP`)
    .run(req.user.id, id, pos, dur);
  res.json({ ok: true });
});
app.delete("/api/progress/:id", auth, (req, res) => {
  db.prepare("DELETE FROM progress WHERE user_id=? AND title_id=?").run(req.user.id, Number(req.params.id));
  res.json({ ok: true });
});

app.put("/api/admin/credentials", auth, admin, async (req, res) => {
  const { username, email, current_password, new_password } = req.body || {};
  const user = db.prepare("SELECT * FROM users WHERE id=?").get(req.user.id);
  if (!user) return res.status(404).json({ error: "Admin account not found." });
  if (!current_password || !(await bcrypt.compare(String(current_password), user.password_hash))) {
    return res.status(401).json({ error: "Current password is incorrect." });
  }
  const nextName = username !== undefined ? String(username).trim() : user.name;
  if (nextName.length < 2) return res.status(400).json({ error: "Username must be at least 2 characters." });
  const nextEmail = email !== undefined && String(email).trim() !== ""
    ? String(email).trim().toLowerCase()
    : user.email;
  if (!/^\S+@\S+\.\S+$/.test(nextEmail)) return res.status(400).json({ error: "Enter a valid email address." });
  let nextHash = user.password_hash;
  if (new_password !== undefined && String(new_password) !== "") {
    if (typeof new_password !== "string" || new_password.length < 6) {
      return res.status(400).json({ error: "New password must be at least 6 characters." });
    }
    nextHash = await bcrypt.hash(new_password, 12);
  }
  try {
    db.prepare("UPDATE users SET name=?, email=?, password_hash=? WHERE id=?")
      .run(nextName.slice(0, 80), nextEmail, nextHash, user.id);
    const updated = db.prepare("SELECT id,name,email,role FROM users WHERE id=?").get(user.id);
    res.json({ ok: true, token: signToken(updated), user: safeUser(updated) });
  } catch (e) {
    if (String(e).includes("UNIQUE")) return res.status(409).json({ error: "That email is already in use." });
    res.status(500).json({ error: "Could not update admin credentials." });
  }
});

app.get("/api/admin/titles", auth, admin, (_req, res) => {
  res.json({ titles: db.prepare("SELECT * FROM titles ORDER BY created_at DESC, id DESC").all().map(titleRow) });
});
app.post("/api/admin/titles", auth, admin, upload.single("video"), (req, res) => {
  const b = req.body || {};
  if (!b.name?.trim() || !["movie","series"].includes(b.type) ||
      !["Kannada","Telugu","Tamil","Hindi","English"].includes(b.language))
    return res.status(400).json({ error: "Title, type and supported language are required." });
  if (!validHttpUrl(b.poster_url) || !validHttpUrl(b.video_url))
    return res.status(400).json({ error: "Poster and video URLs must be valid HTTP(S) links." });
  if (!req.file && !b.video_url) return res.status(400).json({ error: "Upload a video file or provide an official video URL." });
  const result = db.prepare(`INSERT INTO titles(name,type,language,genre,year,description,poster_url,video_url,video_file,source_type,published)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
      b.name.trim().slice(0,160), b.type, b.language, (b.genre || "").slice(0,100),
      b.year ? Number(b.year) : null, (b.description || "").slice(0,3000),
      b.poster_url || "", b.video_url || "", req.file?.filename || "",
      req.file ? "upload" : "external", b.published === "false" ? 0 : 1
    );
  res.status(201).json({ ok: true, id: result.lastInsertRowid });
});
app.put("/api/admin/titles/:id", auth, admin, (req, res) => {
  const b = req.body || {}, id = Number(req.params.id);
  const exists = db.prepare("SELECT id FROM titles WHERE id=?").get(id);
  if (!exists) return res.status(404).json({ error: "Title not found." });
  if (b.video_url && !validHttpUrl(b.video_url)) return res.status(400).json({ error: "Invalid video URL." });
  db.prepare(`UPDATE titles SET name=COALESCE(?,name), description=COALESCE(?,description),
    published=COALESCE(?,published), video_url=COALESCE(?,video_url) WHERE id=?`)
    .run(b.name ?? null, b.description ?? null, b.published === undefined ? null : (b.published ? 1 : 0), b.video_url ?? null, id);
  res.json({ ok: true });
});
app.delete("/api/admin/titles/:id", auth, admin, (req, res) => {
  const row = db.prepare("SELECT video_file FROM titles WHERE id=?").get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: "Title not found." });
  db.prepare("DELETE FROM titles WHERE id=?").run(Number(req.params.id));
  if (row.video_file) { const p = path.join(UPLOAD_DIR, path.basename(row.video_file)); if (fs.existsSync(p)) fs.unlinkSync(p); }
  res.json({ ok: true });
});

app.get("*", (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(path.join(ROOT, "public", "index.html"));
});
app.use((err, _req, res, _next) => {
  console.error(err);
  if (err instanceof multer.MulterError) return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? "Video exceeds upload size limit." : err.message });
  res.status(400).json({ error: err.message || "Request failed." });
});
app.listen(PORT, () => console.log(`ADYAMOVE running at http://localhost:${PORT}`));
