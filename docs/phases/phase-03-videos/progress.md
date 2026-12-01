# phase-03-videos — Progress

**Status:** completed
**SIs:** 10/10 completed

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
- **Status:** completed
- **Tests:** 20 passing (`public-id.util.spec.ts`, `video.entity.integration-spec.ts`, `migrations.integration-spec.ts`; regressão em `user.entity` e `channel.entity`)
- **Observations:**
  - Migration gerada pela CLI: `1796092590186-CreateVideos.ts`. Índices com nomes explícitos (`UQ_videos_public_id`, `IDX_videos_channel_id`, `IDX_videos_processing_status_updated_at`). A migration já foi aplicada no banco de dev.
  - Seguindo a regra "defina os dois lados da relação", o `Channel` ganhou `@OneToMany` `videos`. Como efeito, as 10 suítes que montam DataSource com `Channel` passaram a incluir `Video` na lista `ALL_ENTITIES`. **Follow-up sugerido:** centralizar essa lista em `src/test/create-test-data-source.ts`, que hoje é duplicada em 10 arquivos.
  - Os registros no módulo (`TypeOrmModule.forFeature([Video])`) ficam no `VideosModule` da SI-03.4; a CLI já encontra a entidade pelo glob de `data-source.ts`.
  - `bigint`/`numeric` usam transformer para `number` (até 10 GiB cabe em `Number`).
  - A correção de base do `migrations.integration-spec.ts` (`DROP TYPE` do enum órfão) entra neste commit, porque o arquivo foi estendido com os enums de vídeo.
  - Lint pré-existente: `Function` type em `src/test/create-test-data-source.ts:9`, para o fechamento.

### SI-03.4 — Endpoints de início de upload (rascunho) e reemissão de URLs de partes
- **Status:** completed
- **Tests:** 27 passing (unit 14 + module 1 + integration 4 + E2E 8 em `test/videos-upload.e2e-spec.ts`, derivado de `specs/videos-upload.plan.md`)
- **Observations:**
  - O `VideosModule` importa o `ChannelsModule`, que já exporta o repositório de `Channel`, em vez de registrar `Channel` de novo em `forFeature` (regra de módulos).
  - Compensação: se o storage falha ao abrir o multipart, o rascunho recém-inserido é apagado (não fica vídeo sem sessão de upload). O retry de colisão do `public_id` olha a constraint `UQ_videos_public_id` (código 23505), com até 3 tentativas.
  - `partNumber > partCount` gera a exceção de domínio `InvalidPartNumberException`, com `errorCode` `VALIDATION_ERROR` (400), coerente com o contrato da API.
  - Novo helper `src/test/e2e.ts` (`createE2EApp`, `createAuthenticatedUser`, `resetThrottler`) para as suítes E2E de vídeo. O usuário é criado confirmado direto no banco, o canal vem do `ChannelsService` e o login é feito via `/auth/login`.
  - Fix loop (1 tentativa): o boot completo da `AppModule` com ts-jest a frio leva cerca de 25s e estourava o timeout padrão de 5s do hook. O `beforeAll` passou a 60s, os `beforeEach` a 30s, com `afterAll` protegido.

