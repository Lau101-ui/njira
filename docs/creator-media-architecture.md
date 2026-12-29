# NJIRA creator media architecture

## Purpose

Creator portfolio media and project showcase previews are a separate product capability from private milestone delivery. Do not apply the milestone-delivery endpoint's 3 MB per-file / 4 MB aggregate limits to portfolio media.

This document defines the implementation boundary and rollout contract. The Prisma metadata foundation, direct single-PUT uploads, authenticated multipart video orchestration, completion/abort routes, and an isolated asynchronous processing worker now exist in the feature branch. Deployment, public derivative delivery, integration testing against a provisioned R2 bucket, and production verification remain outstanding.

## Media classes

1. **Portfolio media** — creator-owned work samples displayed on public creator profiles and portfolio pages.
2. **Project showcase media** — preview assets attached to a public project/listing or a client brief. Visibility follows the parent resource's publication and access rules.
3. **Private milestone deliverables** — final work exchanged only between the assigned creator and client. Keep using the existing delivery workflow and its stricter controls.

Do not reuse a public portfolio-media URL for a private deliverable. Do not expose original camera files or full-resolution masters by default. The new schema stores private object keys, upload expiry, expected/actual byte counts, checksums, processing state, and derivative metadata; it does not itself enforce upload policy or visibility.

## Initial enforced upload and project limits (configurable policy)

| Asset | Initial maximum |
| --- | ---: |
| Portfolio image | 25 MB each |
| Portfolio PDF | 50 MB each |
| Portfolio video | 500 MB each |
| Images per portfolio project | 20 |
| Videos per portfolio project | 3 |

The per-file and per-project limits above are enforced by the upload-intent path. A 5 GiB per-creator aggregate storage quota is enforced at upload-intent creation. Usage includes reserved active upload sizes, retained originals, and generated derivatives. Aborted uploads and creator-requested deletions remain charged until the isolated worker confirms storage cleanup. Upload-intent creation is also rate-limited to 20 per creator per 10 minutes. The 5 GiB quota is an initial operational cap and should be reviewed against actual creator needs and R2 costs before broad launch.

## Upload architecture

Use a separate private R2 bucket (preferred) or a strictly isolated prefix and IAM policy for creator media. Keep the existing private-deliveries bucket and credentials/policies isolated.

1. Authenticated creator requests an upload intent from NJIRA.
2. Server verifies active account, creator ownership of the target portfolio/project, allowed media class, declared size, quota, and rate limit. The server generates the object key; never accept a client-supplied storage key.
3. For images and PDFs, issue a short-lived presigned PUT URL for a quarantine object. For videos, create the S3 multipart session server-side and issue short-lived URLs for fixed-size parts only. The current policy uses 16 MiB parts (up to 32 parts for a 500 MiB video); all non-final parts must match that size. The server checks R2 ListParts results and exact total bytes before completing the upload. Completion and abort are authenticated server operations. Multipart completion uses `If-None-Match: *` to prevent overwriting an existing object. R2 does not carry any condition from `CreateMultipartUpload` forward to completion, so the condition must be present on `CompleteMultipartUpload` itself.
4. The browser uploads bytes directly to R2. Large files must not be proxied through a Next.js/Vercel function.
5. Client reports completion. Server verifies the object exists, actual byte size, multipart state, and checksum where available. Declared MIME and browser filename are untrusted.
6. Keep the object quarantined and unavailable to public pages until validation and malware scanning succeed.
7. A separate worker scans the complete object from private storage. It must support streaming large objects and enforce a configured maximum; the existing synchronous ClamAV gateway's 4 MB request limit is not suitable for this path. A scan timeout, unavailable scanner, malformed result, or unsupported file must leave the object quarantined.
8. Image processing strips metadata and creates responsive derivatives (for example, thumbnail, card, and detail sizes). Video processing creates web playback derivatives and poster frames. Keep original masters private and do not transcode in a request handler.
9. Mark media READY only after successful validation, scanning, and derivative generation. Public pages may serve only approved derivatives through a controlled media domain/CDN. Originals remain private and require an explicit authorized download flow if that feature is later added.

## Security and reliability requirements

