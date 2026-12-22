const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn } = require("child_process");

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "127.0.0.1";
const ROOT = path.resolve(__dirname);
const PUBLIC_DIR = path.resolve(ROOT, "public");
const MODELS_DIR = path.resolve(PUBLIC_DIR, "models");
const OUTPUT_DIR = path.resolve(ROOT, "outputs");
const TMP_DIR = path.resolve(ROOT, "tmp");
const DRIVE_CONFIG_PATH = path.resolve(ROOT, "drive_config.json");

const JOB_ID_RE = /^job_\d+_[a-z0-9]{4,12}$/;
const AUDIO_EXTS = new Set(["mp3", "wav", "m4a", "ogg", "aac", "opus"]);
const MODEL_EXTS = new Set([".glb", ".gltf", ".bin", ".hdr", ".png", ".jpg", ".jpeg"]);
const DRIVE_EXTS = new Set([...MODEL_EXTS, ".wav", ".mp3", ".m4a", ".ogg", ".aac", ".opus", ".json"]);

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const FFMPEG_TIMEOUT_MS = 10 * 60 * 1000;

for (const dir of [PUBLIC_DIR, MODELS_DIR, OUTPUT_DIR, TMP_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

// Clean stale temp job folders on startup
function cleanStaleTmp() {
  try {
    for (const entry of fs.readdirSync(TMP_DIR)) {
      if (JOB_ID_RE.test(entry) || entry.endsWith(".tmp")) {
        fs.rmSync(path.join(TMP_DIR, entry), { recursive: true, force: true });
      }
    }
  } catch (_) {}
}
// cleanStaleTmp() is called strictly inside server.listen() so npm test never deletes active renders

const activeProcs = new Map();
const canceledJobs = new Set();

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".bin": "application/octet-stream",
  ".hdr": "application/octet-stream",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".aac": "audio/aac",
  ".opus": "audio/opus",
  ".mp4": "video/mp4",
  ".md": "text/markdown; charset=utf-8",
};

const QUALITY_MAP = {
  low: { crf: "28", preset: "ultrafast" },
  medium: { crf: "23", preset: "veryfast" },
  high: { crf: "18", preset: "fast" },
  ultra: { crf: "14", preset: "medium" },
};

function isInside(baseDir, targetPath) {
  const base = path.resolve(baseDir) + path.sep;
  return path.resolve(targetPath).startsWith(base);
}


let _prevCpu = null;
let _cachedDevice = null;
function getDeviceLabel() {
  if (_cachedDevice) return _cachedDevice;
  try {
    const { execSync } = require("child_process");
    const brand = execSync("getprop ro.product.brand", { timeout: 600, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    const model = execSync("getprop ro.product.model", { timeout: 600, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    if (model) {
      _cachedDevice = brand && !model.toLowerCase().startsWith(brand.toLowerCase()) ? `${brand} ${model}` : model;
      return _cachedDevice;
    }
  } catch (_) {}
  _cachedDevice = `${os.platform()} (${os.arch()})`;
  return _cachedDevice;
}
function getCpuPercent() {
  const cpus = os.cpus() || [];
  let idle = 0, total = 0;
  for (const c of cpus) {
    for (const t of Object.values(c.times)) total += t;
    idle += c.times.idle;
  }
  if (!_prevCpu) {
    _prevCpu = { idle, total };
    return Math.min(100, Math.round((os.loadavg()[0] / Math.max(1, cpus.length)) * 100));
  }
  const dIdle = idle - _prevCpu.idle;
  const dTotal = total - _prevCpu.total;
  _prevCpu = { idle, total };
  if (dTotal <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((1 - dIdle / dTotal) * 100)));
}
function getDirStats(dir) {
  let bytes = 0, files = 0;
  if (!fs.existsSync(dir)) return { bytes, files };
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      try {
        if (ent.isDirectory()) walk(p);
        else if (ent.isFile()) { bytes += fs.statSync(p).size; files++; }
      } catch (_) {}
    }
  };
  walk(dir);
  return { bytes, files };
}

function sendJson(res, status, data) {
  if (res.headersSent) return;
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function isAllowedOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // curl / direct local requests
  try {
    const u = new URL(origin);
    return (u.hostname === "localhost" || u.hostname === "127.0.0.1") && String(u.port || "80") === String(PORT);
  } catch (_) {
    return false;
  }
}

function isAllowedHost(req) {
  const host = String(req.headers.host || "").split(":")[0].toLowerCase();
  return !host || host === "localhost" || host === "127.0.0.1";
}

function readRawBody(req, maxBytes = MAX_UPLOAD_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let failed = false;
    req.on("data", (chunk) => {
      if (failed) return;
      total += chunk.length;
      if (total > maxBytes) {
        failed = true;
        const limitLabel = maxBytes < 1024 * 1024 ? `${Math.round(maxBytes / 1024)} KB` : `${Math.round(maxBytes / (1024 * 1024))} MB`;
        const err = new Error(`Ukuran file melebihi batas maksimal (${limitLabel}).`);
        err.statusCode = 413;
        reject(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!failed) resolve(Buffer.concat(chunks));
    });
    req.on("error", (err) => {
      if (!failed) reject(err);
    });
  });
}

function safeName(name) {
  const cleaned = path.basename(String(name || "")).replace(/[<>:"/\\|?*\x00-\x1f]/g, "").trim();
  if (!cleaned || cleaned === "." || cleaned === "..") return "";
  return cleaned;
}

function validJobId(raw) {
  const s = String(raw || "");
  return JOB_ID_RE.test(s) ? s : "";
}

function resolveJobDir(jobId) {
  const clean = validJobId(jobId);
  if (!clean) return "";
  const full = path.resolve(TMP_DIR, clean);
  return isInside(TMP_DIR, full) ? full : "";
}

function extractDriveId(input) {
  const s = String(input || "").trim();
  if (!s) return "";
  const m1 = s.match(/\/(?:d|folders)\/([a-zA-Z0-9_-]{10,})/);
  if (m1) return m1[1];
  const m2 = s.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (m2) return m2[1];
  if (/^[a-zA-Z0-9_-]{18,}$/.test(s)) return s;
  return "";
}

function loadDriveConfig() {
  try {
    const data = JSON.parse(fs.readFileSync(DRIVE_CONFIG_PATH, "utf8"));
    return {
      folderId: data.folderId || "",
      folderName: data.folderName || "cinema3d_assets",
      apiKey: data.apiKey || "",
      autoSyncOnRender: data.autoSyncOnRender !== false,
      files: data.files && typeof data.files === "object" ? data.files : {},
    };
  } catch (_) {
    return { folderId: "", folderName: "cinema3d_assets", apiKey: "", autoSyncOnRender: true, files: {} };
  }
}

function saveDriveConfig(cfg) {
  const tmp = `${DRIVE_CONFIG_PATH}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
  fs.renameSync(tmp, DRIVE_CONFIG_PATH);
}

function httpsGetJson(urlStr) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      urlStr,
      { headers: { "User-Agent": "Mozilla/5.0 (compatible; CodeVideoTermux/3.5)" } },
      (res) => {
        const chunks = [];
        res.on("data", (d) => chunks.push(d));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          try {
            const json = JSON.parse(text);
            if (res.statusCode >= 200 && res.statusCode < 300) resolve(json);
            else reject(new Error(json.error?.message || `HTTP ${res.statusCode}`));
          } catch (_) {
            reject(new Error(`Respon Drive API tidak valid (HTTP ${res.statusCode}).`));
          }
        });
        res.on("error", reject);
      }
    );
    req.on("error", reject);
    req.setTimeout(20000, () => req.destroy(new Error("Koneksi ke Google Drive API timeout.")));
  });
}

function downloadHttpsToFile(targetUrl, outPath, maxRedirects = 6, maxBytes = MAX_UPLOAD_BYTES) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      fn(val);
    };

    const doGet = (urlStr, left, cookieHeader = "") => {
      let parsed;
      try {
        parsed = new URL(urlStr);
      } catch (_) {
        return done(reject, new Error("URL tidak valid."));
      }
      const req = https.get(
        parsed,
        {
          headers: {
            "User-Agent": "Mozilla/5.0 (compatible; CodeVideoTermux/3.5)",
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          },
        },
        (res) => {
          const cookies = (res.headers["set-cookie"] || [])
            .map((c) => c.split(";")[0])
            .join("; ");
          const nextCookie = cookies || cookieHeader;

          if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
            res.resume();
            if (left <= 0) return done(reject, new Error("Terlalu banyak redirect."));
            return doGet(new URL(res.headers.location, urlStr).toString(), left - 1, nextCookie);
          }

          if (res.statusCode !== 200) {
            res.resume();
            return done(reject, new Error(`HTTP ${res.statusCode} — pastikan file diset 'Siapa saja yang memiliki link'.`));
          }

          const ct = String(res.headers["content-type"] || "").toLowerCase();
          if (ct.includes("text/html")) {
            const chunks = [];
            res.on("data", (d) => chunks.push(d));
            res.on("end", () => {
              const html = Buffer.concat(chunks).toString("utf8");
              const uuidMatch = html.match(/name="uuid"\s+value="([^"]+)"/);
              const idMatch = html.match(/name="id"\s+value="([^"]+)"/);
              if (uuidMatch && idMatch && left > 0) {
                const confirmUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(
                  idMatch[1]
                )}&export=download&confirm=t&uuid=${encodeURIComponent(uuidMatch[1])}`;
                return doGet(confirmUrl, left - 1, nextCookie);
              }
              done(
                reject,
                new Error(
                  "Drive meminta login/izin. Set akses file ke 'Siapa saja yang memiliki link' atau sync via rclone."
                )
              );
            });
            res.on("error", (err) => done(reject, err));
            return;
          }

          const cd = String(res.headers["content-disposition"] || "");
          const fnMatch = cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
          const remoteName = fnMatch ? decodeURIComponent(fnMatch[1]) : "";

          let received = 0;
          const ws = fs.createWriteStream(outPath);
          res.on("data", (chunk) => {
            received += chunk.length;
            if (received > maxBytes) {
              req.destroy();
              ws.destroy();
              try { fs.unlinkSync(outPath); } catch (_) {}
              done(reject, new Error("Ukuran file melebihi batas 100 MB untuk unduh otomatis."));
            }
          });
          res.on("aborted", () => {
            ws.destroy();
            try { fs.unlinkSync(outPath); } catch (_) {}
            done(reject, new Error("Unduhan dari Google Drive terputus di tengah."));
          });
          res.on("error", (err) => {
            ws.destroy();
            try { fs.unlinkSync(outPath); } catch (_) {}
            done(reject, err);
          });
          res.pipe(ws);
          ws.on("finish", () => ws.close(() => done(resolve, { size: received, remoteName })));
          ws.on("error", (err) => {
            try { fs.unlinkSync(outPath); } catch (_) {}
            done(reject, err);
          });
        }
      );
      req.on("error", (err) => done(reject, err));
      req.setTimeout(30000, () => {
        req.destroy(new Error("Koneksi ke Google Drive timeout."));
      });
    };
    doGet(targetUrl, maxRedirects);
  });
}

