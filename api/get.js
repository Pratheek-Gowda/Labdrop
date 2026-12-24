import { S3Client, GetObjectCommand, DeleteObjectsCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import crypto from "crypto";

const s3 = new S3Client({
  region: "auto",
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  },
});

const BUCKET = process.env.R2_BUCKET_NAME;

async function deleteDrop(code, files) {
  const objects = [{ Key: `drops/${code}/_meta.json` }];
  for (const f of files || []) objects.push({ Key: f.key });
  await s3.send(new DeleteObjectsCommand({ Bucket: BUCKET, Delete: { Objects: objects } }));
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  try {
    const code = String(req.body.code || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    if (!code) return res.status(400).json({ error: "Enter a 4-digit PIN or code." });

    let meta;
    try {
      const obj = await s3.send(
        new GetObjectCommand({ Bucket: BUCKET, Key: `drops/${code}/_meta.json` })
      );
      meta = JSON.parse(await obj.Body.transformToString());
    } catch {
      return res.status(404).json({ error: "PIN expired, not found, or already downloaded." });
    }

    if (Date.now() > meta.expiresAt) {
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
      const cmd = new GetObjectCommand({
        Bucket: BUCKET,
        Key: f.key,
        ResponseContentDisposition: `attachment; filename="${f.name}"`,
      });
      const downloadUrl = await getSignedUrl(s3, cmd, { expiresIn: 120 });
      files.push({ ...f, downloadUrl });
    }

    res.status(200).json({
      code: meta.code,
      text: meta.text,
      keepFile: meta.keepFile,
      expiresAt: meta.expiresAt,
      files,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to load drop." });
  }
}
