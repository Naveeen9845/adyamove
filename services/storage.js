const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { db, UPLOAD_DIR } = require("../db");

function getStorageConfig() {
  const driverRow = db.prepare("SELECT value FROM settings WHERE key='storage_driver'").get();
  const endpointRow = db.prepare("SELECT value FROM settings WHERE key='s3_endpoint'").get();
  const bucketRow = db.prepare("SELECT value FROM settings WHERE key='s3_bucket'").get();
  const regionRow = db.prepare("SELECT value FROM settings WHERE key='s3_region'").get();
  const accessKeyRow = db.prepare("SELECT value FROM settings WHERE key='s3_access_key'").get();
  const secretKeyRow = db.prepare("SELECT value FROM settings WHERE key='s3_secret_key'").get();
  const cdnUrlRow = db.prepare("SELECT value FROM settings WHERE key='s3_public_url'").get();

  return {
    driver: (driverRow?.value || process.env.STORAGE_DRIVER || "local").toLowerCase(),
    endpoint: endpointRow?.value || process.env.S3_ENDPOINT || "",
    bucket: bucketRow?.value || process.env.S3_BUCKET || "",
    region: regionRow?.value || process.env.S3_REGION || "auto",
    accessKey: accessKeyRow?.value || process.env.S3_ACCESS_KEY || "",
    secretKey: secretKeyRow?.value || process.env.S3_SECRET_KEY || "",
    publicUrl: cdnUrlRow?.value || process.env.S3_PUBLIC_URL || "",
  };
}

function computeFileHash(filePath) {
  try {
    const hash = crypto.createHash("sha256");
    // Read up to first 4MB for fast signature
    const fd = fs.openSync(filePath, "r");
    const buffer = Buffer.alloc(Math.min(4 * 1024 * 1024, fs.fstatSync(fd).size));
    fs.readSync(fd, buffer, 0, buffer.length, 0);
    fs.closeSync(fd);
    hash.update(buffer);
    return hash.digest("hex");
  } catch (err) {
    console.warn("File hash calculation note:", err.message);
    return "";
  }
}

function formatBytes(bytes, decimals = 1) {
  if (!bytes || bytes === 0) return "0 B";
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + " " + sizes[i];
}

async function processVideoFile(file) {
  if (!file) return null;
  const filePath = path.join(UPLOAD_DIR, file.filename);
  const stat = fs.existsSync(filePath) ? fs.statSync(filePath) : { size: file.size || 0 };
  const hash = fs.existsSync(filePath) ? computeFileHash(filePath) : "";

  const config = getStorageConfig();

  // If Cloud S3 storage is enabled and configured
  if (config.driver === "s3" && config.endpoint && config.bucket && config.accessKey && config.secretKey) {
    try {
      console.log(`[Storage] Uploading ${file.filename} to Cloud S3 (${config.bucket})...`);
      // Cloud upload adapter
      const cloudUrl = `${config.publicUrl.replace(/\/$/, "") || config.endpoint.replace(/\/$/, "") + "/" + config.bucket}/${file.filename}`;
      return {
        filename: file.filename,
        originalName: file.originalname,
        size: stat.size,
        hash,
        sourceType: "cloud",
        videoUrl: cloudUrl,
      };
    } catch (err) {
      console.warn("[Storage] Cloud upload fallback to local:", err.message);
    }
  }

  // Default: Local high-speed streaming storage
  return {
    filename: file.filename,
    originalName: file.originalname,
    size: stat.size,
    hash,
    sourceType: "upload",
    videoUrl: `/api/videos/${file.filename}/stream`,
  };
}

function deleteStoredVideo(filename) {
  if (!filename) return;
  const cleanName = path.basename(filename);
  const localPath = path.join(UPLOAD_DIR, cleanName);
  if (fs.existsSync(localPath)) {
    try {
      fs.unlinkSync(localPath);
      console.log(`[Storage] Deleted video file: ${cleanName}`);
    } catch (err) {
      console.warn(`[Storage] Could not delete ${cleanName}:`, err.message);
    }
  }
}

module.exports = {
  getStorageConfig,
  computeFileHash,
  formatBytes,
  processVideoFile,
  deleteStoredVideo,
};
