# Delivery system (home delivery orders) — full use cases

How shops with a package that includes **Delivery** sell items for home delivery, and how customers order. Written 11 December 2026 from the server rules (CLAUDE.md rules 4, 6 and 20; `packages/shared/src/{delivery,orders,whatsapp}.ts`; `apps/api/src/modules/{orders,catalog,whatsapp}`) and the built screens. Requirement IDs: U-16, U-17 (customer), S-06, S-07, S-11, S-12, S-25 (shop).

## 1. What it is

- Customers order a shop's items for **home delivery** and pay **cash on delivery**. There is no pickup, no online payment for orders (Phase 2) and no delivery partner: the shop delivers.
- A cart holds **one shop** at a time.
- The shop gets each order on its Orders board (with a sound), in the bell, and — if it switches WhatsApp alerts on — as a **WhatsApp message** with the whole order, paid with credits.
- The shop moves the order along: accepted → preparing → out for delivery → delivered; the customer follows it on a timeline.

## 2. Which shops take orders

A shop **takes orders** when both are true:

1. Its package includes **Delivery** and is paid (billing sets this; there is no manual switch), and
2. The owner switched **Take delivery orders** on.

| Package with Delivery | Coupons | Notes |
| --- | --- | --- |
| 5 posts + Delivery | 0 | No staff logins by default |
| 5 posts + Appointments + Delivery | 0 | |
| Basic + Appointments + Delivery | 3 | |
| Premium + Appointments + Delivery | 3 | Also area banners and priority ranking |

Basic + Delivery and Premium + Delivery on their own are **not offered** today (open question). Every package with Delivery includes **100 WhatsApp alert credits a month** by default.

**Store items exist only for shops that take orders.** Other shops publish offers and coupons and describe the items in the offer text.

## 3. Who can do what

| Action | Owner | Staff |
| --- | --- | --- |
| Delivery settings (on/off, distance, fee, minimum, free above, time, hours) | ✅ | ❌ |
| Add, edit, hide, import items | ✅ | ✅ |
| See orders, accept, reject, move, cancel | ✅ | ✅ |
| WhatsApp alert number and on/off | ✅ | ❌ |
| WhatsApp credits: history, buy packs | ✅ | ❌ |
| Order from the shop as a customer | ❌ (own shop) | ❌ |

## 4. Setting up (shop)

### UC-D01 Set up delivery

**PRD:** section 4 Delivery · **Who:** owner · **Screen:** Delivery (`/shop/delivery`)

1. **Take delivery orders:** on or off. Off pauses orders and hides items; the settings are kept.
2. **Delivery distance (km):** 0.5 to 30 km from the shop's pin, measured in a straight line to the customer's saved location.
3. **Delivery fee** (₹0 or more, up to ₹1,00,000).
4. **Minimum order (optional):** the subtotal must reach it.
5. **Free delivery above (optional):** no fee when the subtotal is at or above it.
6. **Time to deliver:** shortest and longest, in minutes (5–600), e.g. 30–45 min; shown to customers.
7. **Set delivery hours (optional):** From – Until, e.g. 10:00–20:00. Without hours, the shop delivers whenever it is open.

**Rules**
- The settings open only while the package includes Delivery ("Delivery settings open with a package that includes Delivery.", `DELIVERY_ADDON_REQUIRED`).
- "Delivering now" = the shop is open (its opening hours) **and** inside its delivery hours, India time.
- The shop page shows the delivery block (distance, hours, fee, minimum, free above, time, delivering now) only while the shop takes orders.

| Situation | Message |
| --- | --- |
| Longest time below the shortest | "The longest time must be at least the shortest" |
| Delivery hours closing before opening | "Closing time must be after opening time" |

### UC-D02 Add and edit items

**PRD:** S-06, S-07 · **Who:** owner or staff · **Screen:** Items (`/shop/items`)

1. **Add item:** name (up to 100 characters), price, **offer price** (optional, must be below the price), category (optional, up to 50), description (optional, up to 500), photo (optional), **In stock**, **Hide from customers**.
2. Items with an offer price are flagged and listed first on the shop page and in item filters.
3. Edit any field; switch **In stock** off when sold out; hide an item without deleting it.
4. The list shows 50 items a page, hidden ones too, offer items first.