- Separate media records from delivery-file records and use distinct enums/states.
- State machine: INITIATED -> UPLOADED -> QUARANTINED -> SCANNING -> PROCESSING -> READY; failures become REJECTED or PROCESSING_FAILED. Never make an object public based only on the browser's completion callback.
- Validate actual content signatures and parseability server-side. Allowlist formats; reject executables, archives, SVG/HTML, and unsupported codecs by default.
- Verify object size after upload. Enforce maximum total bytes, multipart part count, minimum non-final part size, and upload expiry. Abort expired/incomplete multipart sessions and clean abandoned quarantine objects.
- Use random object keys and safe display filenames. Do not put user IDs, email addresses, or original filenames in public URLs.
- Bind each upload intent to the authenticated creator, target resource, media class, expected size, expiry, and one-time completion.
- Protect completion and processing transitions against replay and race conditions. Use idempotency keys and conditional state updates.
- Rate-limit upload-intent creation and completion. Enforce account and project quotas server-side.
- Keep storage private. Public delivery is limited to generated derivatives after READY; use cache headers and CDN controls deliberately.
- Log state transitions and scanner/processor outcomes without logging signed URLs, tokens, or file contents.
- Provide deletion workflows that remove derivatives, originals, and multipart sessions, while respecting legal retention requirements.

## Scanner and processor separation

Do not raise the existing delivery scanner's limit just to accommodate portfolio video. Keep its small synchronous delivery contract unchanged.

The media pipeline needs a distinct asynchronous worker contract:
- Worker reads from the quarantine bucket using narrowly scoped credentials.
- Stream the object through ClamAV INSTREAM (or an equivalently maintained scanner) with explicit maximum size and processing deadline.
- A clean verdict is necessary but not sufficient: content signature, parser/decoder, resource limits, and derivative generation must also succeed.
- Videos require a resource-limited transcoding worker with CPU, memory, duration, resolution, and output-size caps.
- The worker must be isolated from the public web process and have no broad database or storage permissions.


The worker's cleanup loop marks expired `INITIATED` intents as `DELETED` after a 11-minute grace period beyond the maximum presigned URL lifetime, then retries abort/delete operations using `processingErrorCode=ABORT_CLEANUP_PENDING`. The worker credential therefore requires `AbortMultipartUpload` and `DeleteObject` on the quarantine prefix in addition to the processing permissions. This cleanup is code-only until the worker is deployed and its permissions are provisioned.

## Creator workspace interface

The creator account workspace now includes a private media intake panel backed by `src/lib/creator-media-upload.ts`. It accepts the configured image, video, and PDF formats, uploads directly to private R2 storage, shows byte progress, and lists the creator's latest 12 assets and processing states.

For resumable videos, the browser stores only the asset ID in local storage. The creator must reselect the original filename and same-size file after a reload; the server returns a fresh one-time token and the list of complete parts. This client-side filename/size check prevents common accidental mismatches but is not a cryptographic identity check. The processing worker remains responsible for validating the completed media bytes. Pausing a video keeps its multipart session available until the 24-hour intent expiry. Images and PDFs use single PUT and do not currently support resume.

The workspace does not yet provide portfolio-project creation, public publishing controls, or public derivative delivery. Upload status `READY` means processing completed; it does not make the original or derivatives public. Publication must be a separate explicit, authorized action.

## Rollout gates

Do not enable creator media uploads until all are true:

1. Private storage and bucket-scoped credentials are provisioned.
2. Upload-intent, multipart completion/abort, quotas, and ownership checks have automated tests.
3. Quarantine cannot be fetched by public pages or guessed object URLs.
4. Large-object scanning and media processing workers are deployed and tested for clean, infected, malformed, timeout, oversized, and interrupted uploads.
5. Derivative-only public delivery and deletion/cleanup jobs are verified.
6. Database migration is reviewed and applied to staging; production schema is baselined safely.
7. Storage, bandwidth, transcoding, and abuse limits are monitored and cost budgets are defined.

Until those gates are met, keep the feature disabled. Existing milestone delivery remains independent and unchanged.


## Upload policy module

The repository now contains a pure creator-media policy module and automated Node tests.

- Proposed per-file ceilings: images 25 MiB, videos 500 MiB, PDFs 50 MiB.
- Accepted declared MIME families are allowlisted by media category; SVG is deliberately excluded from image uploads.
- Proposed project ceilings: 20 images and 3 videos, with a total media-item ceiling of 23.
- Upload-intent lifetime is 15 minutes.
- Status transitions are explicitly constrained; in particular, assets cannot jump directly from INITIATED to READY.
- The policy validates declared metadata only. The upload service and worker must independently verify actual bytes, detected MIME, size, checksum, ownership, quota and malware-scan outcome before publication.

