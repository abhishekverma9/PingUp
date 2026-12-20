import multer from "multer";
import os from "os";
import path from "path";
import crypto from "crypto";
import fs from "fs";

const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
const ALLOWED_MIME_PREFIXES = ["image/", "video/", "audio/"];
const ALLOWED_EXACT_MIMES = new Set([
  "application/pdf",
  "text/plain",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);
const BLOCKED_MIMES = new Set(["image/svg+xml"]);

const storage = multer.diskStorage({
  destination: (req, file, callback) => {
    callback(null, os.tmpdir());
  },
  filename: (req, file, callback) => {
    const ext = path.extname(file.originalname || "").slice(0, 10);
    callback(null, `${crypto.randomUUID()}${ext}`);
  },
});

const fileFilter = (req, file, callback) => {
  const mime = (file.mimetype || "").toLowerCase();
  if (BLOCKED_MIMES.has(mime)) {
    const err = new Error("SVG uploads are not allowed");
    err.statusCode = 400;
    return callback(err);
  }

  const isAllowed =
    ALLOWED_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix)) ||
    ALLOWED_EXACT_MIMES.has(mime);

  if (!isAllowed) {
    const err = new Error("Unsupported file type");
    err.statusCode = 400;
    return callback(err);
  }

  callback(null, true);
};

const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_SIZE_BYTES },
  fileFilter,
});

export const cleanupUploadedFiles = async (req) => {
  const files = [
    ...(req.file ? [req.file] : []),
    ...(req.files ? Object.values(req.files).flat() : []),
  ];
  if (!files.length) return;

  await Promise.allSettled(
    files
      .filter((f) => f?.path)
      .map((f) => fs.promises.unlink(f.path).catch(() => {}))
  );
};

export default upload;