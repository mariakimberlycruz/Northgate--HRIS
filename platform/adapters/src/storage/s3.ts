import { CreateBucketCommand, DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, HeadObjectCommand, ListObjectsV2Command, ListObjectVersionsCommand, PutObjectCommand, S3Client as AwsS3 } from "@aws-sdk/client-s3";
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
    async listObjects(bucket, prefix) {
      const keys: string[] = [];
      let token: string | undefined;
      do {
        const r = await aws.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ...(token ? { ContinuationToken: token } : {}) }));
        for (const o of r.Contents ?? []) if (o.Key) keys.push(o.Key);
        token = r.IsTruncated ? r.NextContinuationToken : undefined;
      } while (token);
      return keys.sort();
    },
    async deleteObject(bucket, key) {
      const exists = async (): Promise<boolean> => {
        try {
          await aws.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
          return true;
        } catch (err) {
          const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
          if (status === 404 || (err as Error).name === "NotFound" || (err as Error).name === "NoSuchKey") return false;
          throw err;
        }
      };
      const existed = await exists();
      // A bucket that keeps versions turns a plain delete into a delete marker and leaves the data. So remove every version and marker of
      // exactly this key; where the server does not list versions (an unversioned bucket) a plain delete is the whole job.
      let versioned = false;
      try {
        const listed = await aws.send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: key }));
        for (const v of [...(listed.Versions ?? []), ...(listed.DeleteMarkers ?? [])]) {
          if (v.Key !== key || !v.VersionId || v.VersionId === "null") continue;
          versioned = true;
          await aws.send(new DeleteObjectCommand({ Bucket: bucket, Key: key, VersionId: v.VersionId }));
        }
      } catch (err) {
        const name = (err as Error).name;
        if (name !== "NotImplemented" && name !== "MethodNotAllowed" && name !== "InvalidRequest" && name !== "NoSuchBucket" && name !== "AccessDenied") throw err;
      }
      if (!versioned || (await exists())) await aws.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
      if (await exists()) throw new Error(`delete did not remove the object: ${key}`);
      return { existed };
    },
  };
}
