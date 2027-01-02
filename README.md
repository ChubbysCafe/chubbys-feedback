# feedback.chubbyscafe.com

Guest feedback survey for Chubby's, starting with a pilot at Chubby's Express in Lehi.

## What it does

1. A guest scans a QR code and taps one of three faces: Loved it, It was OK, Not good (saved as 5, 3 and 1). Survey link for Lehi: `https://feedback.chubbyscafe.com/?s=lehi`. The table sticker uses `&via=nfc` on its NFC tag and `&via=table` on its QR code, so the results page can show how guests got there.
2. **Loved it:** a Google review screen first: an optional typed "What did you love?" box (saved for the results page and copied to the guest's clipboard when they tap Google, so they can paste it into their review), and a large "Post to Google and receive a free cookie" button with the Google logo. A line under the Google button says "Come back to this page for your free cookie", and guests away on Google for a minute or more see a "Your cookie is waiting!" banner when they return. An equally easy "No thanks, I only want a cookie" button is always there, with "Your free cookie is on the next screen either way." Tapping Google opens Google in a new tab or the Maps app and moves this page on to the cookie screen. The cookie screen offers "Text me my free cookie" (phone number, optional deals checkbox); "No thanks, show my code" shows the on-screen code instead. If they haven't tapped Google, the cookie text also carries a short Google review link (`/api/g?c=...`, which counts the tap and forwards to Google).
   - **One-week test:** until `GOOGLE_TEST_UNTIL` (top of `functions/api/[[path]].js`), Loved it guests are split 50/50 between this screen ("ask") and the earlier single screen with the Google button and cookie step together ("same"). The results page shows taps for each. Afterward everyone gets "ask". On the test link, add `&flow=ask` or `&flow=same` to pick one.
3. **It was OK or Not good:** a "Let us make this right" form. Sending it posts an alert to a Google Chat space with the comment, name, phone number and a "Mark resolved" link. The guest still gets the coupon (texted if they left a number, otherwise the text-or-code step) and a small Google review link. Every guest is offered a Google link, as Google's review policy requires.
4. **Staff redeem coupons** at `https://feedback.chubbyscafe.com/staff` with the staff PIN. Each code works once and lasts 30 days. One coupon per phone per week.
5. **Staff mark a complaint resolved** from the link in the alert, with the staff PIN.
6. A complaint still open after **24 hours** is posted to a second Chat space.
7. **Results page** for the owner and manager at `https://feedback.chubbyscafe.com/results` with the manager password: ratings summary, open and resolved complaints (with a resolve button), coupon counts and a by-day table. "Google taps" counts taps on a Google review link, not posted reviews.

## Coupon by text (switched off until the texting service is set up)

When the three `TWILIO_` settings below are filled in, the survey offers "Text me my coupon". The guest gets one text with a link. At the register they open it and the cashier taps one button; the screen turns green with a moving clock for 5 minutes, and the coupon is marked used. Opening the link never redeems by itself. One texted coupon per phone number per week. Guests who skip the text still get the on-screen code, and the staff page keeps working. Unhappy guests who leave a mobile number are texted their coupon too.

## Deals by text (opt-in) and policy pages

Both phone-number screens have a separate, unchecked box: "Also text me deals and specials from Chubby's Express Lehi. Up to 4 msgs/month..." with Privacy Policy and Terms links under it (`/privacy`, `/terms`). Guests get the coupon whether or not they check it. Each opt-in is saved with the phone number, time, store and the exact wording shown, and listed on the results page under "Deals text list".

The phone box on the 4–5 star screen shows even while texting is off: the number and any opt-in are saved and the guest is told to screenshot the on-screen code.

**STOP/START replies:** in Twilio, set the sending number's (or Messaging Service's) incoming message webhook to `https://feedback.chubbyscafe.com/api/twilio-inbound` (HTTP POST). STOP marks the number opted out on the deals list; START puts it back. Twilio itself still blocks texts after STOP and sends the standard STOP/HELP replies.

## What is in this folder

- `public/` is the website. Only this folder is published.
  - `index.html` guest survey, `staff.html` coupon redeem page, `resolve.html` mark-resolved page, `r.html` one-tap redeem page opened from the text, `privacy.html` and `terms.html` policy pages, `results.html` results page, `styles.css` shared colors and fonts.
- `functions/api/[[path]].js` is the part that saves ratings, makes coupon codes and sends Chat messages. The store list, the offer wording, the 30-day coupon life and the 4-star cutoff are at the top of that file.
- `.github/workflows/followup.yml` runs the hourly check for complaints open more than 24 hours.

## Hosting

Cloudflare Pages connected to this repository, same pattern as the Express and order pages: production branch `main`, no build command, build output directory `public`. Changes merged to `main` go live automatically.

The Cloudflare project needs these (Settings):

