import crypto from "crypto";
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const BUCKET = process.env.SUPABASE_STORAGE_BUCKET || "labdrop-files";

export default async function handler(req, res) {
  try {
    const body = req.body || {};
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

    const files = Array.isArray(body.files) ? body.files : [];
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
    const expiresAt = createdAt + 15 * 60 * 1000;

    const metaPayload = JSON.stringify({
      code,
      text: body.text || "",
      keepFile: Boolean(body.keepFile),
      hasPassword: Boolean(body.password),
      files: uploadFiles.map((u) => ({ name: u.name, type: u.type, path: u.path })),
      createdAt,
      expiresAt,
    });

    const { error: metaErr } = await supabase.storage
      .from(BUCKET)
      .upload(metaPath, Buffer.from(metaPayload), {
        contentType: "application/json",
        upsert: false,
      });

    if (metaErr) throw metaErr;

    return res.status(200).json({ code, createdAt, expiresAt, uploadFiles });
  } catch (err) {
    console.error(err);
    return res.status(500).json({
      error: err?.message || "Could not create drop.",
    });
  }
}
