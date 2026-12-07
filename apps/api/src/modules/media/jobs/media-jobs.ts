import type { MediaProfile } from '@adsapp/shared';
import type { ImageRejectReason } from '../image-processor';
import type { ImageExtension } from '../media-keys';

export const MediaJob = {
  /** Check and resize one confirmed upload (the API waits for the result). */
  PROCESS: 'media.process',
  /** Daily: delete files no row points to, and abandoned uploads. */
  SWEEP: 'media.sweep',
} as const;

export interface ProcessJobData {
  /** `private/incoming/<key>.<ext>` */
  incomingKey: string;
  /** The image folder to create. */
  key: string;
  ext: ImageExtension;
  profile: MediaProfile;
}

export type ProcessJobResult =
  | { ok: true; width: number; height: number }
  | { ok: false; reason: ImageRejectReason; message: string };
