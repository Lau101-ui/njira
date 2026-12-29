# NJIRA creator media worker

This is a separate, private processing service. It is not part of the Next.js request process and must not be exposed to the public internet.

## Responsibilities

- Poll `UPLOADED` creator media assets and claim them with conditional database updates.
- Download originals from the private quarantine prefix with a hard byte limit.
- Verify file signatures, calculate SHA-256, and stream the complete original to ClamAV.
- Produce bounded image, video, and PDF preview derivatives.
- Keep all originals and derivatives private. `READY` means processing completed; it does not publish media.
- Retry cleanup for expired and explicitly cancelled upload intents. It aborts incomplete multipart sessions and deletes abandoned quarantine objects.

## Build

Run from the repository root:

```sh
docker build -f services/creator-media-worker/Dockerfile -t njira-creator-media-worker .
```

## Required environment

- `DATABASE_URL`
- `R2_ACCOUNT_ID`
- `R2_CREATOR_MEDIA_BUCKET`
- `R2_CREATOR_MEDIA_WORKER_ACCESS_KEY_ID`
- `R2_CREATOR_MEDIA_WORKER_SECRET_ACCESS_KEY`
- `CREATOR_MEDIA_CLAMAV_HOST` (defaults to `clamav`)
- `CREATOR_MEDIA_CLAMAV_PORT` (defaults to `3310`)
- Optional `WORKER_POLL_MS` (defaults to 3000)

Do not reuse the web uploader or milestone-delivery credentials.

## Worker storage permissions

Scope the worker key to the dedicated creator-media bucket and required prefixes only:

- Read and delete originals under `quarantine/creator-media/*`.
- Abort multipart sessions for quarantine objects when a creator cancels or deletes an upload.
- The separate web signing key needs `GetObject` permission under `derivatives/creator-media/*` so the public preview endpoint can issue short-lived signed reads.
- Delete originals under `quarantine/creator-media/*` only for expired/cancelled cleanup.
- Abort incomplete multipart uploads under `quarantine/creator-media/*`.
- Write and delete generated objects under `derivatives/creator-media/*`.

It does not need public-bucket access, list-all-buckets access, or access to milestone-delivery objects. Scope permissions further by bucket/prefix wherever the R2 token policy supports it.

## ClamAV

Run ClamAV as a separate service on a private network reachable only by this worker. Mount `services/creator-media-worker/clamd.conf` into the ClamAV daemon's active configuration path and ensure the daemon actually loads it. The TCP listener must not be publicly exposed.

The configured stream and scan limits exceed the 500 MiB application upload maximum. Keep malware definitions updated and monitor scan latency, daemon health, and memory use.

## Resource and operational limits

Start with a dedicated worker container limited to approximately 2 GiB RAM and 2 CPUs, plus a bounded encrypted ephemeral temporary volume. Validate these limits against real video workloads before increasing concurrency. The worker processes a small batch per poll and has explicit media-tool deadlines and output caps.

Monitor:

- `PROCESSING_FAILED` and `REJECTED` counts and reason codes.
- Worker restarts, stale claims, ClamAV availability, and scan duration.
- Temporary disk usage and cleanup failures.
- R2 derivative storage growth and abandoned-upload cleanup.

## Deployment gates

Before enabling `NJIRA_CREATOR_MEDIA_UPLOADS_ENABLED`:

1. Apply and verify the Prisma migration against staging.
2. Provision the private bucket, CORS, web uploader credentials, and separate worker credentials.
3. Deploy ClamAV privately with the supplied limits and current definitions.
4. Deploy this worker with CPU, memory, and temporary-disk limits.
5. Test clean, infected, malformed, oversized, interrupted, resumed, aborted, and expired uploads against real R2.
6. Verify derivatives remain private and that no route publishes originals.
7. Confirm monitoring and cleanup behavior before enabling creator uploads.

The committed worker code is not evidence of a deployed or production-tested pipeline.