These values are initial policy defaults, not an operational quota system. They should become environment/configuration-backed only after storage capacity, processing cost and abuse controls are measured.


## Upload-intent API implementation status

The authenticated `POST /api/creator-media/upload-intents` route now creates database-backed intents and signs fixed-size, fixed-content-type PUT requests to a dedicated creator-media R2 bucket. It checks the active account, creator profile, portfolio project ownership, allowed MIME/type/size, and project media reservations under a PostgreSQL advisory transaction lock. Idempotency keys are creator-scoped and payload-bound. Objects are written only under a server-generated quarantine key; the route does not publish originals or mark assets ready.

The route is fail-closed until `NJIRA_CREATOR_MEDIA_UPLOADS_ENABLED=true` and the separate `R2_CREATOR_MEDIA_BUCKET` are configured. A dedicated creator-media R2 access key pair (`R2_CREATOR_MEDIA_ACCESS_KEY_ID` and `R2_CREATOR_MEDIA_SECRET_ACCESS_KEY`) is required; do not reuse the milestone-delivery credentials. The bucket must be separately provisioned with private access and a narrowly scoped policy. The signed PUT URL expires after 10 minutes and binds content type, content length, and `If-None-Match: *` so the quarantine object cannot be overwritten through a replayed URL. Configure the bucket CORS policy to allow the exact NJIRA origin, `PUT`, and the `Content-Type` and `If-None-Match` request headers for single-PUT uploads; multipart part requests also use `PUT`; do not use wildcard origins with credentials. The database intent expiry remains 15 minutes. Intent creation is transactionally limited to 20 per creator per 10 minutes; this is a database-backed abuse guard, not a storage quota. The upload URL itself is a bearer capability while valid; keep it out of logs and analytics.

The authenticated completion endpoint is implemented separately. It verifies the quarantine object and moves the asset to `UPLOADED`; only the asynchronous worker can move it to `READY`. The upload-intent route itself does not perform scanning or processing. An idempotent replay returns conflict rather than reissuing a URL, so the browser must retain the response in memory during the active session or recover a video session through the authenticated resume endpoint.


## Upload completion verification

The authenticated `POST /api/creator-media/assets/{id}/complete` endpoint requires the creator session and the one-time upload-intent token. It verifies creator ownership, token hash (constant-time comparison), expiry, R2 object existence, exact content length, signed object metadata, stored content type, and a file-signature sample before atomically moving the asset from `INITIATED` to `UPLOADED`. Failed size/type/signature checks reject the asset. The endpoint samples only the beginning of the object; it does not calculate a full-object checksum or scan the complete file. Those checks remain mandatory in the isolated asynchronous worker before publication.

The upload-intent API returns the raw one-time token once; only its SHA-256 hash is stored. The web storage credential also needs narrowly scoped permissions to create, upload, list, complete, and abort multipart sessions; delete abandoned quarantine objects; read object metadata/ranges for completion verification; and read objects under `derivatives/creator-media/*` for signed public preview URLs. Clients must retain it securely until completion. The signed PUT URL is also a short-lived bearer capability. The browser keeps the one-time token in memory only; after a reload, the video resume endpoint rotates it. Never persist the raw token in local storage, logs, analytics, or public pages.


## Asynchronous worker implementation status

A separate worker now exists under `services/creator-media-worker`. It claims `UPLOADED` records using conditional database updates, downloads originals to bounded temporary storage while calculating SHA-256, verifies detected file signatures, streams the complete file to a dedicated ClamAV daemon, and generates private derivatives:

- Images: thumbnail, card, and detail WebP variants with metadata removed by re-encoding.
- Videos: H.264/AAC MP4 playback derivative and WebP poster, with duration, source-dimension, output-size, CPU-thread, and process-time limits.
- PDFs: first-page WebP preview using Poppler, then Sharp re-encoding.

Only after derivative uploads and database records succeed does the worker set the asset to `READY`; visibility remains `PRIVATE`. It does not publish originals or derivatives. Failed derivative uploads are cleaned up best-effort. Claims older than 45 minutes are marked `PROCESSING_FAILED` for operator review rather than left indefinitely in a claimed state. The worker now retries cleanup of expired and explicitly cancelled upload intents, including incomplete multipart sessions and abandoned quarantine objects. Retention/cleanup of successfully processed original masters, derivative deletion jobs, and automatic processing retries remain separate work.

