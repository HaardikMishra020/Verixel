import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";

/** Read an original from the bucket (or the local folder the API uses when S3_ENDPOINT is unset). */
const s3 = process.env.S3_ENDPOINT
  ? new S3Client({
      endpoint: process.env.S3_ENDPOINT,
      region: process.env.S3_REGION ?? "us-east-1",
      forcePathStyle: true,
      credentials: { accessKeyId: process.env.S3_ACCESS_KEY ?? "", secretAccessKey: process.env.S3_SECRET_KEY ?? "" },
    })
  : null;

export async function getObject(key: string): Promise<Uint8Array> {
  if (!s3) return readFile(join(resolve(process.env.LOCAL_STORAGE_DIR ?? join(import.meta.dirname, "../../../data/bucket")), key));
  const r = await s3.send(new GetObjectCommand({ Bucket: process.env.S3_BUCKET ?? "verixel", Key: key }));
  return r.Body!.transformToByteArray();
}