async function scanDriveFolderRecursive(folderId, apiKey, mapOut, depth = 0) {
  if (depth > 3) return;
  const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
  const fields = encodeURIComponent("files(id,name,mimeType,size)");
  const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=${fields}&pageSize=100&key=${encodeURIComponent(apiKey)}`;
  const data = await httpsGetJson(url);
  for (const f of data.files || []) {
    if (f.mimeType === "application/vnd.google-apps.folder") {
      await scanDriveFolderRecursive(f.id, apiKey, mapOut, depth + 1);
    } else {
      const ext = path.extname(f.name || "").toLowerCase();
      if (DRIVE_EXTS.has(ext)) {
        mapOut[f.name] = f.id;
      }
    }
  }
}

async function downloadDriveFileToModels(fileId, targetName, apiKey = "") {
  const safe = safeName(targetName);
  const tempPath = path.join(TMP_DIR, `drive_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.tmp`);
  const dlUrl = apiKey
    ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&key=${encodeURIComponent(apiKey)}`
    : `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
  try {
    const result = await downloadHttpsToFile(dlUrl, tempPath);
    let finalName = safe || safeName(result.remoteName) || `${fileId}.glb`;
    const ext = path.extname(finalName).toLowerCase();
    if (!DRIVE_EXTS.has(ext)) {
      finalName = `${finalName}.glb`;
    }
    const dstPath = path.resolve(MODELS_DIR, finalName);
    if (!isInside(MODELS_DIR, dstPath)) throw new Error("Nama file tidak aman.");
    fs.renameSync(tempPath, dstPath);
    return { name: finalName, size: result.size, url: `models/${encodeURIComponent(finalName)}` };
  } catch (err) {
    try { fs.unlinkSync(tempPath); } catch (_) {}
    throw err;
  }
}

function parseRangeHeader(rangeHeader, fileSize) {
  if (!rangeHeader || !rangeHeader.startsWith("bytes=")) return null;
  const spec = rangeHeader.slice(6).split(",")[0].trim();
  const match = spec.match(/^(\d*)-(\d*)$/);
  if (!match) return { error: 416 };
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return { error: 416 };

  let start, end;
  if (!startStr) {
    // Suffix range: bytes=-N
    const suffix = parseInt(endStr, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return { error: 416 };
    start = Math.max(0, fileSize - suffix);
    end = fileSize - 1;
  } else {
    start = parseInt(startStr, 10);
    end = endStr ? Math.min(parseInt(endStr, 10), fileSize - 1) : fileSize - 1;
  }
  if (start < 0 || start >= fileSize || start > end) return { error: 416 };
  return { start, end };
}

function runFfmpeg(jobId, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
    activeProcs.set(jobId, proc);
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill("SIGKILL");
    }, FFMPEG_TIMEOUT_MS);

    proc.stderr.on("data", (d) => {
      stderr += d.toString();
      if (stderr.length > 8000) stderr = stderr.slice(-4000);
    });
    proc.on("error", (err) => {
      clearTimeout(timer);
      activeProcs.delete(jobId);
      canceledJobs.delete(jobId);
      if (err.code === "ENOENT") {
        reject(new Error("FFmpeg belum terpasang. Jalankan: pkg install ffmpeg"));
      } else {
        reject(err);
      }
    });
    proc.on("close", (code, signal) => {
      clearTimeout(timer);
      activeProcs.delete(jobId);
      if (canceledJobs.delete(jobId)) return reject(new Error("Render dibatalkan."));
      if (timedOut) reject(new Error("FFmpeg timeout (lebih dari 10 menit)."));
      else if (signal === "SIGTERM" || signal === "SIGKILL") reject(new Error("Render dibatalkan."));
      else if (code === 0) resolve();
      else reject(new Error(`FFmpeg gagal (kode ${code}): ${stderr.slice(-400)}`));
    });
  });
}

function listVideos() {
  return fs
    .readdirSync(OUTPUT_DIR)
    .filter((f) => f.endsWith(".mp4"))
    .map((name) => {
      const full = path.join(OUTPUT_DIR, name);
      const stat = fs.statSync(full);
      return {
        name,
        size: stat.size,
        mtime: stat.mtimeMs,
        url: `/outputs/${encodeURIComponent(name)}`,
      };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

function listModels() {
  return fs
    .readdirSync(MODELS_DIR)
    .filter((f) => DRIVE_EXTS.has(path.extname(f).toLowerCase()))
    .map((name) => {
      const full = path.join(MODELS_DIR, name);
      const stat = fs.statSync(full);
      return {
        name,
        ext: path.extname(name).toLowerCase(),
        size: stat.size,
        url: `models/${encodeURIComponent(name)}`,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function cleanupDir(dir) {
  if (!dir || !isInside(TMP_DIR, dir)) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {}
}

function serveStatic(req, res, pathname) {
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  let decoded;
  try { decoded = decodeURIComponent(rel); } catch (_) {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Bad request");
  }
  const filePath = path.resolve(PUBLIC_DIR, decoded);
  if (!isInside(PUBLIC_DIR, filePath) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("404 Tidak ditemukan");
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
}

function serveVideo(req, res, fileName, asDownload) {
  const clean = safeName(fileName);
  const full = path.resolve(OUTPUT_DIR, clean);
  if (!clean || !isInside(OUTPUT_DIR, full) || !fs.existsSync(full)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Video tidak ditemukan");
  }
  const stat = fs.statSync(full);
  const headers = {
    "Content-Type": "video/mp4",
    "Accept-Ranges": "bytes",
  };
  if (asDownload) {
    headers["Content-Disposition"] = `attachment; filename="${clean}"`;
  }
  if (req.headers.range && !asDownload) {
    const parsed = parseRangeHeader(req.headers.range, stat.size);
    if (!parsed || parsed.error === 416) {
      res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
      return res.end();
    }
    headers["Content-Range"] = `bytes ${parsed.start}-${parsed.end}/${stat.size}`;
    headers["Content-Length"] = parsed.end - parsed.start + 1;
    res.writeHead(206, headers);
    return fs.createReadStream(full, { start: parsed.start, end: parsed.end }).pipe(res);
  }
  headers["Content-Length"] = stat.size;
  res.writeHead(200, headers);
  fs.createReadStream(full).pipe(res);
}

function createServer() {
  return http.createServer(async (req, res) => {
    try {
      if (!isAllowedHost(req)) {
        return sendJson(res, 403, { error: "Host tidak diizinkan." });
      }
      if (["POST", "DELETE", "PUT"].includes(req.method) && !isAllowedOrigin(req)) {
        return sendJson(res, 403, { error: "Origin tidak diizinkan." });
      }

      const urlObj = new URL(req.url, `http://127.0.0.1:${PORT}`);
      const pathname = urlObj.pathname;

      // ---------- Google Drive Auto-Sync API ----------
      if (req.method === "GET" && pathname === "/api/drive/config") {
        const cfg = loadDriveConfig();
        return sendJson(res, 200, {
          folderId: cfg.folderId,
          folderName: cfg.folderName,
          hasApiKey: Boolean(cfg.apiKey),
          autoSyncOnRender: cfg.autoSyncOnRender,
          mappedCount: Object.keys(cfg.files || {}).length,
          files: cfg.files || {},
        });
      }

      if (req.method === "POST" && pathname === "/api/drive/config") {
        const raw = await readRawBody(req, 256 * 1024);
        const body = JSON.parse(raw.toString("utf8") || "{}");
        const cfg = loadDriveConfig();
        if (body.folderId !== undefined) cfg.folderId = extractDriveId(body.folderId) || String(body.folderId).trim();
        if (body.apiKey !== undefined) cfg.apiKey = String(body.apiKey).trim();
        if (body.autoSyncOnRender !== undefined) cfg.autoSyncOnRender = Boolean(body.autoSyncOnRender);
        if (body.files && typeof body.files === "object") cfg.files = { ...cfg.files, ...body.files };
        saveDriveConfig(cfg);
        return sendJson(res, 200, {
          ok: true,
          folderId: cfg.folderId,
          hasApiKey: Boolean(cfg.apiKey),
          autoSyncOnRender: cfg.autoSyncOnRender,
          mappedCount: Object.keys(cfg.files || {}).length,
        });
      }

      if (req.method === "POST" && pathname === "/api/drive/scan") {
        const cfg = loadDriveConfig();
        if (!cfg.folderId) return sendJson(res, 400, { error: "Folder ID Google Drive belum diisi." });
        if (!cfg.apiKey) {
          return sendJson(res, 400, {
            error: "Masukkan Google Drive API Key (gratis) untuk scan folder otomatis, atau pakai daftar file bawaan.",
          });
        }
        try {
          const discovered = {};
          await scanDriveFolderRecursive(cfg.folderId, cfg.apiKey, discovered, 0);
          cfg.files = { ...cfg.files, ...discovered };
          saveDriveConfig(cfg);
          return sendJson(res, 200, {
            ok: true,
            discoveredCount: Object.keys(discovered).length,
            mappedCount: Object.keys(cfg.files).length,
            files: cfg.files,
          });
        } catch (err) {
          return sendJson(res, 502, { error: `Gagal scan folder Drive: ${err.message}` });
        }
      }

      if (req.method === "POST" && pathname === "/api/drive/ensure") {
        const raw = await readRawBody(req, 256 * 1024);
        const body = JSON.parse(raw.toString("utf8") || "{}");
        const reqFiles = Array.isArray(body.files) ? body.files : [];
        const cfg = loadDriveConfig();

        const cached = [];
        const fetched = [];
        const missing = [];
        const failed = [];

        for (const rawRef of reqFiles) {
          const base = safeName(path.basename(String(rawRef || "")));
          if (!base || !DRIVE_EXTS.has(path.extname(base).toLowerCase())) continue;
          const localPath = path.resolve(MODELS_DIR, base);
          if (isInside(MODELS_DIR, localPath) && fs.existsSync(localPath)) {
            cached.push(base);
            continue;
          }
          const driveId = cfg.files?.[base];
          if (!driveId) {
            missing.push(base);
            continue;
          }
          try {
            const out = await downloadDriveFileToModels(driveId, base, cfg.apiKey || "");
            fetched.push(out.name);
          } catch (err) {
            failed.push({ file: base, error: err.message });
          }
        }

        return sendJson(res, 200, { ok: true, cached, fetched, missing, failed });
      }

      // ---------- Models / Local Cache API ----------
      if (req.method === "GET" && pathname === "/api/models") {
        return sendJson(res, 200, { models: listModels() });
      }

      if (req.method === "POST" && pathname === "/api/models/upload") {
        const name = safeName(urlObj.searchParams.get("name"));
        const ext = path.extname(name).toLowerCase();
        if (!name || !DRIVE_EXTS.has(ext)) {
          return sendJson(res, 400, { error: "Format tidak didukung. Gunakan .glb, .gltf, .hdr, .png, .jpg, atau audio/json." });
        }
        const buf = await readRawBody(req, MAX_UPLOAD_BYTES);
        const dst = path.resolve(MODELS_DIR, name);
        if (!isInside(MODELS_DIR, dst)) return sendJson(res, 400, { error: "Nama file tidak valid." });
        fs.writeFileSync(dst, buf);
        return sendJson(res, 200, { ok: true, name, size: buf.length, url: `models/${encodeURIComponent(name)}` });
      }

      if (req.method === "POST" && pathname === "/api/models/fetch-drive") {
        const raw = await readRawBody(req, 128 * 1024);
        const body = JSON.parse(raw.toString("utf8") || "{}");
        const fileId = extractDriveId(body.urlOrId);
        if (!fileId) return sendJson(res, 400, { error: "Link atau ID Google Drive tidak valid." });
        const cfg = loadDriveConfig();
        try {
          const result = await downloadDriveFileToModels(fileId, body.filename || "", cfg.apiKey || "");
          cfg.files = { ...cfg.files, [result.name]: fileId };
          saveDriveConfig(cfg);
          return sendJson(res, 200, { ok: true, ...result });
        } catch (err) {
          return sendJson(res, 502, { error: err.message });
        }
      }

      if (req.method === "DELETE" && pathname.startsWith("/api/models/")) {
        const name = safeName(decodeURIComponent(pathname.slice("/api/models/".length)));
        const full = path.resolve(MODELS_DIR, name);
        if (!name || !isInside(MODELS_DIR, full) || !fs.existsSync(full)) {
          return sendJson(res, 404, { error: "Aset tidak ditemukan." });
        }
        fs.unlinkSync(full);
        return sendJson(res, 200, { ok: true });
      }

      // ---------- Render API ----------
      if (req.method === "GET" && pathname === "/api/render/jobs") {
        const jobs = [];
        try {
          const dirs = fs.readdirSync(TMP_DIR).filter((d) => /^job_\d+_[a-z0-9]+$/i.test(d));
          for (const jobId of dirs) {
            const jobDir = resolveJobDir(jobId);
            if (!jobDir || !fs.existsSync(jobDir) || !fs.statSync(jobDir).isDirectory()) continue;
            let meta = {};
            const metaPath = path.join(jobDir, "meta.json");
            if (fs.existsSync(metaPath)) {
              try { meta = JSON.parse(fs.readFileSync(metaPath, "utf8")); } catch (_) {}
            }
            let nextFrame = 0;
            while (fs.existsSync(path.join(jobDir, `frame_${String(nextFrame).padStart(5, "0")}.jpg`))) {
              nextFrame++;
            }
            if (nextFrame > 0 || meta.total > 0) {
              jobs.push({
                jobId,
                nextFrame,
                total: Number(meta.total) || 0,
                fps: Number(meta.fps) || 30,
                quality: meta.quality || "high",
                mode: meta.mode || "2d",
                ratio: meta.ratio || "9:16",
                resolution: Number(meta.resolution) || 1920,
                audioFile: meta.audioFile || "",
                updatedAt: meta.updatedAt || fs.statSync(jobDir).mtimeMs,
              });
            }
          }
          jobs.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        } catch (_) {}
        return sendJson(res, 200, { jobs });
      }

      if (req.method === "POST" && pathname === "/api/render/start") {
        let meta = {};
        try {
          const raw = await readRawBody(req, 64 * 1024);
          if (raw && raw.length) meta = JSON.parse(raw.toString("utf8") || "{}");
        } catch (_) {}
        const jobId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const jobDir = resolveJobDir(jobId);
        fs.mkdirSync(jobDir, { recursive: true });
        meta.updatedAt = Date.now();
        try { fs.writeFileSync(path.join(jobDir, "meta.json"), JSON.stringify(meta)); } catch (_) {}
        return sendJson(res, 200, { jobId });
      }

      if (req.method === "POST" && pathname === "/api/render/frame") {
        const jobDir = resolveJobDir(urlObj.searchParams.get("jobId"));
        const index = Number(urlObj.searchParams.get("index"));
        if (!jobDir || !Number.isInteger(index) || index < 0) {
          return sendJson(res, 400, { error: "Parameter frame tidak valid." });
        }
        if (!fs.existsSync(jobDir)) return sendJson(res, 404, { error: "Sesi render tidak ditemukan." });
        const buf = await readRawBody(req, 15 * 1024 * 1024);
        fs.writeFileSync(path.join(jobDir, `frame_${String(index).padStart(5, "0")}.jpg`), buf);
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === "POST" && pathname === "/api/render/audio") {
        const jobDir = resolveJobDir(urlObj.searchParams.get("jobId"));
        const ext = String(urlObj.searchParams.get("ext") || "").replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
        if (!jobDir || !AUDIO_EXTS.has(ext)) {
          return sendJson(res, 400, { error: "Format audio tidak didukung. Gunakan mp3, wav, m4a, ogg, aac, atau opus." });
        }
        if (!fs.existsSync(jobDir)) return sendJson(res, 404, { error: "Sesi render tidak ditemukan." });
        const buf = await readRawBody(req, MAX_UPLOAD_BYTES);
        fs.writeFileSync(path.join(jobDir, `audio.${ext}`), buf);
        try {
          const mp = path.join(jobDir, "meta.json");
          const m = fs.existsSync(mp) ? JSON.parse(fs.readFileSync(mp, "utf8")) : {};
          m.audioFile = `audio.${ext}`;
          m.updatedAt = Date.now();
          fs.writeFileSync(mp, JSON.stringify(m));
        } catch (_) {}
        return sendJson(res, 200, { ok: true, file: `audio.${ext}` });
      }

      if (req.method === "POST" && pathname === "/api/render/finish") {
        const raw = await readRawBody(req, 1024 * 1024);
        const body = JSON.parse(raw.toString("utf8") || "{}");
        const jobId = validJobId(body.jobId);
        const jobDir = resolveJobDir(jobId);
        if (!jobDir || !fs.existsSync(jobDir)) {
          return sendJson(res, 400, { error: "Sesi render tidak valid atau tidak ditemukan." });
        }

        if (body.frames !== undefined) {
          const expectedFrames = Number(body.frames);
          if (!Number.isInteger(expectedFrames) || expectedFrames < 1) {
            return sendJson(res, 400, { error: "Jumlah frame tidak valid." });
          }
          const missingFrames = [];
          for (let i = 0; i < expectedFrames; i++) {
            const fp = path.join(jobDir, `frame_${String(i).padStart(5, "0")}.jpg`);
            if (!fs.existsSync(fp)) {
              missingFrames.push(i);
              if (missingFrames.length >= 5) break;
            }
          }
          if (missingFrames.length) {
            return sendJson(res, 400, {
              error: `Frame tidak lengkap (hilang mulai indeks: ${missingFrames.join(", ")}).`,
            });
          }
        }

        const fps = Math.max(12, Math.min(60, Number(body.fps) || 24));
        const q = QUALITY_MAP[String(body.quality || "medium").toLowerCase()] || QUALITY_MAP.medium;
        const audioFile = body.audioFile ? safeName(body.audioFile) : "";
        const slugTitle = String(body.title || "")
          .replace(/\.[^./\\]+$/, "")
          .replace(/[^a-zA-Z0-9\s_-]/g, " ")
          .trim()
          .replace(/[\s_]+/g, "-")
          .replace(/-+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 48) || "video";
        const _d = new Date();
        const _p2 = (n) => String(n).padStart(2, "0");
        const stamp = `${_d.getFullYear()}${_p2(_d.getMonth() + 1)}${_p2(_d.getDate())}-${_p2(_d.getHours())}${_p2(_d.getMinutes())}`;
        let outName = `${slugTitle}_${stamp}.mp4`;
        let dup = 2;
        while (fs.existsSync(path.resolve(OUTPUT_DIR, outName)) && dup < 999) {
          outName = `${slugTitle}_${stamp}-${dup++}.mp4`;
        }
        const tempOut = path.join(jobDir, "out.mp4");
        const finalOut = path.resolve(OUTPUT_DIR, outName);

        const sourceVideo = body.sourceVideo ? safeName(body.sourceVideo) : "";
        const sourcePath = sourceVideo ? path.resolve(OUTPUT_DIR, sourceVideo) : "";
        const bgmDir = path.join(TMP_DIR, "bgm");
        const jobAudioPath = audioFile ? path.resolve(jobDir, audioFile) : "";
        const bgmAudioPath = audioFile ? path.resolve(bgmDir, audioFile) : "";
        const hasJobAudio = Boolean(jobAudioPath && isInside(jobDir, jobAudioPath) && fs.existsSync(jobAudioPath));
        const hasBgmAudio = Boolean(!hasJobAudio && bgmAudioPath && isInside(bgmDir, bgmAudioPath) && fs.existsSync(bgmAudioPath));
        const finalAudioPath = hasJobAudio ? jobAudioPath : (hasBgmAudio ? bgmAudioPath : "");

        const probeAudio = (filePath) => new Promise((resolve) => {
          if (!filePath || !fs.existsSync(filePath)) return resolve(false);
          try {
            const p = spawn("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_type", "-of", "csv=p=0", filePath]);
            let txt = "";
            p.stdout.on("data", (c) => { txt += c.toString("utf8"); });
            p.on("close", () => resolve(txt.trim().length > 0));
            p.on("error", () => resolve(false));
          } catch (_) { resolve(false); }
        });
        const hasSrcAudio = Boolean(sourcePath && isInside(OUTPUT_DIR, sourcePath) && await probeAudio(sourcePath));

        const args = ["-y", "-framerate", String(fps), "-i", path.join(jobDir, "frame_%05d.jpg")];
        if (hasSrcAudio && finalAudioPath) {
          const srcOffset = Math.max(0, Number(body.sourceOffset) || 0);
          if (srcOffset > 0.01) args.push("-ss", srcOffset.toFixed(3));
          args.push("-i", sourcePath);
          if (hasBgmAudio) args.push("-stream_loop", "-1");
          args.push("-i", finalAudioPath);
          args.push(
            "-filter_complex",
            "[0:v]pad=ceil(iw/2)*2:ceil(ih/2)*2[vout];[1:a]volume=1.0[a0];[2:a]volume=0.55[a1];[a0][a1]amix=inputs=2:duration=first:dropout_transition=2,apad[aout]",
            "-map", "[vout]", "-map", "[aout]",
            "-c:a", "aac", "-b:a", "128k", "-shortest"
          );
        } else if (hasSrcAudio) {
          const srcOffset = Math.max(0, Number(body.sourceOffset) || 0);
          if (srcOffset > 0.01) args.push("-ss", srcOffset.toFixed(3));
          args.push("-i", sourcePath, "-map", "0:v", "-map", "1:a", "-af", "apad", "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-c:a", "aac", "-b:a", "128k", "-shortest");
        } else if (finalAudioPath) {
          if (hasBgmAudio) args.push("-stream_loop", "-1");
          args.push("-i", finalAudioPath, "-af", "apad", "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-c:a", "aac", "-b:a", "128k", "-shortest");
        } else {
          args.push("-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2");
        }
        args.push(
          "-c:v", "libx264",
          "-pix_fmt", "yuv420p",
          "-crf", q.crf,
          "-preset", q.preset,
          "-movflags", "+faststart",
          tempOut
        );

        try {
          await runFfmpeg(jobId, args);
          if (!fs.existsSync(tempOut)) throw new Error("Output MP4 tidak terbentuk.");
          fs.renameSync(tempOut, finalOut);
          cleanupDir(jobDir);
          const stat = fs.statSync(finalOut);
          return sendJson(res, 200, { ok: true, name: outName, size: stat.size, url: `/outputs/${outName}` });
        } catch (err) {
          cleanupDir(jobDir);
          const isCanceled = /dibatalkan/i.test(err.message);
          return sendJson(res, isCanceled ? 499 : 500, { error: err.message });
        }
      }

      if (req.method === "POST" && pathname === "/api/render/cancel") {
        const raw = await readRawBody(req, 64 * 1024);
        const body = JSON.parse(raw.toString("utf8") || "{}");
        const jobId = validJobId(body.jobId);
        const jobDir = resolveJobDir(jobId);
        if (!jobDir) return sendJson(res, 400, { error: "jobId tidak valid." });
        const proc = activeProcs.get(jobId);
        if (proc) {
          canceledJobs.add(jobId);
          try { proc.kill("SIGTERM"); } catch (_) {}
          // cleanupDir will run in /finish catch once FFmpeg exits
        } else {
          canceledJobs.delete(jobId);
          cleanupDir(jobDir);
        }
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === "GET" && pathname === "/api/stats") {
        const totalMem = os.totalmem();
        const freeMem = os.freemem();
        const usedMem = Math.max(0, totalMem - freeMem);
        const out = getDirStats(OUTPUT_DIR);
        const tmp = getDirStats(TMP_DIR);
        return sendJson(res, 200, {
          device: getDeviceLabel(),
          cpuPct: getCpuPercent(),
          cores: (os.cpus() || []).length || 1,
          ramUsedBytes: usedMem,
          ramTotalBytes: totalMem,
          ramPct: totalMem > 0 ? Math.round((usedMem / totalMem) * 100) : 0,
          outputsBytes: out.bytes,
          outputsCount: out.files,
          tmpBytes: tmp.bytes,
          tmpCount: tmp.files,
        });
      }
      if (req.method === "GET" && pathname === "/api/storage") {
        const dirSize = (dir) => {
          let bytes = 0, files = 0;
          if (!fs.existsSync(dir)) return { bytes, files };
          const walk = (d) => {
            for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
              const p = path.join(d, ent.name);
              try {
                if (ent.isDirectory()) walk(p);
                else if (ent.isFile()) { bytes += fs.statSync(p).size; files++; }
              } catch (_) {}
            }
          };
          walk(dir);
          return { bytes, files };
        };
        const out = dirSize(OUTPUT_DIR);
        const tmp = dirSize(TMP_DIR);
        return sendJson(res, 200, {
          outputsBytes: out.bytes,
          outputsCount: out.files,
          tmpBytes: tmp.bytes,
          tmpCount: tmp.files,
        });
      }
      if (req.method === "POST" && pathname === "/api/storage/clear-tmp") {
        let removed = 0;
        if (fs.existsSync(TMP_DIR)) {
          for (const entry of fs.readdirSync(TMP_DIR)) {
            try {
              fs.rmSync(path.join(TMP_DIR, entry), { recursive: true, force: true });
              removed++;
            } catch (_) {}
          }
        }
        return sendJson(res, 200, { ok: true, removed });
      }

      // === v5.0 Studio Editor (AM/AE-style post-render FFmpeg pipeline) ===
      if (req.method === "POST" && pathname === "/api/editor/upload-bgm") {
        const rawName = String(req.headers["x-filename"] || "bgm.mp3");
        const ext = path.extname(rawName).toLowerCase();
        const allowed = new Set([".mp3", ".wav", ".m4a", ".ogg", ".aac", ".flac"]);
        if (!allowed.has(ext)) {
          return sendJson(res, 400, { error: "Format audio harus mp3/wav/m4a/ogg/aac/flac." });
        }
        const buf = await readRawBody(req, 30 * 1024 * 1024);
        if (!buf.length) return sendJson(res, 400, { error: "File BGM kosong." });
        const bgmDir = path.join(TMP_DIR, "bgm");
        fs.mkdirSync(bgmDir, { recursive: true });
        const fileName = `bgm-${Date.now()}${ext}`;
        fs.writeFileSync(path.join(bgmDir, fileName), buf);
        return sendJson(res, 200, { ok: true, bgmFile: fileName, size: buf.length });
      }

      if (req.method === "POST" && pathname === "/api/editor/export") {
        const raw = await readRawBody(req, 256 * 1024);
        const body = JSON.parse(raw.toString("utf8") || "{}");
        const srcName = safeName(body.source || "");
        const srcPath = path.resolve(OUTPUT_DIR, srcName);
        if (!srcName || !isInside(OUTPUT_DIR, srcPath) || !fs.existsSync(srcPath)) {
          return sendJson(res, 404, { error: "Video sumber tidak ditemukan." });
        }

        const trimStart = Math.max(0, Number(body.trimStart) || 0);
        const trimEnd = Math.max(0, Number(body.trimEnd) || 0);
        const speed = Math.min(2.5, Math.max(0.25, Number(body.speed) || 1));
        const brightness = Math.min(1, Math.max(-1, Number(body.brightness) || 0));
        const contrast = Math.min(3, Math.max(0.2, Number(body.contrast) || 1));
        const saturation = Math.min(3, Math.max(0, Number(body.saturation) || 1));
        const blur = Math.min(20, Math.max(0, Number(body.blur) || 0));
        const vignette = Boolean(body.vignette);
        const shake = Boolean(body.shake);
        const preset = String(body.preset || "normal");
        const text = String(body.text || "").trim().slice(0, 120);
        const textPos = String(body.textPos || "bottom");
        const textColor = /^#[0-9a-fA-F]{6}$/.test(String(body.textColor || "")) ? body.textColor : "#ffffff";
        const textSize = Math.min(120, Math.max(16, Math.round(Number(body.textSize) || 44)));
        const textStart = Math.max(0, Number(body.textStart) || 0);
        const textEnd = Math.max(0, Number(body.textEnd) || 0);
        const textShadow = body.textShadow !== false;
        const origVol = Math.min(2, Math.max(0, body.origVol === undefined ? 1 : Number(body.origVol)));
        const bgmVol = Math.min(2, Math.max(0, body.bgmVol === undefined ? 0.5 : Number(body.bgmVol)));
        const fadeIn = Math.min(5, Math.max(0, Number(body.fadeIn) || 0));
        const fadeOut = Math.min(5, Math.max(0, Number(body.fadeOut) || 0));
        const bgmFile = safeName(body.bgmFile || "");
        const bgmPath = bgmFile ? path.resolve(TMP_DIR, "bgm", bgmFile) : "";
        const hasBgm = Boolean(bgmFile && isInside(path.join(TMP_DIR, "bgm"), bgmPath) && fs.existsSync(bgmPath));

        const outName = `edited-${Date.now()}.mp4`;
        const finalOut = path.resolve(OUTPUT_DIR, outName);
        const tempOut = path.resolve(TMP_DIR, `export-${Date.now()}.mp4`);
        fs.mkdirSync(OUTPUT_DIR, { recursive: true });
        fs.mkdirSync(TMP_DIR, { recursive: true });

        // Check if drawtext filter exists in Termux FFmpeg
        const checkDrawtext = () => new Promise((resolve) => {
          try {
            const p = spawn("ffmpeg", ["-hide_banner", "-filters"]);
            let txt = "";
            p.stdout.on("data", (c) => { txt += c.toString("utf8"); });
            p.on("close", () => resolve(/drawtext/.test(txt)));
            p.on("error", () => resolve(false));
          } catch (_) {
            resolve(false);
          }
        });
        const hasDrawtext = text ? await checkDrawtext() : false;

        // Build video filters
        const vf = [];
        if (Math.abs(speed - 1) > 0.01) {
          vf.push(`setpts=${(1 / speed).toFixed(4)}*PTS`);
        }
        // Color adjustments + presets
        let eqB = brightness, eqC = contrast, eqS = saturation;
        if (preset === "bw") { eqS = 0; }
        else if (preset === "vintage") { eqC *= 0.95; eqS *= 0.72; vf.push("colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131"); }
        else if (preset === "cold") { eqC *= 1.12; eqS *= 0.78; vf.push("colorbalance=bs=0.18:bm=0.08:rs=-0.08"); }
        else if (preset === "neon") { eqC *= 1.18; eqS *= 1.38; }
        else if (preset === "cinematic") { eqC *= 1.1; eqS *= 0.92; eqB -= 0.03; }

        if (Math.abs(eqB) > 0.005 || Math.abs(eqC - 1) > 0.005 || Math.abs(eqS - 1) > 0.005) {
          vf.push(`eq=brightness=${eqB.toFixed(3)}:contrast=${eqC.toFixed(3)}:saturation=${eqS.toFixed(3)}`);
        }
        if (blur > 0.1) {
          const b = Math.min(10, blur / 2);
          vf.push(`boxblur=${b.toFixed(1)}:1`);
        }
        if (vignette) {
          vf.push("vignette=PI/4");
        }
        if (shake) {
          vf.push("scale=iw*1.06:ih*1.06,crop=iw/1.06:ih/1.06:x='(iw-ow)/2+sin(t*28)*8':y='(ih-oh)/2+cos(t*34)*8'");
        }
        if (fadeIn > 0.05) {
          vf.push(`fade=t=in:st=0:d=${fadeIn.toFixed(2)}`);
        }
        const estDur = trimEnd > trimStart ? (trimEnd - trimStart) / speed : 0;
        if (fadeOut > 0.05 && estDur > fadeOut + 0.1) {
          vf.push(`fade=t=out:st=${(estDur - fadeOut).toFixed(2)}:d=${fadeOut.toFixed(2)}`);
        }
        if (text && hasDrawtext) {
          const safeText = text.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/:/g, "\\:").replace(/%/g, "\\%");
          const yExpr = textPos === "top" ? "h*0.10" : (textPos === "center" ? "(h-text_h)/2" : "h*0.80-text_h");
          const enableExpr = textEnd > textStart ? `:enable='between(t,${textStart.toFixed(2)},${textEnd.toFixed(2)})'` : "";
          const shadowPart = textShadow ? ":shadowcolor=black@0.75:shadowx=2:shadowy=2:borderw=2:bordercolor=black@0.6" : "";
          vf.push(`drawtext=text='${safeText}':fontcolor=${textColor}:fontsize=${textSize}:x=(w-text_w)/2:y=${yExpr}${shadowPart}${enableExpr}`);
        }

        // Probe whether source video has an audio stream
        const probeHasAudio = () => new Promise((resolve) => {
          try {
            const p = spawn("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_type", "-of", "csv=p=0", srcPath]);
            let txt = "";
            p.stdout.on("data", (c) => { txt += c.toString("utf8"); });
            p.on("close", () => resolve(txt.trim().length > 0));
            p.on("error", () => resolve(false));
          } catch (_) {
            resolve(false);
          }
        });
        const srcHasAudio = await probeHasAudio();

        const args = ["-y"];
        if (trimStart > 0.01) args.push("-ss", trimStart.toFixed(3));
        args.push("-i", srcPath);
        if (trimEnd > trimStart + 0.05) args.push("-t", (trimEnd - trimStart).toFixed(3));
        if (hasBgm) {
          args.push("-stream_loop", "-1", "-i", bgmPath);
        }

        // Build atempo chain for speed
        const buildAtempo = (spd) => {
          const parts = [];
          let rem = spd;
          while (rem > 2.0) { parts.push("atempo=2.0"); rem /= 2.0; }
          while (rem < 0.5) { parts.push("atempo=0.5"); rem /= 0.5; }
          if (Math.abs(rem - 1.0) > 0.01) parts.push(`atempo=${rem.toFixed(3)}`);
          return parts;
        };

        const filterParts = [];
        if (vf.length) filterParts.push(`[0:v]${vf.join(",")}[vout]`);
        else filterParts.push(`[0:v]null[vout]`);

        let mapAudio = false;
        if (hasBgm && srcHasAudio && origVol > 0.01) {
          const a0 = [...buildAtempo(speed), `volume=${origVol.toFixed(2)}`].join(",");
          const a1 = [`volume=${bgmVol.toFixed(2)}`];
          if (fadeIn > 0.05) a1.push(`afade=t=in:st=0:d=${fadeIn.toFixed(2)}`);
          if (fadeOut > 0.05 && estDur > fadeOut + 0.1) a1.push(`afade=t=out:st=${(estDur - fadeOut).toFixed(2)}:d=${fadeOut.toFixed(2)}`);
          filterParts.push(`[0:a]${a0}[a0]`);
          filterParts.push(`[1:a]${a1.join(",")}[a1]`);
          filterParts.push(`[a0][a1]amix=inputs=2:duration=first:dropout_transition=2[aout]`);
          mapAudio = true;
        } else if (hasBgm) {
          const a1 = [`volume=${bgmVol.toFixed(2)}`];
          if (fadeIn > 0.05) a1.push(`afade=t=in:st=0:d=${fadeIn.toFixed(2)}`);
          if (fadeOut > 0.05 && estDur > fadeOut + 0.1) a1.push(`afade=t=out:st=${(estDur - fadeOut).toFixed(2)}:d=${fadeOut.toFixed(2)}`);
          filterParts.push(`[1:a]${a1.join(",")}[aout]`);
          mapAudio = true;
        } else if (srcHasAudio) {
          const a0 = [...buildAtempo(speed), `volume=${origVol.toFixed(2)}`];
          if (fadeIn > 0.05) a0.push(`afade=t=in:st=0:d=${fadeIn.toFixed(2)}`);
          if (fadeOut > 0.05 && estDur > fadeOut + 0.1) a0.push(`afade=t=out:st=${(estDur - fadeOut).toFixed(2)}:d=${fadeOut.toFixed(2)}`);
          filterParts.push(`[0:a]${a0.join(",")}[aout]`);
          mapAudio = true;
        }

        args.push("-filter_complex", filterParts.join(";"), "-map", "[vout]");
        if (mapAudio) args.push("-map", "[aout]", "-c:a", "aac", "-b:a", "128k");
        else args.push("-an");
        args.push("-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-shortest", "-movflags", "+faststart", tempOut);

        const jobId = `edit-${Date.now()}`;
        try {
          await runFfmpeg(jobId, args);
          if (!fs.existsSync(tempOut)) throw new Error("Export MP4 gagal terbentuk.");
          fs.renameSync(tempOut, finalOut);
          const stat = fs.statSync(finalOut);
          const note = (text && !hasDrawtext)
            ? "Catatan: FFmpeg di HP ini tanpa libfreetype, jadi teks overlay tidak di-burn ke MP4 (efek warna, trim, speed, & audio tetap diterapkan)."
            : "";
          return sendJson(res, 200, { ok: true, name: outName, size: stat.size, url: `/outputs/${outName}`, note });
        } catch (err) {
          try { if (fs.existsSync(tempOut)) fs.unlinkSync(tempOut); } catch (_) {}
          return sendJson(res, 500, { error: err.message });
        }
      }

      if (req.method === "GET" && pathname === "/api/gallery") {
        return sendJson(res, 200, { videos: listVideos() });
      }

      if (req.method === "GET" && pathname.startsWith("/outputs/")) {
        return serveVideo(req, res, decodeURIComponent(pathname.slice("/outputs/".length)), false);
      }

      if (req.method === "GET" && pathname.startsWith("/api/download/")) {
        return serveVideo(req, res, decodeURIComponent(pathname.slice("/api/download/".length)), true);
      }

      if (req.method === "POST" && pathname.startsWith("/api/move/")) {
        const name = safeName(decodeURIComponent(pathname.slice("/api/move/".length)));
        const src = path.resolve(OUTPUT_DIR, name);
        if (!name || !isInside(OUTPUT_DIR, src) || !fs.existsSync(src)) {
          return sendJson(res, 404, { error: "Video tidak ditemukan." });
        }
        const targetDir = path.join(os.homedir(), "storage", "movies", "CodeVideo");
        try {
          fs.mkdirSync(targetDir, { recursive: true });
          const dst = path.join(targetDir, name);
          fs.copyFileSync(src, dst);
          return sendJson(res, 200, {
            ok: true,
            destination: "Movies/CodeVideo/" + name,
            note: "Disalin (file asli tetap di Galeri aplikasi). Jika belum muncul di galeri HP, jalankan: termux-media-scan ~/storage/movies/CodeVideo",
          });
        } catch (_) {
          return sendJson(res, 500, {
            error: "Gagal menyalin ke galeri HP. Pastikan sudah menjalankan: termux-setup-storage",
          });
        }
      }

      if (req.method === "DELETE" && pathname.startsWith("/api/delete/")) {
        const name = safeName(decodeURIComponent(pathname.slice("/api/delete/".length)));
        const full = path.resolve(OUTPUT_DIR, name);
        if (!name || !isInside(OUTPUT_DIR, full) || !fs.existsSync(full)) {
          return sendJson(res, 404, { error: "Video tidak ditemukan." });
        }
        fs.unlinkSync(full);
        return sendJson(res, 200, { ok: true });
      }

      serveStatic(req, res, pathname);
    } catch (err) {
      sendJson(res, err.statusCode || 500, { error: err.message || "Terjadi kesalahan server." });
    }
  });
}

