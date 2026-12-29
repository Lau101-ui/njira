export type CreatorMediaType = "IMAGE" | "VIDEO" | "PDF";

export type CreatorMediaUploadProgress = {
  assetId: string;
  uploadedBytes: number;
  totalBytes: number;
  percent: number;
};

export type CreatorMediaUploadResult = {
  assetId: string;
  status: "UPLOADED";
};

type UploadOptions = {
  type: CreatorMediaType;
  projectId?: string | null;
  onIntentCreated?: (assetId: string) => void;
  onUploadToken?: (assetId: string, uploadToken: string) => void;
  onProgress?: (progress: CreatorMediaUploadProgress) => void;
  signal?: AbortSignal;
  idempotencyKey?: string;
};

type ApiError = { error?: string };

type SingleIntent = {
  assetId: string;
  uploadToken: string;
  uploadMode: "SINGLE_PUT";
  uploadUrl: string;
  headers: Record<string, string>;
  completeEndpoint?: string;
};

type MultipartIntent = {
  assetId: string;
  uploadToken: string;
  uploadMode: "MULTIPART";
  partSizeBytes: number;
  partCount: number;
  partUrlEndpoint: string;
  completeEndpoint: string;
  abortEndpoint: string;
  resumeEndpoint?: string;
  uploadedPartNumbers?: number[];
  expectedSizeBytes?: number;
  expectedDisplayName?: string;
};


type RecoveryIntent = {
  assetId: string;
  status: "INITIATED" | "UPLOADED" | "QUARANTINED" | "SCANNING" | "PROCESSING" | "READY" | "REJECTED" | "PROCESSING_FAILED" | "DELETED";
  recoveryRequired?: boolean;
  resumeEndpoint?: string;
};

async function getUploadIdempotencyKey(file: File, options: UploadOptions) {
  if (options.idempotencyKey) return { key: options.idempotencyKey, storageKey: null as string | null };
  // Include bounded file samples so two different files with identical names,
  // sizes and timestamps do not accidentally share an upload intent.
  const head = new Uint8Array(await file.slice(0, 64 * 1024).arrayBuffer());
  const tail = file.size > 64 * 1024
    ? new Uint8Array(await file.slice(Math.max(0, file.size - 64 * 1024)).arrayBuffer())
    : new Uint8Array();
  const metadata = new TextEncoder().encode([
    options.type, options.projectId ?? "", file.name, file.size, file.lastModified
  ].join("\\0"));
  const fingerprintBytes = new Uint8Array(metadata.length + head.length + tail.length);
  fingerprintBytes.set(metadata, 0);
  fingerprintBytes.set(head, metadata.length);
  fingerprintBytes.set(tail, metadata.length + head.length);
  const digest = await crypto.subtle.digest("SHA-256", fingerprintBytes);
  const suffix = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const storageKey = `njira:creator-media-upload:${suffix}`;
  try {
    const existing = sessionStorage.getItem(storageKey);
    if (existing) return { key: existing, storageKey };
    const key = crypto.randomUUID();
    sessionStorage.setItem(storageKey, key);
    return { key, storageKey };
  } catch {
    return { key: crypto.randomUUID(), storageKey: null };
  }
}

function clearUploadIdempotencyKey(storageKey: string | null) {
  if (!storageKey) return;
  try { sessionStorage.removeItem(storageKey); } catch { /* storage may be unavailable */ }
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("Upload cancelled.", "AbortError");
}

async function apiRequest<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { ...init, credentials: "same-origin", cache: "no-store" });
  const payload = await response.json().catch(() => ({} as ApiError));
  if (!response.ok) {
    const message = (payload as ApiError).error ?? `Upload request failed (${response.status}).`;
    throw new Error(message);
  }
  return payload as T;
}

function putWithProgress(
  url: string,
  body: Blob,
  headers: Record<string, string>,
  signal: AbortSignal | undefined,
  onProgress: (loaded: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    };
    const abort = () => {
      xhr.abort();
      finish(new DOMException("Upload cancelled.", "AbortError"));
    };
    xhr.open("PUT", url);
    xhr.withCredentials = false;
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.min(event.loaded, body.size));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(body.size);
        finish();
      } else {
        finish(new Error(`Storage upload failed (${xhr.status}).`));
      }
    };
    xhr.onerror = () => finish(new Error("Network error while uploading to storage."));
    xhr.onabort = () => finish(new DOMException("Upload cancelled.", "AbortError"));
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    else xhr.send(body);
  });
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    const abort = () => {
      window.clearTimeout(timer);
      reject(new DOMException("Upload cancelled.", "AbortError"));
    };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}

