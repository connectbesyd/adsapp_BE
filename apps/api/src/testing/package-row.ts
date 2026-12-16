import { PACKAGE_DEFAULTS } from '@adsapp/shared';

/**
 * What `shop.findUnique({ select: { package: … } })` returns for a shop on the
 * package `code` (one of PACKAGE_DEFAULTS), with `over` changing any limit.
 * `null` = a shop with no package (Free).
 */
export function shopWithPackage(
  code: string | null,
  over: Record<string, unknown> = {},
): { package: Record<string, unknown> | null } {
  if (code === null) return { package: null };
  const pkg = PACKAGE_DEFAULTS.find((p) => p.code === code);
  if (!pkg) throw new Error(`No default package ${code}`);
  const { planCode, sortOrder: _sortOrder, ...rest } = pkg;
  return { package: { ...rest, plan: { code: planCode }, ...over } };
}
