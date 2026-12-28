import "server-only";
import { S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required storage configuration: ${name}`);
  return value;
}

export function deliveryStorageEnabled(): boolean {
  return process.env.NJIRA_DELIVERY_UPLOADS_ENABLED === "true"
    && Boolean(process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID
      && process.env.R2_SECRET_ACCESS_KEY && process.env.R2_BUCKET_NAME
      && process.env.NJIRA_MALWARE_SCANNER_URL && process.env.NJIRA_MALWARE_SCANNER_TOKEN);
}

export function getDeliveryStorage() {
  const accountId = required("R2_ACCOUNT_ID");
  const bucket = required("R2_BUCKET_NAME");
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

export async function createDeliveryDownloadUrl(objectKey: string, originalName: string): Promise<string> {
  const { client, bucket } = getDeliveryStorage();
  const { GetObjectCommand } = await import("@aws-sdk/client-s3");
  return getSignedUrl(client, new GetObjectCommand({
    Bucket: bucket,
    Key: objectKey,
    ResponseContentDisposition: `attachment; filename="${originalName.replace(/["\\\\]/g, "_")}"`
  }), { expiresIn: 60 });
}
