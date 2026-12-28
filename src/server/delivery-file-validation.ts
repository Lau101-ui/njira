import "server-only";
import { createHash } from "node:crypto";

const MAX_FILE_BYTES = 3 * 1024 * 1024;
const ALLOWED_TYPES = new Map([
  ["application/pdf", "pdf"],
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"]
]);

export type CheckedDeliveryFile = {
  originalName: string;
  contentType: string;
  extension: string;
  bytes: Buffer;
  sha256: string;
};

export function safeOriginalName(value: string): string {
  const base = value.normalize("NFKC")
    .replaceAll("/", "_")
    .replaceAll("\\", "_")
    .replace(/[\u0000-\u001f\u007f]/g, "_")
    .replace(/[^a-zA-Z0-9._ -]/g, "_")
    .trim()
    .slice(0, 120);
  return base && base !== "." && base !== ".." ? base : "delivery-file";
}

export async function inspectDeliveryFile(file: File): Promise<CheckedDeliveryFile> {
  if (!file.size || file.size > MAX_FILE_BYTES) throw new Error("Each file must be between 1 byte and 3 MB.");
  let bytes = Buffer.from(await file.arrayBuffer());
  const { fileTypeFromBuffer } = await import("file-type");
  const detected = await fileTypeFromBuffer(bytes);
  if (!detected || !ALLOWED_TYPES.has(detected.mime)) {
    throw new Error("Only PDF, JPEG, PNG and WebP files are accepted.");
  }
  if (file.type && file.type !== detected.mime) throw new Error("The file type does not match its contents.");

  let contentType = detected.mime;
  let extension = ALLOWED_TYPES.get(detected.mime)!;
  if (detected.mime.startsWith("image/")) {
    const sharp = (await import("sharp")).default;
    const normalized = await sharp(bytes, { failOn: "error", limitInputPixels: 25_000_000 })
      .rotate()
      .toBuffer({ resolveWithObject: true });
    const formats: Record<string, { mime: string; extension: string }> = {
      jpeg: { mime: "image/jpeg", extension: "jpg" },
      png: { mime: "image/png", extension: "png" },
      webp: { mime: "image/webp", extension: "webp" }
    };
    const output = formats[normalized.info.format];
    if (!output) throw new Error("The image format could not be safely normalized.");
    bytes = normalized.data;
    contentType = output.mime;
    extension = output.extension;
  }

  return {
    originalName: safeOriginalName(file.name),
    contentType,
    extension,
    bytes,
    sha256: createHash("sha256").update(bytes).digest("hex")
  };
}

export async function scanDeliveryFile(file: CheckedDeliveryFile): Promise<void> {
  const scannerUrl = process.env.NJIRA_MALWARE_SCANNER_URL;
  const token = process.env.NJIRA_MALWARE_SCANNER_TOKEN;
  if (!scannerUrl || !token) throw new Error("Malware scanning is not configured.");
  const url = new URL(scannerUrl);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("The malware scanner must use a trusted HTTPS endpoint.");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: controller.signal,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": file.contentType,
        "x-file-sha256": file.sha256,
        "x-file-name": file.originalName
      },
      body: new Uint8Array(file.bytes)
    });
    if (!response.ok) throw new Error("Malware scanner did not accept the file.");
    const result: unknown = await response.json();
    if (!result || typeof result !== "object" || !("status" in result) || result.status !== "clean") {
      throw new Error("The file did not pass malware scanning.");
    }
  } finally {
    clearTimeout(timeout);
  }
}
