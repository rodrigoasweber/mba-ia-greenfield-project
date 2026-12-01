---
libs:
  "@aws-sdk/client-s3":
    version: "^3.1181.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-11-30T22:18:32-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1181.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-11-30T22:18:32-03:00"
  "@nestjs/bullmq":
    version: "^11.0.5"
    context7_id: "/nestjs/docs.nestjs.com"
    fetched_at: "2026-11-30T22:18:32-03:00"
  "bullmq":
    version: "^6.7.10"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-11-30T22:18:32-03:00"
  "ioredis":
    version: "^5.11.1"
    context7_id: "—"
    fetched_at: "2026-12-01"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-11-30T22:17:37-03:00"
---

# Library References — phase-03-videos

Versions are the latest published on npm at fetch time (`npm view <pkg> version`), checked against the installed stack (`@nestjs/common` / `@nestjs/core` `^11.0.1`). Excerpts come from Context7. For `@aws-sdk/*`, Context7 has no index for 3.1181.0 and served current `main` docs instead. The APIs used here are stable across v3.

## Infrastructure images (TD-01, TD-08, TD-10)

These are not npm libraries. They are pinned here because TD-01 requires a digest pin and IC-1 asked for every new artifact to be pinned. All were resolved from the registries on 2026-11-30, with the Docker daemon offline.

| Purpose | Image | Pin |
|---|---|---|
| Object storage (TD-01) | `cgr.dev/chainguard/minio` | `@sha256:fdbc0d5b977a24ad86a8525f49c6bec64fe869742f92b9009957e67f80729ae4` (index digest of `:latest`; the free tier publishes only `:latest`) |
| Bucket bootstrap client (TD-01/TD-03) | `cgr.dev/chainguard/minio-client` | `@sha256:955cfc89a3fb595fa4424fbcbc667a3852a49d445c4ce7c67c0bd4a6ac60530e` |
| Queue server (TD-08) | `valkey/valkey` | `9.2.1-alpine` (latest stable on Docker Hub) |
| FFmpeg / ffprobe (TD-10) | Debian package `ffmpeg` installed in the worker image built from `node:25.6.0-slim` (same base as `Dockerfile.dev`) | Distro package version. Record `ffmpeg -version` output in `progress.md` at implementation time |

## @aws-sdk/client-s3

**Used by:** TD-02, TD-03, TD-04, TD-05, TD-06, TD-14.

**Client for an S3-compatible endpoint (MinIO).** Pass `endpoint`, `region`, `credentials` and `forcePathStyle: true`, so bucket names go in the URL path and not in a virtual-host subdomain. `forcePathStyle` is read **only** from client options; there is no env var or shared-config switch for it.

```ts
const client = new S3Client({
  endpoint: 'http://minio:9000',      // STORAGE_ENDPOINT (internal) — TD-03 revision
  region: 'us-east-1',
  forcePathStyle: true,
  credentials: { accessKeyId, secretAccessKey },
});
```

Per the TD-03 revision there are **two clients**: one on `STORAGE_ENDPOINT` (internal) and one on `STORAGE_PUBLIC_ENDPOINT` (client-facing), because the presigned signature is bound to the host.

**Multipart completion contract.** Each `UploadPart` (including one made through a presigned URL) returns an `ETag`. `CompleteMultipartUploadCommand` takes `MultipartUpload.Parts: CompletedPart[]` (`{ PartNumber, ETag }`), sorted by ascending `PartNumber`. Part numbers are 1–10,000. With checksums, parts must start at 1 and be consecutive, otherwise S3 returns `400 InvalidPartOrder`.

```ts
parts.sort((a, b) => a.PartNumber! - b.PartNumber!);
await client.send(new CompleteMultipartUploadCommand({
  Bucket, Key, UploadId,
  MultipartUpload: { Parts: parts },
}));
```

**CORS caveat (cross-layer, TD-04).** A browser client that PUTs parts to presigned URLs can only read the `ETag` response header if the bucket CORS configuration **exposes `ETag`**. The SDK's own error text says: "Missing Bucket CORS configuration for ETag header?". Bucket bootstrap must set this CORS rule.

Other commands used: `CreateMultipartUploadCommand`, `UploadPartCommand` (presigned only), `AbortMultipartUploadCommand` (24h sweep per the TD-05 revision), `HeadObjectCommand` (declare-then-verify size check per TD-05), `GetObjectCommand` (presigned stream/download per TD-14), `PutObjectCommand` (worker thumbnail upload).

## @aws-sdk/s3-request-presigner

**Used by:** TD-04, TD-11, TD-14.

```ts
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
const url = await getSignedUrl(client, new GetObjectCommand(params), { expiresIn: 3600 });
```

