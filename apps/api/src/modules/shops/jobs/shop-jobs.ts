/** Jobs on the `shops` queue (QueueName.SHOPS). */
export const ShopJob = {
  /** Sets a `going_live` shop to `live` once the publish delay has passed (rule 3). */
  GO_LIVE: 'shop.go-live',
} as const;

export interface GoLiveJobData {
  shopId: string;
}

/** One go-live job per shop: publishing twice can't schedule two. */
export function goLiveJobId(shopId: string): string {
  return `go-live-${shopId}`;
}
