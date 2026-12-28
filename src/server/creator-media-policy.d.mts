export type CreatorMediaType = "IMAGE" | "VIDEO" | "PDF";

export const CREATOR_MEDIA_LIMITS: Readonly<Record<CreatorMediaType, number>>;
export const CREATOR_MEDIA_PROJECT_LIMITS: Readonly<{ images: number; videos: number; total: number }>;
export const CREATOR_MEDIA_UPLOAD_TTL_MS: number;

export function validateCreatorMediaUpload(input: {
  type: string;
  declaredContentType: string;
  expectedSizeBytes: number;
}): { ok: true; maxBytes: number } | { ok: false; code: string };

export function validateCreatorProjectMediaCounts(input: {
  imageCount: number;
  videoCount: number;
  totalCount: number;
}): { ok: true } | { ok: false; code: string };

export function canTransitionCreatorMediaStatus(from: string, to: string): boolean;
export function assertCreatorMediaStatusTransition(from: string, to: string): void;
export const CREATOR_MEDIA_TRANSITIONS: Readonly<Record<string, ReadonlySet<string>>>;
\nexport const CREATOR_MEDIA_MULTIPART_PART_SIZE_BYTES: number;\nexport function getCreatorMediaMultipartPartCount(expectedSizeBytes: number): number;\nexport function getCreatorMediaMultipartPartSize(expectedSizeBytes: number, partNumber: number): number;\n