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
    const rawCode = body.code || body.dropCode || body.customWord || body.slug;
    const code =
      String(rawCode || "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]/g, "") || crypto.randomBytes(3).toString("hex");

    const metaPath = `drops/${code}/_meta.json`;
    const { data: existingMeta } = await supabase.storage
      .from(BUCKET)
      .download(metaPath);

    if (existingMeta) {
      return res.status(409).json({ error: "Drop already exists." });
    }

    const filePath = `drops/${code}/upload`;
    const { data: signed, error: signErr } = await supabase.storage
      .from(BUCKET)
      .createSignedUploadUrl(filePath);

    if (signErr) throw signErr;

    const metaPayload = JSON.stringify({ code, createdAt: Date.now() });
    const { error: metaErr } = await supabase.storage
      .from(BUCKET)
      .upload(metaPath, Buffer.from(metaPayload), {
        contentType: "application/json",
        upsert: false,
      });

    if (metaErr) throw metaErr;

    return res.status(200).json({
      code,
      uploadUrl: signed.signedUrl,
      path: signed.path,
      token: signed.token,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({
      error: "Could not create drop. Check Supabase env vars in Vercel.",
    });
  }
}
