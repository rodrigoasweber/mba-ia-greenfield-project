---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-11-22
scope_description: "Backend foundation for video upload and processing: S3-compatible object storage (image source, client, layout), direct-to-storage upload of files up to 10GB, draft pre-registration and completion signal, video status model, processing queue, FFmpeg worker (runtime, toolchain, source access, metadata), unique public URL, streaming/download delivery and access policy, and failure/retry policy."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — primary subproject. Owns the new `videos` domain (entity, migration, endpoints for upload handshake, streaming and download), the storage and queue integrations, the video worker process (FFmpeg/ffprobe), and the new Compose services (object storage, queue broker, worker).
- `next-frontend/` — **no open decision in this document.** The video UI is out of scope for this phase (course brief). The only contract that binds the future frontend — the upload handshake — is recorded once as a `Cross-layer` TD (TD-04) so the backend contract is fixed now and consumed unchanged later.

> Cross-doc anchors (already decided — do NOT reopen):
> - **Object storage is S3-compatible** (`docs/project-plan.md`, `docs/diagrams/software-arch.mermaid`: "Object Storage — S3 or MinIO"). This document only decides *how* to run and use it (TD-01..TD-03), not *whether* to use S3 semantics.
> - **Config:** `@nestjs/config` + Joi validation + namespaced `registerAs` factories shared with the TypeORM CLI (`phase-01-configuracao-base/TD-01..TD-04`). New env keys (storage, queue) follow this pattern.
> - **Auth:** custom `@nestjs/jwt` global guard, `Authorization: Bearer` (`phase-02-auth/TD-02`); public routes opt out explicitly.
> - **Validation / errors / throttling:** class-validator DTOs (`phase-02-auth/TD-06`), custom domain exception filter with `{ statusCode, error, message }` (`phase-02-auth/TD-07`), `@nestjs/throttler` (`phase-02-auth/TD-08`).
> - **OpenAPI:** `@nestjs/swagger` + CLI plugin; new endpoints must be documented (`openapi-docs-nestjs/TD-01..TD-03`).
> - **Ownership:** every user has exactly one channel (1:1, created at registration — Phase 02). Videos belong to a channel.
> - **Architecture diagram** already draws `Frontend → Object Storage: Streams`, `API → Queue: Publishes job`, `Queue → Worker`, `Worker → Storage/DB`.

---

## TD-01: Object Storage Container Image (S3-compatible server for local Docker)

**Scope:** Repo-wide

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The course brief assumes "MinIO locally in Docker". As of this research, the official images are gone: `docker pull minio/minio` returns "repository does not exist", and `quay.io/minio/minio` is also unavailable (verified 2026-11-22). MinIO stopped publishing Community Edition images in October 2025 and moved the project to source-only / maintenance mode. The S3-compatible *contract* is not in question; this TD only decides which server image the Compose stack runs. It is cross-component: `compose.yaml`, env keys (endpoint, credentials), bucket bootstrap, and the integration/e2e tests all depend on it.

**Options:**

### Option A: Chainguard MinIO image (`cgr.dev/chainguard/minio`)
- Same MinIO server binary, rebuilt and published free by Chainguard (verified pullable). A companion `cgr.dev/chainguard/minio-client` exists for bucket bootstrap.
- **Pros:** Keeps "MinIO" exactly as the brief and diagram name it; identical S3 API and admin tooling (`mc`); no code change if swapped for AWS S3 later.
- **Cons:** Free tier only exposes `:latest` (pin by digest for reproducibility); upstream MinIO CE is in maintenance mode, so long-term fixes depend on Chainguard; distroless image (no shell) makes ad-hoc debugging inside the container harder.

### Option B: Build MinIO from source (Dockerfile in-repo)
- Follow MinIO's README path: build the server from the source tag and keep a local Dockerfile.
- **Pros:** Full control of the version; still genuinely MinIO.
- **Cons:** Go build step added to the dev setup (slow first `compose up`); the team owns patching an unmaintained upstream; more infra code to maintain for a course project.

### Option C: Another S3-compatible server (RustFS or SeaweedFS)
- Replace MinIO with an actively maintained S3-compatible server (`rustfs/rustfs`, `chrislusf/seaweedfs` — both verified pullable).
- **Pros:** Actively developed upstreams with official images; still S3 API, so the backend code is the same.
- **Cons:** Diverges from the brief's explicit "MinIO"; S3 compatibility gaps vary by server (multipart, presigned URLs, lifecycle and notification APIs must each be verified); less familiar tooling.

**Recommendation:** **A (Chainguard MinIO)** — it is the lowest-friction way to honor the brief's "MinIO in Docker" with the exact same server and S3 behavior, and the backend talks pure S3 anyway (TD-02), so moving to AWS S3 or option C later is a config change. Pin the image by digest in `compose.yaml`.

