import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Media } from '@adsapp/shared';
import { Global, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Env } from '../../config/env.schema';
import { mediaFromBase } from './media-url';

/** How long a pre-signed upload URL stays valid. */
export const UPLOAD_URL_TTL_SECONDS = 10 * 60;

export interface StoredObject {
  key: string;
  size: number;
  lastModified: Date;
}

export interface PresignedPut {
  uploadUrl: string;
  /** Headers the browser must send with the PUT (they are part of the signature). */
  headers: Record<string, string>;
  expiresIn: number;
}

/**
 * Object storage over the S3 API: DigitalOcean Spaces in production,
 * SeaweedFS locally. Files never stream through the API: the browser PUTs
 * them to a pre-signed URL, the worker reads and writes images
 * (`getObject`/`putObject`), and pages render them through `media()` (CDN).
 */
@Injectable()
export class StorageService implements OnApplicationShutdown {
  private readonly s3: S3Client;
  private readonly bucket: string;
  private readonly publicBase: string;

  constructor(config: ConfigService<Env, true>) {
    const endpoint = config.get('S3_ENDPOINT', { infer: true });
    this.bucket = config.get('S3_BUCKET', { infer: true });
    this.s3 = new S3Client({
      endpoint,
      region: config.get('S3_REGION', { infer: true }),
      forcePathStyle: config.get('S3_FORCE_PATH_STYLE', { infer: true }),
      // Otherwise the SDK signs a CRC32 of the *empty* body into pre-signed URLs,
      // and Spaces/SeaweedFS reject the real file with BadDigest.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: {
        accessKeyId: config.get('S3_ACCESS_KEY', { infer: true }),
        secretAccessKey: config.get('S3_SECRET_KEY', { infer: true }),
      },
    });
    const cdn = config.get('MEDIA_CDN_URL', { infer: true });
    this.publicBase = (cdn ?? `${endpoint}/${this.bucket}`).replace(/\/+$/, '');
  }

  /**
   * A URL the browser PUTs exactly one file to. Content type and length are
   * signed, so the upload must match what the client declared.
   */
  async presignPut(key: string, contentType: string, size: number): Promise<PresignedPut> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: contentType,
      ContentLength: size,
      ACL: 'public-read',
    });
    // The ACL travels in the signed query string; type and length are signed headers.
    const uploadUrl = await getSignedUrl(this.s3, command, {
      expiresIn: UPLOAD_URL_TTL_SECONDS,
      signableHeaders: new Set(['content-type', 'content-length']),
    });
    return {
      uploadUrl,
      headers: { 'Content-Type': contentType },
      expiresIn: UPLOAD_URL_TTL_SECONDS,
    };
  }

  /**
   * Like presignPut, but the file stays private (no public-read ACL): only
   * `presignGet` links can open it. Keys start with `private/`.
   */
  async presignPutPrivate(key: string, contentType: string, size: number): Promise<PresignedPut> {
    if (!key.startsWith('private/')) throw new Error(`Private keys start with private/: ${key}`);
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: contentType,
      ContentLength: size,
    });
    const uploadUrl = await getSignedUrl(this.s3, command, {
      expiresIn: UPLOAD_URL_TTL_SECONDS,
      signableHeaders: new Set(['content-type', 'content-length']),
    });
    return {
      uploadUrl,
      headers: { 'Content-Type': contentType },
      expiresIn: UPLOAD_URL_TTL_SECONDS,
    };
  }

  /** A short-lived signed link to read one (private) file. */
  presignGet(key: string, expiresIn: number): Promise<string> {
    return getSignedUrl(this.s3, new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
      expiresIn,
    });
  }

  /** Whether the file was uploaded. */
  async exists(key: string): Promise<boolean> {
    try {
      await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return true;
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata
        ?.httpStatusCode;
      if (status === 404 || status === 403) return false;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  /**
   * Deletes up to 1,000 files in one request (S3 DeleteObjects; audit LIM-10).
   * Returns the keys that could not be deleted.
   */
  async deleteMany(keys: readonly string[]): Promise<string[]> {
    if (keys.length === 0) return [];
    if (keys.length > 1000) throw new Error('deleteMany takes at most 1,000 keys');
    const out = await this.s3.send(
      new DeleteObjectsCommand({
        Bucket: this.bucket,
        Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
      }),
    );
    return (out.Errors ?? []).flatMap((e) => (e.Key ? [e.Key] : []));
  }

  /** Size of a stored file, or null when there is none. */
  async size(key: string): Promise<number | null> {
    try {
      const head = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return head.ContentLength ?? 0;
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata
        ?.httpStatusCode;
      if (status === 404 || status === 403) return null;
      throw error;
    }
  }

  /** Reads a whole file (worker only: images up to the upload limit). */
  async getObject(key: string): Promise<Buffer> {
    const out = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    if (!out.Body) throw new Error(`Empty body for ${key}`);
    return Buffer.from(await out.Body.transformToByteArray());
  }

  /** Writes a file from the server (worker). Public files get the CDN cache header given. */
  async putObject(
    key: string,
    body: Buffer,
    options: { contentType: string; public: boolean; cacheControl?: string },
  ): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: options.contentType,
        CacheControl: options.cacheControl,
        ...(options.public ? { ACL: 'public-read' as const } : {}),
      }),
    );
  }

  /** Every file under a prefix, a page (≤ 1,000) at a time. */
  async *list(prefix: string): AsyncGenerator<StoredObject[]> {
    let token: string | undefined;
    do {
      const page = await this.s3.send(
        new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }),
      );
      yield (page.Contents ?? []).flatMap((o) =>
        o.Key
          ? [{ key: o.Key, size: o.Size ?? 0, lastModified: o.LastModified ?? new Date(0) }]
          : [],
      );
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }

  /** Public (CDN) URL of a stored file. Images: use `media()`, which picks the WebP size. */
  publicUrl(key: string): string {
    return `${this.publicBase}/${key}`;
  }

  /** `{ key, url, sizes }` of a stored image key (new WebP folders and older single files). */
  media(key: string): Media {
    return mediaFromBase(this.publicBase, key);
  }

  /** Like `media()`, for nullable columns. */
  mediaOrNull(key: string | null | undefined): Media | null {
    return key ? this.media(key) : null;
  }

  onApplicationShutdown(): void {
    this.s3.destroy();
  }
}

@Global()
@Module({
  providers: [StorageService],
  exports: [StorageService],
})
export class StorageModule {}
