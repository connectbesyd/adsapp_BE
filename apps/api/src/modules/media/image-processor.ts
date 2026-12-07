import {
  IMAGE_PROFILES,
  IMAGE_SIZE_NAMES,
  type ImageProfile,
  type ImageSizeName,
  MEDIA_LIMITS,
  type MediaProfile,
} from '@adsapp/shared';
import sharp from 'sharp';

// Small droplets: one libvips thread per image and no decoded-image cache.
sharp.concurrency(1);
sharp.cache(false);

/** Why an upload was refused; sent to the browser as MEDIA_INVALID `details.reason`. */
export type ImageRejectReason = 'missing' | 'not_image' | 'too_small' | 'too_large';

export class ImageRejected extends Error {
  constructor(
    readonly reason: ImageRejectReason,
    message: string,
  ) {
    super(message);
  }
}

export interface ImageVariant {
  size: ImageSizeName;
  data: Buffer;
  width: number;
  height: number;
}

export interface ProcessedImage {
  /** Upright size of the original. */
  width: number;
  height: number;
  variants: ImageVariant[];
}

const FORMATS = new Set(['jpeg', 'png', 'webp']);

/**
 * Turns an uploaded file into the profile's WebP sizes: refuses anything that
 * isn't a real JPEG, PNG or WebP (whatever its name or declared type), is
 * over `MEDIA_LIMITS.MAX_PIXELS` or below the profile's minimum; turns it
 * upright from the camera's rotation flag; never enlarges; and writes new
 * files, so EXIF (GPS, camera, date) and anything hidden in the upload are
 * dropped. Colours are converted to sRGB.
 *
 * `checkMinSize: false` is for re-processing images saved before these rules.
 */
export async function processImage(
  input: Buffer,
  profileName: MediaProfile,
  options: { checkMinSize?: boolean } = {},
): Promise<ProcessedImage> {
  const profile = IMAGE_PROFILES[profileName];
  let meta: sharp.Metadata;
  try {
    meta = await sharp(input).metadata();
  } catch {
    throw notImage();
  }
  if (!meta.format || !FORMATS.has(meta.format) || !meta.width || !meta.height) throw notImage();
  if (meta.width * meta.height > MEDIA_LIMITS.MAX_PIXELS) {
    throw new ImageRejected(
      'too_large',
      'This picture is too large. Please use a smaller photo (under 40 megapixels).',
    );
  }
  const width = meta.autoOrient?.width ?? meta.width;
  const height = meta.autoOrient?.height ?? meta.height;
  if (options.checkMinSize !== false) assertBigEnough(profile, width, height);

  try {
    // Decode once into the largest size, then make the smaller ones from it.
    const largest = profile.sizes.lg;
    const base = await sharp(input, { autoOrient: true, limitInputPixels: MEDIA_LIMITS.MAX_PIXELS })
      .resize(resizeBox(profile, largest, width, height))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const raw = { width: base.info.width, height: base.info.height, channels: 4 as const };
    const variants: ImageVariant[] = [];
    for (const size of IMAGE_SIZE_NAMES) {
      const box = resizeBox(profile, profile.sizes[size], raw.width, raw.height);
      const out = await sharp(base.data, { raw })
        .resize(box)
        .webp({
          quality: profile.quality,
          alphaQuality: 100,
          smartSubsample: profile.quality >= 85,
          effort: 4,
        })
        .toBuffer({ resolveWithObject: true });
      variants.push({ size, data: out.data, width: out.info.width, height: out.info.height });
    }
    return { width, height, variants };
  } catch (error) {
    // The header read fine but libvips refused the pixels (corrupt or cut-off file).
    throw Object.assign(notImage(), { cause: error });
  }
}

/** The resize for one size: never larger than the source. */
function resizeBox(
  profile: ImageProfile,
  target: { width: number; height?: number },
  srcWidth: number,
  srcHeight: number,
): sharp.ResizeOptions {
  if (profile.fit === 'cover' && target.height) {
    const aspect = target.width / target.height;
    // The biggest middle crop of that shape, then scale it down to at most the target.
    const cropWidth = srcWidth / srcHeight > aspect ? Math.round(srcHeight * aspect) : srcWidth;
    const width = Math.max(1, Math.min(target.width, cropWidth));
    const height = Math.max(1, Math.round(width / aspect));
    return { width, height, fit: 'cover', position: 'centre' };
  }
  return {
    width: target.width,
    height: target.width * 2,
    fit: 'inside',
    withoutEnlargement: true,
  };
}

function assertBigEnough(profile: ImageProfile, width: number, height: number): void {
  if (profile.minShortSide && Math.min(width, height) < profile.minShortSide) {
    throw new ImageRejected(
      'too_small',
      `This picture is too small. Use one at least ${profile.minShortSide} pixels on each side.`,
    );
  }
  if (profile.fit === 'cover' && profile.minWidth && profile.minHeight) {
    const aspect = profile.sizes.lg.width / (profile.sizes.lg.height ?? profile.sizes.lg.width);
    // What is left after cropping to the shape must still be big enough.
    const cropWidth = width / height > aspect ? height * aspect : width;
    const cropHeight = cropWidth / aspect;
    if (cropWidth < profile.minWidth || cropHeight < profile.minHeight - 1) {
      throw new ImageRejected(
        'too_small',
        `This picture is too small. Use one at least ${profile.minWidth} × ${profile.minHeight} pixels.`,
      );
    }
  }
}

function notImage(): ImageRejected {
  return new ImageRejected(
    'not_image',
    'This file is not a photo we can use. Please upload a JPG, PNG or WebP picture.',
  );
}
