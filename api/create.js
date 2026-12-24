import { S3Client, PutObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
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
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const BLOCKED_EXTS = [".exe", ".bat", ".sh", ".cmd", ".msi", ".vbs"];

function generatePin() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

async function codeExists(code) {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: `drops/${code}/_meta.json` }));
    return true;
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  try {
    const { files = [], text = "", keepFile = false, password = "", customCode = "" } = req.body;

    let totalSize = 0;
    for (const f of files) {
      const lower = f.name.toLowerCase();
      if (BLOCKED_EXTS.some((ext) => lower.endsWith(ext))) {
        return res.status(400).json({ error: `Blocked file type for safety: ${f.name}` });
      }
      totalSize += Number(f.size || 0);
    }

    if (totalSize > MAX_TOTAL_BYTES) {
      return res.status(400).json({ error: "Total size exceeds the 50 MB limit." });
    }
    if (files.length === 0 && !text.trim()) {
      return res.status(400).json({ error: "Add at least one file or some text." });
    }

    let code = customCode.trim().toLowerCase().replace(/[^a-z0-9-_]/g, "");
    if (code) {
      if (await codeExists(code)) {
        return res.status(409).json({
          error: `"${code}" is already in use — try "${code}-a".`,
        });
      }
    } else {
      do {
        code = generatePin();
      } while (await codeExists(code));
    }

    const uploadFiles = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const safeName = f.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const key = `drops/${code}/${i}_${safeName}`;
      const cmd = new PutObjectCommand({
        Bucket: BUCKET,
        Key: key,
        ContentType: f.type || "application/octet-stream",
      });
      const uploadUrl = await getSignedUrl(s3, cmd, { expiresIn: 300 });
      uploadFiles.push({ name: f.name, size: f.size, type: f.type, key, uploadUrl });
    }

    const passwordHash = password
      ? crypto.createHash("sha256").update(password).digest("hex")
      : null;

    const meta = {
      code,
      text: text || "",
      keepFile: Boolean(keepFile),
      passwordHash,
      createdAt: Date.now(),
      expiresAt: Date.now() + 15 * 60 * 1000,
      files: uploadFiles.map(({ name, size, type, key }) => ({ name, size, type, key })),
    };

    await s3.send(
      new PutObjectCommand({
        Bucket: BUCKET,
        Key: `drops/${code}/_meta.json`,
        Body: JSON.stringify(meta),
        ContentType: "application/json",
      })
    );

    res.status(200).json({
      code,
      expiresAt: meta.expiresAt,
      keepFile: meta.keepFile,
      uploadFiles,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not create drop. Check R2 keys in Vercel." });
  }
}