async function uploadPartWithRetry(input: {
  token: string;
  endpoint: string;
  partNumber: number;
  part: Blob;
  signal?: AbortSignal;
  onBytes: (loaded: number) => void;
}): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    throwIfAborted(input.signal);
    try {
      const signed = await apiRequest<{ data: { uploadUrl: string } }>(
        input.endpoint.replace("{partNumber}", String(input.partNumber)),
        {
          method: "POST",
          headers: { "x-upload-intent-token": input.token }
        }
      );
      await putWithProgress(
        signed.data.uploadUrl,
        input.part,
        {},
        input.signal,
        input.onBytes
      );
      return;
    } catch (error) {
      lastError = error;
      if (input.signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
      input.onBytes(0);
      if (attempt < 3) await wait(500 * (2 ** attempt), input.signal);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("A video part could not be uploaded.");
}

function reportProgress(
  assetId: string,
  fileSize: number,
  loadedByPart: Map<number, number>,
  onProgress?: (progress: CreatorMediaUploadProgress) => void
) {
  const uploadedBytes = Math.min(fileSize, [...loadedByPart.values()].reduce((sum, value) => sum + value, 0));
  onProgress?.({
    assetId,
    uploadedBytes,
    totalBytes: fileSize,
    percent: fileSize === 0 ? 0 : Math.round((uploadedBytes / fileSize) * 100)
  });
}

async function uploadMultipart(
  file: File,
  intent: MultipartIntent,
  signal?: AbortSignal,
  onProgress?: (progress: CreatorMediaUploadProgress) => void
): Promise<CreatorMediaUploadResult> {
  const { assetId, uploadToken, partSizeBytes, partCount, partUrlEndpoint, completeEndpoint } = intent;
  if (!Number.isSafeInteger(partSizeBytes) || partSizeBytes < 5 * 1024 * 1024
    || !Number.isSafeInteger(partCount) || partCount < 1
    || Math.ceil(file.size / partSizeBytes) !== partCount) {
    throw new Error("The server returned an invalid multipart upload plan.");
  }

  const loadedByPart = new Map<number, number>();
  for (const partNumber of intent.uploadedPartNumbers ?? []) {
    if (Number.isSafeInteger(partNumber) && partNumber >= 1 && partNumber <= partCount) {
      const start = (partNumber - 1) * partSizeBytes;
      loadedByPart.set(partNumber, Math.min(partSizeBytes, file.size - start));
    }
  }
  reportProgress(assetId, file.size, loadedByPart, onProgress);

  let nextPart = 1;
  const concurrency = Math.min(3, partCount);
  const workers = Array.from({ length: concurrency }, async () => {
    while (true) {
      throwIfAborted(signal);
      const partNumber = nextPart;
      nextPart += 1;
      if (partNumber > partCount) return;
      if (loadedByPart.has(partNumber)) continue;

      const start = (partNumber - 1) * partSizeBytes;
      const end = Math.min(file.size, start + partSizeBytes);
      const part = file.slice(start, end);
      loadedByPart.set(partNumber, 0);
      await uploadPartWithRetry({
        token: uploadToken, endpoint: partUrlEndpoint,
        partNumber, part, signal,
        onBytes: (loaded) => {
          loadedByPart.set(partNumber, loaded);
          reportProgress(assetId, file.size, loadedByPart, onProgress);
        }
      });
    }
  });
  await Promise.all(workers);
  throwIfAborted(signal);

  await apiRequest<{ data: CreatorMediaUploadResult }>(completeEndpoint, {
    method: "POST",
    headers: { "x-upload-intent-token": uploadToken }
  });
  return { assetId, status: "UPLOADED" };
}

/**
 * Starts a creator media upload. Video parts are sent directly to R2 with
 * bounded parallelism and retry; failures leave the intent available to resume.
 */
export async function uploadCreatorMediaFile(
  file: File,
  options: UploadOptions
): Promise<CreatorMediaUploadResult> {
  throwIfAborted(options.signal);
  const idempotency = await getUploadIdempotencyKey(file, options);
  const intentResponse = await apiRequest<{ data: SingleIntent | MultipartIntent | RecoveryIntent }>(
    "/api/creator-media/upload-intents",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotency.key
      },
      body: JSON.stringify({
        type: options.type,
        contentType: file.type,
        sizeBytes: file.size,
        displayName: file.name,
        projectId: options.projectId ?? null
      })
    }
  );
  let intent = intentResponse.data;
  if ("status" in intent) {
    if (intent.status !== "INITIATED") {
      clearUploadIdempotencyKey(idempotency.storageKey);
      if (intent.status === "UPLOADED" || intent.status === "QUARANTINED"
        || intent.status === "SCANNING" || intent.status === "PROCESSING" || intent.status === "READY") {
        return { assetId: intent.assetId, status: "UPLOADED" };
      }
      throw new Error(`This upload cannot be resumed (status: ${intent.status}).`);
    }
    if (!intent.resumeEndpoint) throw new Error("The existing upload intent cannot be recovered.");
    const recovered = await apiRequest<{ data: SingleIntent | MultipartIntent }>(
      intent.resumeEndpoint, { method: "POST" }
    );
    intent = recovered.data;
  }
  options.onIntentCreated?.(intent.assetId);
  options.onUploadToken?.(intent.assetId, intent.uploadToken);
  throwIfAborted(options.signal);

  if (intent.uploadMode === "MULTIPART") {
    const result = await uploadMultipart(file, intent, options.signal, options.onProgress);
    clearUploadIdempotencyKey(idempotency.storageKey);
    return result;
  }

  try {
    await putWithProgress(
      intent.uploadUrl,
      file,
      intent.headers,
      options.signal,
      (loaded) => options.onProgress?.({
        assetId: intent.assetId,
        uploadedBytes: loaded,
        totalBytes: file.size,
        percent: Math.round((loaded / file.size) * 100)
      })
    );
  } catch (error) {
    // A lost PUT response can hide a successful conditional write. A 412 on
    // retry means the key exists; let the server verify its asset metadata.
    if (!(error instanceof Error && error.message.includes("Storage upload failed (412)"))) throw error;
  }
  await apiRequest<{ data: CreatorMediaUploadResult }>(
    intent.completeEndpoint ?? `/api/creator-media/assets/${intent.assetId}/complete`,
    { method: "POST", headers: { "x-upload-intent-token": intent.uploadToken } }
  );
  clearUploadIdempotencyKey(idempotency.storageKey);
  return { assetId: intent.assetId, status: "UPLOADED" };
}

