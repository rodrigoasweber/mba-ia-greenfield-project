---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.4
target_file: nestjs-project/test/videos-upload.e2e-spec.ts
---

# Video Upload Initiation Test Plan

## Application Overview

`POST /videos` pré-cadastra o vídeo como rascunho no canal do usuário autenticado (`processing_status = uploading`, `publication_status = draft`) e abre um upload multipart S3. A resposta traz uma URL presignada de `UploadPart` por parte de 64 MiB, para o cliente enviar o arquivo (até 10 GiB) direto ao storage. `POST /videos/:publicId/upload/parts` reemite URLs de partes expiradas (TTL de 1h). Só o dono pode chamar esse endpoint; para qualquer outro usuário o vídeo não existe.

## Test Scenarios

### 1. POST /videos — pré-cadastro do rascunho

**Setup:** `beforeEach` limpa as tabelas de teste (`videos`, `refresh_tokens`, `verification_tokens`, `channels`, `users`). Bootstrap da `AppModule` via `Test.createTestingModule(...).compile()` com os mesmos pipes e filtros globais de `main.ts`. Usuário confirmado + canal criados e access token obtido via `POST /auth/login`. `STORAGE_PUBLIC_ENDPOINT` aponta para o serviço `minio`.

#### 1.1. creates-draft-upload-for-10gib-file

**Covers AC:** #1, #2, #7
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. POST /videos com `Authorization: Bearer <token>` e body `{ "fileName": "aula.mp4", "sizeBytes": 10737418240, "contentType": "video/mp4" }`
    - expect: status 201
    - expect: body tem `id` (uuid), `publicId` casando com `^[A-Za-z0-9_-]{11}$`, `title: "aula"`, `processingStatus: "uploading"` e `publicationStatus: "draft"`
    - expect: `upload.partSize` = 67108864, `upload.partCount` = 160 e `upload.parts` tem 160 itens com `partNumber` de 1 a 160
    - expect: toda `upload.parts[].url` usa o host de `STORAGE_PUBLIC_ENDPOINT` e traz `X-Amz-Expires=3600`
  2. Consultar a tabela `videos` pelo `id` retornado
    - expect: a linha tem o `channel_id` do canal do usuário, `processing_status = 'uploading'`, `publication_status = 'draft'`, `size_bytes = 10737418240`, `storage_key = 'videos/<id>/original'` e `upload_id` não nulo

#### 1.2. uses-explicit-title-when-provided

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. POST /videos com `{ "title": "Minha aula", "fileName": "aula.mp4", "sizeBytes": 1048576, "contentType": "video/mp4" }`
    - expect: status 201
    - expect: `title: "Minha aula"`, `upload.partCount` = 1 e `upload.parts` com 1 item

#### 1.3. rejects-invalid-size-or-content-type

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. POST /videos com `sizeBytes: 10737418241` (demais campos válidos)
    - expect: status 400 com `error: "VALIDATION_ERROR"`
  2. POST /videos com `contentType: "image/png"`
    - expect: status 400 com `error: "VALIDATION_ERROR"`
  3. POST /videos sem `fileName`
    - expect: status 400 com `error: "VALIDATION_ERROR"`
    - expect: nenhuma linha criada em `videos`

#### 1.4. rejects-unauthenticated-request

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. POST /videos com body válido e sem header `Authorization`
    - expect: status 401
    - expect: nenhuma linha criada em `videos`

### 2. POST /videos/:publicId/upload/parts — reemissão de URLs

**Setup:** o mesmo da seção 1, mais um rascunho criado pelo usuário A via `POST /videos` (`sizeBytes` = 134217728, logo `partCount` = 2) e um segundo usuário B confirmado, com canal e token.

#### 2.1. reissues-part-urls-for-owner

**Covers AC:** #7
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. POST /videos/<publicId>/upload/parts como usuário A com `{ "partNumbers": [2] }`
    - expect: status 200
    - expect: `parts` tem 1 item com `partNumber: 2` e uma `url` no host de `STORAGE_PUBLIC_ENDPOINT`
    - expect: `expiresAt` é um ISO-8601 cerca de 1h no futuro

#### 2.2. rejects-part-number-out-of-range

**Covers AC:** #7
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. POST /videos/<publicId>/upload/parts como usuário A com `{ "partNumbers": [3] }`
    - expect: status 400 com `error: "VALIDATION_ERROR"`

#### 2.3. hides-video-from-other-user

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. POST /videos/<publicId>/upload/parts como usuário B com `{ "partNumbers": [1] }`
    - expect: status 404 com `error: "VIDEO_NOT_FOUND"`
  2. POST /videos/AAAAAAAAAAA/upload/parts como usuário A (publicId inexistente)
    - expect: status 404 com `error: "VIDEO_NOT_FOUND"`

#### 2.4. rejects-refresh-when-not-uploading

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. Atualizar no banco o rascunho para `processing_status = 'processing'`
  2. POST /videos/<publicId>/upload/parts como usuário A com `{ "partNumbers": [1] }`
    - expect: status 409 com `error: "INVALID_UPLOAD_STATE"`
