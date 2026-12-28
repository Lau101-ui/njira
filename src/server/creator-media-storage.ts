import "server-only";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing creator media storage configuration: ${name}`);
  return value;
}

export function creatorMediaStorageEnabled(): boolean {
  return process.env.NJIRA_CREATOR_MEDIA_UPLOADS_ENABLED === "true"
    && Boolean(process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID
      && process.env.R2_SECRET_ACCESS_KEY && process.env.R2_CREATOR_MEDIA_BUCKET);
}

function getCreatorMediaStorage() {
  const accountId = required("R2_ACCOUNT_ID");
  const bucket = required("R2_CREATOR_MEDIA_BUCKET");
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    forcePathStyle: true,
    credentials: {
      accessKeyId: required("R2_ACCESS_KEY_ID"),
      secretAccessKey: required("R2_SECRET_ACCESS_KEY")
    }
  });
  return { client, bucket };
}

/** Signs a fixed-size, fixed-content-type PUT to a server-generated quarantine key. */
export async function createCreatorMediaUploadUrl(input: {
  objectKey: string;
  contentType: string;
  contentLength: number;
  assetId: string;
}): Promise<{ url: string; expiresIn: number }> {
  const { client, bucket } = getCreatorMediaStorage();
  const expiresIn = 600;
  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: input.objectKey,
    ContentType: input.contentType,
    ContentLength: input.contentLength,
    Metadata: { assetid: input.assetId, pipeline: "creator-media-quarantine" }
  });
  const url = await getSignedUrl(client, command, { expiresIn });
  return { url, expiresIn };
}
