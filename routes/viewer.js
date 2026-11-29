const express = require("express");
const path = require("path");
const fs = require("fs");
const { db, UPLOAD_DIR, titleRow } = require("../db");

const router = express.Router();

router.get("/api/health", (_req, res) => res.json({ ok: true, app: "ADYAMOVE" }));

router.get("/api/titles", (req, res) => {
  const { q = "", language = "", type = "", genre = "" } = req.query;
  const where = ["published=1"], args = [];
  if (q) { where.push("(name LIKE ? OR description LIKE ? OR genre LIKE ?)"); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (language && language !== "All") { where.push("language=?"); args.push(language); }
  if (["movie", "series"].includes(type)) { where.push("type=?"); args.push(type); }
  if (genre && genre !== "All") { where.push("genre LIKE ?"); args.push(`%${genre}%`); }
  const rows = db.prepare(`SELECT * FROM titles WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC`).all(...args);
  res.json({ titles: rows.map(titleRow) });
});

router.get("/api/titles/:id", (req, res) => {
  const row = db.prepare("SELECT * FROM titles WHERE id=? AND published=1").get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: "Title not found." });
  res.json({ title: titleRow(row) });
});

router.get("/api/videos/:id/stream", (req, res) => {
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

router.get("/api/videos/:id/download", (req, res) => {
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

module.exports = router;
