import { z } from 'zod';

/**
 * A shop's optional social links (shop page icons). Owners paste a profile
 * link; the server keeps it only when its host belongs to that platform, and
 * stores it as a full https URL.
 */
export const SOCIAL_PLATFORMS = ['instagram', 'facebook', 'youtube', 'linkedin'] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

export const SOCIAL_LINK_MAX_LENGTH = 200;

/** Hosts accepted for each platform; subdomains (www., m., in.) are fine too. */
export const SOCIAL_HOSTS: Record<SocialPlatform, readonly string[]> = {
  instagram: ['instagram.com'],
  facebook: ['facebook.com', 'fb.com', 'fb.me'],
  youtube: ['youtube.com', 'youtu.be'],
  linkedin: ['linkedin.com'],
};

const LABELS: Record<SocialPlatform, string> = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  youtube: 'YouTube',
  linkedin: 'LinkedIn',
};

/**
 * "instagram.com/rajtextiles" → "https://instagram.com/rajtextiles"; null when
 * it isn't a link to that platform. Shared so the web form can say the same.
 */
export function normalizeSocialLink(platform: SocialPlatform, raw: string): string | null {
  const hosts = SOCIAL_HOSTS[platform].map((h) => h.replace(/\./g, '\\.')).join('|');
  // Scheme optional; subdomains allowed; the host must come straight after
  // (no user:pass@, no port); a path is required, since a bare domain isn't a profile.
  const m = new RegExp(
    `^(?:https?://)?((?:[a-z0-9-]+\\.)*(?:${hosts}))(/[^\\s<>"'\`\\\\]+)$`,
    'i',
  ).exec(raw.trim());
  if (!m || m[2] === '/') return null;
  return `https://${m[1]!.toLowerCase()}${m[2]}`;
}

/** One link: empty or null clears it. */
function socialLink(platform: SocialPlatform) {
  return z
    .string()
    .trim()
    .max(SOCIAL_LINK_MAX_LENGTH)
    .nullish()
    .transform((v, ctx) => {
      if (!v) return null;
      const url = normalizeSocialLink(platform, v);
      if (!url) {
        ctx.addIssue({ code: 'custom', message: `Paste your ${LABELS[platform]} page link` });
        return z.NEVER;
      }
      return url;
    });
}

/** PUT /shop/social — every link optional; a missing or empty one is cleared. */
export const shopSocialSchema = z.object({
  instagram: socialLink('instagram'),
  facebook: socialLink('facebook'),
  youtube: socialLink('youtube'),
  linkedin: socialLink('linkedin'),
});
export type ShopSocialInput = z.input<typeof shopSocialSchema>;

/** The links as the owner dashboard and the public shop page get them. */
export const shopSocialLinksSchema = z.object({
  instagram: z.string().nullable(),
  facebook: z.string().nullable(),
  youtube: z.string().nullable(),
  linkedin: z.string().nullable(),
});
export type ShopSocialLinks = z.infer<typeof shopSocialLinksSchema>;
