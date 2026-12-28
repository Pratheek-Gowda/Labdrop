import crypto from "crypto";
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const BUCKET = process.env.SUPABASE_STORAGE_BUCKET || "labdrop-files";

async function deleteDrop(code, files) {
  const folder = `drops/${code}`;
  const paths = [`${folder}/_meta.json`];

  for (const f of files || []) {
    if (f.path) paths.push(f.path);
    else if (f.key) paths.push(f.key);
  }

  const { data: listed } = await supabase.storage.from(BUCKET).list(folder);
  for (const item of listed || []) {
    paths.push(`${folder}/${item.name}`);
  }

  const uniquePaths = [...new Set(paths)];
  if (uniquePaths.length > 0) {
    await supabase.storage.from(BUCKET).remove(uniquePaths);
  }
}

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
      return res.status(404).json({ error: "PIN expired, not found, or already downloaded." });
    }

    const meta = JSON.parse(await blob.text());

    if (meta.expiresAt && Date.now() > meta.expiresAt) {
      await deleteDrop(code, meta.files);
      return res.status(410).json({ error: "This drop has expired and was deleted." });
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
        .createSignedUrl(filePath, 120, { download: f.name || true });

      if (signErr) throw signErr;
      files.push({ ...f, downloadUrl: signed.signedUrl });
    }

    if (!meta.keepFile) {
      // Optional: delete after response on client, or leave until delete route is called
    }

    return res.status(200).json({
      code: meta.code,
      text: meta.text,
      keepFile: meta.keepFile,
      expiresAt: meta.expiresAt,
      files,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Failed to load drop." });
  }
}
