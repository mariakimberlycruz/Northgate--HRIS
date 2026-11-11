import { CreateBucketCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client as AwsS3 } from "@aws-sdk/client-s3";
import type { S3Client } from "./index.js";

export interface AwsClientOptions {
  endpoint?: string;
  region: string;
  credentials?: { accessKeyId: string; secretAccessKey: string };
}

/** The only place the AWS SDK is imported (BRS 7.1). Works against AWS S3 and S3-compatible servers. */
export function createS3Client(o: AwsClientOptions): S3Client {
  const aws = new AwsS3({
    region: o.region,
    ...(o.endpoint ? { endpoint: o.endpoint, forcePathStyle: true } : {}),
    ...(o.credentials ? { credentials: o.credentials } : {}),
  });
  return {
    async ensureBucket(bucket) {
      try {
        await aws.send(new HeadBucketCommand({ Bucket: bucket }));
      } catch (err) {
        const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
        if (status !== 404 && (err as Error).name !== "NotFound" && (err as Error).name !== "NoSuchBucket") throw err;
        await aws.send(new CreateBucketCommand({ Bucket: bucket }));
      }
    },
    async putObject(bucket, key, body, contentType) {
      const r = await aws.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }));
      return r.VersionId ? { versionId: r.VersionId } : {};
    },
    async getObject(bucket, key) {
      const r = await aws.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!r.Body) throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" });
      return r.Body.transformToByteArray();
    },
  };
}
