import { S3Client, GetObjectCommand, DeleteObjectsCommand } from "@aws-sdk/client-s3";

const s3 = new S3Client({
  region: "auto",
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  },
});

const BUCKET = process.env.R2_BUCKET_NAME;

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  try {
    const code = String(req.body.code || "").trim().toLowerCase();
    if (!code) return res.status(400).json({ error: "Missing code" });

    let objects = [{ Key: `drops/${code}/_meta.json` }];
    try {
      const obj = await s3.send(
        new GetObjectCommand({ Bucket: BUCKET, Key: `drops/${code}/_meta.json` })
      );
      const meta = JSON.parse(await obj.Body.transformToString());
      for (const f of meta.files || []) objects.push({ Key: f.key });
    } catch {
      return res.status(200).json({ deleted: true });
    }

    await s3.send(new DeleteObjectsCommand({ Bucket: BUCKET, Delete: { Objects: objects } }));
    res.status(200).json({ deleted: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Delete failed." });
  }
}
