---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-11-30T22:19:51-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-11-30T22:19:04-03:00"
  docs/project-plan.md: "2026-11-21T03:33:27-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-11-30T22:17:37-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-11-21T03:36:00-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-11-21T03:36:01-03:00"
  docs/phases/phase-02-auth/context.md: "2026-11-21T03:36:01-03:00"
  docs/phases/phase-02-auth-frontend/context.md: "2026-11-21T03:36:01-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-11-21T03:33:26-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar, no `nestjs-project`, o upload de vídeos de até 10GB direto do cliente para o serviço de armazenamento de arquivos (vídeos e thumbnails), com pré-cadastro automático do vídeo como rascunho ao iniciar o upload. Após o upload, um serviço de processamento em segundo plano (filas) extrai automaticamente a duração e os metadados e gera a thumbnail a partir de um frame do vídeo. Cada vídeo recebe uma URL única, sem conflito com outros vídeos, e pode ser reproduzido via streaming (sem necessidade de download completo) e baixado pelo usuário. A fase está pronta quando o upload de 10GB, o processamento automático, o streaming e as URLs únicas estão funcionando.

---

## Step Implementations

### SI-03.1 — Infra: storage S3, fila Valkey, FFmpeg e configuração

**Description:** Sobe os serviços reais de armazenamento e fila no Compose, instala o FFmpeg na imagem e as libs decididas, e cria as chaves de ambiente e os configs tipados que as SIs seguintes consomem.

**Technical actions:**

1. Adicionar ao `nestjs-project/compose.yaml` o serviço `minio` (`cgr.dev/chainguard/minio@sha256:fdbc0d5b977a24ad86a8525f49c6bec64fe869742f92b9009957e67f80729ae4`, `server /data --console-address :9001`, volume nomeado, portas `9000`/`9001`, healthcheck) e o serviço `valkey` (`valkey/valkey:9.2.1-alpine`, healthcheck `valkey-cli ping`) (per `phase-03-videos/TD-01`, `phase-03-videos/TD-08`; pins de `library-refs.md`).
2. Instalar o pacote Debian `ffmpeg` no `nestjs-project/Dockerfile.dev`, que serve de base para o `nestjs-api` (testes) e para o futuro `video-worker` (per `phase-03-videos/TD-10`).
3. Adicionar ao `.env.example`, ao `.env` e ao schema Joi de `src/config/env.validation.ts` as chaves `STORAGE_ENDPOINT` (`http://minio:9000`), `STORAGE_PUBLIC_ENDPOINT` (`http://localhost:9000`), `STORAGE_REGION`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`, `STORAGE_BUCKET`, `QUEUE_HOST` (`valkey`) e `QUEUE_PORT` (`6379`). As credenciais do MinIO no Compose leem as mesmas chaves (per `phase-03-videos/TD-03` revisão; `phase-01-configuracao-base/TD-02`).
4. Criar `src/config/storage.config.ts` e `src/config/queue.config.ts` com `registerAs`, injetáveis via `ConfigType` (per `phase-01-configuracao-base/TD-01`, `phase-01-configuracao-base/TD-03`).
5. Instalar, dentro do container, `@aws-sdk/client-s3@^3.1181.0`, `@aws-sdk/s3-request-presigner@^3.1181.0`, `@nestjs/bullmq@^12.0.2` e `bullmq@^6.7.10` (per `phase-03-videos/TD-02`, `phase-03-videos/TD-08`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `env.validation.ts` (novas chaves) | Integration: boot falha sem chave obrigatória | `src/config/env.validation.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `docker compose ps` lista `minio` e `valkey` com status `healthy`, ao lado de `db`, `mailpit` e `nestjs-api`.
- `docker compose exec nestjs-api ffprobe -version` termina com código 0.
- Subir a aplicação sem `STORAGE_BUCKET` falha na validação de ambiente, citando a chave ausente.
- `docker compose exec valkey valkey-cli ping` responde `PONG`.

---

### SI-03.2 — Implementar StorageModule (S3 interno/público, bucket e CORS)

**Description:** Encapsula todo o acesso ao object storage num módulo próprio: dois clientes S3 (interno e público), garantia do bucket privado com CORS expondo `ETag`, operações de multipart e URLs presignadas.

**Technical actions:**

