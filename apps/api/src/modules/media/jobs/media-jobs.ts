import type { MediaProfile } from '@adsapp/shared';
import type { ImageRejectReason } from '../image-processor';
import type { ImageExtension } from '../media-keys';

export const MediaJob = {
  /** Check and resize one confirmed upload (the API waits for the result). */
  PROCESS: 'media.process',
  /** Weekly (maintenance queue): delete files no row points to, and abandoned uploads. */
  SWEEP: 'media.sweep',
  /** One owner's folder, an hour after its images were saved (maintenance queue, LIM-10). */
  SWEEP_OWNER: 'media.sweep-owner',
} as const;

export interface SweepOwnerJobData {
  /** `shops/<shopId>/`, `events/<userId>/` or `reports/<userId>/`. */
  folder: string;
}

/** Owner sweeps wait this long, so the form that checked the images has saved them. */
export const SWEEP_OWNER_DELAY_MS = 60 * 60_000;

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
