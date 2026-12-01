---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 7
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-11-30T22:08:53-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-11-22T10:05:04-03:00"
issues:
  - id: IC-1
    status: open
    summary: "Decisions name libraries but every Libraries field is '—' (no version pins)"
  - id: AMB-1
    status: open
    summary: "Affected subprojects unnamed; Cross-layer TD-04 leaves frontend scope unclear"
  - id: AMB-2
    status: open
    summary: "TD-05 upload limit values open: GB vs GiB, part size, URL TTL, abandonment"
  - id: AMB-3
    status: open
    summary: "TD-10 thumbnail parameters open: frame offset, clamp rule, width, format"
  - id: AMB-4
    status: open
    summary: "TD-16 retry/backoff values and reconciliation trigger unspecified"
  - id: AMB-5
    status: open
    summary: "Presigned URL host: public (client) vs internal (worker) signing endpoint"
  - id: AMB-6
    status: open
    summary: "Draft pre-registration payload and owning channel not specified"
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

- **IC-1** — `## Decisions Index` names concrete libraries in Decision cells: TD-02 "AWS SDK v3 + `@aws-sdk/s3-request-presigner`" and TD-08 "BullMQ + Redis/Valkey via `@nestjs/bullmq`". But the `Libraries` column and every `**Libraries:**` field in `## Decisions Detail` say "—". The phase therefore introduces new dependencies with no version pin: `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `@nestjs/bullmq` and `bullmq`. It also introduces new infrastructure images (TD-01 MinIO, TD-08 queue server, TD-10 FFmpeg in the worker image) without pins. Explicit choice: fill the `**Libraries:**` field of TD-02, TD-08 (and TD-10 if a wrapper is used) with pinned versions validated against the installed NestJS 11 stack, and record them in `library-refs.md`.

### Ambiguities

- **AMB-1** — `## Scope` reads "**Affected subprojects:** _None named explicitly in the phase block._", while TD-04 is `Scope: Cross-layer` (upload contract client → storage). It is unclear whether a frontend upload client (`next-frontend/`) is part of Phase 03 or deferred to a later phase. Explicit choice: declare the affected subproject(s) for this phase (e.g., `nestjs-project` only, with the TD-04 client side deferred) and record any deferred frontend surface in `## Non-UI / Deferred Capabilities`.
- **AMB-2** — The TD-05 Recommendation explicitly leaves values "to fix during planning". These are the maximum size (capability says "10GB", recommendation says "10GiB"), the multipart part size ("e.g., 64MiB"), the presigned URL TTL, the abandonment window ("reported as 24h — verify for the chosen image"), and the mechanism that cleans up abandoned uploads and stale drafts. Explicit choice: fix concrete values for each, and state who performs cleanup (storage lifecycle/expiry vs. an application sweep).
- **AMB-3** — The TD-10 Recommendation leaves the thumbnail policy open: "fixed offset proportional to duration (e.g., 10%, clamped for very short videos), scaled to a fixed width". Explicit choice: fix the offset rule, the clamp bounds, the output width and the image format/quality.
- **AMB-4** — The TD-16 Recommendation states "bounded retries + idempotency + terminal `failed` with reason + reconciliation" with no concrete values. Missing: the attempt count, the backoff type and delay, which errors count as permanent (fail fast), and how reconciliation is triggered (on worker startup, periodic job, or both) and for which states. Explicit choice: fix these values and the reconciliation trigger.
- **AMB-5** — TD-04 depends on "TD-03 (public signing endpoint)" so that clients can reach presigned URLs. TD-11 makes the worker consume a presigned URL as FFmpeg input from inside the container network. TD-14 hands presigned GET URLs to the client. Because a presigned signature is bound to the host, a URL signed for the public endpoint may not be reachable from the worker, and vice versa. Explicit choice: define which endpoint (public vs. internal service name) signs each URL kind (upload parts, client stream/download, worker input), and the env keys that carry them.
- **AMB-6** — Capability "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload" and TD-06/TD-07 define *when* the draft is created, but not *what* the upload-initiation request carries (title source — user-provided vs. filename default; declared size; content type) or which channel owns the video (the authenticated user's channel from Phase 02). Explicit choice: define the initiation payload and the ownership link (user → channel → video).

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._

## Resolved Issues

_No issues resolved yet._
