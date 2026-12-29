# NJIRA creator media worker

This is a separate, private processing service. It is not part of the Next.js request process and must not be exposed to the public internet.

## Responsibilities

- Poll `UPLOADED` creator media assets and claim them with conditional database updates plus a unique, expiring worker lease.
- Renew active leases every five minutes; only the matching lease holder can advance an asset or commit `READY`.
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
- Optional `CREATOR_MEDIA_RECONCILIATION_INTERVAL_MS` (defaults to 30 minutes)
- Optional `CREATOR_MEDIA_ORPHAN_GRACE_MS` (defaults to 48 hours)
- `CREATOR_MEDIA_ORPHAN_DELETE_ENABLED` (defaults to `false`; keep false until inventory has been reviewed)

Do not reuse the web uploader or milestone-delivery credentials.

## Worker storage permissions

Scope the worker key to the dedicated creator-media bucket and required prefixes only:

- List objects only under `quarantine/creator-media/*` and `derivatives/creator-media/*` for periodic reconciliation.
- Read and delete originals under `quarantine/creator-media/*`.
- Read metadata (`HeadObject`) for originals and derivatives during reconciliation.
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
- Worker restarts, lease-renewal failures, expired claims, ClamAV availability, and scan duration.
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

The committed worker code is not evidence of a deployed or production-tested pipeline. The Prisma migration adding `workerLeaseToken` and `workerLeaseExpiresAt` must be generated, reviewed and applied before deploying this worker version. During rollout, stop old worker instances before applying the migration and starting lease-aware workers.


## Storage reconciliation and alerting

Every 30 minutes by default, the worker inventories the two dedicated prefixes using paginated ListObjectsV2 calls. It checks old objects against their database references and emits structured events for orphan candidates. Objects younger than the 48-hour grace period are never considered for orphan cleanup. Orphan deletion is dry-run by default; keep CREATOR_MEDIA_ORPHAN_DELETE_ENABLED=false until operators have reviewed candidate counts and confirmed that the bucket contains no legacy or externally managed objects. Enabling deletion is an explicit operational decision and should be done only after a staging rehearsal and backup/retention review.

The worker also checks a bounded sample of 25 oldest-updated READY assets per reconciliation cycle for missing originals and derivatives. Missing objects are logged for operator investigation; the worker does not silently change publication state or delete database records.

Forward worker stdout/stderr to a central log system and alert on:
- Any creator_media_ready_original_missing or creator_media_ready_derivative_missing event (high priority).
- Any creator_media_storage_cleanup_failed event persisting across two reconciliation cycles.
- Any creator_media_reconciliation_failed event or unexpectedly long reconciliation duration.
- A sustained rise in PROCESSING_FAILED, REJECTED, or WORKER_LEASE_EXPIRED assets.
- Reconciliation duration or scan latency rising beyond the worker's normal baseline.

Reconciliation is deliberately conservative: it does not repair database references, restore missing objects, or automatically republish media. Investigate the asset and object history before manual repair. Do not log presigned URLs, upload tokens, credentials, raw filenames, or full object keys.


## Processing lease and crash recovery

Each worker atomically changes an UPLOADED asset to QUARANTINED while assigning a random lease token and a 45-minute expiry. It advances the asset to SCANNING and PROCESSING only while holding that token. The worker renews the lease every five minutes. The final transaction can mark an asset READY only when the same token is still present and the lease has not expired. A worker that loses its lease cannot publish its derivatives; it attempts to remove only the derivative objects it uploaded.

Expired leases are changed to PROCESSING_FAILED with `WORKER_LEASE_EXPIRED` for operator review. They are not automatically re-claimed, because a failed worker may have left partial state that needs inspection. Existing pre-lease stale claims with a null lease are also failed after 45 minutes. An operator recovery procedure must inspect object state and logs before resetting an asset to UPLOADED. Do not manually reset records while an old worker instance may still be running.


## Lifecycle safety tests

The worker's finalization path is factored into `worker-finalization.mjs` and covered by Node's built-in test runner:

```bash
npm run test:creator-media-worker
```

The tests verify that:
- every media type has its complete required derivative set;
- missing or duplicate derivative variants cannot pass the READY gate;
- derivative metadata writes happen before the READY transition;
- a derivative-record write failure prevents the READY transition;
- a stale/lost lease prevents the READY transition; and
- failed object cleanup is reported rather than silently ignored.

The finalization helper runs inside a Prisma transaction in the worker. A transaction failure must roll back derivative metadata and the READY transition together; uploaded R2 objects are then deleted best-effort and any failed cleanup is logged for inventory reconciliation.

These are deterministic unit tests, not a substitute for staging tests against PostgreSQL, Cloudflare R2, FFmpeg/Poppler and ClamAV. In particular, true multi-worker contention and deletion races still require integration tests before launch.


The lifecycle unit suite also exercises two concurrent claim attempts against an atomic conditional-update test double. Exactly one claim may succeed, and a deleted asset cannot be claimed. This checks the worker's conditional-update contract in isolation; staging PostgreSQL contention tests remain required to validate the database's real transaction and isolation behaviour.


## Disposable integration tests (PostgreSQL + MinIO)

The isolated Compose file at `services/creator-media-worker/docker-compose.integration.yml` starts a dedicated PostgreSQL database and MinIO object store. It does not use NJIRA production credentials or buckets.

Requirements: Docker Engine with the Compose plugin, Node 22, and installed project dependencies.

From the repository root:

```bash
docker compose -f services/creator-media-worker/docker-compose.integration.yml up -d
```

Wait until PostgreSQL accepts connections and MinIO is ready, then apply the Prisma schema to this disposable database only:

```bash
DATABASE_URL=postgresql://njira_test:njia_test_only@127.0.0.1:55432/njira_creator_media_test?schema=public npx prisma db push
```

Run the integration tests:

```bash
CREATOR_MEDIA_INTEGRATION=true DATABASE_URL=postgresql://njira_test:njia_test_only@127.0.0.1:55432/njira_creator_media_test?schema=public CREATOR_MEDIA_TEST_S3_ENDPOINT=http://127.0.0.1:59000 CREATOR_MEDIA_TEST_S3_ACCESS_KEY=njia_test CREATOR_MEDIA_TEST_S3_SECRET_KEY=njia_test_password npm run test:creator-media-integration
```

Stop and remove the disposable services and volumes after testing:

```bash
docker compose -f services/creator-media-worker/docker-compose.integration.yml down -v
```

The tests exercise real PostgreSQL conditional-update contention, the deletion-versus-READY transaction fence, and MinIO object upload/deletion with idempotent cleanup after a simulated failed finalisation. They are skipped unless `CREATOR_MEDIA_INTEGRATION=true`. This harness validates S3-compatible behaviour, not every Cloudflare R2-specific detail; final staging validation against a real R2 test bucket remains mandatory. Never point this Compose setup or `prisma db push` at production.