### SI-03.5 — Conclusão do upload, verificação de tamanho e enfileiramento
- **Status:** completed
- **Tests:** 28 unit/integration passing (5 suítes: `video-processing.module.spec`, `video-processing.queue.integration-spec`, `videos.module.spec`, `videos.service.spec`, `videos.service.integration-spec`) + 14 E2E passing (`videos-upload-complete.e2e-spec.ts` 6, derivado de `specs/videos-upload-complete.plan.md`; regressão `videos-upload.e2e-spec.ts` 8)
- **Observations:**
  - **Desvio de versão de lib:** `@nestjs/bullmq` foi fixado em `^11.0.5`, e não no `^12.0.2` do `library-refs.md`. A 12.x (e o `@nestjs/bull-shared` 12.x) é ESM-only, e o Jest do projeto (ts-jest em CommonJS, sem transformar `node_modules`) não consegue carregá-la. A 11.x é CommonJS, alinhada à major do Nest 11, com a mesma API. O `library-refs.md` foi atualizado com a nota.
  - **Dependência adicional:** `ioredis@^5.11.1`. O BullMQ 6 o declara como peer opcional e falha na conexão sem ele. Registrado no `library-refs.md`.
  - Fix loop: 2 tentativas (ESM do `@nestjs/bullmq` 12 → pin 11.x; `ioredis` ausente → instalado).
  - A ordem "persistir `processing` antes de enfileirar" (TD-16) é verificada no unitário via `invocationCallOrder`. Uma queda entre os dois passos é coberta pela reconciliação da SI-03.8.
  - O `VideoProcessingModule` concentra `BullModule.forRootAsync` (host do `queueConfig`, serviço `valkey`) + `registerQueue`; exporta o produtor e o `BullModule` para o worker e a reconciliação.

### SI-03.6 — Implementar MediaModule (ffprobe e thumbnail via FFmpeg do sistema)
- **Status:** completed
- **Tests:** 9 passing (`thumbnail-offset.spec.ts` 4, `media.service.integration-spec.ts` 5 — FFmpeg real sobre clipes `testsrc` gerados no teste)
- **Observations:**
  - `MediaProbeError` é o erro permanente (o worker o converte em `UnrecoverableError` na SI-03.7). Falhas do `extractThumbnail` são `Error` comum, portanto retentáveis.
  - Os binários são chamados com `execFile` (sem shell), com timeout de 120s e `maxBuffer` por chamada. A thumbnail sai por `pipe:1` direto para `Buffer`, sem arquivo temporário.
  - Helper `src/test/media.ts` (`generateTestClip`, `probeDimensions`, temp dirs), reutilizado nas SIs 03.7 e 03.10.

### SI-03.7 — Worker standalone e processamento do vídeo
- **Status:** completed
- **Tests:** 16 passing (`worker.module.spec.ts` 1, `video.processor.spec.ts` 10, `video.processor.integration-spec.ts` 5 — worker BullMQ real + DB + MinIO + FFmpeg); regressão 8 passing (`video-processing.queue.integration-spec`, `videos.service.integration-spec`)
- **Observations:**
  - **Separação de camadas:** o plano descrevia a lógica dentro do `VideoProcessor`. Seguindo `nestjs-layer-separation.md`, ela foi para o `VideoProcessingService` (`processVideo`/`markFailed`). O processor só despacha por `job.name`, converte erros permanentes em `UnrecoverableError` e registra a falha final em `@OnWorkerEvent('failed')`.
  - **Isolamento da fila nos testes:** o `video-worker` sobe sempre com o Compose e consumiria os jobs dos testes, que compartilham Valkey e banco. Foi criada a chave `QUEUE_PREFIX` (Joi/`queueConfig`/`.env*`, padrão `streamtube`), e o setupFile `src/test/jest-env.ts`, registrado nas duas configs de Jest, troca o prefixo para `streamtube-test`. **Risco residual:** o banco é compartilhado entre dev e testes (desenho pré-existente), então a reconciliação/varredura da SI-03.8 no worker de dev enxerga linhas de teste. A recomendação, a documentar no CLAUDE.md na SI-03.10, é parar o `video-worker` ao rodar a suíte completa.
  - **Factory do TypeORM:** extraída para `src/database/typeorm.options.ts` (`buildTypeOrmOptions`), usada pelo `AppModule` e pelo `WorkerModule`, em vez de duplicar o mapeamento (convenção herdada da fase 01).
  - **Worker:** `src/worker.ts` (`createApplicationContext`) + `WorkerModule` → `VideoWorkerModule`. Este é importado só pelo worker, para que a API não vire consumidora. `start:worker:dev` usa `ts-node` (sem watch) para não disputar o `dist/` com o `nest start --watch` da API; `start:worker` roda o build.
  - Antes do `ffprobe`, o worker confirma que o original existe (`getObjectSize`). Assim, "objeto ausente" é classificado como permanente sem depender da mensagem de erro do ffprobe.
  - Ajuste de tipo: o `update()` do TypeORM rejeita um `Record` em coluna `jsonb`, então o sucesso grava via `save()` da entidade.