| Name | Kind | What it is |
| --- | --- | --- |
| `DB` | D1 database binding | Where ratings, complaints and coupons are stored. Tables are created automatically on first use. |
| `STAFF_PIN` | Secret | PIN staff type to redeem coupons and resolve complaints |
| `CHAT_WEBHOOK_ALERTS` | Secret | Webhook link of the Chat space that gets new low ratings |
| `CHAT_WEBHOOK_FOLLOWUP` | Secret | Webhook link of the Chat space that gets 24-hour follow-ups |
| `MANAGER_PASSWORD` | Secret | Password for the results page. Give it only to the owner and manager; the page shows guest names and phone numbers. |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | Secrets (optional) | Twilio account details and the sending number (or a Messaging Service ID starting with MG). Texting stays off until all three are set. |
| `CRON_KEY` | Secret | Any long random password. Put the same value in this repository's Actions secrets as `CRON_KEY`. |

## Google review alerts in Chat

Every 10 minutes the site checks Google reviews (through Windsor.ai) for each store that has a review Chat space set up:

- A new **1, 2 or 3 star** review is posted right away, marked URGENT.
- After **9 PM** Utah time, one summary of the last 24 hours is posted (skipped on days with no reviews).

Windsor.ai itself re-reads Google at most once an hour on the Standard plan, so an alert can arrive up to about an hour after the review. (On a Professional plan, set `WINDSOR_REFRESH_INTERVAL` to `15min` in the Cloudflare project.)

It only reads reviews and posts to Chat; it never replies on Google. The first check after a store is switched on just notes the reviews already there, so old reviews are not replayed.

To switch a store on, create an incoming webhook in that store's Chat space and add it to the Cloudflare project as a secret:

| Name | Kind | What it is |
| --- | --- | --- |
| `WINDSOR_API_KEY` | Secret | Windsor.ai API key, from the Windsor.ai account that has Google Business Profile connected. Needed once. |
| `CHAT_WEBHOOK_REVIEWS_<STORE>` | Secret | Webhook link of the store's Chat space. Gets the daily summary, and the urgent alerts too unless the next one is set. |
| `CHAT_WEBHOOK_REVIEWS_<STORE>_OWNER` | Secret (optional) | Webhook link of an owner-only space. When set, urgent alerts go here and not to the store space. |

`<STORE>` is one of `LEHI`, `PLEASANT_GROVE`, `OREM`, `SARATOGA_SPRINGS`, `RIVERTON`, `HERRIMAN`, `SPRINGVILLE`, `PAYSON`, `VINEYARD`, `HEBER`, `TOOELE`, `ST_GEORGE`. The store list, with each store's review inbox link, is at the top of `functions/_lib/reviews.js`.

To check it without posting anything, open `https://feedback.chubbyscafe.com/api/cron-reviews?dry=1` with the `x-cron-key` header (or run the "Google review alerts" workflow by hand and read its output). The 10-minute check is run by the clock Worker below. At most 30 Chat messages go out per check across all stores; anything over that goes out on the next one.

## The clock (set up once in Cloudflare)

The site cannot start its own timed jobs, so a small scheduled Worker (`cron-worker/index.js`) calls it: every 10 minutes for Google review alerts, and once an hour for the 24-hour complaint follow-up. GitHub's scheduler did this before but was running 4 to 10 hours apart; its two workflows are still there as a backup and can also be run by hand. Running a check twice does no harm.

Set-up, in the Cloudflare dashboard:

1. **Workers & Pages > Create > Worker** (start from "Hello World"). Name it `chubbys-feedback-clock` and deploy.
2. **Edit code**: replace everything with the contents of `cron-worker/index.js`, then **Deploy**.
3. **Settings > Variables and Secrets > Add**: type **Secret**, name `CRON_KEY`, value the same as `CRON_KEY` in the feedback site's project.
4. **Settings > Trigger Events > Add > Cron Triggers**: `*/10 * * * *`.
5. To check it: **Logs** (turn on if asked), wait for the next 10-minute mark, and look for a line starting `/api/cron-reviews 200`. A `401` means the two `CRON_KEY` values differ. If the line says `failed`, add a variable `SITE` with the site's `pages.dev` address and deploy again.

## Adding a store

Add it to `STORES` at the top of `functions/api/[[path]].js` with its name, city and Google review link. Its survey link is then `/?s=<key>`. Chat alerts for every store currently go to the same two spaces.

## Where the data is

In the Cloudflare D1 database. To look at it: Cloudflare dashboard > the database > Console, then for example
`SELECT * FROM responses ORDER BY created_at DESC LIMIT 50;` or `SELECT * FROM coupons ORDER BY issued_at DESC LIMIT 50;`
It holds guest names and phone numbers, so keep access to the Cloudflare account limited.
