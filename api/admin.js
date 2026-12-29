import crypto from "crypto";
import zlib from "zlib";
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const BUCKET = process.env.SUPABASE_STORAGE_BUCKET || "labdrop-files";
const SETTINGS_PATH = "_labdrop_settings.json";
const AUDIT_PATH = "_labdrop_admin_audit.json";
const COOKIE_NAME = "labdrop_admin";
const SESSION_TTL_SECONDS = 8 * 60 * 60;
const DEFAULT_SETTINGS = {
  title: "LabDrop",
  subtitle: "Supabase Storage • No Auto-Expiry",
  announcement: "",
  maxFileSizeMB: 50,
  defaultExpiryDays: 0,
  uploadsPaused: false,
};

function json(res, status, value) {
  return res.status(status).json(value);
}

function sessionSecret() {
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("Configure ADMIN_SESSION_SECRET with at least 32 characters.");
  }
  return secret;
}

function signature(value) {
  return crypto.createHmac("sha256", sessionSecret()).update(value).digest("base64url");
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function getCookie(req) {
  const header = req.headers.cookie || "";
  const match = header.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE_NAME}=`));
  return match ? decodeURIComponent(match.slice(COOKIE_NAME.length + 1)) : "";
}

function isAuthenticated(req) {
  try {
    const [payload, suppliedSignature] = getCookie(req).split(".");
    if (!payload || !suppliedSignature || !safeEqual(signature(payload), suppliedSignature)) return false;
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return session.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

function setSessionCookie(res, token, maxAge) {
  const secure = process.env.VERCEL ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=${maxAge}${secure}`
  );
}

function checkOrigin(req) {
  const origin = req.headers.origin;
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  if (origin && host) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  return true;
}

async function readObject(path) {
  const { data, error } = await supabase.storage.from(BUCKET).download(path);
  if (error && (Number(error.statusCode) === 404 || Number(error.status) === 404)) return null;
  if (error) throw error;
  if (!data) return null;
  return JSON.parse(await data.text());
}

async function writeObject(path, value) {
  const { error } = await supabase.storage.from(BUCKET).upload(
    path,
    Buffer.from(JSON.stringify(value)),
    { contentType: "application/json", upsert: true }
  );
  if (error) throw error;
}

function getMetaFiles(meta) {
  return Array.isArray(meta?.files) ? meta.files : [];
}

async function loadSettings() {
  return { ...DEFAULT_SETTINGS, ...(await readObject(SETTINGS_PATH) || {}) };
}

function validateSettings(input = {}) {
  const title = String(input.title ?? DEFAULT_SETTINGS.title).trim();
  const subtitle = String(input.subtitle ?? DEFAULT_SETTINGS.subtitle).trim();
  const announcement = String(input.announcement ?? "").trim();
  const maxFileSizeMB = Number(input.maxFileSizeMB);
  const defaultExpiryDays = Number(input.defaultExpiryDays);
  if (!title || title.length > 80 || subtitle.length > 160 || announcement.length > 240) {
    throw new Error("Title, subtitle, or announcement is invalid.");
  }
  if (!Number.isInteger(maxFileSizeMB) || maxFileSizeMB < 1 || maxFileSizeMB > 2048) {
    throw new Error("Maximum file size must be between 1 and 2048 MB.");
  }
  if (!Number.isInteger(defaultExpiryDays) || defaultExpiryDays < 0 || defaultExpiryDays > 3650) {
    throw new Error("Default expiry must be between 0 and 3650 days.");
  }
  return {
    title,
    subtitle,
    announcement,
    maxFileSizeMB,
    defaultExpiryDays,
    uploadsPaused: Boolean(input.uploadsPaused),
  };
}

async function listAll(path) {
  const items = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase.storage.from(BUCKET).list(path, {
      limit: 1000,
      offset,
      sortBy: { column: "name", order: "asc" },
    });
    if (error) throw error;
    items.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return items;
}