### SI-03.8 — Reconciliação e varredura de uploads abandonados
- **Status:** completed
- **Tests:** 26 passing (`reconciliation.service.integration-spec.ts` 5 — inclui schedulers idempotentes; `abandoned-upload.sweeper.integration-spec.ts` 3; regressão `video.processor.spec.ts` 12, `video.processor.integration-spec.ts` 5, `worker.module.spec.ts` 1)
- **Observations:**
  - A reconciliação cobre também o caso de job `completed` com o vídeo ainda em `processing`: remove o job e re-adiciona, porque um `jobId` presente nos conjuntos `failed` ou `completed` bloqueia o `add`.
  - Os schedulers ficam no `VideoMaintenanceScheduler` (`OnApplicationBootstrap`, só no worker): `upsertJobScheduler` ×2 + reconciliação imediata no startup. No worker de dev o log mostrou `Startup reconciliation: {"enqueued":0,"retried":0,"untouched":0}`.
  - **Correção pós-teste:** o primeiro run passou, mas o BullMQ emitia "Unhandled error". Um job agendado (`sweep-abandoned-uploads`) rodava durante o `obliterate` do `beforeEach` da suíte do processor, e o worker não tinha listener de `error`. Correções: `@OnWorkerEvent('error')` no `VideoProcessor` (loga, útil também em produção para queda de conexão); na suíte do processor, os schedulers são removidos e a fila é drenada antes dos testes.
  - Helper `src/test/videos.ts` (`seedVideo`, `backdateVideo`; o `updated_at` é gerenciado pelo TypeORM, por isso o backdate é SQL bruto).
  - "Multipart abortado" é verificado por um PUT numa URL de parte do upload abortado, que retorna 404 (`NoSuchUpload`). Isso evitou adicionar `ListMultipartUploads` ao `StorageService` só para teste.

### SI-03.9 — Endpoints de leitura, streaming e download
- **Status:** completed
- **Tests:** 31 unit (`videos.service.spec.ts` + `content-disposition.util.spec.ts`), 10 integration (`videos.service.integration-spec.ts`, 4 novos com MinIO real: Range → 206, attachment, not-ready, não-dono), 7 e2e (`test/videos-playback.e2e-spec.ts`); regressão das suítes e2e de upload (21 no total) verde
- **Observations:**
  - `Content-Disposition` montado por `attachmentDisposition()` (RFC 6266/5987): `filename="..."` em ASCII seguro (aspas, barras e não-ASCII viram `_`) + `filename*=UTF-8''...` com o nome original. Evita header quebrado/injeção a partir de `original_file_name`, que é livre no upload.
  - TTL de 1h centralizado em `VIDEO_PLAYBACK.URL_TTL_SECONDS` (stream, download e thumbnail).
  - Corrigido bug latente de SI-03.7 em `test/jest-e2e.json`: `rootDir` é `test/`, então o setupFile precisa ser `<rootDir>/../src/test/jest-env.ts`. Antes da correção o Jest e2e abortava na validação de config ao rodar essa config.
  - O `ThrottlerGuard` global herdado da fase 02 (10 req/min por rota) também se aplica a `POST /videos`; o cenário 3.2 (20 rascunhos) reseta o throttler dentro do loop. Revisar o limite para rotas de vídeo é uma tarefa separada (fora do escopo).