**Rules**
- Only shops that take orders: otherwise "Store items need a package with Delivery." (`ITEMS_NEED_ORDERS { reason: addon }`) or "Switch delivery on to add or edit store items." (`ITEMS_NEED_ORDERS { reason: delivery_off }`). The same applies to item photos and linking items to offers.
- Items are not limited by the package; a shop can have up to 2,000 items in all (admin setting, up to 10,000): "A shop can have up to 2,000 items. Delete or reuse an item to add another." (`ITEMS_LIMIT_REACHED`).
- When the shop stops taking orders, its items are **kept, hidden and read-only** until it takes orders again.

### UC-D03 Import items from a CSV file

**Who:** owner or staff · **Screen:** Items → Import items from CSV

1. Prepare a CSV with the header `name,price,offer_price,category,description,in_stock` (prices in rupees, e.g. `450` or `450.50`).
2. Pick the file; the browser reads it and shows the rows.
3. Import. Up to **200 rows** at a time, **all or nothing**: one bad row (e.g. an offer price not below the price) stops the whole import and the row is pointed out.

### UC-D04 Link items to an offer (optional)

**Who:** owner or staff

On an offer, pick up to 50 items it applies to. Only shops that take orders can link items; other offers name the items in their title or terms.

### UC-D05 Set up WhatsApp order alerts

**PRD:** S-25 · **Who:** owner · **Screen:** WhatsApp alerts (`/shop/whatsapp`)