- `expiresIn` is in seconds and **defaults to 900** if omitted. The TD-05 revision fixes 1h, so pass `3600` explicitly.
- Works for any S3 command: `UploadPartCommand` (each part URL), `GetObjectCommand` (stream; download with `ResponseContentDisposition: 'attachment; filename="..."'` per TD-14).
- To sign `x-amz-*` headers (e.g., checksum headers), list them in `unhoistableHeaders` so the request must present them. Not needed for the baseline flow.
- The worker's FFmpeg input URL (TD-11) is signed by the **internal** client. Client-facing URLs are signed by the **public** client (TD-03 revision).

## @nestjs/bullmq

**Used by:** TD-08, TD-09, TD-16. Peer range (11.0.5): `bullmq ^3||^4||^5||^6`, `@nestjs/common|core ^10||^11`. Matches the installed Nest 11.

> **Version note (2026-12-01, SI-03.5):** pinned at `^11.0.5`, not the `^12.0.2` first cached here. `@nestjs/bullmq` 12.x (and `@nestjs/bull-shared` 12.x) ship **ESM-only** (`"type": "module"`), and the project's Jest setup (ts-jest, CommonJS, `node_modules` untransformed) cannot load them (`SyntaxError: Unexpected token 'export'`). 11.x is CommonJS, aligns with the project's Nest 11 major, and exposes the same API used below (`BullModule.forRootAsync`/`registerQueue`, `@InjectQueue`, `@Processor` + `WorkerHost`, `@OnWorkerEvent`).

**Root connection (async, config-driven).** Follows the inherited `registerAs` + `ConfigType` convention:

```ts
BullModule.forRootAsync({
  inject: [queueConfig.KEY],
  useFactory: (cfg: ConfigType<typeof queueConfig>) => ({
    connection: { host: cfg.host, port: cfg.port },   // host = Compose service name, never localhost
  }),
}),
BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
```

**Producer** (API side):

```ts
constructor(@InjectQueue(VIDEO_PROCESSING_QUEUE) private readonly queue: Queue) {}
await this.queue.add('process', { videoId }, {
  jobId: videoId,                                   // TD-16: idempotent enqueue
  attempts: 3,
  backoff: { type: 'exponential', delay: 10_000 },  // TD-16 revision
  removeOnComplete: { age: 24 * 3600 },
  removeOnFail: { age: 7 * 24 * 3600 },
});
```

**Consumer** (worker side, TD-09): a class decorated with `@Processor(QUEUE)` that `extends WorkerHost` and implements `async process(job)`. Optional `{ concurrency }` goes in the decorator's second argument. Register the processor **only in the worker app**, so the API process only adds jobs. The docs show the same pattern with a module-level conditional provider list.

## bullmq

**Used by:** TD-08, TD-16.

- **Retries:** `attempts` is the total number of tries (default 1). With exponential backoff, retry *n* waits `2^(n-1) × delay`. With `delay: 10_000` and 3 attempts, the retries come about 10s and 20s after each failure.
- **Permanent failures:** throwing `UnrecoverableError` (from `bullmq`) moves the job straight to `failed`, ignoring `attempts`. Use it for missing object, invalid ffprobe output, and no video stream (TD-16 revision).
- **Deterministic `jobId`:** adding a job whose id **still exists in the queue** (waiting, active, delayed, completed **or failed** set) is a no-op. Jobs already removed (manually or by `removeOnComplete`/`removeOnFail`) are **not** treated as duplicates. Stalled jobs return to `waiting` and are reprocessed. **Implication for reconciliation (TD-16):** a video stuck in `processing` whose job is still in the failed set will not be re-added by a plain `add` with the same `jobId`. The reconciler must check the job state (`queue.getJob(videoId)`) and either `retry()` or `remove()` before re-adding.
- **Periodic jobs** (24h abandoned-upload sweep per TD-05, 10-min reconciliation per TD-16): `queue.upsertJobScheduler(schedulerId, { every: ms }, { name, data, opts })` creates or updates an idempotent repeatable schedule, so it is safe to call on every worker startup.

```ts
await queue.upsertJobScheduler('reconcile-processing', { every: 10 * 60_000 }, { name: 'reconcile' });
```

## ioredis

**Used by:** TD-08 (transitive requirement of `bullmq`). Added during SI-03.5: BullMQ 6 declares `ioredis` as an **optional** peer dependency and throws at connection time when it is missing ("BullMQ could not load the optional 'ioredis' package"). Install it explicitly (`ioredis@^5`, within BullMQ's `>=5.0.0` peer range). No direct API usage — BullMQ builds the client from the `connection: { host, port }` options.

