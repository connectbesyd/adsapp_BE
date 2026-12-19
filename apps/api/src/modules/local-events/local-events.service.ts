import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  EVENT_LIMITS,
  type eventInputSchema,
  type eventUploadSchema,
  type MyEvent,
  type MyEventList,
  OFFER_PHOTOS,
  type UploadTicket,
  type UserRole,
  type Media,
  MediaProfile,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { SettingsService } from '../../common/settings/settings.service';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { StorageService } from '../../infra/storage/storage.module';
import { hasVerifiedPhone, phoneNotVerified } from '../auth/verified-phone';
import { assertInIndia } from '../places/places.service';
import {
  eventPhotoPrefix,
  myEventInclude,
  type MyEventRow,
  toMyEvent,
} from './local-events.mapper';
import { MediaService } from '../media/media.service';

type EventInput = z.output<typeof eventInputSchema>;
type UploadInput = z.output<typeof eventUploadSchema>;
type Db = PrismaService | Prisma.TransactionClient;
type LatLng = { lat: number; lng: number };

const DAY_MS = 86_400_000;
/** Photo uploads per person per hour. */
const UPLOAD_LIMIT = { limit: 30, windowSeconds: 3600 };

const notFound = () => new AppError(ErrorCode.NOT_FOUND, 'Event not found.', HttpStatus.NOT_FOUND);
const photoRequired = () =>
  new AppError(
    ErrorCode.EVENT_IMAGE_REQUIRED,
    `Add at least ${OFFER_PHOTOS.MIN} photo to the event (up to ${OFFER_PHOTOS.MAX}).`,
    HttpStatus.UNPROCESSABLE_ENTITY,
    { field: 'images' },
  );
const stateInvalid = (state: string, message: string) =>
  new AppError(ErrorCode.EVENT_STATE_INVALID, message, HttpStatus.CONFLICT, { state });

/**
 * Posting local events (U-31, U-32). Logged-in end users and shop owners (the
 * controller keeps staff out) save a draft with 1 to 3 photos, a place inside
 * a place in India and dates that end within the admin's limit (default 30
 * days). Paying makes it live (BillingModule's event checkout). Once paid,
 * the title, description and photos can change, but the dates and the place
 * can't (EVENT_LOCKED). Deleting is always allowed and never refunds.
 */
