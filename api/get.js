import crypto from "crypto";
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const BUCKET = process.env.SUPABASE_STORAGE_BUCKET || "labdrop-files";

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  try {
    const code = String(req.body?.code || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    if (!code) return res.status(400).json({ error: "Enter a 4-digit PIN or code." });

    const metaPath = `drops/${code}/_meta.json`;
    const { data: blob, error: metaErr } = await supabase.storage
      .from(BUCKET)
      .download(metaPath);

    if (metaErr || !blob) {
      return res.status(404).json({ error: "Drop not found or already deleted." });
    }

    const meta = JSON.parse(await blob.text());
    if (meta.locked || meta.flagged) {
      return res.status(423).json({ error: "This drop is temporarily unavailable." });
    }
    if (meta.expiresAt && Number(meta.expiresAt) <= Date.now()) {
      return res.status(410).json({ error: "This drop has expired." });
    }

    if (meta.passwordHash) {
      if (!password) return res.status(401).json({ requiresPassword: true, error: "Password required." });
      const hash = crypto.createHash("sha256").update(password).digest("hex");
      if (hash !== meta.passwordHash) return res.status(403).json({ requiresPassword: true, error: "Wrong password." });
    }

    const files = [];
    for (const f of meta.files || []) {
      const filePath = f.path || f.key;
      const { data: signed, error: signErr } = await supabase.storage
        .from(BUCKET)
        .createSignedUrl(filePath, 300, { download: f.name || true });

      if (signErr) throw signErr;
      files.push({ ...f, size: Number(f.size) || 0, downloadUrl: signed.signedUrl });
    }

    meta.viewCount = (Number(meta.viewCount) || 0) + 1;
    meta.downloadCount = (Number(meta.downloadCount) || 0) + files.length;
    const { error: updateError } = await supabase.storage.from(BUCKET).upload(
      metaPath,
      Buffer.from(JSON.stringify(meta)),
      { contentType: "application/json", upsert: true }
    );
    if (updateError) console.error("Could not update drop usage counts:", updateError);

    return res.status(200).json({
      code: meta.code,
      text: meta.text,
      keepFile: Boolean(meta.keepFile),
      expiresAt: meta.expiresAt || null,
      files,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Failed to load drop." });
  }
}
