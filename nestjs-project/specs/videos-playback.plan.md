---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.9
target_file: nestjs-project/test/videos-playback.e2e-spec.ts
---

# Video Read, Streaming and Download Test Plan

## Application Overview

`GET /videos/:publicId` devolve ao dono o estado e os metadados do vídeo, incluindo uma `thumbnailUrl` presignada. `GET /videos/:publicId/stream` e `GET /videos/:publicId/download` só valem para vídeos `ready` e devolvem URLs presignadas de `GetObject` (TTL de 1h) servidas pelo storage. O storage responde a `Range` com `206 Partial Content`, e o download força `Content-Disposition: attachment`. Nenhum byte passa pela API. Para qualquer usuário que não seja o dono, o vídeo não existe (404).

## Test Scenarios

### 1. Leitura do vídeo

**Setup:** `beforeEach` limpa as tabelas de teste. Bootstrap da `AppModule` com os pipes e filtros globais de `main.ts`. Usuários A e B confirmados, com canal e token. Vídeo "pronto" semeado direto para o usuário A: um clipe de 2048 bytes gravado via `StorageService.putObject('videos/<id>/original')`, uma thumbnail JPEG em `videos/<id>/thumbnail.jpg` e a linha em `videos` com `processing_status = 'ready'`, `duration_seconds = 5`, `width = 1280`, `height = 720`, `thumbnail_key` preenchido e `original_file_name = 'aula.mp4'`. `STORAGE_PUBLIC_ENDPOINT` aponta para o serviço `minio`.

#### 1.1. returns-video-details-to-owner

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. GET /videos/<publicId> como usuário A
    - expect: status 200
    - expect: body com `publicId`, `processingStatus: "ready"`, `durationSeconds: 5`, `width: 1280` e `height: 720`
    - expect: `thumbnailUrl` é uma URL no host de `STORAGE_PUBLIC_ENDPOINT`, e um GET nela retorna 200 com `Content-Type: image/jpeg`

#### 1.2. returns-null-thumbnail-before-processing

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. Criar um rascunho via POST /videos (fica em `uploading`, sem thumbnail)
  2. GET /videos/<publicId> como usuário A
    - expect: status 200 com `processingStatus: "uploading"`, `thumbnailUrl: null` e `durationSeconds: null`

### 2. Streaming e download

**Setup:** o mesmo da seção 1.

#### 2.1. streams-ready-video-with-range-support

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. GET /videos/<publicId>/stream como usuário A
    - expect: status 200 com `url` e `expiresAt`
  2. GET na `url` com header `Range: bytes=0-1023`
    - expect: status 206
    - expect: header `Content-Range: bytes 0-1023/2048` e corpo com 1024 bytes

#### 2.2. downloads-ready-video-as-attachment

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. GET /videos/<publicId>/download como usuário A
    - expect: status 200 com `url` e `expiresAt`
  2. GET na `url`
    - expect: status 200
    - expect: header `Content-Disposition` contém `attachment` e `filename="aula.mp4"`

#### 2.3. rejects-stream-and-download-when-not-ready

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. Para cada `processing_status` em `uploading`, `processing` e `failed`, atualizar o vídeo no banco
  2. GET /videos/<publicId>/stream como usuário A
    - expect: status 409 com `error: "VIDEO_NOT_READY"`
  3. GET /videos/<publicId>/download como usuário A
    - expect: status 409 com `error: "VIDEO_NOT_READY"`

### 3. Isolamento e unicidade

**Setup:** o mesmo da seção 1.

#### 3.1. hides-video-from-other-user-and-unknown-ids

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. GET /videos/<publicId>, /stream e /download como usuário B
    - expect: status 404 com `error: "VIDEO_NOT_FOUND"` nos três
  2. GET /videos/AAAAAAAAAAA como usuário A
    - expect: status 404 com `error: "VIDEO_NOT_FOUND"`
  3. GET /videos/<publicId> sem `Authorization`
    - expect: status 401

#### 3.2. issues-distinct-public-ids

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. Criar 20 rascunhos via POST /videos como usuário A
    - expect: os 20 `publicId` são distintos
  2. GET /videos/<publicId-1> e GET /videos/<publicId-2>
    - expect: cada resposta traz o `id` do próprio vídeo, nunca o do outro
