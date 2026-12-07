import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ErrorCode, youtubeHandle, youtubeVideoId } from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';

export interface YoutubeVideo {
  id: string;
  title: string;
  thumbnailUrl: string | null;
  channelName: string;
  /** "@handle" (lower case) when YouTube gives it in author_url. */
  channelHandle: string | null;
}

const OEMBED = 'https://www.youtube.com/oembed';
const TIMEOUT_MS = 5000;

/**
 * YouTube oEmbed (no API key): is the video public and embeddable, and what
 * are its title, thumbnail and channel. YouTube's HTML is never kept. A video
 * is asked for as `watch?v=<id>` (Shorts links work the same).
 */
@Injectable()
export class YoutubeClient {
  private readonly logger = new Logger(YoutubeClient.name);

  /** The id of a pasted link, or VIDEO_LINK_INVALID. */
  idOf(link: string): string {
    const id = youtubeVideoId(link);
    if (!id) {
      throw new AppError(
        ErrorCode.VIDEO_LINK_INVALID,
        'Paste a YouTube Shorts link (youtube.com/shorts/…).',
        HttpStatus.UNPROCESSABLE_ENTITY,
        { field: 'url' },
      );
    }
    return id;
  }

  /** The video's details, or VIDEO_UNAVAILABLE when it is private, removed or not embeddable. */
  async fetch(id: string): Promise<YoutubeVideo> {
    const found = await this.lookup(id);
    if (found === 'unavailable') {
      throw new AppError(
        ErrorCode.VIDEO_UNAVAILABLE,
        "YouTube says this video is private, removed or can't be shown on other sites.",
        HttpStatus.UNPROCESSABLE_ENTITY,
        { field: 'url' },
      );
    }
    if (found === 'error') {
      throw new AppError(
        ErrorCode.INTERNAL,
        "We couldn't reach YouTube. Try again in a minute.",
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return found;
  }

  /** For the daily re-check: details, 'unavailable', or 'error' (try again later). */
  async lookup(id: string): Promise<YoutubeVideo | 'unavailable' | 'error'> {
    const watch = `https://www.youtube.com/watch?v=${id}`;
    try {
      const res = await fetch(`${OEMBED}?url=${encodeURIComponent(watch)}&format=json`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      // 400/401/403/404: not found, private, or embedding switched off.
      if (res.status >= 400 && res.status < 500) return 'unavailable';
      if (!res.ok) return 'error';
      const body = (await res.json()) as {
        title?: string;
        author_name?: string;
        author_url?: string;
        thumbnail_url?: string;
      };
      return {
        id,
        title: (body.title ?? '').slice(0, 300),
        thumbnailUrl: body.thumbnail_url ?? null,
        channelName: (body.author_name ?? '').slice(0, 120),
        channelHandle: youtubeHandle(body.author_url),
      };
    } catch (error) {
      this.logger.warn(`oEmbed for ${id} failed: ${String(error)}`);
      return 'error';
    }
  }
}