async function listDrops() {
  const folders = await listAll("drops");
  const drops = [];
  for (const folder of folders.filter((entry) => entry.id == null && entry.name)) {
    const code = folder.name;
    const [meta, storedFiles] = await Promise.all([
      readObject(`drops/${code}/_meta.json`),
      listAll(`drops/${code}`),
    ]);
    if (!meta) continue;
    const metaFiles = getMetaFiles(meta);
    const byPath = new Map(metaFiles.map((file) => [file.path || file.key, file]));
    const files = storedFiles
      .filter((entry) => entry.name !== "_meta.json")
      .map((entry) => {
        const path = `drops/${code}/${entry.name}`;
        const metadata = byPath.get(path) || {};
        return {
          name: metadata.name || entry.name,
          size: Number(metadata.size ?? entry.metadata?.size ?? entry.size ?? 0),
          type: metadata.type || entry.metadata?.mimetype || "application/octet-stream",
          path,
        };
      });
    drops.push({
      code: meta.code || code,
      files,
      text: typeof meta.text === "string" ? meta.text : "",
      size: files.reduce((total, file) => total + file.size, 0),
      createdAt: Number(meta.createdAt) || null,
      expiresAt: Number(meta.expiresAt) || null,
      locked: Boolean(meta.locked),
      flagged: Boolean(meta.flagged),
      viewCount: Number(meta.viewCount) || 0,
      downloadCount: Number(meta.downloadCount) || 0,
      metadata: meta.uploadMetadata || null,
    });
  }
  return drops.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

async function bucketUsage(path = "") {
  const entries = await listAll(path);
  let bytes = 0;
  for (const entry of entries) {
    if (entry.id == null) {
      bytes += await bucketUsage(path ? `${path}/${entry.name}` : entry.name);
    } else {
      bytes += Number(entry.metadata?.size ?? entry.size ?? 0);
    }
  }
  return bytes;
}

async function logAction(action, code, name = "") {
  const previous = await readObject(AUDIT_PATH).catch(() => []);
  const entries = Array.isArray(previous) ? previous : [];
  entries.unshift({ action, code, name, at: Date.now() });
  await writeObject(AUDIT_PATH, entries.slice(0, 100));
}

async function deleteDrop(code) {
  const paths = (await listAll(`drops/${code}`)).map((file) => `drops/${code}/${file.name}`);
  if (!paths.length) return;
  const { error } = await supabase.storage.from(BUCKET).remove(paths);
  if (error) throw error;
}

async function updateDrop(body) {
  const oldCode = String(body.code || "").trim();
  const newCode = String(body.pin ?? oldCode).trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,80}$/.test(oldCode) || !/^[a-z0-9_-]{1,80}$/.test(newCode)) {
    throw new Error("PIN must contain 1–80 letters, numbers, hyphens, or underscores.");
  }
  const oldFolder = `drops/${oldCode}`;
  const oldMetaPath = `${oldFolder}/_meta.json`;
  const meta = await readObject(oldMetaPath);
  if (!meta) throw new Error("Drop not found.");

  const expiresAt = body.expiresAt === "" || body.expiresAt == null
    ? null
    : Number(new Date(body.expiresAt));
  if (expiresAt !== null && !Number.isFinite(expiresAt)) {
    throw new Error("Expiry time is invalid.");
  }
  const fileNames = Array.isArray(body.fileNames) ? body.fileNames : [];
  if (fileNames.length && fileNames.length !== getMetaFiles(meta).length) {
    throw new Error("File name list does not match this drop.");
  }
  const cleanFileNames = fileNames.map((name) => {
    const cleaned = String(name).replace(/[\u0000-\u001f\u007f]/g, "").trim();
    if (!cleaned || cleaned.length > 255) throw new Error("File names must be 1–255 characters.");
    return cleaned;
  });

  const files = await listAll(oldFolder);
  if (newCode !== oldCode) {
    const destinationFiles = await listAll(`drops/${newCode}`);
    if (destinationFiles.length) throw new Error("That PIN is already in use.");
  }

  const moved = [];
  try {
    if (newCode !== oldCode) {
      for (const file of files) {
        const from = `${oldFolder}/${file.name}`;
        const to = `drops/${newCode}/${file.name}`;
        const { error } = await supabase.storage.from(BUCKET).move(from, to);
        if (error) throw error;
        moved.push({ from, to });
      }
    }

    meta.code = newCode;
    meta.expiresAt = expiresAt;
    if (Object.hasOwn(body, "text")) meta.text = String(body.text);
    if (Object.hasOwn(body, "locked")) meta.locked = Boolean(body.locked);
    if (Object.hasOwn(body, "flagged")) meta.flagged = Boolean(body.flagged);
    meta.files = getMetaFiles(meta).map((file, index) => ({
      ...file,
      ...(cleanFileNames.length ? { name: cleanFileNames[index] } : {}),
      path: newCode === oldCode
        ? file.path
        : String(file.path || "").replace(`${oldFolder}/`, `drops/${newCode}/`),
    }));
    await writeObject(`drops/${newCode}/_meta.json`, meta);
    await logAction("edit", newCode);
    return { code: newCode };
  } catch (error) {
    for (const item of moved.reverse()) {
      await supabase.storage.from(BUCKET).move(item.to, item.from);
    }
    throw error;
  }
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zipFiles(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const usedNames = new Set();
  for (const file of files) {
    let cleanName = String(file.name || "file")
      .replace(/[\\/]/g, "_")
      .replace(/[\u0000-\u001f\u007f]/g, "") || "file";
    const baseName = cleanName;
    let suffix = 1;
    while (usedNames.has(cleanName.toLowerCase())) {
      cleanName = `${baseName}_${suffix++}`;
    }
    usedNames.add(cleanName.toLowerCase());
    const name = Buffer.from(cleanName);
    const content = Buffer.from(file.data);
    const compressed = zlib.deflateRawSync(content);
    const crc = crc32(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

async function cloneDrop(code) {
  const meta = await readObject(`drops/${code}/_meta.json`);
  if (!meta) throw new Error("Drop not found.");
  let newCode;
  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = String(crypto.randomInt(100000, 1000000));
    if (!(await listAll(`drops/${candidate}`)).length) {
      newCode = candidate;
      break;
    }
  }
  if (!newCode) throw new Error("Could not allocate a fresh PIN. Try again.");
  const copied = [];
  try {
    for (const file of getMetaFiles(meta)) {
      const source = file.path || file.key;
      const { data, error } = await supabase.storage.from(BUCKET).download(source);
      if (error) throw error;
      const target = `drops/${newCode}/${source.split("/").pop()}`;
      const { error: uploadError } = await supabase.storage.from(BUCKET).upload(target, data, {
        contentType: file.type || "application/octet-stream",
        upsert: false,
      });
      if (uploadError) throw uploadError;
      copied.push(target);
    }
    const createdAt = Date.now();
    const clonedMeta = {
      ...meta,
      code: newCode,
      files: getMetaFiles(meta).map((file) => ({
        ...file,
        path: `drops/${newCode}/${String(file.path || file.key).split("/").pop()}`,
      })),
      createdAt,
      locked: false,
      flagged: false,
      viewCount: 0,
      downloadCount: 0,
    };
    delete clonedMeta.passwordHash;
    delete clonedMeta.hasPassword;
    await writeObject(`drops/${newCode}/_meta.json`, clonedMeta);
    await logAction("clone", newCode);
    return { code: newCode };
  } catch (error) {
    if (copied.length) await supabase.storage.from(BUCKET).remove(copied);
    throw error;
  }
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET" && req.query?.publicSettings === "1") {
    try {
      return json(res, 200, await loadSettings());
    } catch (error) {
      console.error(error);
      return json(res, 500, { error: "Could not load site settings." });
    }
  }

  if (!checkOrigin(req)) return json(res, 403, { error: "Request origin not allowed." });

  if (req.method === "POST" && req.body?.action === "login") {
    try {
      const expected = process.env.ADMIN_PIN || process.env.ADMIN_PASSWORD;
      if (!expected) return json(res, 503, { error: "Admin login is not configured." });
      if (!safeEqual(req.body?.pin || "", expected)) {
        return json(res, 401, { error: "Incorrect admin PIN or password." });
      }
      const payload = Buffer.from(JSON.stringify({
        exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
      })).toString("base64url");
      const token = `${payload}.${signature(payload)}`;
      setSessionCookie(res, token, SESSION_TTL_SECONDS);
      return json(res, 200, { authenticated: true });
    } catch (error) {
      console.error(error);
      return json(res, 503, { error: error.message || "Admin login is unavailable." });
    }
  }

  if (req.method === "POST" && req.body?.action === "logout") {
    setSessionCookie(res, "", 0);
    return json(res, 200, { authenticated: false });
  }

  if (req.method === "GET") {
    if (!isAuthenticated(req)) return json(res, 401, { error: "Admin session expired. Please sign in again." });
    try {
      const [drops, settings, storageUsedBytes, auditLog] = await Promise.all([
        listDrops(),
        loadSettings(),
        bucketUsage(),
        readObject(AUDIT_PATH).catch(() => []),
      ]);
      const storageCapMB = Number(process.env.SUPABASE_STORAGE_CAP_MB) || 0;
      return json(res, 200, {
        drops,
        settings,
        storageUsedBytes,
        storageCapBytes: storageCapMB > 0 ? storageCapMB * 1024 * 1024 : null,
        auditLog: Array.isArray(auditLog) ? auditLog.slice(0, 20) : [],
      });
    } catch (error) {
      console.error(error);
      return json(res, 500, { error: "Could not load admin data." });
    }
  }

  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed." });
  if (!isAuthenticated(req)) return json(res, 401, { error: "Admin session expired. Please sign in again." });

  try {
    const body = req.body || {};
    if (body.action === "settings") {
      const settings = validateSettings(body.settings);
      const { error: bucketError } = await supabase.storage.updateBucket(BUCKET, {
        fileSizeLimit: `${settings.maxFileSizeMB}MB`,
      });
      if (bucketError) throw bucketError;
      await writeObject(SETTINGS_PATH, settings);
      return json(res, 200, { settings });
    }
    if (body.action === "updateDrop") {
      return json(res, 200, await updateDrop(body));
    }
    if (body.action === "clone") {
      const code = String(body.code || "").trim();
      if (!/^[a-z0-9_-]{1,80}$/.test(code)) return json(res, 400, { error: "Invalid PIN." });
      return json(res, 200, await cloneDrop(code));
    }
    if (body.action === "fileUrl") {
      const code = String(body.code || "").trim();
      const path = String(body.path || "");
      if (!/^[a-z0-9_-]{1,80}$/.test(code)) return json(res, 400, { error: "Invalid PIN." });
      const meta = await readObject(`drops/${code}/_meta.json`);
      const file = getMetaFiles(meta).find((item) => (item.path || item.key) === path);
      if (!file || !path.startsWith(`drops/${code}/`)) return json(res, 404, { error: "File not found." });
      const mode = body.mode === "download" ? "download" : "view";
      const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(
        path,
        300,
        mode === "download" ? { download: file.name || true } : {}
      );
      if (error) throw error;
      if (mode === "view") meta.viewCount = (Number(meta.viewCount) || 0) + 1;
      else meta.downloadCount = (Number(meta.downloadCount) || 0) + 1;
      await writeObject(`drops/${code}/_meta.json`, meta);
      await logAction(mode, code, file.name || "");
      return json(res, 200, { url: data.signedUrl });
    }
    if (body.action === "zip") {
      const code = String(body.code || "").trim();
      if (!/^[a-z0-9_-]{1,80}$/.test(code)) return json(res, 400, { error: "Invalid PIN." });
      const meta = await readObject(`drops/${code}/_meta.json`);
      if (!meta) return json(res, 404, { error: "Drop not found." });
      const files = [];
      const metaFiles = getMetaFiles(meta);
      const maxZipBytes = 250 * 1024 * 1024;
      if (metaFiles.reduce((size, file) => size + (Number(file.size) || 0), 0) > maxZipBytes) {
        return json(res, 413, { error: "ZIP downloads are limited to 250 MB per drop." });
      }
      let totalBytes = 0;
      for (const file of metaFiles) {
        const path = file.path || file.key;
        const { data, error } = await supabase.storage.from(BUCKET).download(path);
        if (error) throw error;
        const buffer = Buffer.from(await data.arrayBuffer());
        totalBytes += buffer.length;
        if (totalBytes > maxZipBytes) {
          return json(res, 413, { error: "ZIP downloads are limited to 250 MB per drop." });
        }
        files.push({ name: file.name || path.split("/").pop(), data: buffer });
      }
      if (!files.length) return json(res, 400, { error: "This drop has no files to archive." });
      const archive = zipFiles(files);
      meta.downloadCount = (Number(meta.downloadCount) || 0) + files.length;
      await writeObject(`drops/${code}/_meta.json`, meta);
      await logAction("download ZIP", code);
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename="${code}.zip"`);
      return res.status(200).send(archive);
    }
    if (body.action === "delete") {
      const code = String(body.code || "").trim();
      if (!/^[a-z0-9_-]{1,80}$/.test(code)) return json(res, 400, { error: "Invalid PIN." });
      await deleteDrop(code);
      await logAction("delete", code);
      return json(res, 200, { deleted: [code] });
    }
    if (body.action === "bulkDelete") {
      const drops = await listDrops();
      const now = Date.now();
      const codes = body.expiredOnly
        ? drops.filter((drop) => drop.expiresAt && drop.expiresAt <= now).map((drop) => drop.code)
        : body.emptyOnly ? drops.filter((drop) => drop.size === 0).map((drop) => drop.code)
        : Array.isArray(body.codes) ? [...new Set(body.codes.map(String))] : [];
      for (const code of codes) {
        if (!/^[a-z0-9_-]{1,80}$/.test(code)) return json(res, 400, { error: "Invalid PIN in selection." });
      }
      for (const code of codes) {
        await deleteDrop(code);
        await logAction("delete", code);
      }
      return json(res, 200, { deleted: codes });
    }
    return json(res, 400, { error: "Unknown admin action." });
  } catch (error) {
    console.error(error);
    return json(res, 400, { error: error.message || "Admin action failed." });
  }
}
