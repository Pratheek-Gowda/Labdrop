import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const BUCKET = process.env.SUPABASE_STORAGE_BUCKET || "labdrop-files";

export default async function handler(req, res) {
  try {
    const { code } = req.body || {};
    if (!code) return res.status(400).json({ error: "Missing drop code." });

    const folder = `drops/${code}`;
    const { data: files, error: listErr } = await supabase.storage
      .from(BUCKET)
      .list(folder);

    if (listErr) throw listErr;

    const paths = (files || []).map((f) => `${folder}/${f.name}`);
    if (paths.length > 0) {
      const { error: delErr } = await supabase.storage
        .from(BUCKET)
        .remove(paths);
      if (delErr) throw delErr;
    }

    return res.status(200).json({ deleted: paths });
  } catch (err) {
    console.error(err);
    return res.status(500).json({
      error: "Could not delete drop. Check Supabase env vars in Vercel.",
    });
  }
}