### SI-03.10 — Verificação ponta a ponta, OpenAPI e documentação
- **Status:** completed
- **Tests:** 1 e2e (`test/videos-pipeline.e2e-spec.ts` — HTTP + MinIO + Valkey + worker in-process + FFmpeg reais; clipe 1280x720/4s chega a `ready`, thumbnail JPEG, stream 206, download attachment byte a byte igual ao original)
- **Observations:**
  - O clipe de teste cabe numa única parte (partes de 64 MiB); o caminho multipart com várias partes já é coberto pelas suítes de complete (SI-03.5). Gerar >64 MiB no e2e deixaria a suíte lenta sem ganho de cobertura.
  - O worker in-process remove os schedulers de manutenção no `beforeAll` (cobertos na própria suíte), igual à suíte de integração do processor.
  - `openapi.json` regenerado: 6 endpoints de `/videos` com 401/404/409/422 conforme o Error Catalog.
  - `CLAUDE.md` raiz: Message Queue = Valkey + BullMQ e tabela de containers. `nestjs-project/CLAUDE.md`: readiness checks (minio, valkey, video-worker), serviços, scripts do worker, seção Videos (módulos, endpoints, fluxo, config, por que dois endpoints de storage, gotchas) e a instrução de parar o `video-worker` antes da suíte completa.

## Final verification (2026-12-01)

- **Unit + integration:** `npm test -- --runInBand` → 40 suites, 249 tests passing
- **E2E:** `npm run test:e2e` → 7 suites, 74 tests passing
- **Types:** `npx tsc --noEmit` → exit 0
- **Lint:** `npm run lint` → 0 errors (23 warnings de `no-unsafe-argument`, configurada como `warn` no projeto)
- **Correções feitas durante a verificação:**
  - `test:e2e` não tinha `--runInBand` (o `nestjs-project/CLAUDE.md` já dizia que tinha). Com 7 suítes e2e rodando em paralelo no mesmo banco, apareciam violações de FK e de chave única. Adicionado ao script.
  - `migrations.integration-spec.ts` derrubava as tabelas em paralelo (`Promise.all` de `DROP ... CASCADE`). Com `videos` ligada por FK a `channels`, isso causava deadlock. Agora derruba uma por vez.
  - Lint herdado das fases 01/02 (160 erros) zerado: tipagem em vez de `any` nos specs de auth, channels, mail e filters, no helper `src/test/mailpit.ts` e em `createTestDataSource`; `channels.service.ts` passou a ler `code` e `detail` de `QueryFailedError.driverError`. `@typescript-eslint/unbound-method` foi desligada só nos arquivos de teste, como a documentação do typescript-eslint recomenda para mocks do Jest.

## Smoke test manual — upload grande em várias partes (2026-12-01)

Script avulso, não versionado, rodado no container `nestjs-api`. Ele sobe a `AppModule` no próprio processo, sem servidor HTTP e sem consumidor da fila, e usa a fila de dev `streamtube`. Por isso o processamento foi feito pelo container `video-worker` que já estava rodando.

- **Arquivo:** MPEG-4 de 1920x1080 e 60 s, com 212.279.655 bytes, gerado com FFmpeg.
- **`POST /videos`:** 4 partes de 64 MiB. As 4 foram enviadas direto ao MinIO pelas URLs presignadas, sem passar pela API, em cerca de 1 s.
- **`complete`:** respondeu 202. Em seguida o `video-worker` levou o vídeo a `ready` com `durationSeconds=60`, `1920x1080` e thumbnail JPEG (200, `image/jpeg`).
- **Stream:** um pedido com `Range` do último 1 KiB respondeu 206 com `Content-Range: bytes 212278631-212279654/212279655`, e os bytes batem com o original.
- **Download:** respondeu 200 com `attachment; filename="smoke-big.mp4"`, e os 212.279.655 bytes são idênticos ao original.
- **Limpeza:** usuário, canal, vídeo e objetos do storage removidos ao final.