/**
 * Resumes a video after reload. Keep the asset ID, reselect the same file,
 * and the server returns a fresh token plus the valid parts already stored.
 */
export async function resumeCreatorMediaVideoUpload(
  file: File,
  assetId: string,
  options: Omit<UploadOptions, "type" | "projectId" | "onIntentCreated"> = {}
): Promise<CreatorMediaUploadResult> {
  throwIfAborted(options.signal);
  const response = await apiRequest<{ data: MultipartIntent }>(
    `/api/creator-media/assets/${encodeURIComponent(assetId)}/resume`,
    { method: "POST" }
  );
  const intent = response.data;
  options.onUploadToken?.(intent.assetId, intent.uploadToken);
  if (intent.expectedSizeBytes !== undefined && intent.expectedSizeBytes !== file.size) {
    throw new Error("The selected file size does not match the original upload.");
  }
  if (intent.expectedDisplayName && intent.expectedDisplayName !== file.name) {
    throw new Error("Select the original file with the same filename to resume this upload.");
  }
  return uploadMultipart(file, intent, options.signal, options.onProgress);
}

/** Explicitly abort an unfinished creator-media upload. */
export async function abortCreatorMediaUpload(assetId: string, uploadToken: string): Promise<void> {
  await apiRequest<{ data: { assetId: string; status: "DELETED" } }>(
    `/api/creator-media/assets/${encodeURIComponent(assetId)}/abort`,
    { method: "POST", headers: { "x-upload-intent-token": uploadToken } }
  );
}
