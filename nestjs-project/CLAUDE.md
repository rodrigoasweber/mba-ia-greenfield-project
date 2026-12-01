# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **MinIO:** `docker compose ps minio` — expect `healthy` (the healthcheck probes `/minio/health/live`)
- **Valkey:** `docker compose exec valkey valkey-cli ping` — expect `PONG`
- **Video worker:** `docker compose logs video-worker` — expect `Video worker connected to queue "video-processing"` and a `Startup reconciliation` line

The `video-worker` container starts with the infrastructure (it is a background consumer, not the HTTP server) and depends on `db`, `minio` and `valkey` being healthy.

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

Services:
- `nestjs-api` — NestJS API, port `3000`
- `video-worker` — standalone Nest process (`npm run start:worker:dev`) consuming the video-processing queue; same image as the API plus FFmpeg
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `minio` — S3-compatible object storage, API port `9000`, console port `9001` (login = `STORAGE_ACCESS_KEY` / `STORAGE_SECRET_KEY`)
- `valkey` — Redis-compatible store backing BullMQ, port `6379`
- `mailpit` — local SMTP sink

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Check container logs
docker compose logs nestjs-api
docker compose logs db

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build
npm run start:worker:dev                 # Video worker from source (what the video-worker container runs)
npm run start:worker                     # Video worker from dist/
npm run openapi:export                   # Regenerate openapi.json (contract consumed by the frontend)

npm test                                 # Unit tests
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (always with --runInBand)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
```

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database. They **must** be run with `--runInBand`:

```bash
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run test:e2e   # already configured
```

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

**Stop the dev worker before the full suite:** `docker compose stop video-worker` (then `docker compose start video-worker` afterwards). Tests use their own BullMQ prefix (`QUEUE_PREFIX=streamtube-test`, set by `src/test/jest-env.ts`), so the dev worker never consumes test jobs — but the database is shared, and the dev worker's reconciliation/sweep schedulers can pick up `processing`/`uploading` rows seeded by tests and mutate them mid-run.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `CLAUDE.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles: ["dotenv/config", ".../src/test/jest-env.ts"]` — without `dotenv/config`, `.env` is not loaded inside the Jest process. `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`, breaking container-to-container DNS. `jest-env.ts` sets `QUEUE_PREFIX=streamtube-test` so tests never share BullMQ keys with the dev worker. Note the paths differ: in `package.json` `<rootDir>` is `src/` (`<rootDir>/test/jest-env.ts`); in `test/jest-e2e.json` it is `test/` (`<rootDir>/../src/test/jest-env.ts`).
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module

## Videos

Phase 03 decisions live in `docs/decisions/technical-decisions-phase-03-videos.md`; the plan is `docs/phases/phase-03-videos/phase-03-videos.md`.

### Modules

| Module | Responsibility |
|---|---|
| `videos/` | HTTP API, `Video` entity, ownership (user → channel → video), upload lifecycle, presigned playback |
| `storage/` | `StorageService` over AWS SDK v3 — multipart upload, presigned URLs, object CRUD; ensures the bucket on startup |
| `media/` | `MediaService` — `ffprobe` metadata and FFmpeg thumbnail via `execFile` (system binaries, no wrapper lib) |
| `video-processing/` | BullMQ queue (`video-processing`), `VideoProcessor`, reconciliation and abandoned-upload sweep, schedulers |

`VideoProcessingModule` (queue producer) is imported by the API; `VideoWorkerModule` (consumer + schedulers) is imported **only** by `WorkerModule` (`src/worker.module.ts`, bootstrapped by `src/worker.ts` as an application context — no HTTP server). Both share `buildTypeOrmOptions` (`src/database/typeorm.options.ts`).

### Endpoints (all owner-only; anything else is `404 VIDEO_NOT_FOUND`)

| Route | Effect |
|---|---|
| `POST /videos` | Creates the draft (`uploading`) and opens a multipart upload; returns one presigned `UploadPart` URL per 64 MiB part |
| `POST /videos/:publicId/upload/parts` | Re-signs part URLs (they expire after 1h) |
| `POST /videos/:publicId/upload/complete` | Completes the multipart upload, verifies stored size = declared size, sets `processing`, enqueues `process-video` |
| `GET /videos/:publicId` | State, metadata and a presigned thumbnail URL |
| `GET /videos/:publicId/stream` | Presigned GET (1h) — storage answers `Range` with `206` |
| `GET /videos/:publicId/download` | Presigned GET (1h) with `Content-Disposition: attachment` |

### Upload and processing flow

1. Client → `POST /videos` → PUTs each part **directly to MinIO** (keeps each part's `ETag`) → `POST .../upload/complete` with the ETags.
2. The API persists `processing` **before** enqueueing (`jobId = videoId`). A crash between the two is healed by the reconciliation job.
3. The worker probes the original (presigned internal URL as FFmpeg input — no download to disk), writes `videos/{id}/thumbnail.jpg` and sets `ready` with duration/width/height/metadata.
4. Failures: 3 attempts with exponential backoff; permanent errors (invalid media, missing original) fail fast. After the last attempt the video becomes `failed` with `failure_reason`.
5. Maintenance (worker, every 10 min + at startup): re-enqueue/retry `processing` videos without a live job; fail uploads idle for more than 24h and abort their multipart upload.

Limits: 10 GiB max, 64 MiB parts, 1h URL TTL (`src/videos/videos.constants.ts`). Statuses: `processing_status` = `uploading | processing | ready | failed`; `publication_status` = `draft` (publishing is a later phase).

### Configuration

| Key | Purpose |
|---|---|
| `STORAGE_ENDPOINT` | Internal endpoint used by API and worker for server-side calls (`http://minio:9000`) |
| `STORAGE_PUBLIC_ENDPOINT` | Endpoint used to **sign URLs handed to clients** (`http://localhost:9000` from the host browser) |
| `STORAGE_REGION`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`, `STORAGE_BUCKET` | S3 credentials and the single private bucket |
| `QUEUE_HOST`, `QUEUE_PORT` | Valkey connection (`valkey:6379`) |
| `QUEUE_PREFIX` | BullMQ key prefix — `streamtube` in dev, `streamtube-test` in Jest |

**Why two storage endpoints:** a presigned URL's signature covers its host. Server-side calls must reach MinIO through the Compose network (`minio`), but a browser on the host can only reach `localhost:9000` — so client-facing URLs are signed with the public endpoint. Inside the containers `localhost:9000` is **not** MinIO; that's why tests call `useInternalStorageEndpointForClients()` (`src/test/storage.ts`) to sign client URLs with the internal host.

### Gotchas

- MinIO OSS rejects `PutBucketCors` (`NotImplemented`); CORS is server-wide via `MINIO_API_CORS_ALLOW_ORIGIN` in `compose.yaml`. Browsers need the `ETag` header exposed to complete uploads.
- `@nestjs/bullmq` is pinned to `^11` — v12 is ESM-only and Jest (CommonJS) cannot load it. `ioredis` must be a direct dependency (optional peer of BullMQ).
- A BullMQ `jobId` still present in the completed/failed sets blocks a new `add` with the same id — the reconciler retries or removes the old job first.
- Worker lifecycle hooks must never throw: `@OnWorkerEvent('failed' | 'error')` handlers log instead.

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
