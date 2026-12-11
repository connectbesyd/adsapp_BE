# Adsapp use cases

Use-case documents for the Adsapp web app, written 11 December 2026 from the PRD (`docs/PRD.md` v1.3), the server rules (`CLAUDE.md`), the shared rules in `packages/shared` and the screens in `addsapp_FE/apps/web`.

| Document | What it covers |
| --- | --- |
| [USER-SIDE-USE-CASES.md](USER-SIDE-USE-CASES.md) | Everything a guest or a logged-in customer can do: location, feeds, shops, likes, follows, coupons, orders, tokens, events, videos, creators, coins, profile, reports, help |
| [SHOP-SIDE-USE-CASES.md](SHOP-SIDE-USE-CASES.md) | Everything a shop owner and shop staff can do: sign-up, shop wizard, going live, packages, offers, coupons, redeem, insights, staff, banners, videos, reel requests, help |
| [SHOP-APPOINTMENT-SYSTEM.md](SHOP-APPOINTMENT-SYSTEM.md) | The token system end to end: queues (doctors, chairs, bays), sessions, token numbers, time windows, the token board, walk-ins, leave and holidays |
| [SHOP-DELIVERY-SYSTEM.md](SHOP-DELIVERY-SYSTEM.md) | Home delivery end to end: delivery settings, items, cart and checkout, the order board, order statuses, WhatsApp order alerts and credits |
| [USER-EVENTS-LISTING.md](USER-EVENTS-LISTING.md) | Paid local events: the Events tab, the event page, posting and paying, My events, reports and moderation outcomes |
| [TEST-STORY.md](TEST-STORY.md) | A cast of test characters and a story, chapter by chapter, that walks through all of the above with expected results |

## How to read them

- Each use case has an ID (`UC-U07`, `UC-S12`, `UC-AP09`, `UC-D08`, `UC-E04`) and the PRD requirement IDs it covers (`U-14`, `S-09` …), so a bug report can name both.
- **The server decides.** Every rule in these documents is enforced by the API, whatever the screen shows. Error codes (`COUPON_SOLD_OUT`, `SESSION_FULL` …) are what the API returns; the web app turns them into the messages quoted here.
- Times are India time. Money is in rupees; package and pack prices are shown excluding GST unless a screen says "incl. GST".
- Where the PRD text is older than a decision, these documents follow the decision. The ones that matter most:

| PRD text | What is true now | Decided |
| --- | --- | --- |
| Phone codes by SMS | Phone codes go by **WhatsApp**; email codes are the fallback | 7 Dec 2026 |
| Plans + a Delivery add-on | One **package** per shop (10 packages); Delivery and Appointments come inside packages | 3 Dec 2026 |
| Shop-front photo required | All shop photos are **optional** | — |
| Service areas drawn by admins | No areas: shops anywhere in India, **places** are PIN codes with live shops | 7 Dec 2026 |
| Creators paste a verification code in the channel description | **Dropped**; the manager decides from the screenshots and the public channel | 2 Dec 2026 |
| At most 5 video posts a day | **No daily cap**; only an anti-abuse limit of 20 an hour | 2 Dec 2026 |
| One appointment schedule per shop | **Queues**: one per doctor, chair or bay, each with its own sessions and numbers | 11 Dec 2026 |
| Share counts | **No share counts** anywhere; Share only hands the link to another app | 4 Dec 2026 |

## What is not built yet (11 Dec 2026)

Testers should not log these as bugs; they are known gaps.

| Gap | Effect today |
| --- | --- |
| Browser push (Firebase) is not wired in the web app | Every alert arrives in the in-app **bell** only. The shop's order board refreshes every 15 seconds and plays a sound; the token board refreshes every 30 seconds |
| Online payment for orders (Phase 2) | Orders are cash on delivery only |
| Customer WhatsApp updates for orders | Proposed (a free "Send on WhatsApp" button), not built |
| Spending coins (CR-10) | Coins can be earned and seen, not spent |
| Basic + Delivery and Premium + Delivery on their own | Not offered (open question); a shop that wants coupons and delivery needs Basic or Premium **+ Appointments + Delivery** |
| AI Offer Creative Studio, native apps, reviews, Instagram Reels | Phase 2 |
