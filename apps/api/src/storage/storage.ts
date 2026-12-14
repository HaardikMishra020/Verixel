import { Injectable } from "@nestjs/common";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  CreateBucketCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client,
} from "@aws-sdk/client-s3";

/** File bucket: S3-compatible (MinIO on preview), or a local folder when S3_ENDPOINT is unset. */
@Injectable()
export class Storage {
  private readonly bucket = process.env.S3_BUCKET ?? "verixel";
  private readonly localDir = resolve(process.env.LOCAL_STORAGE_DIR ?? join(__dirname, "../../../../data/bucket"));
  private readonly s3 = process.env.S3_ENDPOINT
    ? new S3Client({
        endpoint: process.env.S3_ENDPOINT,
        region: process.env.S3_REGION ?? "us-east-1",
        forcePathStyle: true,
        credentials: { accessKeyId: process.env.S3_ACCESS_KEY ?? "", secretAccessKey: process.env.S3_SECRET_KEY ?? "" },
      })
    : null;
  private bucketReady = false;

  async put(key: string, body: Buffer, contentType?: string) {
    if (!this.s3) {
      const path = join(this.localDir, key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, body);
      return;
    }
    await this.ensureBucket();
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }));
  }

  async get(key: string): Promise<Buffer> {
    if (!this.s3) return readFile(join(this.localDir, key));
    const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await r.Body!.transformToByteArray());
  }

  private async ensureBucket() {
    if (this.bucketReady || !this.s3) return;
    try {
      await this.s3.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch {
      await this.s3.send(new CreateBucketCommand({ Bucket: this.bucket }));
    }
    this.bucketReady = true;
  }
}
