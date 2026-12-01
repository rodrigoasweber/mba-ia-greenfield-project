import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutBucketCorsCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import storageConfig from '../config/storage.config';
import {
  STORAGE_BUCKET_CORS,
  STORAGE_NOT_FOUND_ERRORS,
  STORAGE_REJECTED_UPLOAD_ERRORS,
} from './storage.constants';
import {
  StorageObjectNotFoundError,
  StorageUploadRejectedError,
} from './storage.errors';

export type PresignAudience = 'public' | 'internal';

export interface PresignedPart {
  partNumber: number;
  url: string;
}

export interface CompletedUploadPart {
  partNumber: number;
  eTag: string;
}

export interface PresignGetOptions {
  audience: PresignAudience;
  expiresIn: number;
  responseContentType?: string;
  responseContentDisposition?: string;
}

const errorName = (error: unknown): string | undefined =>
  error instanceof S3ServiceException ? error.name : undefined;

const isOneOf = (error: unknown, names: readonly string[]): boolean => {
  const name = errorName(error);
  return name !== undefined && names.includes(name);
};

@Injectable()
export class StorageService implements OnModuleInit {
  private readonly logger = new Logger(StorageService.name);
  /** Talks to the Compose-internal endpoint: API operations + worker input. */
  private readonly internalClient: S3Client;
  /** Only signs URLs handed to clients — the signature is bound to the host. */
  private readonly publicClient: S3Client;
  private readonly bucket: string;

  constructor(
    @Inject(storageConfig.KEY)
    config: ConfigType<typeof storageConfig>,
  ) {
    const base = {
      region: config.region,
      forcePathStyle: true,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    };
    this.internalClient = new S3Client({ ...base, endpoint: config.endpoint });
    this.publicClient = new S3Client({
      ...base,
      endpoint: config.publicEndpoint,
    });
    this.bucket = config.bucket;
  }

  async onModuleInit(): Promise<void> {
    await this.ensureBucket();
  }

  /** Creates the private bucket when missing and applies CORS where supported. */
  async ensureBucket(): Promise<void> {
    try {
      await this.internalClient.send(
        new HeadBucketCommand({ Bucket: this.bucket }),
      );
    } catch (error) {
      if (!isOneOf(error, ['NotFound', 'NoSuchBucket'])) throw error;
      try {
        await this.internalClient.send(
          new CreateBucketCommand({ Bucket: this.bucket }),
        );
      } catch (createError) {
        // Another process created it concurrently.
        if (
          !isOneOf(createError, [
            'BucketAlreadyOwnedByYou',
            'BucketAlreadyExists',
          ])
        ) {
          throw createError;
        }
      }
    }

    try {
      await this.internalClient.send(
        new PutBucketCorsCommand({
          Bucket: this.bucket,
          CORSConfiguration: {
            CORSRules: [
              {
                AllowedOrigins: [...STORAGE_BUCKET_CORS.AllowedOrigins],
                AllowedMethods: [...STORAGE_BUCKET_CORS.AllowedMethods],
                AllowedHeaders: [...STORAGE_BUCKET_CORS.AllowedHeaders],
                ExposeHeaders: [...STORAGE_BUCKET_CORS.ExposeHeaders],
              },
            ],
          },
        }),
      );
    } catch (error) {
      // MinIO OSS only supports server-wide CORS (MINIO_API_CORS_ALLOW_ORIGIN).
      if (!isOneOf(error, ['NotImplemented'])) throw error;
      this.logger.log(
        'Bucket CORS not supported by storage; relying on server-wide CORS',
      );
    }
  }

  async createMultipartUpload(
    key: string,
    contentType: string,
  ): Promise<string> {
    const result = await this.internalClient.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
      }),
    );
    if (!result.UploadId) {
      throw new Error(`Storage returned no UploadId for ${key}`);
    }
    return result.UploadId;
  }

  async presignUploadParts(
    key: string,
    uploadId: string,
    partNumbers: number[],
    expiresIn: number,
  ): Promise<PresignedPart[]> {
    return Promise.all(
      partNumbers.map(async (partNumber) => ({
        partNumber,
        url: await getSignedUrl(
          this.publicClient,
          new UploadPartCommand({
            Bucket: this.bucket,
            Key: key,
            UploadId: uploadId,
            PartNumber: partNumber,
          }),
          { expiresIn },
        ),
      })),
    );
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: CompletedUploadPart[],
  ): Promise<void> {
    const ordered = [...parts]
      .sort((a, b) => a.partNumber - b.partNumber)
      .map((part) => ({ PartNumber: part.partNumber, ETag: part.eTag }));
    try {
      await this.internalClient.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: { Parts: ordered },
        }),
      );
    } catch (error) {
      if (isOneOf(error, STORAGE_REJECTED_UPLOAD_ERRORS)) {
        throw new StorageUploadRejectedError(
          errorName(error) ?? 'Unknown',
          (error as Error).message,
        );
      }
      throw error;
    }
  }

  /** Idempotent: aborting an unknown/already-aborted upload is a no-op. */
  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    try {
      await this.internalClient.send(
        new AbortMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
        }),
      );
    } catch (error) {
      if (!isOneOf(error, ['NoSuchUpload'])) throw error;
    }
  }

  async getObjectSize(key: string): Promise<number> {
    try {
      const result = await this.internalClient.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return result.ContentLength ?? 0;
    } catch (error) {
      if (isOneOf(error, STORAGE_NOT_FOUND_ERRORS)) {
        throw new StorageObjectNotFoundError(key);
      }
      throw error;
    }
  }

  async deleteObject(key: string): Promise<void> {
    await this.internalClient.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    );
  }

  async putObject(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<void> {
    await this.internalClient.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  async presignGetObject(
    key: string,
    options: PresignGetOptions,
  ): Promise<string> {
    const client =
      options.audience === 'public' ? this.publicClient : this.internalClient;
    return getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentType: options.responseContentType,
        ResponseContentDisposition: options.responseContentDisposition,
      }),
      { expiresIn: options.expiresIn },
    );
  }
}