**Decision:** A (Chainguard MinIO image, pinned by digest)

---

## TD-02: S3 Client Library

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The API (presigning, multipart handshake, head/delete) and the worker (read source, write thumbnail) both need an S3 client. The brief states production would swap MinIO for AWS S3, so the client must target the generic S3 API.

**Options:**

### Option A: AWS SDK for JavaScript v3 (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`)
- Modular official SDK; `forcePathStyle: true` + custom `endpoint` for MinIO; presigning via `getSignedUrl` for any command (PutObject, UploadPart, GetObject with response overrides).
- **Pros:** Vendor-neutral S3 API — the production S3 target is the native case; presigns every command needed (UploadPart, GetObject with `ResponseContentDisposition`); first-class TypeScript types; huge user base.
- **Cons:** Verbose command-object API; larger dependency footprint than a single-purpose client.

### Option B: MinIO JavaScript client (`minio`)
- MinIO's own S3 client with a compact API (`presignedPutObject`, `fPutObject`, `presignedGetObject`).
- **Pros:** Concise API; works against AWS S3 too.
- **Cons:** Presigning individual multipart `UploadPart` requests is not a first-class API (needed by TD-04 A); vendor tied to a project now in maintenance mode; smaller ecosystem.

**Recommendation:** **A (AWS SDK v3)** — it covers every operation the upload handshake and delivery need (notably presigned `UploadPart` and `GetObject` with response overrides) and makes the MinIO → S3 swap a pure configuration change.

**Decision:** A (AWS SDK v3 + `@aws-sdk/s3-request-presigner`)

**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

**Revisions:**

- 2026-11-30 — Fixa as bibliotecas da opção A no campo Libraries (versões pinadas em `docs/phases/phase-03-videos/library-refs.md`). Rationale: IC-1 — Libraries vazio impedia o pin de versões.

---

## TD-03: Bucket/Key Layout and Object Access Model

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de armazenamento de arquivos (vídeos e thumbnails)", "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Decides how originals and thumbnails are organized and whether objects are ever publicly readable. This shapes the storage keys persisted in the `videos` table, the presigning code, and the bucket bootstrap in Compose. A Docker-specific constraint applies to every option that hands URLs to clients: presigned URL signatures include the host, so URLs must be signed against a client-reachable public endpoint (e.g., `http://localhost:9000` from the host machine), distinct from the internal service endpoint (`http://<storage-service>:9000`) the API/worker use — two env keys, never `localhost` for service-to-service traffic.

**Options:**

### Option A: Single private bucket, per-video key prefix
- One bucket (e.g., `videos`) with keys `videos/{videoId}/original` and `videos/{videoId}/thumbnail.jpg`; no anonymous access; every client read/write goes through a short-lived presigned URL.
- **Pros:** Deny-by-default — drafts and failed uploads are never exposed; one bucket to bootstrap and configure; deleting a video = deleting one prefix; deterministic keys make worker writes idempotent.
- **Cons:** Thumbnails also need presigned URLs (not cacheable as stable public URLs); every listing response must presign.

### Option B: Two buckets — private originals, public-read thumbnails
- `videos` (private, presigned) for originals; `thumbnails` with an anonymous-read policy so thumbnail URLs are stable.
- **Pros:** Stable, CDN-friendly thumbnail URLs; fewer presign calls when listing.
- **Cons:** Thumbnails of drafts are publicly readable by anyone who guesses/obtains the key; two buckets + a bucket policy to bootstrap; access rules split across storage and API.

### Option C: Single public-read bucket with unguessable keys
- Anonymous read on the whole bucket; secrecy relies on random key paths.
- **Pros:** Simplest delivery (plain URLs, native Range support, no presigning).
- **Cons:** No way to revoke or restrict access (drafts, failed uploads, future "unlisted" videos of Phase 04); leaks are permanent; conflicts with owner-only access (TD-15).

**Recommendation:** **A (single private bucket + per-video prefix)** — deny-by-default keeps draft/processing videos private now and lets Phase 04 (public/unlisted, custom thumbnails) widen access in the API instead of in bucket policies; deterministic keys also make reprocessing idempotent (TD-16).

**Decision:** A (single private bucket, per-video key prefix, presigned access)

**Revisions:**

- 2026-11-30 — Dois endpoints de storage: `STORAGE_ENDPOINT` (interno, nome do serviço no Compose, ex. `http://minio:9000`) para operações da API e para a URL de entrada do FFmpeg no worker; `STORAGE_PUBLIC_ENDPOINT` (alcançável pelo cliente, ex. `http://localhost:9000`) usado apenas para assinar URLs entregues ao cliente (partes do upload, stream, download). Rationale: AMB-5 — a assinatura presignada é vinculada ao host.

