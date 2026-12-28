# NJIRA private project delivery storage

## Status and activation gate

The application code supports versioned milestone submissions, private object storage, authenticated downloads, file type inspection and a mandatory malware-scan gate. Uploads are **disabled by default**. Do not set `NJIRA_DELIVERY_UPLOADS_ENABLED=true` until the R2 bucket, credentials and scanner have been tested in a non-production environment.

This feature does not provide escrow, payment collection, payouts or automatic release of funds. Milestone approval is a project sign-off record only.

## Cloudflare R2

Create a bucket named `njira-project-deliveries` (or set a different `R2_BUCKET_NAME`) and keep it private:

- Disable public bucket access and do not attach a public custom domain.
- Create an R2 API token scoped only to this bucket, with Object Read and Object Write permissions. Do not grant account-wide administration.
- Store the account ID, access key ID and secret access key in the hosting provider's encrypted environment variables. Never commit them or paste them into chat.
- The application uses the S3-compatible endpoint `https://<account-id>.r2.cloudflarestorage.com`; it never exposes an R2 public URL.
- Downloads use an authenticated application route that issues a 60-second signed GET URL after checking project ownership.

Required environment variables:

- `R2_ACCOUNT_ID`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- `R2_BUCKET_NAME=njira-project-deliveries`

## Malware scanner contract

A self-hosted ClamAV-backed scanning gateway is included in `services/malware-scanner`. Deploy it separately from Vercel using its Docker Compose file, then place it behind an HTTPS reverse proxy. The gateway accepts a raw file body over HTTPS:

- Method: `POST`
- Authentication: `Authorization: Bearer <NJIRA_MALWARE_SCANNER_TOKEN>`
- Headers: `Content-Type` (detected MIME type), `X-File-SHA256`, and `X-File-Name`
- Body: raw file bytes
- Successful clean response: HTTP 200 JSON `{"status":"clean"}`
- Any non-2xx response, malformed JSON, timeout or status other than exactly `clean` blocks the upload.

The included gateway scans the exact bytes supplied through ClamAV INSTREAM, verifies the SHA-256 header, fails closed, and does not retain file contents. Keep the gateway under NJIRA operational control; do not point this setting at an untrusted public service. Deployment instructions and its private Docker network are documented in `services/malware-scanner/README.md`.

Required environment variables:

- `NJIRA_MALWARE_SCANNER_URL` (HTTPS only)
- `NJIRA_MALWARE_SCANNER_TOKEN`
- `NJIRA_DELIVERY_UPLOADS_ENABLED=false` until the full path passes security testing

## Current application limits

- PDF, JPEG, PNG and WebP only; MIME type is detected from file bytes, not trusted from the browser.
- Maximum 3 MB per file, 5 files per submission, 4 MB combined.
- Each file is scanned before it is written to R2; images are re-encoded to strip embedded metadata and are limited to 25 megapixels.
- Creator submissions are throttled to 10 per 10 minutes per account.
- Object keys are random and generated server-side; user filenames are metadata only.
- Only the assigned creator can submit files to an in-progress milestone.
- Only the project creator and owning client can download files.
- Download links expire after 60 seconds.
- Each submission is immutable and revision-numbered. Client revision requests are recorded against the reviewed submission.
- Failed database writes trigger best-effort deletion of newly uploaded objects. Operational reconciliation for orphaned objects is still required.

## Database rollout

The Prisma schema now includes `MilestoneSubmission` and `MilestoneDeliveryFile`. This repository currently has no committed migration history and the existing application schema has not been applied to production. Do not run `prisma migrate deploy` against an existing database until its schema state and migration baseline have been established.

For a new disposable database, generate and review a complete initial migration from the current schema using Prisma's `migrate diff --from-empty --to-schema-datamodel` workflow. For an existing database created through `db push` or manual SQL, baseline that exact schema first; do not replay a from-empty migration over existing tables. Apply the reviewed migration to staging, run account/project/delivery tests, and only then schedule production migration.

## Before enabling uploads

1. Verify the R2 bucket is private and token scope is bucket-limited.
2. Deploy and independently test the scanner contract with clean, infected, malformed and timeout cases.
3. Configure the variables in the deployment secret manager, leaving the feature flag false. The gateway scan timeout is six seconds and the application request timeout is eight seconds; verify the full upload completes within the hosting platform's function-duration limit.
4. Apply the reviewed Prisma migration to staging and verify private object upload, download authorization and cross-account denial.
5. Test file spoofing, oversized requests, scanner outages, concurrent submissions, expired signed URLs and orphan cleanup.
6. Enable uploads in staging first. Keep the production feature flag false until security review and deployed end-to-end tests pass.