1. Criar `src/storage/storage.module.ts` e `src/storage/storage.service.ts` com dois `S3Client` (`forcePathStyle: true`): um em `STORAGE_ENDPOINT`, para operações da API e para a URL de entrada do FFmpeg, e outro em `STORAGE_PUBLIC_ENDPOINT`, só para assinar URLs entregues ao cliente (per `phase-03-videos/TD-02`, `phase-03-videos/TD-03` revisão; `library-refs.md` → `@aws-sdk/client-s3`).
2. No `onModuleInit`, garantir o bucket `STORAGE_BUCKET` (`HeadBucket` e, se faltar, `CreateBucket`) e aplicar `PutBucketCors` com `PUT`/`GET`/`HEAD` e `ExposeHeaders: ['ETag']`, sem política pública de leitura (per `phase-03-videos/TD-03`, `phase-03-videos/TD-04`; caveat de CORS em `library-refs.md`).
3. Implementar as operações de multipart: `createMultipartUpload(key, contentType)`, `presignUploadParts(key, uploadId, partNumbers, expiresIn)` (cliente público), `completeMultipartUpload(key, uploadId, parts)` (ordena por `PartNumber`), `abortMultipartUpload` (ignora `NoSuchUpload`), `getObjectSize(key)` (`HeadObject`) e `deleteObject(key)` (per `phase-03-videos/TD-04`, `phase-03-videos/TD-05`, `phase-03-videos/TD-06`).
4. Implementar `presignGetObject(key, { audience: 'public' | 'internal', expiresIn, responseContentType?, responseContentDisposition? })` e `putObject(key, body, contentType)` (per `phase-03-videos/TD-11`, `phase-03-videos/TD-14`; `library-refs.md` → `@aws-sdk/s3-request-presigner`).
5. Traduzir as falhas do `CompleteMultipartUpload` (`InvalidPart`, `InvalidPartOrder`, `NoSuchUpload`) para um erro tipado do módulo (`StorageUploadRejectedError`), que o domínio de vídeos converte em `INVALID_UPLOAD_PARTS`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageModule` | Unit: compilation test | `src/storage/storage.module.spec.ts` |
| `StorageService` | Integration: MinIO real — multipart via URLs presignadas, `getObjectSize`, GET presignado com `Range`, CORS expondo `ETag`, `abortMultipartUpload` idempotente | `src/storage/storage.service.integration-spec.ts` |

**Dependencies:** SI-03.1 (serviço `minio`, chaves `STORAGE_*` e libs AWS SDK)

**Acceptance criteria:**

- Ao subir o módulo com o bucket inexistente, o bucket `STORAGE_BUCKET` passa a existir e uma leitura anônima de um objeto dele retorna `403`.
- `GetBucketCors` no bucket devolve uma regra com `ETag` em `ExposeHeaders`.
- Um upload multipart de 2 partes feito por `PUT` nas URLs presignadas, concluído com os ETags retornados, gera um objeto com o tamanho exato da soma das partes.
- Um GET na URL presignada com `Range: bytes=0-99` retorna `206` com `Content-Range: bytes 0-99/<total>`.
- Concluir um multipart com um ETag inválido produz `StorageUploadRejectedError`.
- Abortar duas vezes o mesmo upload não lança erro.

---

### SI-03.3 — Criar entidade Video e migration CreateVideos

**Description:** Persiste o vídeo ligado ao canal, com os dois status ortogonais, o identificador público único e as colunas de metadados, e mantém a infraestrutura de testes ciente da nova tabela.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` conforme `### Data Model → Video`. Os enums são `video_processing_status_enum` e `video_publication_status_enum`, `size_bytes` é `bigint` e `metadata` é `jsonb` (per `phase-03-videos/TD-07`, `phase-03-videos/TD-12`, `phase-03-videos/TD-13`).
2. Gerar `src/database/migrations/<timestamp>-CreateVideos.ts` (`npm run migration:generate`) com os dois enums, a tabela `videos`, a FK `channel_id → channels.id ON DELETE CASCADE`, o índice único em `public_id`, o índice em `channel_id` e o índice composto (`processing_status`, `updated_at`).
3. Criar `src/videos/public-id.util.ts`: `generatePublicId()` gera 8 bytes de `crypto.randomBytes` em base64url, resultando em exatamente 11 caracteres `[A-Za-z0-9_-]` (per `phase-03-videos/TD-13`).
4. Incluir `videos` em `cleanAllTables` (`src/test/create-test-data-source.ts`, apagando antes de `channels`) e em `migrations.integration-spec.ts` (tabela gerenciada + `DROP TYPE IF EXISTS` dos dois enums).
5. Registrar a entidade onde as demais são registradas (config do TypeORM / `data-source.ts`), seguindo o padrão existente.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` entity | Integration: unique `public_id`, FK para `channels`, defaults `uploading`/`draft`, cascade | `src/videos/entities/video.entity.integration-spec.ts` |
| `generatePublicId` | Unit: tamanho 11 e alfabeto base64url | `src/videos/public-id.util.spec.ts` |
| Migration `CreateVideos` | Integration: `up`/`down` sobre banco limpo | `src/database/migrations.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `npm run migration:run` cria a tabela `videos` e os tipos `video_processing_status_enum` e `video_publication_status_enum`, e `migration:revert` os remove.
- Inserir um vídeo sem `processing_status`/`publication_status` persiste `uploading`/`draft`.
- Inserir dois vídeos com o mesmo `public_id` viola a constraint única.
- Inserir um vídeo com `channel_id` inexistente viola a FK, e apagar o canal apaga seus vídeos.
- `generatePublicId()` retorna sempre 11 caracteres casando com `^[A-Za-z0-9_-]{11}$`.

---

### SI-03.4 — Endpoints de início de upload (rascunho) e reemissão de URLs de partes

**Route:** POST /videos, POST /videos/:publicId/upload/parts
**Test Specs:** see `nestjs-project/specs/videos-upload.plan.md`
**Authorization:** Authenticated (POST /videos), Owner (upload/parts), per `### Authorization Matrix`

**Description:** Ao iniciar o upload, pré-cadastra o vídeo como rascunho e devolve as URLs presignadas de cada parte, para o arquivo ir direto ao storage. Também reemite URLs de partes que expiraram.

**Technical actions:**

1. Criar `src/videos/videos.module.ts` (`TypeOrmModule.forFeature([Video, Channel])` + `StorageModule`), registrado no `AppModule`, e as exceções de domínio `ChannelNotFoundException` (`CHANNEL_NOT_FOUND`, 404), `VideoNotFoundException` (`VIDEO_NOT_FOUND`, 404) e `InvalidUploadStateException` (`INVALID_UPLOAD_STATE`, 409) sobre `DomainException` (per `phase-02-auth/TD-07`; `### Error Catalog`).
2. Criar os DTOs `CreateVideoUploadDto` e `RefreshUploadPartsDto` e os DTOs de resposta, com `class-validator` conforme `#### Validation Rules — videos` e decoradores Swagger explícitos (per `phase-02-auth/TD-06`, `openapi-docs-nestjs/TD-01` revisão).
3. Implementar `VideosService.createDraftUpload(userId, dto)`. O fluxo: buscar o canal por `user_id` (senão `CHANNEL_NOT_FOUND`); usar como título padrão o `fileName` sem extensão; inserir com `generatePublicId()`, regerando em violação de unicidade (até 3 tentativas); gravar `storage_key = videos/{id}/original`; abrir o multipart; salvar `upload_id`; e assinar as `ceil(sizeBytes / 67108864)` partes com TTL de 3600s (per `phase-03-videos/TD-04`, `phase-03-videos/TD-05` revisão, `phase-03-videos/TD-06` revisão, `phase-03-videos/TD-13`).
4. Implementar `VideosService.refreshUploadParts(userId, publicId, dto)`. A busca restringe ao dono e responde `VIDEO_NOT_FOUND` tanto para vídeo inexistente quanto de outro canal. Depois exige `processing_status = uploading` (senão `INVALID_UPLOAD_STATE`), valida `partNumber ≤ partCount` (senão `400 VALIDATION_ERROR`) e reassina as partes (per `phase-03-videos/TD-15`, `phase-03-videos/TD-05` revisão).
5. Criar `src/videos/videos.controller.ts` com `POST /videos` (201) e `POST /videos/:publicId/upload/parts` (200), usando `@CurrentUser()` para obter `sub`, nos formatos de `### API Contracts`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosModule` | Unit: compilation test | `src/videos/videos.module.spec.ts` |
| `VideosService` (create/refresh) | Unit: título padrão, retry de colisão de `public_id`, cálculo de `partCount`, estado inválido, `partNumber` fora da faixa (repo e storage mockados) | `src/videos/videos.service.spec.ts` |
| `VideosService` (create/refresh) | Integration: DB + MinIO reais — rascunho persistido com `upload_id`, URLs assinadas no host público, isolamento por dono | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.2 (StorageService), SI-03.3 (entidade `Video` e `generatePublicId`)

**Acceptance criteria:**

- `POST /videos` com `{ fileName: "aula.mp4", sizeBytes: 10737418240, contentType: "video/mp4" }` retorna `201` com `processingStatus: "uploading"`, `publicationStatus: "draft"`, `title: "aula"`, `upload.partSize: 67108864`, `upload.partCount: 160` e 160 URLs em `upload.parts`.
- Depois desse `POST /videos`, existe uma linha em `videos` com o `channel_id` do usuário, `processing_status = uploading` e `upload_id` preenchido.
- `POST /videos` com `sizeBytes: 10737418241` ou `contentType: "image/png"` retorna `400` com `error: "VALIDATION_ERROR"`.
- `POST /videos` sem token retorna `401`.
- `POST /videos/:publicId/upload/parts` feito por outro usuário autenticado retorna `404` com `error: "VIDEO_NOT_FOUND"`.
- `POST /videos/:publicId/upload/parts` com um vídeo fora de `uploading` retorna `409` com `error: "INVALID_UPLOAD_STATE"`.
- As URLs das partes usam o host de `STORAGE_PUBLIC_ENDPOINT` e expiram em 3600s.

---

### SI-03.5 — Conclusão do upload, verificação de tamanho e enfileiramento

**Route:** POST /videos/:publicId/upload/complete
**Test Specs:** see `nestjs-project/specs/videos-upload-complete.plan.md`
**Authorization:** Owner, per `### Authorization Matrix`