1. **Alert number:** type the WhatsApp number that should get the alerts (it can differ from the shop's public number). A 6-digit code is sent to it on WhatsApp; type it to verify (at most 5 codes a day per shop).
2. Verifying switches **Send me order alerts on WhatsApp** on. The owner can switch it off and on later ("Verify the alert number with its WhatsApp code first." if there is no verified number, `WHATSAPP_NUMBER_NOT_VERIFIED`).
3. The screen shows **credits** left (this month's package credits and bought credits) and, when alerts aren't going out, why:

| Shown reason | Meaning |
| --- | --- |
| Unavailable | WhatsApp isn't set up on Adsapp yet |
| Off | The owner switched alerts off |
| No number | No verified alert number |
| No credits | Package credits for this month and bought credits are both 0 |

### UC-D06 Buy WhatsApp credits

**Who:** owner · **Screen:** WhatsApp alerts → Buy credits

1. Pick a pack (e.g. 100, 500 or 2,000 credits; sizes and prices are set by Adsapp, shown incl. GST).
2. Pay once through Razorpay (UPI or card). The credits are added when the payment is verified, with a GST invoice.
3. **History** lists every change: monthly package credits, alerts sent, refunds for failed alerts, packs bought, Adsapp adjustments.

**Credit rules**
- 1 order alert = 1 credit, charged once per order.
- **Package credits are used first.** They come each India calendar month (100 by default) only while the package includes Delivery, and unused ones lapse at the month end.
- **Bought credits never expire.**
- An alert WhatsApp can't deliver **gives its credit back**.
- With no credits the order still goes through (board, sound, bell); only the WhatsApp message is skipped. The owner is told at **20 credits left** and again at **0**.
- A pack priced at 0 is not on sale ("This credit pack isn't on sale right now.", `WHATSAPP_PACK_UNAVAILABLE`).

## 5. Ordering (customer)

### UC-D07 Find shops that deliver

**Who:** anyone

- Home → **Home delivery** opens the shops list filtered to shops that deliver; the Shops page has the same **Home delivery** filter chip.
- The shop page's **Home delivery** block shows the distance, hours, fee, minimum order, free delivery above, the time to deliver and whether it delivers right now.

### UC-D08 Build a cart

**PRD:** U-16 · **Who:** anyone (login at checkout)

1. On the shop page, add items to the cart; change quantities with **One more** / **One less** (1–20 of each item, up to 50 different items).
2. The cart is kept on this device. It holds **one shop at a time**: adding an item from another shop asks before replacing the cart.
3. The cart shows each item at its offer price when it has one.

### UC-D09 Place the order

**PRD:** U-16 · **Who:** customer · **Screen:** Cart (`/cart`)

1. Choose one of the saved locations as the delivery address (or add one: house or street and area are needed for delivery).
2. Add a **Note to the shop (optional)**, up to 300 characters ("Ring the bell twice").
3. If the account has no phone number, type a **Phone number for the shop** to call.
4. Check the subtotal, the delivery fee (0 when the subtotal reaches the free-delivery amount) and the total. **Payment:** cash on delivery.
5. Place the order. The order page opens with the order number (e.g. "#10234") and the status **Placed**.

**What the server checks, in order.** Before anything else it counts the attempt: at most 10 order attempts a day per customer, and **every** Place order tap counts, also the ones refused below.

1. The shop is live and takes orders.
2. The customer isn't the shop's owner or staff.
3. The shop is delivering right now (open and inside delivery hours).
4. The address belongs to the customer, has a house/street and area, and is inside the delivery distance.
5. There is a phone to call (the account's, or the one typed).
6. Every item is still on sale and in stock; prices are read fresh from the shop's items (the cart's prices are never trusted).
7. The subtotal reaches the minimum order.
8. The total (subtotal + fee) is at most ₹5,00,000.
9. The total matches what the cart showed; if not, the customer sees the new total and confirms again.

| Situation | What the customer sees | Code |
| --- | --- | --- |
| Shop not live, not on a Delivery package, or delivery off | "This shop isn't taking orders right now." | `ORDERS_UNAVAILABLE` |
| Outside opening or delivery hours | "This shop isn't delivering right now. Try during its delivery hours." | `NOT_DELIVERING_NOW` |
| Address too far | "This address is 6.2 km away; the shop delivers up to 5.0 km." | `OUTSIDE_DELIVERY_AREA` |
| Address missing house/street or area | "Add the address line and area to this location first." | `ADDRESS_INCOMPLETE` |
| No phone on the account and none typed | "Add a phone number so the shop can call you." | `PHONE_REQUIRED` |
| An item was hidden or went out of stock | "Some items are no longer available. We removed them from your cart." | `ITEM_UNAVAILABLE` |
| Below the minimum | "The minimum order is ₹200." | `BELOW_MIN_ORDER` |
| A price changed since the cart was opened | "Prices changed since you opened the cart. Check the new total." | `PRICE_CHANGED` |
| Over ₹5,00,000 | "One order can be up to ₹5,00,000. Split it into smaller orders." | `ORDER_TOO_LARGE` |
| Own shop | "You can't order from your own shop." | `OWN_SHOP_ORDER` |
| 11th Place order tap today | "Too many tries. Try again in N hours." | `RATE_LIMITED` |

**What is saved on the order:** each item's name and price at the time of ordering (later price edits never change the order), the address as it was, the customer's name and phone, the note, subtotal, delivery fee, total and "cash on delivery".

### UC-D10 Track the order

**PRD:** U-17 · **Who:** customer · **Screen:** Orders (`/orders`, `/orders/<id>`)

1. The list shows active and past orders, newest first, with the shop, number, total and status.
2. The order page shows the items, address, note, the shop's WhatsApp and landline, and a **timeline** with the time of each step and who made it (customer, shop or Adsapp).
3. Each change arrives in the bell:

| Status | Customer alert |
| --- | --- |
| Accepted | "Order #N accepted — [Shop] accepted your order." |
| Preparing | "Order #N being prepared — [Shop] is preparing your order." |
| Out for delivery | "Order #N on the way — Your order is on the way." |
| Delivered | "Order #N delivered — Your order was delivered. Enjoy! Pay ₹[total] in cash if you haven't yet." |
| Rejected | "Order #N declined — [Shop] couldn't take your order: [reason]" |
| Cancelled by the shop | "Order #N cancelled — [Shop] cancelled your order: [reason]" |

### UC-D11 Cancel an order (customer)

**Who:** customer

**Cancel** shows only while the order is **Placed** (before the shop accepts). An optional reason goes to the shop, whose owner and staff get "Order #N cancelled — The customer cancelled: [reason]". After the shop accepts, the customer has to call the shop.

## 6. Handling orders (shop)

### UC-D12 Watch the Orders board

**PRD:** S-11, S-12 · **Who:** owner and staff · **Screen:** Orders (`/shop/orders`)

1. Tabs: **New** (placed), **In progress** (accepted, preparing, out for delivery), **History** (all); filters by status and dates.
2. Each row: order number, time, customer name and phone, area, item count, total, status and the buttons for the next steps.
3. The board refreshes every **15 seconds**. **Sound for new orders** plays a sound when a new order arrives (on by default; switch on the board). The menu shows a badge with new orders.
4. When the shop doesn't take orders (package or delivery off), the board says "You're not taking new orders"; orders already placed can still be handled to the end.

**How the shop hears about a new order**

| Channel | When |
| --- | --- |
| Orders board + sound | Within 15 seconds, while the board is open |
| Bell alert "New order #N — ₹[total] · N items · [area]" | Owner and every active staff login |
| WhatsApp message to the alert number | Alerts on, verified number, a credit available; sent from Adsapp's WhatsApp Business number with the order number, customer name and phone, address, items, total, note and an **Open order** button |

### UC-D13 Accept or reject an order

**Who:** owner or staff

1. Open the order: items with quantities and prices, customer name and phone (only this shop sees them), address with a map pin, note, total, payment method, timeline.
2. **Accept**, or **Reject** with a reason (3–200 characters) the customer sees.

### UC-D14 Move the order to delivered

**Who:** owner or staff

Only the buttons for allowed next steps are shown:

| From | Can move to |
| --- | --- |
| Placed | Accept, Reject, Cancel |
| Accepted | Preparing, Out for delivery (preparing can be skipped), Reject, Cancel |
| Preparing | Out for delivery |
| Out for delivery | Delivered |
| Delivered, Rejected, Cancelled | — (final) |

**Rules**
- Forward only. Reject and Cancel need a reason and are possible only before the order is being prepared.
- Every change is stamped on the timeline with the time and who did it.
- If someone else already moved the order on another device: "This order has already moved on. Refreshing it." (`ORDER_STATE_INVALID`).
- The customer pays the delivery person in cash; Adsapp records no payment for orders.

### UC-D15 Look back at order history

**Who:** owner or staff

The History tab, with status and date filters, keeps every order. **Insights** (owner) count orders and **buyers** (different customers with a delivered order or a redeemed coupon) per day.

## 7. What happens when things change

| Change | Effect |
| --- | --- |
| Owner switches delivery off | New orders stop; items hidden and read-only; settings kept; orders already placed can be finished |
| Package moves to one without Delivery, or lapses | Same as off; the owner is told "Delivery ended". Monthly WhatsApp credits stop; bought credits stay |
| Package with Delivery bought again | Settings and items come back as they were; the owner is told "Delivery active" |
| Item price edited | Only new orders; an open cart answers "Prices changed" at checkout |
| Item out of stock or hidden | Can't be ordered; carts holding it get "Some items are no longer available" |
| Shop paused or suspended | Not live: no orders |
| Customer deletes their account | Past orders stay for the shop, with the address, phone and note cleared |

## 8. Limits at a glance

| Limit | Value |
| --- | --- |
| Delivery distance | 0.5 – 30 km |
| Delivery fee, minimum, free above | ₹0 – ₹1,00,000 each |
| Time to deliver | 5 – 600 minutes |
| Cart | 1 shop; up to 50 items; 1 – 20 of each |
| Note to the shop | 300 characters |
| Order total | Up to ₹5,00,000 |
| Orders per customer | 10 attempts a day (refused attempts count) |
| Items per shop | 2,000 (admin setting) |
| CSV import | 200 rows at a time, all or nothing |
| Reject / cancel reason (shop) | 3 – 200 characters |
| WhatsApp alert number codes | 5 a day per shop |
| WhatsApp credits | 1 per order; 100 a month with Delivery packages; low-credit alert at 20 |

## 9. Not in this system yet

- Online payment for orders (UPI or card at checkout) — Phase 2.
- Pickup orders, delivery partners, live rider tracking.
- WhatsApp updates to customers (a free "Send on WhatsApp" button was proposed, not built). Customers get in-app alerts only.
- Browser push for new orders: not wired yet; the board's 15-second refresh, the sound, the bell and WhatsApp cover it.
