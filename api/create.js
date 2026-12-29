import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const BUCKET = process.env.SUPABASE_STORAGE_BUCKET || "labdrop-files";
const SETTINGS_PATH = "_labdrop_settings.json";

export default async function handler(req, res) {
  try {
    const body = req.body || {};
    const { data: settingsBlob, error: settingsError } = await supabase.storage.from(BUCKET).download(SETTINGS_PATH);
    if (settingsError && Number(settingsError.statusCode) !== 404 && Number(settingsError.status) !== 404) {
      throw settingsError;
    }
    const settings = settingsBlob ? JSON.parse(await settingsBlob.text()) : {};
    if (settings.uploadsPaused) {
      return res.status(503).json({ error: "Public uploads are temporarily paused." });
    }

    const files = Array.isArray(body.files) ? body.files : [];
    const maxBytes = (Number(settings.maxFileSizeMB) || 50) * 1024 * 1024;
    const totalBytes = files.reduce((total, file) => total + Math.max(0, Number(file.size) || 0), 0);
    if (files.some((file) => Number(file.size) > maxBytes) || totalBytes > maxBytes) {
      return res.status(413).json({
        error: `Upload size exceeds the ${Number(settings.maxFileSizeMB) || 50} MB limit.`,
      });
    }

    const rawCode = body.customCode || body.code || body.dropCode || "";
    const code =
      String(rawCode)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]/g, "") || String(Math.floor(1000 + Math.random() * 9000));

    const metaPath = `drops/${code}/_meta.json`;
    const { data: existingMeta } = await supabase.storage
      .from(BUCKET)
      .download(metaPath);

    if (existingMeta) {
      return res.status(409).json({ error: "Drop code already in use." });
    }

    const uploadFiles = [];

    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const safeName = `${i}_${String(f.name || "file").replace(/[^a-zA-Z0-9._-]/g, "_")}`;
      const filePath = `drops/${code}/${safeName}`;

      const { data: signed, error: signErr } = await supabase.storage
        .from(BUCKET)
        .createSignedUploadUrl(filePath);

      if (signErr) throw signErr;

      uploadFiles.push({
        name: f.name || safeName,
        type: f.type || "application/octet-stream",
        path: signed.path,
        token: signed.token,
        uploadUrl: signed.signedUrl,
      });
    }

    const createdAt = Date.now();
    const forwardedFor = String(req.headers["x-forwarded-for"] || "");
    const ip = String(req.headers["x-real-ip"] || forwardedFor.split(",")[0] || "").trim();
    const metaPayload = JSON.stringify({
      code,
      text: body.text || "",
      keepFile: Boolean(body.keepFile),
      hasPassword: Boolean(body.password),
      uploadMetadata: {
        browser: String(req.headers["user-agent"] || "").slice(0, 240),
        region: String(req.headers["x-vercel-ip-country"] || req.headers["x-vercel-ip-city"] || "").slice(0, 80),
        ...(ip ? { ip: ip.slice(0, 64) } : {}),
      },
      files: uploadFiles.map((u, i) => ({
        name: u.name,
        type: u.type,
        size: Math.max(0, Number(files[i]?.size) || 0),
        path: u.path,
      })),
      createdAt,
      expiresAt: Number(settings.defaultExpiryDays) > 0
        ? createdAt + Number(settings.defaultExpiryDays) * 24 * 60 * 60 * 1000
        : null,
    });

    const { error: metaErr } = await supabase.storage
      .from(BUCKET)
      .upload(metaPath, Buffer.from(metaPayload), {
        contentType: "application/json",
        upsert: false,
      });

    if (metaErr) throw metaErr;

    return res.status(200).json({
      code,
      createdAt,
      expiresAt: Number(settings.defaultExpiryDays) > 0
        ? createdAt + Number(settings.defaultExpiryDays) * 24 * 60 * 60 * 1000
        : null,
      uploadFiles,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: err?.message || "Could not create drop." });
  }
}
