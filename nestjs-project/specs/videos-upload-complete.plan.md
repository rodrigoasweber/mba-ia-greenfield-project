---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.5
target_file: nestjs-project/test/videos-upload-complete.e2e-spec.ts
---

# Video Upload Completion Test Plan

## Application Overview

`POST /videos/:publicId/upload/complete` recebe os pares `{ partNumber, eTag }` que o cliente obteve ao enviar as partes direto ao storage. O endpoint conclui o multipart, compara o tamanho real do objeto com o tamanho declarado e, se baterem, persiste `processing` e então publica o job `process-video` (`jobId = videoId`) na fila `video-processing` do Valkey. Se o tamanho divergir, o vídeo vai para `failed` e o objeto é apagado. Só o dono pode concluir o upload.

## Test Scenarios

### 1. Conclusão bem-sucedida e idempotência

**Setup:** `beforeEach` limpa as tabelas de teste e esvazia a fila `video-processing` (`queue.obliterate({ force: true })`). Bootstrap da `AppModule` com os pipes e filtros globais de `main.ts`. Usuário A confirmado com canal e token. Rascunho criado via `POST /videos` com `sizeBytes` = 1048576 (1 parte). A parte de 1048576 bytes é enviada por `PUT` na `upload.parts[0].url`, guardando o header `ETag` da resposta. `STORAGE_PUBLIC_ENDPOINT` aponta para o serviço `minio`.

#### 1.1. completes-upload-and-enqueues-processing

**Covers AC:** #1, #2
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. POST /videos/<publicId>/upload/complete como usuário A com `{ "parts": [{ "partNumber": 1, "eTag": "<etag>" }] }`
    - expect: status 202
    - expect: body `{ id, publicId, processingStatus: "processing" }`
  2. Consultar `videos` pelo `id`
    - expect: `processing_status = 'processing'` e `upload_id` nulo
  3. Consultar a fila `video-processing` com `queue.getJob(<id>)`
    - expect: o job existe, tem `name = 'process-video'`, `data = { videoId: <id> }` e `opts.attempts = 3`

#### 1.2. rejects-second-completion-without-duplicate-job

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. Concluir o upload como no cenário 1.1
    - expect: status 202
  2. Repetir o mesmo POST /videos/<publicId>/upload/complete
    - expect: status 409 com `error: "INVALID_UPLOAD_STATE"`
  3. Contar os jobs da fila `video-processing`
    - expect: exatamente 1 job `process-video` para esse vídeo

### 2. Falhas de conclusão

**Setup:** o mesmo da seção 1. O usuário B, confirmado com canal e token, é usado no cenário 2.3.

#### 2.1. rejects-tampered-etag

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. POST /videos/<publicId>/upload/complete com `{ "parts": [{ "partNumber": 1, "eTag": "\"00000000000000000000000000000000\"" }] }`
    - expect: status 400 com `error: "INVALID_UPLOAD_PARTS"`
  2. Consultar `videos`
    - expect: `processing_status = 'uploading'` (o upload ainda pode ser concluído corretamente)

#### 2.2. fails-video-on-size-mismatch

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. Criar um rascunho via POST /videos com `sizeBytes` = 2097152 e enviar por `PUT` uma única parte de 1048576 bytes
  2. POST /videos/<publicId>/upload/complete com o ETag recebido
    - expect: status 422 com `error: "UPLOAD_SIZE_MISMATCH"`
  3. Consultar `videos`
    - expect: `processing_status = 'failed'`, `failure_reason` não nulo e `processed_at` não nulo
  4. `HeadObject` em `videos/<id>/original` no bucket
    - expect: o objeto não existe (NotFound)
  5. Consultar a fila `video-processing`
    - expect: nenhum job para esse vídeo

#### 2.3. hides-video-from-other-user

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. POST /videos/<publicId>/upload/complete como usuário B com o ETag válido
    - expect: status 404 com `error: "VIDEO_NOT_FOUND"`
  2. Consultar `videos`
    - expect: `processing_status = 'uploading'` (inalterado)

#### 2.4. rejects-invalid-body

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-01T01:48:17Z

**Steps:**
  1. POST /videos/<publicId>/upload/complete com `{ "parts": [] }`
    - expect: status 400 com `error: "VALIDATION_ERROR"`
