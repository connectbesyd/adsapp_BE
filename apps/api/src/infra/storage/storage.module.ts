import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Global, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Env } from '../../config/env.schema';

/** How long a pre-signed upload URL stays valid. */
export const UPLOAD_URL_TTL_SECONDS = 10 * 60;

export interface PresignedPut {
  uploadUrl: string;
  /** Headers the browser must send with the PUT (they are part of the signature). */
  headers: Record<string, string>;
  expiresIn: number;
}

/**
 * Object storage over the S3 API: DigitalOcean Spaces in production,
 * SeaweedFS locally. Files never stream through the API: the browser PUTs
 * them to a pre-signed URL, and pages render them through `publicUrl()` (CDN).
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

  /** Public (CDN) URL of a stored file. */
  publicUrl(key: string): string {
    return `${this.publicBase}/${key}`;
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
