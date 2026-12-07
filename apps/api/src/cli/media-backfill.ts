/**
 * One-time: turns images saved before WebP sizes existed (single files like
 * `shops/<id>/photo/<uuid>.jpg`) into the new form — upright, no hidden data
 * (GPS), WebP sizes at `<key>/{sm,md,lg}.webp`, the original kept privately —
 * and points the rows at the new key. The old files are left for the daily
 * sweep, which deletes them a day later once nothing points to them.
 *
 *   pnpm --filter api media:backfill                       (local: builds, then runs dist/)
 *   MEDIA_BACKFILL_DRY_RUN=yes pnpm --filter api media:backfill   (list only)
 *   In the production image: node dist/cli/media-backfill.js
 *
 * Safe to run again: images already converted are skipped, and a picture that
 * can't be read is logged and left as it is.
 */
import { Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { profileOfImageKey } from '@adsapp/shared';
import { AppConfigModule } from '../config/config.module';
import { PrismaModule } from '../infra/prisma/prisma.module';
import { PrismaService } from '../infra/prisma/prisma.service';
import { imageVariantKey, isLegacyImageKey } from '../infra/storage/media-url';
import { StorageModule, StorageService } from '../infra/storage/storage.module';
import { ImageRejected, processImage } from '../modules/media/image-processor';
import { type ImageExtension, originalKey, EXTENSION_TYPES } from '../modules/media/media-keys';
import { MediaProcessService } from '../modules/media/jobs/media-process.service';

const logger = new Logger('media:backfill');

@Module({
  imports: [AppConfigModule, PrismaModule, StorageModule],
  providers: [MediaProcessService],
})
class BackfillModule {}

/** One image column: its saved keys, and how to point rows from an old key to a new one. */
interface Column {
  name: string;
  keys(): Promise<string[]>;
  replace(oldKey: string, newKey: string): Promise<void>;
}

function columns(prisma: PrismaService): Column[] {
  return [
    {
      name: 'shops.logo',
      keys: async () =>
        (await prisma.shop.findMany({ select: { logo: true } })).flatMap((r) => r.logo ?? []),
      replace: async (o, n) =>
        void (await prisma.shop.updateMany({ where: { logo: o }, data: { logo: n } })),
    },
    {
      name: 'shops.signboard_photo',
      keys: async () =>
        (await prisma.shop.findMany({ select: { signboardPhoto: true } })).flatMap(
          (r) => r.signboardPhoto ?? [],
        ),
      replace: async (o, n) =>
        void (await prisma.shop.updateMany({
          where: { signboardPhoto: o },
          data: { signboardPhoto: n },
        })),
    },
    {
      name: 'shops.banner_image',
      keys: async () =>
        (await prisma.shop.findMany({ select: { bannerImage: true } })).flatMap(
          (r) => r.bannerImage ?? [],
        ),
      replace: async (o, n) =>
        void (await prisma.shop.updateMany({
          where: { bannerImage: o },
          data: { bannerImage: n },
        })),
    },
    {
      name: 'shops.photos',
      keys: async () =>
        (await prisma.shop.findMany({ select: { photos: true } })).flatMap((r) => r.photos),
      replace: async (o, n) => {
        const rows = await prisma.shop.findMany({
          where: { photos: { has: o } },
          select: { id: true, photos: true },
        });
        for (const r of rows) {
          await prisma.shop.update({ where: { id: r.id }, data: { photos: swap(r.photos, o, n) } });
        }
      },
    },
    {
      name: 'items.photo',
      keys: async () =>
        (await prisma.item.findMany({ select: { photo: true } })).flatMap((r) => r.photo ?? []),
      replace: async (o, n) =>
        void (await prisma.item.updateMany({ where: { photo: o }, data: { photo: n } })),
    },
    {
      name: 'offers.images',
      keys: async () =>
        (await prisma.offer.findMany({ select: { images: true } })).flatMap((r) => r.images),
      replace: async (o, n) => {
        const rows = await prisma.offer.findMany({
          where: { images: { has: o } },
          select: { id: true, images: true },
        });
        for (const r of rows) {
          await prisma.offer.update({
            where: { id: r.id },
            data: { images: swap(r.images, o, n) },
          });
        }
      },
    },
    {
      name: 'banners.image',
      keys: async () =>
        (await prisma.banner.findMany({ select: { image: true } })).map((r) => r.image),
      replace: async (o, n) =>
        void (await prisma.banner.updateMany({ where: { image: o }, data: { image: n } })),
    },
    {
      name: 'local_events.images',
      keys: async () =>
        (await prisma.localEvent.findMany({ select: { images: true } })).flatMap((r) => r.images),
      replace: async (o, n) => {
        const rows = await prisma.localEvent.findMany({
          where: { images: { has: o } },
          select: { id: true, images: true },
        });
        for (const r of rows) {
          await prisma.localEvent.update({
            where: { id: r.id },
            data: { images: swap(r.images, o, n) },
          });
        }
      },
    },
    {
      name: 'reports.photo',
      keys: async () =>
        (await prisma.report.findMany({ select: { photo: true } })).flatMap((r) => r.photo ?? []),
      replace: async (o, n) =>
        void (await prisma.report.updateMany({ where: { photo: o }, data: { photo: n } })),
    },
    {
      name: 'reel_requests.images',
      keys: async () =>
        (await prisma.reelRequest.findMany({ select: { images: true } })).flatMap((r) => r.images),
      replace: async (o, n) => {
        const rows = await prisma.reelRequest.findMany({
          where: { images: { has: o } },
          select: { id: true, images: true },
        });
        for (const r of rows) {
          await prisma.reelRequest.update({
            where: { id: r.id },
            data: { images: swap(r.images, o, n) },
          });
        }
      },
    },
  ];
}

const swap = (keys: string[], o: string, n: string) => keys.map((k) => (k === o ? n : k));

async function main(): Promise<void> {
  const dryRun = process.env.MEDIA_BACKFILL_DRY_RUN === 'yes';
  const app = await NestFactory.createApplicationContext(BackfillModule, {
    logger: ['error', 'warn', 'log'],
  });
  const prisma = app.get(PrismaService);
  const storage = app.get(StorageService);
  const processing = app.get(MediaProcessService);
  const done = new Map<string, string>();
  let converted = 0;
  let skipped = 0;

  try {
    for (const column of columns(prisma)) {
      const keys = [...new Set(await column.keys())].filter(isLegacyImageKey);
      logger.log(`${column.name}: ${keys.length} old image(s)`);
      for (const oldKey of keys) {
        const profile = profileOfImageKey(oldKey);
        if (!profile) {
          logger.warn(`Skipped ${oldKey}: unknown place`);
          skipped += 1;
          continue;
        }
        const ext = /\.(jpe?g|png|webp)$/i
          .exec(oldKey)![1]!
          .toLowerCase()
          .replace('jpeg', 'jpg') as ImageExtension;
        const newKey = oldKey.replace(/\.(?:jpe?g|png|webp)$/i, '');
        if (dryRun) {
          logger.log(`Would convert ${oldKey} → ${newKey} (${profile})`);
          continue;
        }
        if (!done.has(oldKey) && !(await storage.exists(imageVariantKey(newKey, 'md')))) {
          if (!(await storage.exists(oldKey))) {
            logger.warn(`Skipped ${oldKey}: file missing`);
            skipped += 1;
            continue;
          }
          const input = await storage.getObject(oldKey);
          try {
            const image = await processImage(input, profile, { checkMinSize: false });
            await processing.save(newKey, image.variants);
          } catch (error) {
            if (!(error instanceof ImageRejected)) throw error;
            logger.warn(`Skipped ${oldKey}: ${error.reason}`);
            skipped += 1;
            continue;
          }
          await storage.putObject(originalKey(newKey, ext), input, {
            contentType: EXTENSION_TYPES[ext],
            public: false,
          });
        }
        done.set(oldKey, newKey);
        await column.replace(oldKey, newKey);
        converted += 1;
      }
    }
    logger.log(
      dryRun ? 'Dry run: nothing changed.' : `Done: ${converted} converted, ${skipped} skipped.`,
    );
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    logger.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.exit(1);
  });
}