if (require.main === module) {
  const server = createServer();
  server.listen(PORT, HOST, () => {
    cleanStaleTmp();
    const cfg = loadDriveConfig();
    console.log("");
    console.log("\x1b[38;5;39m╭──────────────────────────────────────────╮\x1b[0m");
    console.log("\x1b[38;5;39m│\x1b[0m  \x1b[1;38;5;141m◆ CODE → VIDEO v4.6\x1b[0m \x1b[38;5;81m· Liquid Glass\x1b[0m    \x1b[38;5;39m│\x1b[0m");
    console.log("\x1b[38;5;39m╰──────────────────────────────────────────╯\x1b[0m");
    console.log(`  \x1b[32m●\x1b[0m Web App : \x1b[1;36mhttp://localhost:${PORT}\x1b[0m`);
    console.log(`  \x1b[34m●\x1b[0m Lokal   : ${HOST}:${PORT}  (Checkpoint Resume aktif)`);
    console.log("  \x1b[90mTekan Ctrl+C atau StopCodeVideo untuk berhenti\x1b[0m");
    console.log("");
    console.log(`Folder Drive terhubung: ${cfg.folderName} (${Object.keys(cfg.files || {}).length} aset terpetakan)`);
  });
}

module.exports = { validJobId, parseRangeHeader, isInside, safeName, createServer };
