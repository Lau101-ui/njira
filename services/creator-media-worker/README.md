# NJIRA creator media worker

This worker is a separate process from Next.js and the existing 4 MiB milestone-delivery scanner.

## Build

Run from the repository root so the Docker build context includes `package.json`, `package-lock.json`, and `prisma/schema.prisma`:

```sh
docker build -f services/creator-media-worker/Dockerfile -t njira-creator-media-worker .
```

## Required environment

- `DATABASE_URL`: restricted database connection for creator media processing.
- `R2_ACCOUNT_ID`
- `R2_CREATOR_MEDIA_BUCKET`
- `R2_CREATOR_MEDIA_WORKER_ACCESS_KEY_ID`
- `R2_CREATOR_MEDIA_WORKER_SECRET_ACCESS_KEY`
- `CREATOR_MEDIA_CLAMAV_HOST` (private ClamAV service DNS name; defaults to `clamav`)
- `CREATOR_MEDIA_CLAMAV_PORT` (defaults to `3310`)

Use a distinct worker R2 key. It needs read access to `quarantine/creator-media/*` and write/delete access only to `derivatives/creator-media/*`. It must not have access to milestone-delivery objects or unrelated buckets. The web upload key should be limited to quarantine writes and the minimum HEAD/range-read permissions needed by the completion endpoint.

## Runtime controls

- Run as the unprivileged `node` user.
- Keep the worker and ClamAV on a private network with no public ingress.
- Set container memory to at most 2 GiB and CPU to 2 cores initially; limit concurrent worker replicas to match the ClamAV and database capacity.
- Use a dedicated ClamAV daemon configured with `clamd.conf`; its stream/file/scan limits must exceed the 500 MiB application maximum. Do not change the existing milestone-delivery scanner.
- Put a bounded writable temporary volume behind `/tmp`; use encrypted ephemeral storage and remove it after every job.
- Configure a hard container memory/CPU/PID limit and an external restart policy. The worker's media subprocesses have deadlines and bounded output sizes, but container limits remain mandatory.
- Monitor worker failures, scan timeouts, disk pressure, and derivative storage growth.

## Current processing behavior

The worker atomically claims uploaded assets, downloads each original into a temporary directory while enforcing the expected byte count and SHA-256, checks the detected file signature, streams the complete file to ClamAV, and then generates derivatives:

- Images: 480 px thumbnail, 1280 px card, and 2400 px detail WebP variants; metadata is removed by re-encoding.
- Videos: H.264/AAC MP4 playback derivative (maximum 10 minutes, 4K source dimensions, 120 MiB output) plus a WebP poster.
- PDFs: first-page WebP preview.

The originals and derivatives remain in the private bucket. The worker sets `READY` only after all derivative uploads and database records succeed. It does not publish media or set public visibility. A later publication endpoint must separately enforce parent-resource publication rules and serve only approved derivative keys.

A worker process crash can leave a claim in progress; claims older than 45 minutes are marked `PROCESSING_FAILED` for operator review. Failed derivative uploads are cleaned up best-effort. This first worker version does not automatically retry failures or delete rejected originals; retention/cleanup policy remains a separate required job.

## Not deployed

This directory is implementation code, not proof of a running worker, configured ClamAV daemon, provisioned R2 bucket, applied database migration, or production resource limits. Keep `NJIRA_CREATOR_MEDIA_UPLOADS_ENABLED` disabled until the complete rollout checklist in the architecture document is satisfied.
