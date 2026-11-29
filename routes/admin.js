const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { db, UPLOAD_DIR, JWT_SECRET, titleRow, checkDuplicateTitle, findDuplicateByHash } = require("../db");
const { searchMovieMeta, parseFilename, autoEnrichMovie } = require("../services/tmdb");
const { getStorageConfig, processVideoFile, deleteStoredVideo } = require("../services/storage");

const router = express.Router();

const SUPPORTED_LANGUAGES = [
  "Kannada",
  "Telugu",
  "Tamil",
  "Hindi",
  "Malayalam",
  "English",
  "Bengali",
  "Marathi",
  "Multi-Audio",
  "Other",
];

const uploadLimit = Math.max(1, Number(process.env.MAX_UPLOAD_MB || 2500)) * 1024 * 1024;
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, "");
    cb(null, `${Date.now()}-${crypto.randomBytes(6).toString("hex")}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: uploadLimit },
  fileFilter: (_req, file, cb) => {
    const allowed = new Set([
      "video/mp4",
      "video/webm",
      "video/ogg",
      "video/quicktime",
      "video/x-matroska",
      "video/mkv",
    ]);
    const ext = path.extname(file.originalname).toLowerCase();
    const allowedExts = new Set([".mp4", ".webm", ".ogg", ".ogv", ".mov", ".mkv"]);
    const isAllowed = allowed.has(file.mimetype) || allowedExts.has(ext);
    cb(isAllowed ? null : new Error("Only MP4, WebM, OGG, MOV or MKV video files are accepted."), isAllowed);
  },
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
  try {
    const u = new URL(value);
    return ["http:", "https:"].includes(u.protocol);
  } catch {
    return false;
  }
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
  res.json({ ok: true, message: "Admin entry code updated successfully." });
});

// Admin Settings: TMDB API Key & Cloud Storage configuration
router.get("/api/admin/settings", authAdmin, (_req, res) => {
  const storageConfig = getStorageConfig();
  const tmdbKeyRow = db.prepare("SELECT value FROM settings WHERE key='tmdb_api_key'").get();
  const tmdbKey = tmdbKeyRow?.value || process.env.TMDB_API_KEY || "";

  res.json({
    tmdb_api_key_configured: Boolean(tmdbKey),
    tmdb_api_key_masked: tmdbKey ? tmdbKey.slice(0, 4) + "••••••••" + tmdbKey.slice(-4) : "",
    storage: {
      driver: storageConfig.driver,
      endpoint: storageConfig.endpoint,
      bucket: storageConfig.bucket,
      region: storageConfig.region,
      accessKey: storageConfig.accessKey ? "••••••••" : "",
      publicUrl: storageConfig.publicUrl,
    },
    supported_languages: SUPPORTED_LANGUAGES,
  });
});

router.put("/api/admin/settings", authAdmin, (req, res) => {
  const b = req.body || {};
  if (b.tmdb_api_key !== undefined) {
    db.prepare(`INSERT INTO settings(key,value,updated_at) VALUES('tmdb_api_key',?,CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP`).run(String(b.tmdb_api_key).trim());
  }
  if (b.storage_driver) {
    db.prepare(`INSERT INTO settings(key,value,updated_at) VALUES('storage_driver',?,CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP`).run(String(b.storage_driver).toLowerCase());
  }
  ["s3_endpoint", "s3_bucket", "s3_region", "s3_access_key", "s3_secret_key", "s3_public_url"].forEach((k) => {
    if (b[k] !== undefined && b[k] !== "••••••••") {
      db.prepare(`INSERT INTO settings(key,value,updated_at) VALUES(?,?,CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP`).run(k, String(b[k]).trim());
    }
  });
  res.json({ ok: true, message: "Settings saved successfully." });
});

// TMDB Metadata Search
router.get("/api/admin/tmdb/search", authAdmin, async (req, res) => {
  const q = String(req.query.query || req.query.q || "").trim();
  const year = req.query.year ? Number(req.query.year) : null;
  const type = req.query.type === "series" ? "series" : "movie";
  if (!q) return res.status(400).json({ error: "Search query is required." });

  try {
    const results = await searchMovieMeta(q, year, type);
    res.json({ results });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch metadata: " + err.message });
  }
});

// Check Duplicate Title
router.get("/api/admin/titles/check-duplicate", authAdmin, (req, res) => {
  const name = String(req.query.name || "").trim();
  const year = req.query.year ? Number(req.query.year) : null;
  const language = req.query.language || null;
  const excludeId = req.query.excludeId ? Number(req.query.excludeId) : null;

  const dup = checkDuplicateTitle(name, year, language, excludeId);
  res.json({ isDuplicate: Boolean(dup), duplicate: dup });
});

// List All Titles with pagination and filters
router.get("/api/admin/titles", authAdmin, (req, res) => {
  const { q = "", language = "", type = "", published = "" } = req.query;
  const where = [];
  const args = [];

  if (q) {
    where.push("(name LIKE ? OR description LIKE ? OR genre LIKE ?)");
    args.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (language && language !== "All") {
    where.push("language = ?");
    args.push(language);
  }
  if (["movie", "series"].includes(type)) {
    where.push("type = ?");
    args.push(type);
  }
  if (published === "1" || published === "true") {
    where.push("published = 1");
  } else if (published === "0" || published === "false") {
    where.push("published = 0");
  }

  const whereClause = where.length ? "WHERE " + where.join(" AND ") : "";
  const rows = db.prepare(`SELECT * FROM titles ${whereClause} ORDER BY created_at DESC, id DESC`).all(...args);

  // Quick stats
  const totalCount = db.prepare("SELECT COUNT(*) as count FROM titles").get()?.count || 0;
  const movieCount = db.prepare("SELECT COUNT(*) as count FROM titles WHERE type='movie'").get()?.count || 0;
  const seriesCount = db.prepare("SELECT COUNT(*) as count FROM titles WHERE type='series'").get()?.count || 0;

  res.json({
    titles: rows.map(titleRow),
    stats: { total: totalCount, movies: movieCount, series: seriesCount },
  });
});

// Single Title Publish / Upload
router.post("/api/admin/titles", authAdmin, upload.single("video"), async (req, res) => {
  const b = req.body || {};
  let name = String(b.name || "").trim();
  const type = ["movie", "series"].includes(b.type) ? b.type : "movie";
  let language = SUPPORTED_LANGUAGES.includes(b.language) ? b.language : "Kannada";

  if (!name && req.file) {
    const parsed = parseFilename(req.file.originalname);
    name = parsed.name;
    if (!b.language) language = parsed.language;
  }

  if (!name) {
    return res.status(400).json({ error: "Movie title is required." });
  }

  // Duplicate check
  const allowDup = b.allow_duplicate === "true" || b.allow_duplicate === true;
  const dup = checkDuplicateTitle(name, b.year ? Number(b.year) : null, language);
  if (dup && !allowDup) {
    if (req.file) deleteStoredVideo(req.file.filename);
    return res.status(409).json({
      error: `Duplicate detected: "${name}" (${dup.year || "Unknown Year"}) already exists in ${dup.language}.`,
      duplicate: dup,
    });
  }

  if (!validHttpUrl(b.poster_url) || !validHttpUrl(b.video_url)) {
    if (req.file) deleteStoredVideo(req.file.filename);
    return res.status(400).json({ error: "Poster and video URLs must be valid HTTP(S) links." });
  }

  if (!req.file && !b.video_url) {
    return res.status(400).json({ error: "Upload a video file or provide a video stream URL." });
  }

  // Auto TMDB metadata enrichment
  let movieData = {
    name,
    type,
    language,
    genre: b.genre || "",
    year: b.year ? Number(b.year) : null,
    description: b.description || "",
    poster_url: b.poster_url || "",
    backdrop_url: b.backdrop_url || "",
    rating: b.rating ? Number(b.rating) : 8.5,
  };

  if (b.auto_tmdb === "true" || !movieData.poster_url || !movieData.description) {
    try {
      movieData = await autoEnrichMovie(movieData);
    } catch (err) {
      console.warn("Auto-enrichment note:", err.message);
    }
  }

  // Process video file and storage
  let videoFile = "";
  let videoUrl = b.video_url || "";
  let sourceType = "external";
  let fileSize = 0;
  let fileHash = "";

  if (req.file) {
    const processed = await processVideoFile(req.file);
    videoFile = processed.filename;
    sourceType = processed.sourceType;
    fileSize = processed.size;
    fileHash = processed.hash;
    if (sourceType === "cloud") {
      videoUrl = processed.videoUrl;
    }
  }

  const result = db.prepare(`
    INSERT INTO titles (name, type, language, genre, year, description, poster_url, backdrop_url, video_url, video_file, source_type, file_size, file_hash, rating, published)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    movieData.name.slice(0, 160),
    movieData.type,
    movieData.language,
    (movieData.genre || "Drama").slice(0, 120),
    movieData.year || new Date().getFullYear(),
    (movieData.description || "").slice(0, 3000),
    movieData.poster_url || "",
    movieData.backdrop_url || "",
    videoUrl || "",
    videoFile || "",
    sourceType,
    fileSize,
    fileHash,
    movieData.rating || 8.5,
    b.published === "false" || b.published === 0 ? 0 : 1
  );

  const inserted = db.prepare("SELECT * FROM titles WHERE id = ?").get(result.lastInsertRowid);
  res.status(201).json({ ok: true, id: result.lastInsertRowid, title: titleRow(inserted) });
});

// Bulk Video File Upload (Multiple Files at Once)
router.post("/api/admin/titles/bulk-upload", authAdmin, upload.array("videos", 30), async (req, res) => {
  const files = req.files || [];
  if (!files.length) {
    return res.status(400).json({ error: "Please select at least one video file to upload." });
  }

  const defaultLanguage = SUPPORTED_LANGUAGES.includes(req.body.default_language) ? req.body.default_language : "Kannada";
  const defaultType = req.body.default_type === "series" ? "series" : "movie";
  const autoTmdb = req.body.auto_tmdb !== "false";

  const inserted = [];
  const duplicates = [];

  for (const file of files) {
    try {
      const parsed = parseFilename(file.originalname);
      const language = SUPPORTED_LANGUAGES.includes(parsed.language) ? parsed.language : defaultLanguage;
      const type = defaultType;

      // Duplicate check
      const dup = checkDuplicateTitle(parsed.name, parsed.year, language);
      if (dup) {
        deleteStoredVideo(file.filename);
        duplicates.push({ filename: file.originalname, name: parsed.name, existing: dup });
        continue;
      }

      let movieData = {
        name: parsed.name,
        type,
        language,
        year: parsed.year || new Date().getFullYear(),
        genre: "Drama",
        description: "",
        poster_url: "",
        backdrop_url: "",
        rating: 8.5,
      };

      if (autoTmdb) {
        try {
          movieData = await autoEnrichMovie(movieData);
        } catch (e) {
          console.warn(`TMDB enrich note for ${parsed.name}:`, e.message);
        }
      }

      const processed = await processVideoFile(file);

      const resInsert = db.prepare(`
        INSERT INTO titles (name, type, language, genre, year, description, poster_url, backdrop_url, video_url, video_file, source_type, file_size, file_hash, rating, published)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
      `).run(
        movieData.name.slice(0, 160),
        movieData.type,
        movieData.language,
        (movieData.genre || "Drama").slice(0, 120),
        movieData.year || new Date().getFullYear(),
        (movieData.description || "").slice(0, 3000),
        movieData.poster_url || "",
        movieData.backdrop_url || "",
        processed.sourceType === "cloud" ? processed.videoUrl : "",
        processed.filename,
        processed.sourceType,
        processed.size,
        processed.hash,
        movieData.rating || 8.5
      );

      const row = db.prepare("SELECT * FROM titles WHERE id = ?").get(resInsert.lastInsertRowid);
      inserted.push(titleRow(row));
    } catch (err) {
      console.error(`Bulk upload file error (${file.originalname}):`, err);
      deleteStoredVideo(file.filename);
    }
  }

  res.status(201).json({
    ok: true,
    totalFiles: files.length,
    uploaded: inserted.length,
    duplicatesCount: duplicates.length,
    titles: inserted,
    duplicates,
  });
});

// Bulk Metadata / URL Import (JSON / Batch)
router.post("/api/admin/titles/bulk-import", authAdmin, async (req, res) => {
  const items = Array.isArray(req.body?.titles) ? req.body.titles : [];
  if (!items.length) {
    return res.status(400).json({ error: "Array of titles required in 'titles' property." });
  }

  const autoTmdb = req.body.auto_tmdb !== false;
  const imported = [];
  const duplicates = [];

  for (const item of items) {
    const name = String(item.name || "").trim();
    if (!name) continue;
    const type = ["movie", "series"].includes(item.type) ? item.type : "movie";
    const language = SUPPORTED_LANGUAGES.includes(item.language) ? item.language : "Kannada";
    const year = item.year ? Number(item.year) : null;

    const dup = checkDuplicateTitle(name, year, language);
    if (dup) {
      duplicates.push({ name, existing: dup });
      continue;
    }

    let movieData = {
      name,
      type,
      language,
      genre: item.genre || "",
      year: year || new Date().getFullYear(),
      description: item.description || "",
      poster_url: item.poster_url || "",
      backdrop_url: item.backdrop_url || "",
      video_url: item.video_url || "",
      rating: item.rating ? Number(item.rating) : 8.5,
    };

    if (autoTmdb && (!movieData.poster_url || !movieData.description)) {
      try {
        movieData = await autoEnrichMovie(movieData);
      } catch {}
    }

    const ins = db.prepare(`
      INSERT INTO titles (name, type, language, genre, year, description, poster_url, backdrop_url, video_url, source_type, rating, published)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'external', ?, 1)
    `).run(
      movieData.name.slice(0, 160),
      movieData.type,
      movieData.language,
      (movieData.genre || "Drama").slice(0, 120),
      movieData.year || new Date().getFullYear(),
      (movieData.description || "").slice(0, 3000),
      movieData.poster_url || "",
      movieData.backdrop_url || "",
      movieData.video_url || "",
      movieData.rating || 8.5
    );

    const row = db.prepare("SELECT * FROM titles WHERE id = ?").get(ins.lastInsertRowid);
    imported.push(titleRow(row));
  }

  res.status(201).json({
    ok: true,
    total: items.length,
    importedCount: imported.length,
    duplicatesCount: duplicates.length,
    titles: imported,
    duplicates,
  });
});

// Edit Title Details
router.put("/api/admin/titles/:id", authAdmin, (req, res) => {
  const b = req.body || {};
  const id = Number(req.params.id);
  const existing = db.prepare("SELECT * FROM titles WHERE id = ?").get(id);
  if (!existing) return res.status(404).json({ error: "Title not found." });

  if (b.video_url && !validHttpUrl(b.video_url)) return res.status(400).json({ error: "Invalid video URL." });
  if (b.poster_url && !validHttpUrl(b.poster_url)) return res.status(400).json({ error: "Invalid poster URL." });

  const updatedName = b.name !== undefined ? String(b.name).trim().slice(0, 160) : existing.name;
  const updatedType = ["movie", "series"].includes(b.type) ? b.type : existing.type;
  const updatedLang = SUPPORTED_LANGUAGES.includes(b.language) ? b.language : existing.language;
  const updatedGenre = b.genre !== undefined ? String(b.genre).slice(0, 120) : existing.genre;
  const updatedYear = b.year !== undefined ? (b.year ? Number(b.year) : null) : existing.year;
  const updatedDesc = b.description !== undefined ? String(b.description).slice(0, 3000) : existing.description;
  const updatedPoster = b.poster_url !== undefined ? String(b.poster_url) : existing.poster_url;
  const updatedBackdrop = b.backdrop_url !== undefined ? String(b.backdrop_url) : existing.backdrop_url;
  const updatedVideoUrl = b.video_url !== undefined ? String(b.video_url) : existing.video_url;
  const updatedRating = b.rating !== undefined ? Number(b.rating) : existing.rating;
  const updatedPublished = b.published !== undefined ? (b.published ? 1 : 0) : existing.published;

  db.prepare(`
    UPDATE titles SET
      name = ?, type = ?, language = ?, genre = ?, year = ?, description = ?,
      poster_url = ?, backdrop_url = ?, video_url = ?, rating = ?, published = ?
    WHERE id = ?
  `).run(
    updatedName,
    updatedType,
    updatedLang,
    updatedGenre,
    updatedYear,
    updatedDesc,
    updatedPoster,
    updatedBackdrop,
    updatedVideoUrl,
    updatedRating,
    updatedPublished,
    id
  );

  const updatedRow = db.prepare("SELECT * FROM titles WHERE id = ?").get(id);
  res.json({ ok: true, title: titleRow(updatedRow) });
});

// Delete Single Title
router.delete("/api/admin/titles/:id", authAdmin, (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare("SELECT video_file FROM titles WHERE id = ?").get(id);
  if (!row) return res.status(404).json({ error: "Title not found." });

  db.prepare("DELETE FROM titles WHERE id = ?").run(id);
  if (row.video_file) {
    deleteStoredVideo(row.video_file);
  }
  res.json({ ok: true, id, message: "Title deleted successfully." });
});

// Batch Actions (Bulk Delete, Bulk Publish, Bulk Unpublish)
router.post("/api/admin/titles/batch-action", authAdmin, (req, res) => {
  const { action, ids = [] } = req.body || {};
  if (!Array.isArray(ids) || !ids.length) {
    return res.status(400).json({ error: "IDs array is required." });
  }

  const numIds = ids.map(Number).filter(Number.isFinite);
  if (!numIds.length) {
    return res.status(400).json({ error: "Valid title IDs required." });
  }

  const placeholders = numIds.map(() => "?").join(",");

  if (action === "publish") {
    db.prepare(`UPDATE titles SET published = 1 WHERE id IN (${placeholders})`).run(...numIds);
    return res.json({ ok: true, count: numIds.length, action: "published" });
  } else if (action === "unpublish") {
    db.prepare(`UPDATE titles SET published = 0 WHERE id IN (${placeholders})`).run(...numIds);
    return res.json({ ok: true, count: numIds.length, action: "unpublished" });
  } else if (action === "delete") {
    const rows = db.prepare(`SELECT video_file FROM titles WHERE id IN (${placeholders})`).all(...numIds);
    rows.forEach((r) => {
      if (r.video_file) deleteStoredVideo(r.video_file);
    });
    db.prepare(`DELETE FROM titles WHERE id IN (${placeholders})`).run(...numIds);
    return res.json({ ok: true, count: numIds.length, action: "deleted" });
  }

  res.status(400).json({ error: "Invalid action. Supported: 'publish', 'unpublish', 'delete'." });
});

module.exports = router;