The worker uses separate `R2_CREATOR_MEDIA_WORKER_ACCESS_KEY_ID` and `R2_CREATOR_MEDIA_WORKER_SECRET_ACCESS_KEY` credentials. Restrict these to reading quarantine objects, deleting expired/cancelled quarantine objects, aborting incomplete multipart sessions, and writing/deleting derivative objects only. The web route credentials and worker credentials must not be shared. A dedicated ClamAV daemon must be configured for at least the application maximum (see `services/creator-media-worker/clamd.conf`) and reachable only on the private worker network. Do not alter the existing milestone-delivery scanner.

Build the worker image from the repository root with `docker build -f services/creator-media-worker/Dockerfile -t njira-creator-media-worker .`. Runtime requirements and initial resource limits are documented in `services/creator-media-worker/README.md`.

This is committed implementation code, not a deployed worker or verified production pipeline. Database migration, worker deployment, ClamAV provisioning, R2 policies, temporary-disk limits, monitoring, integration tests, and rollout gates remain outstanding. Keep uploads disabled until those are complete.



## Portfolio project management and public previews

The creator workspace now supports creating, editing, publishing, unpublishing, and deleting unpublished portfolio projects. Images and videos can be attached to a project during upload; PDFs remain in the private media library and cannot be attached to visual showcase projects. Publishing requires at least one asset in `READY` state. Publishing changes visibility only for READY image/video assets in that project; unpublishing returns the project's assets to `PRIVATE`. Newly processed assets added to an already published project remain private until the creator explicitly refreshes the published previews.

The public creator profile displays only published projects and READY assets marked `PUBLIC`. Public image, video playback, and poster reads use `GET /api/creator-portfolio/media/{assetId}/{variant}`, which checks active creator, published project, READY status, and public visibility before redirecting to a short-lived signed derivative URL. Signed derivative URLs expire after 20 minutes to allow video preview playback. Only generated derivative keys under `derivatives/creator-media/` can be signed by the helper. Original quarantine objects are never served by this route.

Project management and public-preview delivery are implemented in the feature branch, but remain unverified against a provisioned R2 bucket and production database. Public previews will not work until the schema migration, worker, private R2 storage, and credentials are correctly deployed. Account-wide storage quotas, project/media reordering, removal of individual assets from projects, original-master retention, and derivative deletion remain outstanding.


## Creator-controlled media retention and deletion

Creators can detach a READY asset from a project without deleting the original. Detaching immediately forces the asset to PRIVATE and removes it from public portfolio output; the file remains in the creator's private library and continues to count against storage.

Creators can also request permanent deletion from the private media library. The authenticated API immediately marks the asset DELETED, removes project association, invalidates upload-intent credentials, and makes the asset private. Storage cleanup is asynchronous and runs in the isolated creator-media worker using its own storage credentials. The worker waits until the maximum signed upload URL lifetime has elapsed, aborts any multipart session, deletes the original and every generated derivative, then removes derivative metadata and clears the cleanup-pending marker. The quota remains reserved until this cleanup completes. Failed cleanup is retried on subsequent worker polls and logged for operator monitoring.

NJIRA does not silently expire or delete a creator's READY portfolio work based on age. Retention is creator-controlled through explicit deletion; legal holds, account closure, abuse response, and statutory retention requirements require separate policy and workflow decisions. An incomplete multipart-upload lifecycle rule should also be configured in R2 to remove abandoned parts after the documented retention window.

The account workspace now supports attaching ready unassigned media to projects, moving items up/down in a project, and detaching items without deleting originals. Public profile output respects the saved media order. The account workspace shows aggregate usage against the initial 5 GiB cap. The quota includes original masters plus generated derivatives, so it is intentionally stricter than counting uploads alone. It is a configurable product policy to review—not a claim about the storage capacity of R2.

## Resumable video upload implementation

The feature branch now implements the multipart control plane for videos:

- `POST /api/creator-media/upload-intents` creates the asset and an R2 multipart session. The browser receives the asset ID, one-time upload token, fixed part size/count, and the server URL template; it never receives the storage upload ID or bucket/key.
- `POST /api/creator-media/assets/{id}/parts/{partNumber}/url` verifies the active creator, asset ownership, one-time token, expiry, and valid part range before signing one `UploadPart` request.
- `POST /api/creator-media/assets/{id}/resume` lets the authenticated owner recover an interrupted upload after a page reload. It inventories valid parts from R2 and rotates the one-time token; the browser needs to retain only the asset ID, then reselect the original file and skip already completed parts.
- The browser uploads each part directly to R2 using the signed URL. A failed part can be uploaded again using a newly issued URL for the same part number.
- `POST /api/creator-media/assets/{id}/complete` lists parts directly from R2, requires a complete sequential part set with the exact expected sizes, completes the multipart session, then independently checks object metadata, total size, and a file-signature sample before moving the asset to `UPLOADED`.
- `POST /api/creator-media/assets/{id}/abort` aborts an unfinished multipart session after the same creator and token checks.
- Part URLs are short-lived bearer capabilities. Never log or expose them. The one-time upload token is returned on creation and resume. Do not persist it in localStorage; retain only the asset ID and request a fresh token from the owner-authenticated resume endpoint after a reload.