---

## TD-04: Large-File Upload Protocol (up to 10GB) — upload contract

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** The core non-functional requirement of the phase: a 10GB file must not tie up the API. A single S3 `PUT` (and presigned POST) is capped at 5GB, so a single presigned request cannot carry 10GB; S3 multipart allows 10,000 parts of 5MiB–5GiB each. Passing the bytes through the API (even streamed) is explicitly rejected by the brief. Cross-layer because the handshake (sequence of calls, part size, what the client sends back) is the contract the future frontend uploader must implement.

**Options:**

### Option A: Presigned S3 multipart upload (client → storage direct)
- API creates the draft and calls `CreateMultipartUpload`, returns presigned `UploadPart` URLs (all at once or in batches); the client PUTs parts straight to storage in parallel and sends the part ETags back; the API calls `CompleteMultipartUpload` (or `AbortMultipartUpload`).
- **Pros:** Zero video bytes through the API; native S3 feature (works on MinIO and AWS unchanged); parallel parts and per-part retry give resumability; no extra service.
- **Cons:** Multi-step handshake for the client; presigned URLs expire (long uploads need a "refresh part URLs" call); abandoned uploads leave orphan parts (cleanup policy — TD-05).

### Option B: tus protocol via a `tusd` sidecar container with S3 store
- Official tus server (`tusd`) runs as its own container writing to S3; the API receives tusd hooks (pre-create, post-finish) to authorize and to register completion.
- **Pros:** Standard resumable protocol with mature clients (`tus-js-client`, Uppy); bytes bypass the API; resumability is built in.
- **Cons:** One more service to run and secure; auth must be bridged through hooks; tusd re-chunks into S3 multipart internally (two layers of the same concept); hook endpoints add surface to test.

### Option C: tus inside NestJS (`@tus/server` + `@tus/s3-store`)
- The API process itself hosts the tus endpoint and streams chunks to S3.
- **Pros:** Resumable standard protocol without a new container; auth reuses the existing guard.
- **Cons:** Every byte of the 10GB still traverses the API process (CPU, memory, connections) — the failure mode the brief warns against; scaling uploads means scaling the API.

**Recommendation:** **A (presigned multipart)** — it is the only option where video bytes never touch an API or sidecar process, uses a native S3 feature with no extra infrastructure, and keeps the contract identical on MinIO and AWS S3. Depends on TD-02 (presigned `UploadPart`) and TD-03 (public signing endpoint).

**Decision:** A (presigned S3 multipart, client → storage)

---

## TD-05: Upload Limits and Validation Policy

**Scope:** Backend

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** With direct-to-storage uploads (TD-04), the API never sees the bytes, so "max 10GB" and "is it a video?" must be enforced elsewhere. Also defines what happens to uploads that are started and never finished (orphan multipart parts and draft rows stuck in "uploading"). Policy values (max size, part size, URL TTL, accepted types, abandonment window) are cross-component: DTO validation, presigning, storage cleanup config and the worker all depend on them.

**Options:**

### Option A: Declare-then-verify
- Client declares `size` and `contentType` when starting; the API rejects `size > 10GB` or non-`video/*` types up front and sizes the part plan from the declared size; on completion the API checks the real object size (`HeadObject`) and rejects/aborts mismatches; real media validity is checked by the worker's ffprobe (invalid media → `failed`). Abandoned uploads: storage-side cleanup of incomplete multipart uploads plus a scheduled sweep that marks stale `uploading` drafts as failed.
- **Pros:** Rejects obvious violations before any byte moves; the authoritative size check happens on the real object; no extra read of a 10GB file in the API; reuses ffprobe as the single "is this a video" oracle.
- **Cons:** A client can lie about the content type until the worker runs (caught, but after storage is spent); needs a scheduled sweep for stale drafts.

### Option B: Strict pre-processing gate in the API
- Same declared checks, plus on completion the API reads the first bytes (ranged `GetObject`) to sniff container magic numbers before enqueueing.
- **Pros:** Non-video files are rejected before a job is ever enqueued.
- **Cons:** Duplicates what ffprobe already decides; magic-number sniffing misses truncated/corrupt files anyway; adds a storage read to a request path.

**Recommendation:** **A (declare-then-verify)** — authoritative checks run where the truth lives (object size in storage, media validity in ffprobe) without duplicating validation logic. Concrete values to fix during planning: max 10GiB, part size large enough to stay under 10,000 parts (≥ 5MiB; e.g., 64MiB → ~160 parts for 10GB), presigned URL TTL, and the abandonment window (the MinIO stale-upload expiry default is reported as 24h — verify for the chosen image).

