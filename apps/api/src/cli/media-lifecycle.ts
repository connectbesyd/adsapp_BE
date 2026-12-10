// Sets the media bucket's lifecycle rules: uploads that were never confirmed
// (`private/incoming/`) expire after 1 day (audit LIM-10), private originals of
// processed photos (`private/originals/`) after MEDIA_LIMITS.ORIGINAL_KEEP_DAYS
// (30, audit OE-4), and unfinished multipart uploads are cleaned up after
// 1 day. Safe to run again: it replaces the bucket's lifecycle rules with
// exactly these.
//
//   pnpm --filter api media:lifecycle          # apply
//   pnpm --filter api media:lifecycle --show   # print the current rules only
//   In the production image: node dist/cli/media-lifecycle.js
//
// Reads S3_* from the environment (or .env). DigitalOcean Spaces supports
// these rules; SeaweedFS (local) may not, which is fine: the weekly sweep
// deletes old uploads too.
import path from 'node:path';
import {
  GetBucketLifecycleConfigurationCommand,
  PutBucketLifecycleConfigurationCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { MEDIA_LIMITS } from '@adsapp/shared';
import { config as loadEnv } from 'dotenv';
import { INCOMING_PREFIX, ORIGINALS_PREFIX } from '../modules/media/media-keys';

loadEnv({ path: path.resolve(process.cwd(), '.env'), quiet: true });
loadEnv({ path: path.resolve(process.cwd(), '../../.env'), quiet: true });

export const LIFECYCLE_RULES = [
  {
    ID: 'expire-unconfirmed-uploads',
    Status: 'Enabled' as const,
    Filter: { Prefix: INCOMING_PREFIX },
    Expiration: { Days: 1 },
  },
  {
    ID: 'expire-originals',
    Status: 'Enabled' as const,
    Filter: { Prefix: ORIGINALS_PREFIX },
    Expiration: { Days: MEDIA_LIMITS.ORIGINAL_KEEP_DAYS },
  },
  {
    ID: 'abort-unfinished-multipart',
    Status: 'Enabled' as const,
    Filter: { Prefix: '' },
    AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
  },
];

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

async function main(): Promise<void> {
  const bucket = process.env.S3_BUCKET ?? 'adsapp-media';
  const s3 = new S3Client({
    endpoint: required('S3_ENDPOINT'),
    region: process.env.S3_REGION ?? 'blr1',
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
    credentials: {
      accessKeyId: required('S3_ACCESS_KEY'),
      secretAccessKey: required('S3_SECRET_KEY'),
    },
  });
  if (!process.argv.includes('--show')) {
    await s3.send(
      new PutBucketLifecycleConfigurationCommand({
        Bucket: bucket,
        LifecycleConfiguration: { Rules: LIFECYCLE_RULES },
      }),
    );
    console.log(`Lifecycle rules set on ${bucket}.`);
  }
  const current = await s3.send(new GetBucketLifecycleConfigurationCommand({ Bucket: bucket }));
  console.log(JSON.stringify(current.Rules ?? [], null, 2));
  s3.destroy();
}

main().catch((error: unknown) => {
  console.error((error as Error).message);
  process.exit(1);
});
