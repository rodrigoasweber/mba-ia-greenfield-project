---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-11-30T22:08:53-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-11-22T10:05:04-03:00"
issues:
  - id: IC-1
    status: resolved
    summary: "Decisions name libraries but every Libraries field is '—' (no version pins)"
    resolved_by: "phase-03-videos/TD-02, phase-03-videos/TD-08"
  - id: AMB-1
    status: resolved
    summary: "Affected subprojects unnamed; Cross-layer TD-04 leaves frontend scope unclear"
    resolved_by: "deferred_capability"
  - id: AMB-2
    status: resolved
    summary: "TD-05 upload limit values open: GB vs GiB, part size, URL TTL, abandonment"
    resolved_by: "phase-03-videos/TD-05"
  - id: AMB-3
    status: resolved
    summary: "TD-10 thumbnail parameters open: frame offset, clamp rule, width, format"
    resolved_by: "phase-03-videos/TD-10"
  - id: AMB-4
    status: resolved
    summary: "TD-16 retry/backoff values and reconciliation trigger unspecified"
    resolved_by: "phase-03-videos/TD-16"
  - id: AMB-5
    status: resolved
    summary: "Presigned URL host: public (client) vs internal (worker) signing endpoint"
    resolved_by: "phase-03-videos/TD-03"
  - id: AMB-6
    status: resolved
    summary: "Draft pre-registration payload and owning channel not specified"
    resolved_by: "phase-03-videos/TD-06"
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

_None._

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

- **IC-1** _(resolved_by phase-03-videos/TD-02, phase-03-videos/TD-08)_ — Decisions name libraries but every Libraries field is '—' (no version pins). Libraries preenchido em TD-02 e TD-08 (revisão 2026-11-30); versões e digests de imagens pinados em library-refs.md.
- **AMB-1** _(resolved_by deferred_capability)_ — Affected subprojects unnamed; Cross-layer TD-04 leaves frontend scope unclear. Fase 03 é backend-only (`nestjs-project`); cliente de upload no `next-frontend` registrado como deferred em `## Non-UI / Deferred Capabilities`.
- **AMB-2** _(resolved_by phase-03-videos/TD-05)_ — TD-05 upload limit values open: GB vs GiB, part size, URL TTL, abandonment. 10 GiB / parte 64 MiB / URLs presignadas 1h / sweep da aplicação aborta uploads com 24h (revisão TD-05).
- **AMB-3** _(resolved_by phase-03-videos/TD-10)_ — TD-10 thumbnail parameters open: frame offset, clamp rule, width, format. Frame em 10% da duração, clamp [0s, duração−0,1s], 1280px sem upscale, JPEG -q:v 2 (revisão TD-10).
- **AMB-4** _(resolved_by phase-03-videos/TD-16)_ — TD-16 retry/backoff values and reconciliation trigger unspecified. 3 tentativas, backoff exponencial 10s, UnrecoverableError para erros permanentes, reconciliação no startup + a cada 10 min (revisão TD-16).
- **AMB-5** _(resolved_by phase-03-videos/TD-03)_ — Presigned URL host: public (client) vs internal (worker) signing endpoint. STORAGE_ENDPOINT interno (API + entrada FFmpeg) e STORAGE_PUBLIC_ENDPOINT para URLs entregues ao cliente (revisão TD-03).
- **AMB-6** _(resolved_by phase-03-videos/TD-06)_ — Draft pre-registration payload and owning channel not specified. title opcional (padrão = nome do arquivo), fileName, sizeBytes, contentType; vídeo pertence ao canal do usuário autenticado (revisão TD-06).