@Injectable()
export class LocalEventsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly rateLimit: RateLimitService,
    private readonly settings: SettingsService,
    private readonly media: MediaService,
  ) {}

  /** A pre-signed PUT for one event photo (`events/<userId>/…`); then `confirmUpload`. */
  async upload(userId: string, input: UploadInput): Promise<UploadTicket> {
    await this.assertMayPost(userId);
    await this.rateLimit.consume(
      `event-upload:${userId}`,
      UPLOAD_LIMIT.limit,
      UPLOAD_LIMIT.windowSeconds,
      'Too many uploads. Please try again later.',
    );
    return this.media.ticket(eventPhotoPrefix(userId), input.contentType, input.size);
  }

  /** Checks and resizes an uploaded event photo; returns the key to send in `images`. */
  confirmUpload(userId: string, key: string): Promise<Media> {
    return this.media.confirm(`user:${userId}`, key, eventPhotoPrefix(userId), MediaProfile.EVENT);
  }

  async create(user: { id: string; role: UserRole }, input: EventInput): Promise<MyEvent> {
    await this.assertMayPost(user.id);
    await this.rateLimit.consume(
      `event-draft:${user.id}`,
      EVENT_LIMITS.DRAFTS_PER_DAY,
      DAY_MS / 1000,
      'You started many events today. Please try again tomorrow.',
    );
    await this.assertPhotos(user.id, input.images);
    await this.assertDates(input.endsAt);
    assertInIndia(input.location);
    const shopId = input.tagMyShop ? await this.ownShopId(user) : null;

    const id = await this.prisma.$transaction(async (tx) => {
      const row = await tx.localEvent.create({
        data: {
          userId: user.id,
          shopId,
          title: input.title,
          description: input.description,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          placeName: input.placeName,
          category: input.category,
          images: input.images,
        },
        select: { id: true },
      });
      await setLocation(tx, row.id, input.location);
      return row.id;
    });
    return this.get(user.id, id);
  }

  /**
   * Replaces the event. A draft can change anything; a paid event only its
   * title, description, photos and type. A removed event can't be edited.
   */
  async replace(
    user: { id: string; role: UserRole },
    id: string,
    input: EventInput,
  ): Promise<MyEvent> {
    // Ownership first: someone else's event is 404, never a photo error (TEST-13).
    const current = await this.load(this.prisma, user.id, id);
    await this.assertPhotos(user.id, input.images);
    if (current.status === 'removed') {
      throw stateInvalid('removed', 'Adsapp removed this event, so it can no longer be edited.');
    }
    const shopId = input.tagMyShop ? await this.ownShopId(user) : null;

    if (current.status !== 'draft') {
      const location = (await locationsOf(this.prisma, [id])).get(id) ?? null;
      const changed = lockedChanges(current, location, input, shopId);
      if (changed.length > 0) {
        throw new AppError(
          ErrorCode.EVENT_LOCKED,
          'This event is paid for, so its date, time and place can no longer change.',
          HttpStatus.CONFLICT,
          { fields: changed },
        );
      }
      await this.prisma.localEvent.update({
        where: { id },
        data: {
          title: input.title,
          description: input.description,
          images: input.images,
          category: input.category,
        },
      });
      return this.get(user.id, id);
    }

    await this.assertDates(input.endsAt);
    assertInIndia(input.location);
    await this.prisma.$transaction(async (tx) => {
      // Conditional, so a payment that lands meanwhile can't be overwritten.
      const { count } = await tx.localEvent.updateMany({
        where: { id, userId: user.id, status: 'draft' },
        data: {
          shopId,
          title: input.title,
          description: input.description,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          placeName: input.placeName,
          category: input.category,
          images: input.images,
        },
      });
      if (count === 0) throw stateInvalid('live', 'This event was just paid for. Reload it.');
      await setLocation(tx, id, input.location);
    });
    return this.get(user.id, id);
  }

  /** Deletes the event and its likes. Never refunds; the payment record stays for GST. */
  async remove(userId: string, id: string): Promise<void> {
    const { count } = await this.prisma.localEvent.deleteMany({ where: { id, userId } });
    if (count === 0) throw notFound();
  }

  /** The poster's events (U-32), newest first. */
  async mine(userId: string): Promise<MyEventList> {
    const rows = await this.prisma.localEvent.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: myEventInclude,
    });
    const locations = await locationsOf(
      this.prisma,
      rows.map((r) => r.id),
    );
    return { events: rows.map((r) => this.view(r, locations.get(r.id) ?? null)) };
  }

  async get(userId: string, id: string): Promise<MyEvent> {
    const row = await this.load(this.prisma, userId, id);
    const locations = await locationsOf(this.prisma, [id]);
    return this.view(row, locations.get(id) ?? null);
  }

  /**
   * The event must end in the future and at most `eventMaxDays` (A-09)
   * from now. Checked on every draft save and again at checkout.
   */
  async assertDates(endsAt: Date, now = new Date()): Promise<void> {
    const { eventMaxDays } = await this.settings.get();
    if (endsAt <= now || endsAt.getTime() > now.getTime() + eventMaxDays * DAY_MS) {
      throw new AppError(
        ErrorCode.EVENT_DATES_INVALID,
        `The event must end in the future and within ${eventMaxDays} days.`,
        HttpStatus.UNPROCESSABLE_ENTITY,
        { field: 'endsAt', maxDays: eventMaxDays },
      );
    }
  }

  /**
   * A manager may have stopped this account from posting events (A-11b), and
   * posting needs a phone verified by a WhatsApp code (16 Dec 2026). Checked
   * on photo upload, create and checkout.
   */
  async assertMayPost(userId: string): Promise<void> {
    const row = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { canPostEvents: true, phone: true, phoneVerifiedAt: true },
    });
    if (!row?.canPostEvents) {
      throw new AppError(
        ErrorCode.EVENT_POSTING_BLOCKED,
        'Adsapp stopped this account from posting events. Contact support if you think this is a mistake.',
        HttpStatus.FORBIDDEN,
      );
    }
    if (!hasVerifiedPhone(row)) throw phoneNotVerified();
  }

  private async assertPhotos(userId: string, images: string[]): Promise<void> {
    if (images.length < OFFER_PHOTOS.MIN) throw photoRequired();
    await this.media.assertImages(eventPhotoPrefix(userId), images, 'images');
  }

  /** The owner's own shop; only owners can tag one. */
  private async ownShopId(user: { id: string; role: UserRole }): Promise<string> {
    const shop =
      user.role === 'owner'
        ? await this.prisma.shop.findUnique({ where: { ownerId: user.id }, select: { id: true } })
        : null;
    if (!shop) {
      throw new AppError(
        ErrorCode.VALIDATION_FAILED,
        'Only shop owners can show an event on their shop page.',
        HttpStatus.BAD_REQUEST,
        { issues: [{ path: 'tagMyShop', message: 'You have no shop on Adsapp' }] },
      );
    }
    return shop.id;
  }

  private async load(db: Db, userId: string, id: string): Promise<MyEventRow> {
    const row = await db.localEvent.findFirst({ where: { id, userId }, include: myEventInclude });
    if (!row) throw notFound();
    return row;
  }

  private view(row: MyEventRow, location: LatLng | null): MyEvent {
    return toMyEvent(row, location, (k) => this.storage.media(k));
  }
}

async function setLocation(db: Db, id: string, p: LatLng): Promise<void> {
  await db.$executeRaw`
    UPDATE local_events
    SET location = ST_SetSRID(ST_MakePoint(${p.lng}, ${p.lat}), 4326)::geography
    WHERE id = ${id}::uuid`;
}

export async function locationsOf(db: Db, ids: string[]): Promise<Map<string, LatLng>> {
  if (ids.length === 0) return new Map();
  const rows = await db.$queryRaw<{ id: string; lat: number; lng: number }[]>`
    SELECT id, ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng
    FROM local_events WHERE id = ANY(${ids}::uuid[]) AND location IS NOT NULL`;
  return new Map(rows.map((r) => [r.id, { lat: r.lat, lng: r.lng }]));
}

/** Which of the fields fixed by payment the input would change (U-32). */
export function lockedChanges(
  current: { startsAt: Date; endsAt: Date; placeName: string; shopId: string | null },
  location: LatLng | null,
  input: Pick<EventInput, 'startsAt' | 'endsAt' | 'placeName' | 'location'>,
  shopId: string | null,
): string[] {
  const moved =
    !location ||
    Math.abs(location.lat - input.location.lat) > 1e-6 ||
    Math.abs(location.lng - input.location.lng) > 1e-6;
  return [
    current.startsAt.getTime() !== input.startsAt.getTime() && 'startsAt',
    current.endsAt.getTime() !== input.endsAt.getTime() && 'endsAt',
    current.placeName !== input.placeName && 'placeName',
    moved && 'location',
    current.shopId !== shopId && 'tagMyShop',
  ].filter((f): f is string => typeof f === 'string');
}
