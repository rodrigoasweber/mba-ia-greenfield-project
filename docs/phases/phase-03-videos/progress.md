# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 2/10 completed

### SI-03.1 — Infra: storage S3, fila Valkey, FFmpeg e configuração
- **Status:** completed
- **Tests:** 9 passing (`src/config/env.validation.integration-spec.ts`)
- **Observations:**
  - A imagem Chainguard do MinIO não tem `grep` nem `curl`. O healthcheck usa `bash` + `/dev/tcp` com GET HTTP/1.1 (`Host` obrigatório; HTTP/1.0 sem `Host` retorna 400) em `/minio/health/live`.
  - `nestjs-api` passou a depender de `minio` e `valkey` saudáveis (`depends_on`). FFmpeg instalado: `ffprobe 5.1.9-0+deb12u1` (Debian bookworm, base `node:25.6.0-slim`).
  - Os configs `storageConfig` e `queueConfig` foram registrados no `load` do `ConfigModule` do `AppModule`, ao lado dos demais.
  - O `.env.example` entra no commit com a correção de base do `MAIL_FROM` (aspas) feita antes da fase, porque é o mesmo arquivo.

### SI-03.2 — Implementar StorageModule (S3 interno/público, bucket e CORS)
- **Status:** completed
- **Tests:** 12 passing (`storage.module.spec.ts` 1, `storage.service.integration-spec.ts` 11)
- **Observations:**
  - **Desvio do plano (CORS):** o MinIO OSS responde `NotImplemented` a `PutBucketCors`; o CORS dele é global (`MINIO_API_CORS_ALLOW_ORIGIN`, explicitado como `*` no Compose) e já expõe `Etag`/`Content-Range`. O `ensureBucket` aplica CORS por bucket quando o storage suporta (AWS S3) e loga quando não suporta. O AC "GetBucketCors devolve regra com ETag" foi substituído por um teste equivalente: uma resposta a requisição cross-origin traz `ETag` em `Access-Control-Expose-Headers`.
  - Helper `src/test/storage.ts`: aponta `STORAGE_PUBLIC_ENDPOINT` para o endpoint interno nos testes (dentro do container `localhost:9000` não é o MinIO) e faz o `PUT` de partes em URL presignada. As SIs 03.4, 03.5, 03.9 e 03.10 vão reutilizá-lo.
  - Erros adicionais tipados: `StorageObjectNotFoundError`, para o caso de objeto inexistente que o worker trata como permanente na SI-03.7. `EntityTooSmall` também é mapeado para `StorageUploadRejectedError`.
  - Lint pré-existente em `env.validation.integration-spec.ts` (linhas 38–40, teste do `SWAGGER_ENABLED`) segue para o fechamento; as linhas novas desta fase passam no lint.

### SI-03.3 — Criar entidade Video e migration CreateVideos
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.4 — Endpoints de início de upload (rascunho) e reemissão de URLs de partes
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.5 — Conclusão do upload, verificação de tamanho e enfileiramento
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.6 — Implementar MediaModule (ffprobe e thumbnail via FFmpeg do sistema)
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.7 — Worker standalone e processamento do vídeo
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.8 — Reconciliação e varredura de uploads abandonados
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.9 — Endpoints de leitura, streaming e download
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.10 — Verificação ponta a ponta, OpenAPI e documentação
- **Status:** pending
- **Tests:** —
- **Observations:** none