A browser helper now lives at `src/lib/creator-media-upload.ts`. It uploads single-PUT assets and multipart videos directly from the browser, reports progress, retries failed parts with bounded concurrency, and supports resume after reload by reselecting the same file. The UI should persist only the asset ID, keep the current upload token in memory, and pass an `AbortSignal` for cancellation; interrupted uploads should not be auto-aborted.

The 500 MiB maximum is split into 32 parts of 16 MiB, with the final part 4 MiB. R2 requires non-final parts to be at least 5 MiB and requires uniform non-final part sizes. R2's documented default lifecycle aborts incomplete multipart uploads after seven days; configure a shorter lifecycle rule if operationally appropriate. Single-PUT intent expiry remains 15 minutes. Multipart video intents remain valid for 24 hours so creators on slower or interrupted connections can resume; the API refuses new part URLs after that deadline.

This implementation is code in the feature branch, not a claim of successful live R2 uploads. Before enabling it, test presigned `UploadPart` requests from the actual browser origin, ensure bucket CORS permits the NJIRA origin and required request headers, test interrupted/retried parts and abort/expiry, and confirm the configured R2 credentials can create/list/complete/abort multipart sessions. The completion route obtains ETags from R2 `ListParts` results rather than trusting browser-supplied values.


## Creator-wide storage reservation and retention policy

The upload-intent transaction now reserves against a proposed **5 GiB per-creator original-upload allowance**. It sums the expected byte sizes of every non-deleted media asset, including unexpired upload intents, then adds the requested upload size before creating the new intent. Expired, abandoned intents no longer reserve capacity; assets remain reserved until their state is DELETED. The same creator-scoped PostgreSQL advisory lock serializes concurrent upload-intent reservations, preventing parallel requests from exceeding the allowance.

This is an upload-reservation ceiling, not a complete measurement of billed R2 usage: generated derivatives consume additional storage, and deleted database records are not proof that object deletion succeeded. Monitor actual bucket usage separately and reconcile database records against R2 inventory. The 5 GiB value is a launch default that must be reviewed against storage cost and real creator usage before activation.

### Retention rules and deletion semantics

- Keep original masters private while the portfolio asset is retained; never expose originals through public preview routes.
- A creator deletion request must first make the asset unavailable to public delivery, then enqueue deletion of all derivative objects and the original quarantine/master object.
- Do not release storage reservation merely because a deletion was requested. Release it only after storage deletion is confirmed and the database record reaches the terminal DELETED state.
- Retain minimal audit metadata only where required for security, abuse investigation, financial/legal obligations, or a documented dispute hold. Do not retain media bytes by default once deletion is completed.
- Define and disclose a concrete retention period before production launch. No arbitrary automatic deletion period is enabled by this change.
- Implement a scheduled reconciliation process for orphaned objects, failed deletions, derivative cleanup and stale database references before enabling uploads.

Creator-controlled deletion is implemented through `DELETE /api/creator-media/assets/{id}` and the creator media library UI. The API immediately changes the asset to `DELETED`, forces `PRIVATE` visibility, detaches it from any project, invalidates its upload token and marks `MEDIA_DELETE_PENDING`. The worker processes this marker without waiting for the original upload-intent expiry, aborts any incomplete multipart session, deletes the original object and every recorded derivative, then removes derivative rows and clears the pending marker. If any storage operation fails, the marker remains for a later worker retry. The 5 GiB reservation calculation includes active upload intents, stored original sizes, pending-deletion assets and recorded derivative sizes; quota is released only after confirmed object cleanup.

This is durable retryable cleanup, not a complete retention scheduler or R2 inventory reconciliation system. A separate inventory reconciliation and operator alerting process remain production launch gates. The quota is based on recorded asset sizes and is not a substitute for monitoring billed bucket usage.