**Decision:** A (declare-then-verify + abandoned-upload cleanup)

**Revisions:**

- 2026-11-30 — Valores fixados: tamanho máximo 10 GiB (10.737.418.240 bytes); tamanho de parte 64 MiB (~160 partes para 10 GiB); validade das URLs presignadas 1h; uploads não concluídos em 24h são abortados por um job periódico da aplicação (`AbortMultipartUpload` + vídeo marcado `failed`). Rationale: AMB-2 — valores deixados "to fix during planning".

---

## TD-06: Draft Pre-Registration and Upload-Completion Signal

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** The draft row is created when the upload starts (capability bullet), and processing must start automatically when it ends. The open question is *who signals "upload finished"* and therefore who enqueues the processing job. Cross-component: affects the upload endpoints, the storage configuration and the queue publisher.

**Options:**

### Option A: Explicit completion call to the API
- Client calls the "complete upload" endpoint with the part ETags; the API completes the multipart upload, verifies size (TD-05), transitions the video to processing and enqueues the job.
- **Pros:** Single, testable code path inside the API; completion and enqueue happen with full domain context (ownership, status checks); required anyway by TD-04 A (`CompleteMultipartUpload` needs the ETags).
- **Cons:** If the client never calls it, the upload stays incomplete (covered by TD-05's abandonment policy).

### Option B: Storage bucket event notification
- Storage emits `s3:ObjectCreated` to a webhook/queue target; a consumer maps the key back to the video and enqueues processing.
- **Pros:** Completion is detected even if the client disappears after the last part.
- **Cons:** Requires storage-side notification config (differs between MinIO and AWS: SQS/SNS/EventBridge); key → video mapping and ownership checks move into an event consumer; with multipart, someone still has to call `CompleteMultipartUpload`, so the client call does not go away.

**Recommendation:** **A (explicit completion call)** — with presigned multipart the API must receive the ETags to complete the upload anyway, so the same call is the natural, portable trigger; bucket notifications would add provider-specific infra without removing that call. Depends on TD-04.

**Decision:** A (explicit completion call to the API)

**Revisions:**

- 2026-11-30 — Payload de início de upload: `title` (opcional; padrão = nome do arquivo sem extensão), `fileName`, `sizeBytes`, `contentType` (`video/*`). O vídeo pertence ao canal do usuário autenticado (1 canal por usuário, criado na Fase 02): usuário → canal → vídeo. Rationale: AMB-6 — payload e dono do rascunho não especificados.

---

## TD-07: Video Status Model

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** The brief describes the lifecycle as "rascunho → processando → pronto/erro". Phase 04 (next) introduces a separate "Fluxo de rascunho → publicação" and public/unlisted visibility. If "draft" means "upload in progress" now, it collides with "draft" meaning "not yet published" in Phase 04. The status column shape is cross-component (entity/migration, API responses, worker transitions, access rules).

**Options:**

### Option A: Single status enum
- One column: `draft` (uploading) → `processing` → `ready` | `failed`.
- **Pros:** Literal match of the brief; one field to query.
- **Cons:** "Draft" is overloaded: Phase 04 must either rename states (migration + contract break) or bolt a second field on later; a ready-but-unpublished video cannot be expressed.

### Option B: Two orthogonal fields — processing status + publication status
- `status` (processing lifecycle): `uploading` → `processing` → `ready` | `failed`; `visibility`/`publication` starts as `draft` for every new video (Phase 04 adds `published`, public/unlisted).
- **Pros:** "Pré-cadastro como rascunho" is literally true (publication = draft) and stays true after processing; Phase 04 extends one field without touching the processing lifecycle; worker only ever writes the processing field.
- **Cons:** Two fields instead of one; the brief's single-line lifecycle must be mapped explicitly in docs.

**Recommendation:** **B (two orthogonal fields)** — it satisfies the brief (new videos are drafts; processing goes processing → ready/failed) while avoiding a guaranteed rename in Phase 04; the worker and the publication flow own different fields, keeping responsibilities separate.

**Decision:** B (processing status + publication status)

---

## TD-08: Processing Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The architecture lists the message queue as "TBD" — the main stack decision of the phase. Needs: durable jobs, retries with backoff, failure visibility, a Node/Nest-friendly consumer API, and a broker that runs as a real service in Compose (the brief auto-fails a delivery without a real queue service up in Compose).

**Options:**

### Option A: BullMQ on Redis/Valkey (`@nestjs/bullmq`)
- Redis-backed job queue with the official Nest integration: `BullModule`, `@InjectQueue` producers, `@Processor` + `WorkerHost` consumers.
- **Pros:** Official NestJS queues chapter; attempts + exponential backoff, stalled-job detection, job IDs for de-duplication, concurrency control, events; Redis/Valkey runs as one small Compose service.
- **Cons:** Adds Redis as new infrastructure; enqueue is not transactional with the Postgres update (needs an ordering/recovery rule — see TD-16); Redis persistence must be configured for durability.

### Option B: pg-boss on the existing PostgreSQL
- Job queue stored in Postgres tables, using `SKIP LOCKED`; retries with backoff and dead-letter queues (v10+).
- **Pros:** No new infrastructure; jobs can be enqueued in the same transaction as the video status change (no dual-write problem).
- **Cons:** No official Nest module (manual provider wiring); queue load shares the primary DB; the "queue service in Compose" is the database itself — weak fit for the brief's explicit requirement and for the architecture's separate queue container.

### Option C: RabbitMQ (`@nestjs/microservices` RMQ transport or `amqplib`)
- AMQP broker with explicit acks; Nest consumes via the microservices transport.
- **Pros:** Mature broker with routing, acks and DLX; language-agnostic consumers.
- **Cons:** Nest's RMQ transport has no built-in retry/backoff/delay (DLX + TTL plumbing by hand); heavier broker for a single job type; more moving parts to test.

**Recommendation:** **A (BullMQ + Redis/Valkey)** — it gives retries, backoff, de-duplication and stalled-job recovery out of the box with first-party NestJS docs, and runs as a distinct queue service in Compose as the architecture and the brief require. Prefer the Valkey image (BSD-licensed, Redis-protocol compatible) unless a Redis-specific feature is needed. pg-boss's transactional enqueue is the real trade-off given up; TD-16 covers the resulting consistency rule.

**Decision:** A (BullMQ + Redis/Valkey via `@nestjs/bullmq`)

**Libraries:** @nestjs/bullmq, bullmq

**Revisions:**

- 2026-11-30 — Fixa as bibliotecas da opção A no campo Libraries (versões pinadas em `docs/phases/phase-03-videos/library-refs.md`); imagem do servidor de fila = Valkey, conforme a recomendação. Rationale: IC-1 — Libraries vazio impedia o pin de versões.

---

## TD-09: Worker Runtime and Deployment

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** FFmpeg work is CPU- and I/O-heavy. Where the consumer runs determines whether processing competes with API requests ("sem impacto na performance") and how code (entities, config, storage client) is shared. Cross-component: Compose services, Dockerfiles, Nest bootstrap, and the test strategy for the worker.

**Options:**

### Option A: Separate process from the same codebase (Nest standalone application)
- A second entrypoint in `nestjs-project/` (e.g., `src/worker.ts` via `NestFactory.createApplicationContext`) loads only the worker module (queue consumer, storage, TypeORM); runs as its own Compose service from the same image plus FFmpeg.
- **Pros:** Processing never shares CPU/event loop with the API; reuses entities, config namespaces, storage client and test tooling; scales independently (`docker compose up --scale`).
- **Cons:** Two entrypoints to keep in sync; module boundaries must keep HTTP-only providers out of the worker context.

### Option B: Consumer inside the API process
- Register the `@Processor` in the API's module graph.
- **Pros:** Simplest — no new service or entrypoint.
- **Cons:** FFmpeg/ffprobe child processes and job handling compete with HTTP traffic in the same container — the "impacto na performance" the phase must avoid; cannot scale processing without scaling the API.

### Option C: Separate subproject (`video-worker/`)
- An independent Node package with its own `package.json`, Dockerfile and tests.
- **Pros:** Hard isolation; worker dependencies never touch the API.
- **Cons:** Duplicates entity/config/storage code or forces a shared-package setup (monorepo tooling not in place); a third subproject to lint/test/document.

**Recommendation:** **A (standalone Nest worker from the same codebase)** — isolates CPU-heavy processing in its own container (matching the architecture's separate "Video Worker") while reusing the existing entities, config and test infrastructure without introducing monorepo tooling.

**Decision:** A (standalone Nest worker, same codebase, own container)

---

## TD-10: FFmpeg Toolchain and Thumbnail Policy

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The worker extracts duration/metadata (ffprobe) and renders a thumbnail (ffmpeg). The choice is how Node invokes them and where the binaries come from. `fluent-ffmpeg`, historically the default wrapper, is deprecated on npm and its repository is archived.

**Options:**

### Option A: Direct `child_process` invocation of system binaries
- Install FFmpeg in the worker image (Debian package); call `ffprobe -print_format json -show_format -show_streams` and `ffmpeg -ss <t> -frames:v 1` via `execFile`/`spawn` with argument arrays; a thin typed adapter parses ffprobe JSON.
- **Pros:** No unmaintained dependency; argument arrays avoid shell injection; ffprobe's JSON output is a stable, documented contract; the adapter is easy to unit-test with fixture JSON.
- **Cons:** The team owns the small adapter (arg building, exit-code/stderr handling, timeouts).

### Option B: `fluent-ffmpeg` wrapper
- Chainable JS API over the same binaries (`ffprobe()`, `screenshots()`).
- **Pros:** Familiar API, many examples.
- **Cons:** Deprecated and archived — no fixes for new FFmpeg versions or security issues; contradicts the project rule of following maintained, documented library APIs.

### Option C: Bundled static binaries via npm (`ffmpeg-static` / `ffprobe-static`) + direct invocation
- Same as A, but binaries come from npm packages instead of the OS image.
- **Pros:** Binary version pinned in `package-lock.json`; works without changing the Dockerfile.
- **Cons:** Large platform-specific downloads inside a bind-mounted `node_modules` (host is Windows, container is Linux — install must happen in the container); duplicates what the OS package manager already provides.

**Recommendation:** **A (system FFmpeg + direct invocation)** — avoids an archived dependency, keeps the integration surface to two well-documented CLI contracts, and the binaries live in the worker image where they are used. Thumbnail policy to fix in planning: one JPEG frame at a fixed offset proportional to duration (e.g., 10%, clamped for very short videos), scaled to a fixed width.

**Decision:** A (system FFmpeg via `child_process`)

**Revisions:**

- 2026-11-30 — Política de thumbnail: frame em 10% da duração, limitado ao intervalo [0s, duração − 0,1s]; largura 1280px mantendo proporção, sem ampliar vídeos menores; JPEG de alta qualidade (`-q:v 2`). Rationale: AMB-3 — parâmetros deixados "to fix in planning".

---

## TD-11: Worker Access to the Source File

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** Phase 03 processing only needs metadata and one frame, not a transcode. Whether the worker downloads the whole original (up to 10GB) before running FFmpeg drives disk requirements, processing time and Compose volume config.

**Options:**

### Option A: Read directly from storage over HTTP (presigned GET URL as FFmpeg input)
- The worker presigns a short-lived GET against the internal endpoint and passes the URL to ffprobe/ffmpeg; FFmpeg's HTTP input issues Range requests and seeks to the frames it needs.
- **Pros:** No local copy of a 10GB file; only the container header and the bytes around the chosen frame are transferred; no scratch volume to size or clean.
- **Cons:** Files with the index (`moov`) at the end need extra ranged reads (still bounded); network hiccups surface as FFmpeg errors (covered by retries — TD-16).

### Option B: Download to a local temp volume, then process
- Stream the object to a scratch directory, run FFmpeg on the local file, delete afterwards.
- **Pros:** FFmpeg reads a local file (most predictable); simpler debugging.
- **Cons:** Up to 10GB copied per job — slow and disk-hungry; needs a sized volume, cleanup on crash, and concurrency limits tied to free disk.

**Recommendation:** **A (presigned URL as FFmpeg input)** — for metadata + single-frame extraction, ranged HTTP reads move a tiny fraction of the file, which is what keeps 10GB uploads cheap to process. Revisit only if a later phase adds full transcoding.

**Decision:** A (presigned URL as FFmpeg input, ranged reads)

---

## TD-12: Metadata Persistence Shape

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** "Extração de duração e metadados" must be persisted on the video. The shape is shared by the worker (writer), the entity/migration and the API response.

**Options:**

### Option A: Typed columns only
- Columns such as `duration_seconds`, `width`, `height`, `video_codec`, `audio_codec`, `bitrate`, `size_bytes`, `mime_type`.
- **Pros:** Queryable and validated by the schema; clean API mapping.
- **Cons:** Any metadata not anticipated now is lost; adding fields later needs migrations and reprocessing.

### Option B: JSONB only
- Store ffprobe's `format` + `streams` output in one `metadata jsonb` column.
- **Pros:** Nothing lost; no migration for new fields.
- **Cons:** Duration (needed for listings/UI) becomes a JSON path; no schema guarantees; API must re-derive fields on every read.

### Option C: Hybrid — typed core columns + raw JSONB
- Typed columns for what the product uses (duration, dimensions, size, mime/codec) plus a `metadata jsonb` holding the raw ffprobe output.
- **Pros:** Fast, typed access to what matters; full fidelity for future needs without reprocessing.
- **Cons:** Slight duplication between columns and JSON.

**Recommendation:** **C (hybrid)** — duration and dimensions are first-class product data (listings, player, Phase 04 panel) and deserve typed columns, while the raw ffprobe document keeps future phases from having to reprocess 10GB files.

**Decision:** C (typed core columns + raw JSONB)

---

## TD-13: Unique Public Video Identifier (URL)

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Each video needs a unique, conflict-free identifier for its public URL (e.g., `/videos/{id}` in the API and `/watch/{id}` in the future frontend). Existing entities use UUID primary keys. Cross-component: entity/migration, API routes, and future frontend routes.

**Options:**

### Option A: Expose the UUID primary key
- The URL uses the existing `uuid` PK.
- **Pros:** Zero extra column or generation logic; uniqueness guaranteed by the PK.
- **Cons:** Long, unfriendly URLs (36 chars); couples the public contract to the internal key.

### Option B: Short random public ID in a dedicated unique column
- Generate a URL-safe random ID (e.g., 11 base64url chars ≈ 66 bits from `crypto.randomBytes`) on draft creation, stored in a `public_id` column with a unique index; retry generation on the (astronomically rare) unique violation.
- **Pros:** Short, shareable, non-sequential URLs (suits Phase 04 "unlisted — only via link"); decouples public identity from the PK; uniqueness enforced by the DB, not by luck.
- **Cons:** Extra column + unique index; a collision-retry path to implement and test.

### Option C: Slug from title + random suffix
- Human-readable slug (`my-video-x7k2`).
- **Pros:** SEO-friendly, readable.
- **Cons:** Title is not known at upload start (draft) and is editable in Phase 04 — the slug either goes stale or changes URLs; still needs a random suffix for uniqueness.

**Recommendation:** **B (short random `public_id` with unique index)** — it delivers a short, stable, unguessable URL independent of the editable title, with uniqueness guaranteed by a database constraint rather than by probability alone.

**Decision:** B (short random `public_id`, unique index)

---

## TD-14: Streaming and Download Delivery

**Scope:** Backend

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Playback must start without downloading the whole file (HTTP Range / `206 Partial Content`), and users must be able to download the original. The architecture diagram already draws `Frontend → Object Storage: Streams`. Phase 03 does not transcode (only metadata + thumbnail), so the original file is what gets streamed.

**Options:**

### Option A: Presigned GET URLs served by storage (API authorizes, storage delivers)
- API endpoints authorize the request and return (or `302`-redirect to) a short-lived presigned GET URL; storage answers Range requests with `206`. Download uses the same URL with `ResponseContentDisposition: attachment; filename=...`.
- **Pros:** Video bytes never pass through the API; Range/206 is native S3 behavior; matches the architecture diagram; download is the same mechanism with one header override.
- **Cons:** URLs are bearer tokens until they expire (keep TTL short); playback longer than the TTL needs a fresh URL (player reload or re-request).

### Option B: API proxies bytes with Range support
- A Nest endpoint parses `Range`, calls `GetObject` with the same range, and pipes the stream back with `206`, `Content-Range`, `Accept-Ranges`.
- **Pros:** Permanent API URLs; per-request authorization on every byte range.
- **Cons:** Every streamed byte crosses the API (the same load problem the upload strategy avoids); the team re-implements Range semantics and edge cases (multiple ranges, `416`).

### Option C: HLS adaptive streaming
- Worker transcodes into segments + `.m3u8` playlists; players fetch segments.
- **Pros:** Adaptive bitrate, the industry standard for large-scale playback.
- **Cons:** Requires full transcoding — far beyond this phase's processing scope (duration/metadata + thumbnail); multiplies worker CPU time and storage per video.

**Recommendation:** **A (presigned GET from storage)** — Range/206 comes for free from S3, the API stays out of the byte path in both directions, and it is exactly the flow the architecture diagram prescribes; HLS can be layered on later without changing the identifier or access endpoints.

**Decision:** A (presigned GET from storage, Range/206 native)

---

## TD-15: Streaming/Download Access Policy in Phase 03

**Scope:** Backend

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** The project lets anonymous users watch freely, but Phase 03 only creates draft videos — publication and public/unlisted visibility arrive in Phase 04. Who may obtain stream/download URLs *now* must be explicit (Authorization Matrix). Depends on TD-07 (status model).

**Options:**

### Option A: Owner-only until Phase 04
- Only the authenticated owner of the channel can stream/download, and only when processing status is `ready`; everyone else gets `404` (not revealing existence).
- **Pros:** Deny-by-default for drafts (mirrors how drafts behave on video platforms); Phase 04 only *widens* access for published videos — no permission is ever revoked.
- **Cons:** Anonymous streaming is not demonstrable until Phase 04.

### Option B: Anyone with the unique URL, once `ready`
- The `public_id` acts as a capability; anonymous users can stream/download any ready video.
- **Pros:** Demonstrates anonymous streaming now.
- **Cons:** Exposes drafts that Phase 04 will treat as unpublished; Phase 04 would have to retract access, breaking existing links.

**Recommendation:** **A (owner-only until Phase 04)** — drafts stay private by default and the next phase only adds access paths, so no shared link ever stops working; the e2e suite can still prove streaming and download end-to-end as the owner.

**Decision:** A (owner-only until Phase 04)

---

## TD-16: Processing Failure, Retry and Consistency Policy

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** Defines what happens when processing fails (corrupt/non-video file, transient network or storage error, worker crash) and how the DB status and the queue stay consistent, since enqueueing to an external broker is not part of the Postgres transaction (TD-08 A).

**Options:**

### Option A: Bounded retries with backoff, idempotent jobs, terminal `failed` with reason
- Job ID = video ID (re-enqueue is de-duplicated); N attempts with exponential backoff for transient errors; permanent errors (ffprobe finds no video stream) fail immediately; after the last attempt the worker sets `failed` + a `failure_reason`; the original is kept. Consistency: persist `processing` first, then enqueue; a startup/scheduled reconciliation re-enqueues videos stuck in `processing` with no live job.
- **Pros:** Transient issues self-heal; deterministic keys (TD-03) + job IDs make reprocessing safe; users see why a video failed; no silent stuck states.
- **Cons:** Needs error classification (transient vs permanent) and a small reconciliation routine.

### Option B: No automatic retry — fail fast
- Any error marks the video `failed` immediately.
- **Pros:** Simplest worker logic.
- **Cons:** A brief storage/network blip permanently fails a 10GB upload the user must redo; poor fit for long-running media work.

### Option C: Retries + dead-letter queue + manual reprocess endpoint
- As A, plus exhausted jobs go to a DLQ and an endpoint lets owners trigger reprocessing.
- **Pros:** Operator/user recovery path for failed videos.
- **Cons:** Reprocess endpoint and DLQ handling are extra surface not required by any Phase 03 capability.

**Recommendation:** **A (bounded retries + idempotency + terminal `failed` with reason + reconciliation)** — covers transient failures and makes the "pronto/erro" outcome explicit in the database without adding endpoints the phase does not ask for; a manual reprocess action (C) can come later on top of the same idempotent job.

**Decision:** A (bounded retries, idempotent jobs, `failed` + reason, reconciliation)

**Revisions:**

- 2026-11-30 — Parâmetros: 3 tentativas com backoff exponencial base 10s; erros permanentes (objeto ausente, ffprobe inválido, sem stream de vídeo) falham na hora via `UnrecoverableError`; reconciliação no startup do worker e a cada 10 min reenfileira vídeos em `processing` sem job ativo (`jobId = videoId`). Rationale: AMB-4 — valores e gatilho de reconciliação não especificados.

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Repo-wide | Object storage container image | **A** (Chainguard MinIO, pinned by digest) | **A** |
| TD-02 | Backend | S3 client library | **A** (AWS SDK v3 + s3-request-presigner) | **A** |
| TD-03 | Backend | Bucket/key layout and object access model | **A** (single private bucket, per-video prefix, presigned access) | **A** |
| TD-04 | Cross-layer | Large-file upload protocol (upload contract) | **A** (presigned S3 multipart, client → storage) | **A** |
| TD-05 | Backend | Upload limits and validation policy | **A** (declare-then-verify + abandoned-upload cleanup) | **A** |
| TD-06 | Backend | Draft pre-registration and completion signal | **A** (explicit completion call to the API) | **A** |
| TD-07 | Backend | Video status model | **B** (processing status + publication status) | **B** |
| TD-08 | Backend | Processing queue technology | **A** (BullMQ + Redis/Valkey via `@nestjs/bullmq`) | **A** |
| TD-09 | Backend | Worker runtime and deployment | **A** (standalone Nest worker, same codebase, own container) | **A** |
| TD-10 | Backend | FFmpeg toolchain and thumbnail policy | **A** (system FFmpeg via `child_process`) | **A** |
| TD-11 | Backend | Worker access to the source file | **A** (presigned URL as FFmpeg input, ranged reads) | **A** |
| TD-12 | Backend | Metadata persistence shape | **C** (typed core columns + raw JSONB) | **C** |
| TD-13 | Backend | Unique public video identifier | **B** (short random `public_id`, unique index) | **B** |
| TD-14 | Backend | Streaming and download delivery | **A** (presigned GET from storage, Range/206 native) | **A** |
| TD-15 | Backend | Streaming/download access policy | **A** (owner-only until Phase 04) | **A** |
| TD-16 | Backend | Processing failure, retry and consistency | **A** (bounded retries, idempotent jobs, `failed` + reason, reconciliation) | **A** |
