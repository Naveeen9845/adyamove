const bcrypt = require("bcryptjs");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

let Database;
try {
  const B = require("better-sqlite3");
  const _t = new B(":memory:");
  _t.close();
  Database = B;
} catch {
  Database = require("node:sqlite").DatabaseSync;
}

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, "data");
const UPLOAD_DIR = path.join(ROOT, "uploads");
const DOWNLOAD_DIR = path.join(ROOT, "downloads");
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });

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
CREATE TABLE IF NOT EXISTS settings (
 key TEXT PRIMARY KEY,
 value TEXT NOT NULL,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);
db.exec("PRAGMA foreign_keys = ON");

const rawAdminCode = (process.env.ADMIN_CODE || process.env.ADMIN_ENTRY_CODE || process.env.ADMIN_PASSWORD || "adyamove9845").trim();
const existingCode = db.prepare("SELECT value FROM settings WHERE key='admin_code_hash'").get();
if (!existingCode && rawAdminCode) {
  const hash = bcrypt.hashSync(rawAdminCode, 12);
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('admin_code_hash',?)").run(hash);
  console.log("Initial admin entry code configured");
}
const adminUserExists = db.prepare("SELECT id FROM users WHERE role='admin' LIMIT 1").get();
if (!adminUserExists) {
  db.prepare("INSERT OR IGNORE INTO users(id,name,email,password_hash,role) VALUES(1,'Admin','admin@adyamove.local','entry-code-only','admin')").run();
}

// Seed default movies if not present
const sintelExists = db.prepare("SELECT id FROM titles WHERE name LIKE ? LIMIT 1").get("%Sintel%");
if (!sintelExists) {
  db.prepare(`
    INSERT INTO titles (name, type, language, genre, year, description, poster_url, video_url, source_type, published)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(
    "Sintel (Open Movie)",
    "movie",
    "English",
    "Drama, Action, Fantasy",
    2010,
    "Blender Foundation open-source animated short film (CC BY 3.0) about Sintel searching for her lost baby dragon.",
    "/posters/sintel.jpg",
    "https://archive.org/download/Sintel/sintel-2048-surround_512kb.mp4",
    "external"
  );
} else {
  db.prepare("UPDATE titles SET poster_url=? WHERE id=? AND (poster_url LIKE '%archive.org%' OR poster_url='')").run("/posters/sintel.jpg", sintelExists.id);
}

const bbbExists = db.prepare("SELECT id FROM titles WHERE name LIKE ? LIMIT 1").get("%Big Buck Bunny%");
if (!bbbExists) {
  db.prepare(`
    INSERT INTO titles (name, type, language, genre, year, description, poster_url, video_url, source_type, published)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(
    "Big Buck Bunny",
    "movie",
    "English",
    "Animation, Comedy",
    2008,
    "Blender Foundation open-source comedy animated film (CC BY 3.0) about a giant rabbit standing up to bullying forest animals.",
    "/posters/big-buck-bunny.png",
    "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4",
    "external"
  );
}

function titleRow(row) {
  if (!row) return row;
  return { ...row, video_url: row.video_file ? `/api/videos/${row.id}/stream` : row.video_url };
}

module.exports = { ROOT, DATA_DIR, UPLOAD_DIR, DOWNLOAD_DIR, JWT_SECRET, db, titleRow };