**Description:** Fecha o multipart com os ETags, confere no storage o tamanho declarado, persiste `processing` e publica o job `process-video` na fila real. É o gatilho do processamento automático após o upload.

**Technical actions:**

1. Criar `src/video-processing/video-processing.module.ts` com `BullModule.forRootAsync` (conexão de `queueConfig`, host = serviço `valkey`) e `BullModule.registerQueue({ name: 'video-processing' })`. O módulo exporta o produtor `VideoProcessingQueue` (per `phase-03-videos/TD-08`; `library-refs.md` → `@nestjs/bullmq`).
2. Implementar `VideoProcessingQueue.enqueueProcessing(videoId)`: `add('process-video', { videoId }, { jobId: videoId, attempts: 3, backoff: { type: 'exponential', delay: 10000 }, removeOnComplete: { age: 86400 }, removeOnFail: { age: 604800 } })` (per `phase-03-videos/TD-16` revisão; `### Events/Messages → process-video`).
3. Implementar `VideosService.completeUpload(userId, publicId, dto)`. O fluxo: busca restrita ao dono; exige `uploading`; `completeMultipartUpload` com as partes ordenadas, convertendo `StorageUploadRejectedError` em `INVALID_UPLOAD_PARTS`; `getObjectSize` comparado com `size_bytes`; e persistência de `processing` com `upload_id = null` **antes** de `enqueueProcessing` (per `phase-03-videos/TD-05`, `phase-03-videos/TD-06`, `phase-03-videos/TD-16`).
4. No caso de tamanho divergente: apagar o objeto, marcar `failed` com `failure_reason = 'uploaded size does not match declared size'` e `processed_at`, e lançar `UploadSizeMismatchException` (`UPLOAD_SIZE_MISMATCH`, 422). Criar também `InvalidUploadPartsException` (`INVALID_UPLOAD_PARTS`, 400) (per `### Error Catalog`).
5. Adicionar ao `VideosController` o `POST /videos/:publicId/upload/complete` (202) com DTO `CompleteUploadDto` (`parts[]`) e decoradores Swagger (per `openapi-docs-nestjs/TD-01` revisão).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingModule` | Unit: compilation test | `src/video-processing/video-processing.module.spec.ts` |
| `VideoProcessingQueue` | Integration: Valkey real — job com `jobId = videoId`, opções de retry e `add` duplicado sem efeito | `src/video-processing/video-processing.queue.integration-spec.ts` |
| `VideosService.completeUpload` | Unit: estado inválido, partes rejeitadas, tamanho divergente, ordem "persistir antes de enfileirar" | `src/videos/videos.service.spec.ts` |
| `VideosService.completeUpload` | Integration: DB + MinIO + Valkey reais — upload completo vira `processing` com job na fila; divergência vira `failed` sem objeto | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.4 (rascunho e `VideosController`), SI-03.1 (serviço `valkey` e libs BullMQ)

**Acceptance criteria:**

- `POST /videos/:publicId/upload/complete` com os ETags corretos retorna `202` com `processingStatus: "processing"`.
- Depois desse complete, o vídeo está em `processing` com `upload_id` nulo e existe na fila `video-processing` um job `process-video` com id igual ao `id` do vídeo.
- Repetir o complete para o mesmo vídeo retorna `409` com `error: "INVALID_UPLOAD_STATE"` e não cria um segundo job.
- `POST .../upload/complete` com um ETag adulterado retorna `400` com `error: "INVALID_UPLOAD_PARTS"`.
- Quando o objeto final tem tamanho diferente de `sizeBytes`, a resposta é `422` com `error: "UPLOAD_SIZE_MISMATCH"`, o vídeo fica `failed` com `failure_reason` preenchido e o objeto `videos/{id}/original` deixa de existir.
- `POST .../upload/complete` feito por outro usuário retorna `404` com `error: "VIDEO_NOT_FOUND"`.

---

### SI-03.6 — Implementar MediaModule (ffprobe e thumbnail via FFmpeg do sistema)

**Description:** Isola a integração com os binários `ffprobe` e `ffmpeg`: extrai duração e metadados e gera a thumbnail JPEG a partir de um frame do vídeo, lendo direto de uma URL (leituras por Range).

**Technical actions:**

1. Criar `src/media/media.module.ts` e `src/media/media.service.ts` com `probe(inputUrl)`, que chama `execFile('ffprobe', ['-v','error','-print_format','json','-show_format','-show_streams', inputUrl])` sem shell, com timeout e `maxBuffer`, e devolve `{ durationSeconds, width, height, raw }` (per `phase-03-videos/TD-10`, `phase-03-videos/TD-11`, `phase-03-videos/TD-12`).
2. Lançar `MediaProbeError` (erro permanente) quando o `ffprobe` sai com código ≠ 0, quando o JSON é inválido, quando não há stream `codec_type: video` ou quando a duração não é positiva (per `phase-03-videos/TD-16` revisão).
3. Criar a função pura `computeThumbnailOffset(durationSeconds) = clamp(0.1 × duração, 0, max(0, duração − 0.1))` (per `phase-03-videos/TD-10` revisão).
4. Implementar `extractThumbnail(inputUrl, offsetSeconds)`, que chama `execFile('ffmpeg', ['-ss', offset, '-i', inputUrl, '-frames:v','1','-vf',"scale='min(1280,iw)':-2",'-q:v','2','-f','image2','-c:v','mjpeg','pipe:1'])` e devolve um `Buffer` JPEG (per `phase-03-videos/TD-10` revisão).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `computeThumbnailOffset` | Unit: duração longa, curta (< 1s), zero | `src/media/thumbnail-offset.spec.ts` |
| `MediaService` | Integration: FFmpeg real sobre um clipe gerado no teste (`ffmpeg -f lavfi -i testsrc`): probe, thumbnail ≤ 1280px, arquivo inválido gera `MediaProbeError` | `src/media/media.service.integration-spec.ts` |

**Dependencies:** SI-03.1 (FFmpeg instalado na imagem)

**Acceptance criteria:**

- `probe` de um clipe 1920×1080 de 5s retorna `durationSeconds` ≈ 5, `width` 1920, `height` 1080 e o documento bruto em `raw`.
- `extractThumbnail` desse clipe devolve um JPEG válido com 1280px de largura e proporção mantida.
- `extractThumbnail` de um clipe 640×360 devolve um JPEG com 640px de largura, sem ampliação.
- `probe` de um arquivo que não é vídeo lança `MediaProbeError`.
- `computeThumbnailOffset(100)` retorna `10`, e `computeThumbnailOffset(0.05)` retorna `0`.

---

### SI-03.7 — Worker standalone e processamento do vídeo

**Description:** Cria o processo worker separado (mesmo código, container próprio), que consome `process-video` e leva o vídeo de `processing` a `ready` com metadados e thumbnail, ou a `failed` com motivo.

**Technical actions:**

1. Criar `src/worker.ts` (`NestFactory.createApplicationContext(WorkerModule)` com `enableShutdownHooks()`) e `src/worker.module.ts`. O `WorkerModule` importa `ConfigModule`, `TypeOrmModule.forRootAsync` (mesma factory de `databaseConfig`), `StorageModule`, `MediaModule`, `VideoProcessingModule` e `VideoProcessor`. Adicionar os scripts `start:worker` e `start:worker:dev` ao `package.json` (per `phase-03-videos/TD-09`; `phase-01-configuracao-base/TD-04`).
2. Adicionar ao `compose.yaml` o serviço `video-worker` (build do `Dockerfile.dev`, mesmo bind mount do `nestjs-api`, `command: npm run start:worker:dev`, `depends_on` `db`/`minio`/`valkey` saudáveis) (per `phase-03-videos/TD-09`, `phase-03-videos/TD-10`).
3. Criar `src/video-processing/video.processor.ts` (`@Processor('video-processing')` + `WorkerHost`, registrado só no `WorkerModule`), que trata `process-video` assim: carrega o vídeo; ignora se não estiver em `processing` (idempotência); gera o GET presignado **interno** (`audience: 'internal'`); roda `probe`, `computeThumbnailOffset` e `extractThumbnail`; faz `putObject('videos/{id}/thumbnail.jpg')`; e grava `duration_seconds`, `width`, `height`, `metadata`, `thumbnail_key`, `processed_at` e `processing_status = ready` (per `phase-03-videos/TD-10` revisão, `phase-03-videos/TD-11`, `phase-03-videos/TD-12`; `### Events/Messages → process-video`).
4. Converter `MediaProbeError`, objeto inexistente (`NoSuchKey`/`NotFound`) e vídeo inexistente em `UnrecoverableError` (per `phase-03-videos/TD-16` revisão; `library-refs.md` → `bullmq`).
5. Implementar `@OnWorkerEvent('failed')`: quando o erro é `UnrecoverableError` ou `attemptsMade >= attempts`, marca o vídeo `failed` com `failure_reason` (mensagem do erro) e `processed_at` (per `phase-03-videos/TD-16`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `WorkerModule` | Unit: compilation test | `src/worker.module.spec.ts` |
| `VideoProcessor` | Unit: vídeo ausente vira unrecoverable, status ≠ `processing` é ignorado, erro de probe vira unrecoverable, falha final marca `failed` e falha intermediária não marca | `src/video-processing/video.processor.spec.ts` |
| `VideoProcessor` | Integration: DB + MinIO + FFmpeg reais — clipe enviado ao storage vira `ready` com metadados e thumbnail; arquivo inválido vira `failed` com motivo | `src/video-processing/video.processor.integration-spec.ts` |

**Dependencies:** SI-03.5 (fila `video-processing`), SI-03.6 (MediaService), SI-03.2 (StorageService)

**Acceptance criteria:**

- `docker compose ps` lista `video-worker` em execução, e o log dele mostra o worker conectado à fila `video-processing`.
- Depois de um `process-video` para um vídeo válido em `processing`, o vídeo fica `ready` com `duration_seconds`, `width`, `height`, `metadata` e `processed_at` preenchidos, e o objeto `videos/{id}/thumbnail.jpg` existe no bucket.
- Um `process-video` para um vídeo cujo original não é um vídeo válido deixa o vídeo `failed` com `failure_reason` preenchido já na primeira tentativa, sem retries.
- Um `process-video` repetido para um vídeo já `ready` não altera o registro.
- Uma falha transitória (ex.: storage indisponível) é tentada de novo até 3 vezes antes de marcar `failed`.

---

### SI-03.8 — Reconciliação e varredura de uploads abandonados

**Description:** Fecha os buracos de consistência entre banco e fila (vídeos presos em `processing`) e encerra uploads abandonados depois de 24h, com job schedulers idempotentes registrados pelo worker.

**Technical actions:**

1. No bootstrap do worker, registrar `upsertJobScheduler('reconcile-processing', { every: 600000 })` e `upsertJobScheduler('sweep-abandoned-uploads', { every: 600000 })` na fila `video-processing`, e executar uma reconciliação imediata (per `phase-03-videos/TD-16` revisão, `phase-03-videos/TD-05` revisão; `library-refs.md` → `bullmq`).
2. Criar `src/video-processing/reconciliation.service.ts`. Para cada vídeo em `processing`, consulta `queue.getJob(videoId)`: sem job, re-adiciona via `enqueueProcessing`; job em `failed`, chama `job.retry()`; job ativo, em espera ou atrasado, não faz nada (per `phase-03-videos/TD-16`; `### Events/Messages → reconcile-processing`).
3. Criar `src/video-processing/abandoned-upload.sweeper.ts`. Para cada vídeo em `uploading` com `updated_at` < agora − 24h: chama `abortMultipartUpload` (ignorando `NoSuchUpload`), zera `upload_id` e marca `failed` com `failure_reason = 'upload abandoned'` e `processed_at` (per `phase-03-videos/TD-05` revisão; `### Events/Messages → sweep-abandoned-uploads`).
4. Despachar por `job.name` no `VideoProcessor`: `process-video`, `reconcile-processing` e `sweep-abandoned-uploads`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `ReconciliationService` | Integration: DB + Valkey reais — sem job (re-adiciona), job `failed` (retry), job em espera (no-op) | `src/video-processing/reconciliation.service.integration-spec.ts` |
| `AbandonedUploadSweeper` | Integration: DB + MinIO reais — `uploading` com 25h vira `failed` e o multipart some; `uploading` com 1h fica intacto | `src/video-processing/abandoned-upload.sweeper.integration-spec.ts` |

**Dependencies:** SI-03.7 (worker, `VideoProcessor` e fila)

**Acceptance criteria:**

- Um vídeo em `processing` sem job na fila ganha um job `process-video` com id igual ao do vídeo depois de uma reconciliação.
- Um vídeo em `processing` cujo job está no conjunto `failed` volta a ser processado depois de uma reconciliação.
- Um vídeo em `uploading` com `updated_at` de 25h atrás fica `failed` com `failure_reason = 'upload abandoned'` e `upload_id` nulo depois da varredura, e o `ListMultipartUploads` do bucket não lista mais aquele upload.
- Um vídeo em `uploading` com `updated_at` de 1h atrás não é alterado pela varredura.
- Reiniciar o worker não duplica os schedulers: a fila mantém exatamente um scheduler `reconcile-processing` e um `sweep-abandoned-uploads`.

---

### SI-03.9 — Endpoints de leitura, streaming e download

**Route:** GET /videos/:publicId, GET /videos/:publicId/stream, GET /videos/:publicId/download
**Test Specs:** see `nestjs-project/specs/videos-playback.plan.md`
**Authorization:** Owner, per `### Authorization Matrix`

**Description:** Expõe ao dono o estado e os metadados do vídeo e entrega URLs presignadas de reprodução (Range/206 servidos pelo storage) e de download, sem que os bytes passem pela API.

**Technical actions:**

1. Implementar `VideosService.getOwnedVideo(userId, publicId)` com o DTO de resposta de `### API Contracts → GET /videos/:publicId`. O `thumbnailUrl` é um GET presignado público de 3600s quando há `thumbnail_key` (per `phase-03-videos/TD-12`, `phase-03-videos/TD-15`).
2. Implementar `VideosService.getStreamUrl(userId, publicId)`: exige `ready` (senão `VideoNotReadyException`, `VIDEO_NOT_READY`, 409) e devolve um GET presignado público (TTL 3600s) com `ResponseContentType = content_type` (per `phase-03-videos/TD-14`).
3. Implementar `VideosService.getDownloadUrl(userId, publicId)`: mesmas regras, com `ResponseContentDisposition = attachment; filename="<original_file_name>"` (per `phase-03-videos/TD-14`).
4. Adicionar ao `VideosController` `GET /videos/:publicId`, `GET /videos/:publicId/stream` e `GET /videos/:publicId/download` (200), com decoradores Swagger (per `openapi-docs-nestjs/TD-01` revisão).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` (leitura/stream/download) | Unit: dono vs. não-dono, `ready` vs. não-`ready`, `thumbnailUrl` nulo sem thumbnail | `src/videos/videos.service.spec.ts` |
| `VideosService` (stream/download) | Integration: MinIO real — URL de stream com `Range` retorna `206`; URL de download retorna `Content-Disposition: attachment` | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.4 (VideosService, controller e busca restrita ao dono)

**Acceptance criteria:**

- `GET /videos/:publicId` pelo dono retorna `200` com `processingStatus`, `durationSeconds`, `width`, `height` e `thumbnailUrl` (este nulo enquanto não houver thumbnail).
- `GET /videos/:publicId/stream` de um vídeo `ready` retorna `200` com `url` e `expiresAt`, e um GET nessa `url` com `Range: bytes=0-1023` retorna `206 Partial Content` com `Content-Range`.
- `GET /videos/:publicId/download` de um vídeo `ready` retorna uma `url` cujo GET responde com `Content-Disposition: attachment; filename="<nome original>"`.
- `GET /videos/:publicId/stream` ou `/download` de um vídeo em `uploading`, `processing` ou `failed` retorna `409` com `error: "VIDEO_NOT_READY"`.
- `GET /videos/:publicId` (e `/stream`, `/download`) por outro usuário ou com `publicId` inexistente retorna `404` com `error: "VIDEO_NOT_FOUND"`.
- Vídeos diferentes sempre têm `publicId` diferentes e a URL de um nunca resolve para o outro.

---

### SI-03.10 — Verificação ponta a ponta, OpenAPI e documentação

**Description:** Comprova o pipeline completo (upload direto → complete → worker → `ready` → streaming e download), atualiza o contrato OpenAPI exportado e documenta a nova arquitetura nos `CLAUDE.md`.

**Technical actions:**

1. Criar `test/videos-pipeline.e2e-spec.ts`, que percorre o fluxo inteiro: `POST /videos` com um clipe gerado no teste; `PUT` das partes nas URLs presignadas; `complete`; um `WorkerModule` em contexto in-process consumindo a fila; polling de `GET /videos/:publicId` até `ready`; stream com `Range` → `206`; download → `attachment`. No ambiente de teste, `STORAGE_PUBLIC_ENDPOINT` aponta para o serviço `minio`, alcançável de dentro do container (per `phase-03-videos/TD-03` revisão).
2. Regenerar o `openapi.json` com `npm run openapi:export`, incluindo os 6 endpoints de `/videos` (per `openapi-docs-nestjs/TD-02`).
3. Atualizar o `CLAUDE.md` da raiz (Message Queue: Valkey + BullMQ; containers `minio`, `valkey` e `video-worker`) e o `nestjs-project/CLAUDE.md` (seção de vídeos: módulos `videos`/`storage`/`media`/`video-processing`, worker, serviços e readiness checks, chaves `STORAGE_*`/`QUEUE_*`, fluxo de upload presignado e o porquê dos dois endpoints de storage).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Pipeline de vídeo completo | E2E: HTTP + MinIO + Valkey + worker + FFmpeg reais | `test/videos-pipeline.e2e-spec.ts` |

**Dependencies:** SI-03.8 (worker completo), SI-03.9 (endpoints de leitura, stream e download)

**Acceptance criteria:**

- Um clipe enviado em partes pelas URLs presignadas, sem nenhum byte passar pela API, chega a `processingStatus: "ready"` com duração, dimensões e `thumbnailUrl` preenchidos.
- A URL de stream desse vídeo responde `206` a uma requisição com `Range`, e a de download responde com `Content-Disposition: attachment`.
- O `openapi.json` exportado contém `POST /videos`, `POST /videos/{publicId}/upload/parts`, `POST /videos/{publicId}/upload/complete`, `GET /videos/{publicId}`, `GET /videos/{publicId}/stream` e `GET /videos/{publicId}/download`, com as respostas de erro do `### Error Catalog`.
- O `CLAUDE.md` da raiz deixa de listar a Message Queue como "TBD", e os serviços e comandos citados nos dois `CLAUDE.md` existem no `compose.yaml` e no `package.json`.

---

## Technical Specifications

### Data Model

#### Video

Tabela `videos` (migration `<timestamp>-CreateVideos.ts`). Relação usuário → canal → vídeo *(per `phase-03-videos/TD-06` revisão 2026-11-30)*.

| Field | Type | Constraints |
|-------|------|-------------|
| id | uuid | PK, generated |
| public_id | varchar(11) | unique, not null — 11 caracteres base64url aleatórios; colisão → regerar e tentar de novo *(per `phase-03-videos/TD-13`)* |
| channel_id | uuid | FK → `channels.id`, not null, on delete cascade |
| title | varchar(255) | not null — padrão = nome do arquivo sem extensão quando `title` não é enviado *(per TD-06 revisão)* |
| original_file_name | varchar(255) | not null |
| content_type | varchar(100) | not null — `video/*` *(per TD-06 revisão)* |
| size_bytes | bigint | not null — tamanho declarado, ≤ 10.737.418.240 *(per TD-05 revisão)* |
| storage_key | varchar(255) | not null — `videos/{id}/original` *(per `phase-03-videos/TD-03`)* |
| upload_id | varchar(255) | nullable — `UploadId` do multipart; vira `null` depois do complete ou do abort *(per `phase-03-videos/TD-04`)* |
| thumbnail_key | varchar(255) | nullable — `videos/{id}/thumbnail.jpg`, preenchido pelo worker *(per TD-03, TD-10)* |
| processing_status | enum `video_processing_status_enum` (`uploading`, `processing`, `ready`, `failed`) | not null, default `uploading` *(per `phase-03-videos/TD-07`)* |
| publication_status | enum `video_publication_status_enum` (`draft`) | not null, default `draft` — a Fase 04 estende o enum *(per TD-07)* |
| failure_reason | text | nullable — motivo do estado `failed` *(per `phase-03-videos/TD-16`)* |
| duration_seconds | numeric(10,3) | nullable — preenchido pelo worker *(per `phase-03-videos/TD-12`)* |
| width | integer | nullable *(per TD-12)* |
| height | integer | nullable *(per TD-12)* |
| metadata | jsonb | nullable — documento bruto do `ffprobe` (`format` + `streams`) *(per TD-12)* |
| processed_at | timestamptz | nullable — momento em que chegou a `ready` ou `failed` |
| created_at | timestamptz | default now() |
| updated_at | timestamptz | default now(), atualizado em cada save |

**Relations:** `Channel` has many `Video` (one-to-many); `Video` belongs to `Channel` via `channel_id`.
**Indexes:** unique em `public_id`; índice em `channel_id`; índice composto em (`processing_status`, `updated_at`), usado pela varredura de abandono (TD-05) e pela reconciliação (TD-16).

**State machine (`processing_status`)** *(per TD-07, TD-05, TD-16)*:

| From | To | Trigger |
|------|----|---------|
| — | `uploading` | `POST /videos` (pré-cadastro do rascunho) |
| `uploading` | `processing` | `POST /videos/:publicId/upload/complete` bem-sucedido (estado persistido **antes** de enfileirar) |
| `uploading` | `failed` | Tamanho no storage ≠ declarado (`UPLOAD_SIZE_MISMATCH`), ou varredura de abandono (`updated_at` > 24h) |
| `processing` | `ready` | Worker concluiu ffprobe + thumbnail |
| `processing` | `failed` | Erro permanente (`UnrecoverableError`) ou tentativas esgotadas (3) |

**Storage layout** *(per TD-03)*: um único bucket privado (`STORAGE_BUCKET`), com objetos `videos/{id}/original` e `videos/{id}/thumbnail.jpg`. Todo acesso de cliente é por URL presignada.

### API Contracts

Todos os endpoints exigem `Authorization: Bearer <access_token>` (`JwtAuthGuard` global herdado de `phase-02-auth/TD-02`). Erros seguem o envelope `{ statusCode, error, message }` *(per `phase-02-auth/TD-07`)*. Validação usa `class-validator` *(per `phase-02-auth/TD-06`)* e retorna `400 VALIDATION_ERROR`. Cada endpoint leva decoradores Swagger explícitos (`@ApiOperation`, `@ApiResponse` por status, `@ApiBody`, `@ApiParam`) *(per `openapi-docs-nestjs/TD-01` revisão 2026-05-12)*. O `:publicId` dos paths é o `public_id` do vídeo *(per `phase-03-videos/TD-13`)*.

#### POST /videos (SI-03.4)

Pré-cadastra o vídeo como rascunho e abre o upload multipart direto ao storage *(per `phase-03-videos/TD-04`, `TD-05`, `TD-06`)*.

**Request headers:**
- Authorization: Bearer <access_token>
- Content-Type: application/json

**Request body:**
- title: string, optional — 1–255 caracteres; padrão = `fileName` sem extensão
- fileName: string, required — 1–255 caracteres
- sizeBytes: integer, required — 1 ≤ sizeBytes ≤ 10737418240 (10 GiB)
- contentType: string, required — precisa casar com `^video\/[\w.+-]+$`

**Response 201:**
- id: string (uuid)
- publicId: string (11 caracteres)
- title: string
- processingStatus: `"uploading"`
- publicationStatus: `"draft"`
- upload: object
  - uploadId: string
  - partSize: integer — 67108864 (64 MiB)
  - partCount: integer — `ceil(sizeBytes / partSize)`
  - expiresAt: string (ISO-8601) — agora + 1h
  - parts: array of `{ partNumber: integer, url: string }` — uma URL presignada de `UploadPart` por parte, assinada com `STORAGE_PUBLIC_ENDPOINT` *(per TD-03 revisão)*

**Error responses:**
- 400 VALIDATION_ERROR: body fora das regras (inclui `sizeBytes` > 10 GiB e `contentType` que não é `video/*`)
- 401 (herdado do guard): token ausente ou inválido
- 404 CHANNEL_NOT_FOUND: o usuário autenticado não tem canal

---

#### POST /videos/:publicId/upload/parts (SI-03.4)

Reemite URLs presignadas para partes cujas URLs expiraram (TTL de 1h, *per TD-05 revisão*), para uploads longos de até 10 GiB.

**Request headers:**
- Authorization: Bearer <access_token>
- Content-Type: application/json

**Request body:**
- partNumbers: integer[], required — 1 a 10.000 itens, cada um entre 1 e `partCount`, sem repetição

**Response 200:**
- expiresAt: string (ISO-8601)
- parts: array of `{ partNumber: integer, url: string }`

**Error responses:**
- 400 VALIDATION_ERROR: body inválido ou `partNumber` fora de `1..partCount`
- 404 VIDEO_NOT_FOUND: o vídeo não existe ou não pertence ao canal do usuário *(per `phase-03-videos/TD-15`)*
- 409 INVALID_UPLOAD_STATE: `processing_status` ≠ `uploading`

---

#### POST /videos/:publicId/upload/complete (SI-03.5)

Conclui o multipart com os ETags, confere o tamanho real no storage (declarar-e-verificar), persiste `processing` e enfileira o processamento *(per `phase-03-videos/TD-06`, `TD-05`, `TD-16`)*.

**Request headers:**
- Authorization: Bearer <access_token>
- Content-Type: application/json

**Request body:**
- parts: array, required — 1 a 10.000 itens de `{ partNumber: integer ≥ 1, eTag: string não vazia }`; o servidor ordena por `partNumber` antes de chamar `CompleteMultipartUpload`

**Response 202:**
- id: string (uuid)
- publicId: string
- processingStatus: `"processing"`

**Error responses:**
- 400 VALIDATION_ERROR: body inválido
- 400 INVALID_UPLOAD_PARTS: o storage rejeitou o `CompleteMultipartUpload` (ETag ou parte ausente ou inválida, ordem incorreta)
- 404 VIDEO_NOT_FOUND: o vídeo não existe ou não pertence ao canal do usuário
- 409 INVALID_UPLOAD_STATE: `processing_status` ≠ `uploading`
- 422 UPLOAD_SIZE_MISMATCH: o tamanho do objeto (`HeadObject`) difere de `size_bytes`; o vídeo vai para `failed` e o objeto é removido

---

#### GET /videos/:publicId (SI-03.9)

Leitura do vídeo pelo dono (status de processamento e metadados).

**Request headers:**
- Authorization: Bearer <access_token>

**Response 200:**
- id: string (uuid)
- publicId: string
- title: string
- processingStatus: `"uploading" | "processing" | "ready" | "failed"`
- publicationStatus: `"draft"`
- failureReason: string | null
- sizeBytes: integer
- contentType: string
- durationSeconds: number | null
- width: integer | null
- height: integer | null
- thumbnailUrl: string | null — GET presignado (1h) da thumbnail quando `thumbnail_key` existe
- createdAt: string (ISO-8601)
- processedAt: string (ISO-8601) | null

**Error responses:**
- 404 VIDEO_NOT_FOUND: o vídeo não existe ou não pertence ao canal do usuário

---

#### GET /videos/:publicId/stream (SI-03.9)

Entrega uma URL presignada de `GetObject` para reprodução. O storage atende `Range` e responde `206 Partial Content` nativamente; nenhum byte de vídeo passa pela API *(per `phase-03-videos/TD-14`)*.

**Request headers:**
- Authorization: Bearer <access_token>

**Response 200:**
- url: string — GET presignado (TTL 1h) assinado com `STORAGE_PUBLIC_ENDPOINT`, com `ResponseContentType` = `content_type`
- expiresAt: string (ISO-8601)

**Error responses:**
- 404 VIDEO_NOT_FOUND: o vídeo não existe ou não pertence ao canal do usuário *(per TD-15)*
- 409 VIDEO_NOT_READY: `processing_status` ≠ `ready`

---

#### GET /videos/:publicId/download (SI-03.9)

Igual a `/stream`, mas a URL presignada força o download *(per TD-14)*.

**Request headers:**
- Authorization: Bearer <access_token>

**Response 200:**
- url: string — GET presignado (TTL 1h) com `ResponseContentDisposition: attachment; filename="<original_file_name>"`
- expiresAt: string (ISO-8601)

**Error responses:**
- 404 VIDEO_NOT_FOUND: o vídeo não existe ou não pertence ao canal do usuário
- 409 VIDEO_NOT_READY: `processing_status` ≠ `ready`

---

#### Validation Rules — videos

- `title`: optional, string, 1–255
- `fileName`: required, string, 1–255
- `sizeBytes`: required, integer, 1..10737418240
- `contentType`: required, `^video\/[\w.+-]+$`
- `partNumbers[]` / `parts[].partNumber`: integer ≥ 1 (≤ `partCount` validado no service)
- `parts[].eTag`: required, string não vazia
- `:publicId`: 11 caracteres `[A-Za-z0-9_-]`; formato inválido → 404 VIDEO_NOT_FOUND (não revela o formato)

### Authorization Matrix

Até a Fase 04, só o dono acessa os próprios vídeos. Para qualquer outro usuário autenticado, o vídeo não existe (404, não 403) *(per `phase-03-videos/TD-15`)*. Dono = o `channels.user_id` do `channel_id` do vídeo é igual ao `sub` do JWT.

| Endpoint | Anonymous | Authenticated | Owner |
|----------|-----------|---------------|-------|
| POST /videos | ✗ | ✓ (cria no próprio canal) | — |
| POST /videos/:publicId/upload/parts | ✗ | ✗ (404) | ✓ |
| POST /videos/:publicId/upload/complete | ✗ | ✗ (404) | ✓ |
| GET /videos/:publicId | ✗ | ✗ (404) | ✓ |
| GET /videos/:publicId/stream | ✗ | ✗ (404) | ✓ |
| GET /videos/:publicId/download | ✗ | ✗ (404) | ✓ |

URLs presignadas emitidas para o dono valem por 1h para qualquer portador. Esse é o modelo de acesso escolhido em TD-03 e TD-14.

### Error Catalog

O formato do envelope de erro é herdado de `phase-02-auth/TD-07` (`{ statusCode, error, message }`, via `DomainException` + `DomainExceptionFilter`). A Fase 03 adiciona as subclasses abaixo de `DomainException`:

| errorCode | HTTP | Trigger |
|-----------|------|---------|
| CHANNEL_NOT_FOUND | 404 | `POST /videos` por um usuário sem canal |
| VIDEO_NOT_FOUND | 404 | `publicId` inexistente, mal formado ou de outro canal *(per TD-15)* |
| INVALID_UPLOAD_STATE | 409 | `upload/parts` ou `upload/complete` com `processing_status` ≠ `uploading` |
| INVALID_UPLOAD_PARTS | 400 | O storage rejeitou o `CompleteMultipartUpload` (`InvalidPart`, `InvalidPartOrder`, `NoSuchUpload`) |
| UPLOAD_SIZE_MISMATCH | 422 | Após o complete, o `HeadObject.ContentLength` difere de `size_bytes` *(per TD-05)* |
| VIDEO_NOT_READY | 409 | `stream` ou `download` com `processing_status` ≠ `ready` |

Falhas do worker não são erros HTTP. Elas ficam registradas em `videos.failure_reason` (ver Events/Messages) *(per TD-16)*.

### Events/Messages

Fila BullMQ `video-processing` num servidor Valkey (serviço `valkey` no Compose) *(per `phase-03-videos/TD-08`)*. A API só produz. O worker (app Nest standalone, container `video-worker`) consome e registra os job schedulers *(per `phase-03-videos/TD-09`)*.

#### process-video

**Payload:**

```json
{ "videoId": "uuid" }
```

**Producer:** `VideoProcessingQueue` (API). Chamado por `VideosService.completeUpload` depois de persistir `processing`, e pelo job `reconcile-processing` *(per `phase-03-videos/TD-16`)*.
**Consumer:** `VideoProcessor` (`@Processor('video-processing')` + `WorkerHost`, só no worker) *(per TD-09)*. Gera um GET presignado **interno** do original (`STORAGE_ENDPOINT`, *per TD-03 revisão / TD-11*). Roda `ffprobe -v error -print_format json -show_format -show_streams <url>` e falha de forma permanente se não houver stream de vídeo. Grava `duration_seconds`, `width`, `height` e `metadata`. Extrai um frame em `clamp(10% × duração, 0, duração − 0,1s)` com `scale='min(1280,iw)':-2` e `-q:v 2` (JPEG). Envia `videos/{id}/thumbnail.jpg` e marca `ready` + `processed_at` *(per `phase-03-videos/TD-10` revisão)*.
**Trigger:** upload concluído e verificado, ou reconciliação de vídeos presos em `processing`.
**Delivery semantics:** at-least-once. `jobId = videoId` (enfileiramento idempotente). O processamento é idempotente porque usa chaves determinísticas e sobrescreve a thumbnail. `attempts: 3`, `backoff: { type: 'exponential', delay: 10000 }`. Erros permanentes (objeto ausente, ffprobe inválido, sem stream de vídeo) lançam `UnrecoverableError`. Na falha final (tentativas esgotadas ou erro permanente), o handler `failed` do worker marca o vídeo `failed` com `failure_reason` e `processed_at`. `removeOnComplete: { age: 86400 }`, `removeOnFail: { age: 604800 }` *(per TD-16 revisão; library-refs `bullmq`)*.

#### reconcile-processing

**Payload:**

```json
{}
```

**Producer:** job scheduler `queue.upsertJobScheduler('reconcile-processing', { every: 600000 })`, registrado no startup do worker (idempotente). O worker também executa uma reconciliação imediata ao subir *(per TD-16 revisão)*.
**Consumer:** `VideoProcessor` (job name `reconcile-processing`). Para cada vídeo em `processing`, consulta `queue.getJob(videoId)`. Sem job, re-adiciona `process-video`. Job em `failed` com o vídeo ainda em `processing`: chama `job.retry()`. Job ativo, em espera ou atrasado: não faz nada. Necessário porque um `jobId` que ainda está no conjunto `failed` bloqueia um novo `add` (library-refs `bullmq`).
**Trigger:** a cada 10 min e no startup do worker.
**Delivery semantics:** best-effort. A próxima execução cobre o que falhar.

#### sweep-abandoned-uploads

**Payload:**

```json
{}
```

**Producer:** job scheduler `queue.upsertJobScheduler('sweep-abandoned-uploads', { every: 600000 })`, registrado no startup do worker. A cadência é a mesma da reconciliação; a janela de abandono é de 24h *(per `phase-03-videos/TD-05` revisão)*.
**Consumer:** `VideoProcessor` (job name `sweep-abandoned-uploads`). Para cada vídeo em `uploading` com `updated_at` < agora − 24h, chama `AbortMultipartUpload` (ignorando `NoSuchUpload`), zera `upload_id` e marca `failed` com `failure_reason = 'upload abandoned'`.
**Trigger:** a cada 10 min.
**Delivery semantics:** best-effort e idempotente (só atua sobre `uploading`).

---

## Dependency Map

```
SI-03.1 (root — infra: minio, valkey, ffmpeg, env, libs)
├── SI-03.2 — depends on SI-03.1 (StorageService precisa do minio e das chaves STORAGE_*)
│   └── SI-03.4 — depends on SI-03.2 + SI-03.3 (rascunho precisa de storage e da entidade)
│       ├── SI-03.5 — depends on SI-03.4 + SI-03.1 (complete estende VideosService; fila precisa do valkey)
│       │   └── SI-03.7 — depends on SI-03.5 + SI-03.6 + SI-03.2 (worker consome a fila, usa media e storage)
│       │       └── SI-03.8 — depends on SI-03.7 (schedulers e despacho vivem no worker)
│       │           └── SI-03.10 — depends on SI-03.8 + SI-03.9 (pipeline ponta a ponta)
│       └── SI-03.9 — depends on SI-03.4 (leitura/stream/download reutilizam a busca restrita ao dono)
│           └── SI-03.10 — (ver acima)
└── SI-03.6 — depends on SI-03.1 (FFmpeg instalado na imagem)
    └── SI-03.7 — (ver acima)
SI-03.3 (root, independent — entidade Video + migration)
└── SI-03.4 — (ver acima)
```

---

## Deliverables

- [ ] SI-03.1 — Infra: storage S3, fila Valkey, FFmpeg e configuração
- [ ] SI-03.2 — Implementar StorageModule (S3 interno/público, bucket e CORS)
- [ ] SI-03.3 — Criar entidade Video e migration CreateVideos
- [ ] SI-03.4 — Endpoints de início de upload (rascunho) e reemissão de URLs de partes
- [ ] SI-03.5 — Conclusão do upload, verificação de tamanho e enfileiramento
- [ ] SI-03.6 — Implementar MediaModule (ffprobe e thumbnail via FFmpeg do sistema)
- [ ] SI-03.7 — Worker standalone e processamento do vídeo
- [ ] SI-03.8 — Reconciliação e varredura de uploads abandonados
- [ ] SI-03.9 — Endpoints de leitura, streaming e download
- [ ] SI-03.10 — Verificação ponta a ponta, OpenAPI e documentação

**Full test suites:**

- [ ] Backend tests pass (`cd nestjs-project && docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] E2E tests pass (`cd nestjs-project && docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type/compilation checks pass (`cd nestjs-project && docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`cd nestjs-project && docker compose exec nestjs-api npm run lint`)
