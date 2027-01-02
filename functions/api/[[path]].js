import { TRAINING_HTML } from "../_lib/training.js";
import { runReviewAlerts } from "../_lib/reviews.js";
// Chubby's guest feedback: everything the pages talk to lives in this one file.
// Cloudflare runs it for any address that starts with /api/.
//
// Settings it reads from the Cloudflare project (Settings > Variables and Secrets / Bindings):
//   DB                    the D1 database (binding)
//   STAFF_PIN             PIN staff type to redeem coupons and resolve complaints
//   CHAT_WEBHOOK_ALERTS   Google Chat webhook link for new low ratings
//   CHAT_WEBHOOK_FOLLOWUP Google Chat webhook link for complaints still open after 24 hours
//   CRON_KEY              password the hourly check uses (see .github/workflows/followup.yml)
//   MANAGER_PASSWORD      password for the results page (/results), for the owner and manager
//   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM
//                         texting service (optional). Coupon texts stay switched off until all
//                         three are set. TWILIO_FROM is the sending number (+1801...) or a
//                         Messaging Service ID (starts with MG).
//                         Twilio also sends STOP/START replies to /api/twilio-inbound so the
//                         deals list knows who opted out (set as the number's incoming webhook).
//   WINDSOR_API_KEY, CHAT_WEBHOOK_REVIEWS_<STORE>, CHAT_WEBHOOK_REVIEWS_<STORE>_OWNER
//                         Google review alerts to Chat (optional). See functions/_lib/reviews.js.

// ---- Stores. Add a store here to give it its own survey link (?s=<key>). ----
const STORES = {
  lehi: {
    name: "Chubby's Express",
    city: "Lehi, Utah",
    googleReviewUrl: "https://search.google.com/local/writereview?placeid=ChIJ5UZh6GJ_TYcRSu4wUnUo_9U",
  },
};

const HAPPY_FROM = 4;                 // the love face (5) is "happy"; neutral (3) and sad (1) get the make-it-right form
const OFFER = "Free cookie on your next visit";
const COUPON_DAYS = 30;               // coupon is valid this many days
const COUPON_COOLDOWN_DAYS = 7;       // one coupon per phone per this many days
// Make-it-right coupons managers can text from the results page (plus "Other", typed in).
const MAKE_RIGHT_ITEMS = ["Free cookie", "Free side dish", "Free soda", "Free dessert", "Free scone"];
const FOLLOWUP_HOURS = 24;            // unresolved complaints are re-sent after this long
const TEXTS_PER_NETWORK_PER_HOUR = 30; // stops someone using the survey to spam texts
const REDEEM_SCREEN_MINUTES = 5;      // how long the green "redeemed" screen stays valid to show
const DEALS_PER_MONTH = 4;            // most deals texts a month, stated on the checkbox
const PIN_TRIES = 10;                 // wrong PINs allowed per 15 minutes per network
const DAY = 24 * 60 * 60 * 1000;
// Google review test: until this time, Loved it guests are split 50/50 between
// "ask"  = Google review screen first ("No thanks, I only want a cookie" always offered), then the cookie screen
// "same" = the earlier single screen (Google button with the cookie step below it).
// After it ends everyone gets "ask". The results page compares the two groups.
const GOOGLE_TEST_UNTIL = Date.parse("2026-12-25T06:59:59Z"); // end of Dec 24, 2026, Utah time
const FLOWS = ["ask", "same"];
// Old "What did you love?" chips (replaced by a typed box, Jan 2027). Kept so older answers still count.
const LOVED_CHIPS = ["Tasty food", "Fast service", "Friendly staff"];
// Where a guest came from, set by &via= in the survey link. Anything else (old signs, bag inserts,
// typed links) is saved as NULL and counted as "Other QR codes and links".
//   nfc   = NFC tag in the table sticker:  /?s=lehi&via=nfc
//   table = QR code on the table sticker:  /?s=lehi&via=table
const VIAS = { nfc: "Sticker NFC tap", table: "Sticker QR scan" };

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS responses (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     token TEXT NOT NULL UNIQUE,
     store TEXT NOT NULL,
     rating INTEGER NOT NULL,
     comment TEXT, name TEXT, phone TEXT,
     device TEXT,
     created_at INTEGER NOT NULL,
     status TEXT NOT NULL DEFAULT 'none',
     alerted_at INTEGER, followup_at INTEGER,
     resolved_at INTEGER, resolved_by TEXT, resolved_note TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS coupons (
     code TEXT PRIMARY KEY,
     response_id INTEGER NOT NULL,
     store TEXT NOT NULL,
     device TEXT,
     issued_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     redeemed_at INTEGER
   )`,
  `CREATE TABLE IF NOT EXISTS pin_fails (ip TEXT NOT NULL, at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sms_log (ip TEXT NOT NULL, at INTEGER NOT NULL)`,
  // Deals texts (marketing). One row per phone number with where it stands now,
  // plus a log of every opt-in and opt-out with the exact wording the guest agreed to.
  `CREATE TABLE IF NOT EXISTS sms_deals (
     phone TEXT PRIMARY KEY,
     store TEXT NOT NULL,
     status TEXT NOT NULL,
     opted_in_at INTEGER NOT NULL,
     opted_out_at INTEGER,
     source TEXT,
     consent_text TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS sms_consent_log (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     phone TEXT NOT NULL,
     store TEXT,
     action TEXT NOT NULL,
     source TEXT,
     consent_text TEXT,
     ip TEXT,
     user_agent TEXT,
     response_id INTEGER,
     at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_responses_status ON responses (status, alerted_at)`,
  `CREATE INDEX IF NOT EXISTS idx_coupons_device ON coupons (device, issued_at)`,
];
let schemaReady = false;
async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch(SCHEMA.map((sql) => db.prepare(sql)));
  // Added after launch: when the guest tapped a Google review link. The command
  // fails harmlessly once the column exists.
  const ADDED_LATER = [
    "ALTER TABLE responses ADD COLUMN google_clicked_at INTEGER",
    // Coupon by text: the link's secret, the number it went to, when, and how it was redeemed.
    "ALTER TABLE coupons ADD COLUMN redeem_token TEXT",
    "ALTER TABLE coupons ADD COLUMN sms_phone TEXT",
    "ALTER TABLE coupons ADD COLUMN sms_sent_at INTEGER",
    "ALTER TABLE coupons ADD COLUMN redeemed_via TEXT",
    "CREATE INDEX IF NOT EXISTS idx_coupons_token ON coupons (redeem_token)",
    "CREATE INDEX IF NOT EXISTS idx_coupons_sms ON coupons (sms_phone, sms_sent_at)",
    // Test mode: rows made from the test link (?test=1) are marked so they stay out of
    // the results and can be deleted in one go from the results page.
    "ALTER TABLE responses ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE coupons ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE sms_deals ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE sms_consent_log ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0",
    // Complaint log: complaints managers type in (phone call or in person) and make-it-right coupons.
    "ALTER TABLE responses ADD COLUMN source TEXT",       // NULL = survey; 'phone' or 'in_person' = logged by a manager
    "ALTER TABLE responses ADD COLUMN logged_by TEXT",
    "ALTER TABLE coupons ADD COLUMN kind TEXT",           // NULL = survey cookie; 'make_right' = sent by a manager
    "ALTER TABLE coupons ADD COLUMN offer TEXT",          // what it's for; NULL = the survey cookie
    "ALTER TABLE coupons ADD COLUMN sent_by TEXT",
    "ALTER TABLE coupons ADD COLUMN consent INTEGER",
    "ALTER TABLE coupons ADD COLUMN on_file INTEGER",     // 1 = offer kept on file for the guest's next visit (not texted)
    "ALTER TABLE coupons ADD COLUMN guest_name TEXT",
    "ALTER TABLE coupons ADD COLUMN guest_phone TEXT",
    // Google review test: which Loved it screen the guest saw, and taps on the Google link in the coupon text.
    "ALTER TABLE responses ADD COLUMN flow TEXT",
    "ALTER TABLE responses ADD COLUMN google_text_clicked_at INTEGER",
    "ALTER TABLE responses ADD COLUMN loved TEXT",        // chips the guest picked, e.g. "Tasty food|Friendly staff"
    "ALTER TABLE responses ADD COLUMN via TEXT",
    "ALTER TABLE responses ADD COLUMN loved_text TEXT",   // what the guest typed in "What did you love?" (Jan 2027)          // how the guest reached the survey: 'nfc', 'table' or NULL (see VIAS)
  ];
  for (const sql of ADDED_LATER) {
    try {
      await db.prepare(sql).run();
    } catch {}
  }
  schemaReady = true;
}

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });

const clean = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");

function randomString(length, alphabet) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let out = "";
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return out;
}
const newToken = () => randomString(32, "abcdefghijklmnopqrstuvwxyz0123456789");
// No 0/O, 1/I/L so a code is easy to read off a phone.
const newCouponCode = () => "CK" + randomString(6, "ABCDEFGHJKMNPQRSTUVWXYZ23456789");

function getCookie(request, name) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return "";
}

function sameText(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Checks the staff PIN and slows down guessing. Returns null when the PIN is right,
// otherwise the response to send back.
const checkPin = (env, request, pin) => checkSecret(env, request, pin, env.STAFF_PIN, "PIN");
const checkManager = (env, request, password) => checkSecret(env, request, password, env.MANAGER_PASSWORD, "password");

async function checkSecret(env, request, given, expected, word) {
  if (!expected) return json({ error: `The ${word} has not been set up yet.` }, 503);
  const pin = given;
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const now = Date.now();
  const since = now - 15 * 60 * 1000;
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM pin_fails WHERE ip = ? AND at > ?").bind(ip, since).first();
  if (row && row.n >= PIN_TRIES) return json({ error: "Too many wrong tries. Try again in 15 minutes." }, 429);
  if (sameText(String(pin || ""), String(expected))) return null;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO pin_fails (ip, at) VALUES (?, ?)").bind(ip, now),
    env.DB.prepare("DELETE FROM pin_fails WHERE at < ?").bind(now - DAY),
  ]);
  return json({ error: `Wrong ${word}.` }, 401);
}

async function postToChat(url, text) {
  if (!url) return false;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ text }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// ---- Texting (Twilio) ----
const smsOn = (env) => Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM);

// Returns a US number as +1XXXXXXXXXX, or "" if it is not a valid 10-digit number.
function normalizePhone(raw) {
  let d = String(raw || "").replace(/\D/g, "");
  if (d.length === 11 && d[0] === "1") d = d.slice(1);
  if (d.length !== 10 || d[0] === "0" || d[0] === "1") return "";
  return "+1" + d;
}

// Store name as guests know it, e.g. "Chubby's Express Lehi".
const placeName = (store) => `${store.name} ${String(store.city || "").split(",")[0]}`.trim();

// The exact checkbox wording. The page shows this text, and the same text is saved
// with each opt-in as proof of what the guest agreed to.
const dealsConsentText = (store) =>
  `Also text me deals and specials from ${placeName(store)}. Up to ${DEALS_PER_MONTH} msgs/month. ` +
  "Msg & data rates may apply. Consent is not a condition of purchase. Reply HELP for help, STOP to cancel.";

// Saves a deals opt-in (from the survey checkbox) or opt-out/opt-in (from a STOP/START reply).
async function recordDeals(env, { phone, storeKey, action, source, consentText, request, responseId, isTest = 0 }) {
  const now = Date.now();
  const ip = request ? request.headers.get("cf-connecting-ip") || "" : "";
  const ua = request ? clean(request.headers.get("user-agent") || "", 300) : "";
  const db = env.DB;
  const steps = [
    db.prepare(
      "INSERT INTO sms_consent_log (phone, store, action, source, consent_text, ip, user_agent, response_id, at, is_test) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(phone, storeKey || null, action, source, consentText || null, ip, ua, responseId || null, now, isTest ? 1 : 0),
  ];
  if (action === "opt_in") {
    steps.push(db.prepare(
      // A test sign-up never turns a real sign-up into a test one; a real sign-up makes it real.
      `INSERT INTO sms_deals (phone, store, status, opted_in_at, opted_out_at, source, consent_text, is_test)
       VALUES (?1, ?2, 'subscribed', ?3, NULL, ?4, ?5, ?6)
       ON CONFLICT(phone) DO UPDATE SET status = 'subscribed', opted_in_at = ?3, opted_out_at = NULL,
         source = ?4, consent_text = COALESCE(?5, sms_deals.consent_text), store = COALESCE(?2, sms_deals.store),
         is_test = MIN(sms_deals.is_test, ?6)`
    ).bind(phone, storeKey || "lehi", now, source, consentText || null, isTest ? 1 : 0));
  } else {
    steps.push(db.prepare(
      "UPDATE sms_deals SET status = 'opted_out', opted_out_at = ? WHERE phone = ?"
    ).bind(now, phone));
  }
  await db.batch(steps);
}

async function sendSms(env, to, text) {
  const base = env.TWILIO_API_BASE || "https://api.twilio.com";
  const form = new URLSearchParams({ To: to, Body: text });
  if (String(env.TWILIO_FROM).startsWith("MG")) form.set("MessagingServiceSid", env.TWILIO_FROM);
  else form.set("From", env.TWILIO_FROM);
  try {
    const res = await fetch(`${base}/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`, {
      method: "POST",
      headers: {
        authorization: "Basic " + btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`),
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    });
    if (!res.ok) console.log("Text was not accepted:", res.status, (await res.text()).slice(0, 300));
    return res.ok;
  } catch (err) {
    console.log("Text failed:", err);
    return false;
  }
}

// Texts the guest a link that redeems their coupon with one tap at the register.
// Returns { ok: true } or { error: "what to tell the guest" }.
async function textCoupon(env, request, origin, r, phoneRaw) {
  if (!smsOn(env)) return { error: "Texting is not available yet. Please show the code at the register." };
  const phone = normalizePhone(phoneRaw);
  if (!phone) return { error: "Enter a 10-digit US mobile number." };
  const now = Date.now();
  // Tests text the coupon made for that test rating; real guests get their device's newest unused coupon.
  const coupon = r.is_test
    ? await env.DB.prepare("SELECT * FROM coupons WHERE response_id = ? AND kind IS NULL AND redeemed_at IS NULL LIMIT 1").bind(r.id).first()
    : await env.DB.prepare(
      "SELECT * FROM coupons WHERE device = ? AND is_test = 0 AND kind IS NULL AND redeemed_at IS NULL AND expires_at > ? ORDER BY issued_at DESC LIMIT 1"
    ).bind(r.device, now).first();
  if (!coupon) return { error: "There is no unused coupon to send." };
  if (coupon.sms_sent_at) return { ok: true, already: true };

  // One texted coupon per phone number per week (test texts don't count, and tests skip the limit).
  if (!r.is_test) {
    const other = await env.DB.prepare(
      "SELECT code FROM coupons WHERE sms_phone = ? AND sms_sent_at > ? AND code != ? AND is_test = 0 AND kind IS NULL LIMIT 1"
    ).bind(phone, now - COUPON_COOLDOWN_DAYS * DAY, coupon.code).first();
    if (other) return { error: "We already texted a coupon to this number this week." };
  }

  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM sms_log WHERE ip = ? AND at > ?").bind(ip, now - 60 * 60 * 1000).first();
  if (recent && recent.n >= TEXTS_PER_NETWORK_PER_HOUR) {
    return { error: "Too many texts from this network right now. Please show the code at the register." };
  }

  // Mark it as sent first, so two quick taps cannot send two texts.
  // The link code is kept short so the whole text fits in one 160-character message.
  const linkToken = coupon.redeem_token || randomString(14, "abcdefghijklmnopqrstuvwxyz0123456789");
  const claimed = await env.DB.prepare(
    "UPDATE coupons SET redeem_token = ?, sms_phone = ?, sms_sent_at = ? WHERE code = ? AND sms_sent_at IS NULL"
  ).bind(linkToken, phone, now, coupon.code).run();
  if (!claimed.meta.changes) return { ok: true, already: true };

  const store = STORES[coupon.store] || { name: "Chubby's", city: "" };
  const place = placeName(store);
  const until = new Date(coupon.expires_at).toLocaleDateString("en-US", { timeZone: "America/Denver", month: "short", day: "numeric" });
  // Loved it guests who haven't tapped the on-screen Google button get a soft reminder in the same text.
  // The link goes through our site so the tap is counted, then on to Google.
  const googleLine = r.rating >= HAPPY_FROM && !r.google_clicked_at
    ? ` Enjoyed your visit? A quick Google review helps a lot: ${origin}/api/g?c=${linkToken}`
    : "";
  const sent = await sendSms(
    env, phone,
    `${place}: your free cookie is ready. Show at the register: ${origin}/r?c=${linkToken} Exp ${until}.${googleLine} Reply STOP to opt out.`
  );
  if (!sent) {
    await env.DB.prepare("UPDATE coupons SET sms_phone = NULL, sms_sent_at = NULL WHERE code = ?").bind(coupon.code).run();
    return { error: "We could not send the text. Please show the code at the register." };
  }
  await env.DB.batch([
    env.DB.prepare("INSERT INTO sms_log (ip, at) VALUES (?, ?)").bind(ip, now),
    env.DB.prepare("DELETE FROM sms_log WHERE at < ?").bind(now - DAY),
  ]);
  return { ok: true };
}

const couponOffer = (c) => c.offer || OFFER.replace(" on your next visit", "");
const couponRing = (c) => c.kind === "make_right"
  ? "Ring it with the Make It Right button in Genius."
  : "Ring it with the Review Free Cookie button.";
const channelLabel = (source) => (source === "phone" ? "📞 Phone call" : source === "in_person" ? "🗣️ In person" : "");

const when = (ms) =>
  new Date(ms).toLocaleString("en-US", { timeZone: "America/Denver", dateStyle: "medium", timeStyle: "short" });
// Ratings come from three faces: 5 = love, 3 = neutral, 1 = sad (2 and 4 are from the old 5-star version).
const stars = (n) => ({ 5: "😍 Loved it", 3: "😐 It was OK", 1: "🙁 Not good" }[n] || "★".repeat(n) + "☆".repeat(5 - n));

function complaintText(heading, r, origin) {
  const store = STORES[r.store] || { name: r.store, city: "" };
  return [
    `*${heading}*`,
    `${store.name} (${store.city})  ${r.source ? channelLabel(r.source) : stars(r.rating)}  ${when(r.created_at)}`,
    `*What went wrong:* ${r.comment || "(left blank)"}`,
    `*Guest:* ${r.name || "(no name)"}   *Phone:* ${r.phone || "(no phone)"}`,
    `Mark resolved: ${origin}/resolve?t=${r.token}`,
  ].join("\n");
}

// Re-sends complaints that are still open after 24 hours. Runs from the hourly check
// and also whenever a guest submits a rating, so it does not depend on one trigger.
async function runFollowups(env, origin) {
  const cutoff = Date.now() - FOLLOWUP_HOURS * 60 * 60 * 1000;
  const { results } = await env.DB.prepare(
    "SELECT * FROM responses WHERE status = 'open' AND is_test = 0 AND followup_at IS NULL AND alerted_at IS NOT NULL AND alerted_at <= ? LIMIT 20"
  ).bind(cutoff).all();
  let sent = 0;
  for (const r of results) {
    const ok = await postToChat(
      env.CHAT_WEBHOOK_FOLLOWUP,
      complaintText(`Still unresolved after ${FOLLOWUP_HOURS} hours`, r, origin)
    );
    if (ok) {
      await env.DB.prepare("UPDATE responses SET followup_at = ? WHERE id = ?").bind(Date.now(), r.id).run();
      sent++;
    }
  }
  return { due: results.length, sent };
}

// ---- Guest: rating ----
async function handleRating(context, body, origin) {
  const { env, request } = context;
  const storeKey = clean(body.store, 40) || "lehi";
  if (!STORES[storeKey]) return json({ error: "Unknown store." }, 400);
  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return json({ error: "Pick 1 to 5 stars." }, 400);

  const now = Date.now();
  let device = getCookie(request, "fbdev");
  const headers = {};
  if (!/^[a-z0-9]{32}$/.test(device)) {
    device = newToken();
    headers["set-cookie"] = `fbdev=${device}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`;
  }

  const token = newToken();
  const happy = rating >= HAPPY_FROM;
  const isTest = body.test === true ? 1 : 0;
  // Which Loved it screen to show. Tests can pick one with &flow=ask or &flow=same.
  let flow = null;
  if (happy) {
    if (isTest && FLOWS.includes(body.flow)) flow = body.flow;
    else if (now < GOOGLE_TEST_UNTIL) flow = crypto.getRandomValues(new Uint8Array(1))[0] < 128 ? "ask" : "same";
    else flow = "ask";
  }
  const via = Object.hasOwn(VIAS, body.via) ? body.via : null;
  const inserted = await env.DB.prepare(
    "INSERT INTO responses (token, store, rating, device, created_at, status, is_test, flow, via) VALUES (?, ?, ?, ?, ?, 'none', ?, ?, ?) RETURNING id"
  ).bind(token, storeKey, rating, device, now, isTest, flow, via).first();

  // One coupon per phone per week: a repeat visit inside that window gets the same
  // coupon back if it is still unused, and no new one if it was already used.
  let coupon = null;
  // Tests always get a fresh coupon, so every test run can be texted.
  const recent = isTest ? null : await env.DB.prepare(
    "SELECT code, expires_at, redeemed_at FROM coupons WHERE device = ? AND issued_at > ? AND is_test = ? ORDER BY issued_at DESC LIMIT 1"
  ).bind(device, now - COUPON_COOLDOWN_DAYS * DAY, isTest).first();
  if (recent) {
    if (!recent.redeemed_at && recent.expires_at > now) coupon = { code: recent.code, expiresAt: recent.expires_at };
  } else {
    for (let attempt = 0; attempt < 5 && !coupon; attempt++) {
      const code = newCouponCode();
      const expiresAt = now + COUPON_DAYS * DAY;
      try {
        await env.DB.prepare(
          "INSERT INTO coupons (code, response_id, store, device, issued_at, expires_at, is_test) VALUES (?, ?, ?, ?, ?, ?, ?)"
        ).bind(code, inserted.id, storeKey, device, now, expiresAt, isTest).run();
        coupon = { code, expiresAt };
      } catch {
        // code already exists: try another
      }
    }
  }

  context.waitUntil(runFollowups(env, origin).catch(() => {}));
  return json({ token, happy, flow, coupon, offer: OFFER, test: Boolean(isTest) }, 200, headers);
}

// ---- Guest: "what went wrong" form ----
async function handleFeedback(context, body, origin) {
  const { env, request } = context;
  const token = clean(body.token, 64);
  const r = await env.DB.prepare("SELECT * FROM responses WHERE token = ?").bind(token).first();
  if (!r) return json({ error: "We could not find your rating. Please start again." }, 404);
  if (r.rating >= HAPPY_FROM) return json({ ok: true });
  if (r.alerted_at) return json({ ok: true }); // already sent once

  const comment = clean(body.comment, 2000);
  const name = clean(body.name, 80);
  const phone = clean(body.phone, 30);
  if (!comment && !phone) return json({ error: "Tell us what went wrong or leave a number so we can reach you." }, 400);
  const wantsDeals = body.deals === true;
  if (wantsDeals && !normalizePhone(phone)) {
    return json({ error: "To get deals by text, enter a 10-digit US mobile number (or uncheck the box)." }, 400);
  }

  const now = Date.now();
  await env.DB.prepare(
    "UPDATE responses SET comment = ?, name = ?, phone = ?, status = 'open', alerted_at = ? WHERE id = ?"
  ).bind(comment, name, phone, now, r.id).run();

  // Tests skip the Google Chat alert (and the 24-hour follow-up).
  if (!r.is_test) {
    const sent = await postToChat(
      env.CHAT_WEBHOOK_ALERTS,
      complaintText("New low rating", { ...r, comment, name, phone }, origin)
    );
    if (!sent) console.log("Chat alert was not delivered for response", r.id);
  }

  if (wantsDeals) {
    await recordDeals(env, {
      phone: normalizePhone(phone), storeKey: r.store, action: "opt_in", source: "survey_low_rating",
      consentText: dealsConsentText(STORES[r.store] || STORES.lehi), request, responseId: r.id, isTest: r.is_test,
    });
  }

  // If texting is on and they left a mobile number, text their coupon link as well.
  let texted = false;
  if (smsOn(env) && normalizePhone(phone)) {
    const t = await textCoupon(env, request, origin, r, phone);
    texted = t.ok === true;
  }
  return json({ ok: true, texted });
}

// ---- Guest: "text me my coupon" ----
async function handleTextMe(context, body, origin) {
  const { env, request } = context;
  const r = await env.DB.prepare("SELECT * FROM responses WHERE token = ?").bind(clean(body.token, 64)).first();
  if (!r) return json({ error: "We could not find your rating. Please start again." }, 404);
  const phone = normalizePhone(body.phone);
  if (!phone) return json({ error: "Enter a 10-digit US mobile number." }, 400);
  const wantsDeals = body.deals === true;

  // The deals checkbox is saved on its own: the coupon comes either way.
  if (wantsDeals) {
    await recordDeals(env, {
      phone, storeKey: r.store, action: "opt_in", source: "survey_happy",
      consentText: dealsConsentText(STORES[r.store] || STORES.lehi), request, responseId: r.id, isTest: r.is_test,
    });
  }
  if (!r.phone) {
    await env.DB.prepare("UPDATE responses SET phone = ? WHERE id = ?").bind(clean(body.phone, 30), r.id).run();
  }

  // Until texting is switched on, keep the number (and any deals opt-in) and point to the on-screen code.
  if (!smsOn(env)) return json({ ok: true, texted: false, deals: wantsDeals });

  const t = await textCoupon(env, request, origin, r, body.phone);
  if (t.error) return json({ error: t.error, deals: wantsDeals }, 400);
  return json({ ok: true, texted: true, deals: wantsDeals });
}

// ---- Twilio: replies from guests (STOP / START) ----
// Twilio itself blocks texts after STOP and sends the standard replies; this only
// keeps the deals list in step. Requests are checked against Twilio's signature.
const STOP_WORDS = ["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "OPTOUT", "REVOKE"];
const START_WORDS = ["START", "UNSTOP", "YES"];

async function twilioSignatureOk(env, request, params) {
  const given = request.headers.get("x-twilio-signature") || "";
  if (!env.TWILIO_AUTH_TOKEN || !given) return false;
  let data = request.url;
  for (const key of [...params.keys()].sort()) data += key + params.get(key);
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(env.TWILIO_AUTH_TOKEN), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  const expected = btoa(String.fromCharCode(...new Uint8Array(sig)));
  return sameText(given, expected);
}

async function handleTwilioInbound(context) {
  const { env, request } = context;
  const twiml = new Response('<?xml version="1.0" encoding="UTF-8"?><Response></Response>', {
    headers: { "content-type": "text/xml; charset=utf-8" },
  });
  const params = new URLSearchParams(await request.text());
  if (!(await twilioSignatureOk(env, request, params))) return new Response("Not allowed.", { status: 403 });
  const phone = normalizePhone(params.get("From"));
  // Twilio's Advanced Opt-Out marks keyword replies with OptOutType (STOP, START, HELP).
  const word = String(params.get("OptOutType") || params.get("Body") || "").trim().toUpperCase().replace(/[^A-Z]/g, "");
  if (!phone) return twiml;
  if (STOP_WORDS.includes(word)) {
    await recordDeals(env, { phone, action: "opt_out", source: "reply_" + word });
  } else if (START_WORDS.includes(word)) {
    // Only puts back someone who was on the deals list before.
    const had = await env.DB.prepare("SELECT store FROM sms_deals WHERE phone = ?").bind(phone).first();
    if (had) await recordDeals(env, { phone, storeKey: had.store, action: "opt_in", source: "reply_" + word });
  }
  return twiml;
}

// ---- Coupon link from the text: look it up, and redeem it with one tap ----
async function couponByLink(env, linkToken) {
  if (!/^[a-z0-9]{14}$/.test(linkToken)) return null;
  return env.DB.prepare("SELECT * FROM coupons WHERE redeem_token = ?").bind(linkToken).first();
}

function couponView(c) {
  const now = Date.now();
  if (!c) return { state: "unknown", message: "We could not find this coupon. Check that you opened the full link from your text." };
  const store = STORES[c.store] || { name: "Chubby's", city: "" };
  const base = { storeName: store.name, storeCity: store.city, offer: couponOffer(c), ring: couponRing(c) };
  if (c.redeemed_at) {
    const secondsLeft = Math.round((c.redeemed_at + REDEEM_SCREEN_MINUTES * 60000 - now) / 1000);
    return secondsLeft > 0
      ? { ...base, state: "redeemed", redeemedAt: when(c.redeemed_at), secondsLeft }
      : { ...base, state: "used", message: `This coupon was already redeemed on ${when(c.redeemed_at)}.` };
  }
  if (c.expires_at < now) return { ...base, state: "expired", message: `This coupon expired on ${when(c.expires_at)}.` };
  return { ...base, state: "valid", expires: when(c.expires_at) };
}

async function handleRedeemLink(context, body) {
  const { env } = context;
  const linkToken = clean(body.c, 40);
  const now = Date.now();
  if (/^[a-z0-9]{14}$/.test(linkToken)) {
    await env.DB.prepare(
      "UPDATE coupons SET redeemed_at = ?, redeemed_via = 'link' WHERE redeem_token = ? AND redeemed_at IS NULL AND expires_at >= ?"
    ).bind(now, linkToken, now).run();
  }
  return json(couponView(await couponByLink(env, linkToken)));
}

// ---- Staff: redeem a coupon ----
async function handleRedeem(context, body) {
  const { env, request } = context;
  const denied = await checkPin(env, request, body.pin);
  if (denied) return denied;
  const code = clean(body.code, 20).toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!code) return json({ error: "Type the code from the guest's phone." }, 400);
  const c = await env.DB.prepare("SELECT * FROM coupons WHERE code = ?").bind(code).first();
  if (!c) return json({ result: "unknown", message: "No coupon with that code. Check the letters and try again." });
  if (c.redeemed_at) return json({ result: "used", message: `Already used on ${when(c.redeemed_at)}.` });
  const now = Date.now();
  if (c.expires_at < now) return json({ result: "expired", message: `Expired on ${when(c.expires_at)}.` });
  const done = await env.DB.prepare("UPDATE coupons SET redeemed_at = ?, redeemed_via = 'staff' WHERE code = ? AND redeemed_at IS NULL").bind(now, code).run();
  if (!done.meta.changes) return json({ result: "used", message: "Already used a moment ago." });
  return json({ result: "valid", message: `Valid: ${couponOffer(c)}. ${couponRing(c)} Now marked as used.` });
}

// ---- Staff: mark a complaint resolved ----
async function handleResolve(context, body) {
  const { env, request } = context;
  // Staff use the PIN (from the alert link); the results page uses the manager password.
  const denied = body.password !== undefined
    ? await checkManager(env, request, body.password)
    : await checkPin(env, request, body.pin);
  if (denied) return denied;
  const token = clean(body.token, 64);
  const r = await env.DB.prepare("SELECT * FROM responses WHERE token = ?").bind(token).first();
  if (!r || r.status === "none") return json({ error: "No complaint found for this link." }, 404);
  const summary = { rating: r.rating, comment: r.comment, name: r.name, phone: r.phone, receivedAt: when(r.created_at) };
  if (r.status === "resolved") {
    return json({ result: "already", message: `Already resolved by ${r.resolved_by || "staff"} on ${when(r.resolved_at)}.`, summary });
  }
  const by = clean(body.by, 60);
  if (!by) return json({ error: "Type your name so we know who followed up." }, 400);
  await env.DB.prepare(
    "UPDATE responses SET status = 'resolved', resolved_at = ?, resolved_by = ?, resolved_note = ? WHERE id = ?"
  ).bind(Date.now(), by, clean(body.note, 1000), r.id).run();
  return json({ result: "resolved", message: "Marked resolved. Thank you.", summary });
}

// ---- Guest tapped a Google review link (we can see the tap, not whether a review was posted) ----
async function handleClick(context, body) {
  const token = clean(body.token, 64);
  if (token) {
    await context.env.DB.prepare(
      "UPDATE responses SET google_clicked_at = ? WHERE token = ? AND google_clicked_at IS NULL"
    ).bind(Date.now(), token).run();
  }
  return json({ ok: true });
}

// ---- Guest typed "What did you love?" (saved whether or not they go on to Google) ----
async function handleLoved(context, body) {
  const token = clean(body.token, 64);
  const text = clean(body.lovedText, 500);
  if (token && text) {
    await context.env.DB.prepare("UPDATE responses SET loved_text = ? WHERE token = ?").bind(text, token).run();
  }
  return json({ ok: true });
}

// ---- Owner and manager: results page ----
const denverDay = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/Denver" }); // YYYY-MM-DD

async function handleResults(context, body) {
  const { env, request } = context;
  const denied = await checkManager(env, request, body.password);
  if (denied) return denied;

  const storeKey = clean(body.store, 40) || "lehi";
  if (!STORES[storeKey]) return json({ error: "Unknown store." }, 400);
  const days = [7, 30, 90, 365].includes(Number(body.days)) ? Number(body.days) : 30;
  const now = Date.now();
  const since = now - days * DAY;
  const db = env.DB;

  const [ratings, open, resolved, coupons, deals, tests, makeRight, googleTest] = await db.batch([
    db.prepare("SELECT rating, created_at, google_clicked_at, loved, loved_text, via FROM responses WHERE store = ? AND is_test = 0 AND source IS NULL AND created_at > ? ORDER BY created_at LIMIT 20000").bind(storeKey, since),
    db.prepare("SELECT id, token, rating, comment, name, phone, created_at, alerted_at, followup_at, source, logged_by FROM responses WHERE store = ? AND is_test = 0 AND status = 'open' ORDER BY alerted_at").bind(storeKey),
    db.prepare("SELECT id, token, rating, comment, name, phone, created_at, resolved_at, resolved_by, resolved_note, source, logged_by FROM responses WHERE store = ? AND is_test = 0 AND status = 'resolved' AND resolved_at > ? ORDER BY resolved_at DESC LIMIT 100").bind(storeKey, since),
    db.prepare(
      `SELECT COUNT(*) AS issued,
              SUM(CASE WHEN redeemed_at IS NOT NULL THEN 1 ELSE 0 END) AS redeemed,
              SUM(CASE WHEN redeemed_at IS NULL AND expires_at < ?1 THEN 1 ELSE 0 END) AS expired,
              SUM(CASE WHEN redeemed_at IS NULL AND expires_at >= ?1 THEN 1 ELSE 0 END) AS unused
       FROM coupons WHERE store = ?2 AND is_test = 0 AND kind IS NULL AND issued_at > ?3`
    ).bind(now, storeKey, since),
    db.prepare("SELECT phone, status, opted_in_at, opted_out_at, source FROM sms_deals WHERE store = ? AND is_test = 0 ORDER BY opted_in_at DESC LIMIT 1000").bind(storeKey),
    db.prepare(
      `SELECT (SELECT COUNT(*) FROM responses WHERE is_test = 1) AS ratings,
              (SELECT COUNT(*) FROM coupons WHERE is_test = 1) AS coupons,
              (SELECT COUNT(*) FROM sms_deals WHERE is_test = 1) AS deals`
    ),
    db.prepare(
      "SELECT response_id, offer, sent_by, issued_at, redeemed_at, expires_at, sms_sent_at, code, on_file FROM coupons WHERE store = ? AND kind = 'make_right' AND issued_at > ? ORDER BY issued_at"
    ).bind(storeKey, now - 400 * DAY),
    db.prepare(
      `SELECT flow, COUNT(*) AS loved,
              SUM(CASE WHEN google_clicked_at IS NOT NULL THEN 1 ELSE 0 END) AS taps,
              SUM(CASE WHEN google_text_clicked_at IS NOT NULL THEN 1 ELSE 0 END) AS textTaps
       FROM responses WHERE store = ? AND is_test = 0 AND source IS NULL AND flow IS NOT NULL AND created_at <= ? GROUP BY flow`
    ).bind(storeKey, GOOGLE_TEST_UNTIL),
  ]);
  // Make-it-right coupons, grouped by complaint for the cards, and counted for the period.
  const mrByResponse = new Map();
  for (const m of makeRight.results) {
    const list = mrByResponse.get(m.response_id) || [];
    list.push({
      offer: m.offer, by: m.sent_by, sentAt: when(m.issued_at), texted: Boolean(m.sms_sent_at), onFile: Boolean(m.on_file), code: m.code,
      state: m.redeemed_at ? "Redeemed " + when(m.redeemed_at) : m.expires_at < now ? "Expired" : "Not used yet",
    });
    mrByResponse.set(m.response_id, list);
  }
  const mrPeriod = makeRight.results.filter((m) => m.issued_at > since);

  const rows = ratings.results;
  const byStar = [0, 0, 0, 0, 0];
  const byDay = new Map();
  let sum = 0, happy = 0, clicks = 0, lovedAny = 0;
  const lovedNotes = [];
  const lovedCounts = Object.fromEntries(LOVED_CHIPS.map((x) => [x, 0]));
  const viaCounts = Object.fromEntries([...Object.keys(VIAS), "other"].map((k) => [k, { ratings: 0, loved: 0, taps: 0 }]));
  for (const r of rows) {
    const v = viaCounts[Object.hasOwn(VIAS, r.via) ? r.via : "other"];
    v.ratings++;
    if (r.rating >= HAPPY_FROM) v.loved++;
    if (r.google_clicked_at) v.taps++;
    if (r.loved_text) lovedNotes.push({ text: r.loved_text, at: when(r.created_at), google: Boolean(r.google_clicked_at) });
    if (r.loved) {
      lovedAny++;
      for (const x of r.loved.split("|")) if (x in lovedCounts) lovedCounts[x]++;
    }
    byStar[r.rating - 1]++;
    sum += r.rating;
    if (r.rating >= HAPPY_FROM) happy++;
    if (r.google_clicked_at) clicks++;
    const day = denverDay(r.created_at);
    const d = byDay.get(day) || { day, count: 0, sum: 0, happy: 0 };
    d.count++; d.sum += r.rating; if (r.rating >= HAPPY_FROM) d.happy++;
    byDay.set(day, d);
  }
  const c = coupons.results[0] || {};
  const store = STORES[storeKey];
  const groups = Object.fromEntries(FLOWS.map((f) => {
    const g = googleTest.results.find((x) => x.flow === f) || { loved: 0, taps: 0, textTaps: 0 };
    return [f, { loved: g.loved, taps: g.taps || 0, textTaps: g.textTaps || 0, rate: g.loved ? Math.round(((g.taps || 0) / g.loved) * 100) : null }];
  }));
  return json({
    googleTest: { ...groups, running: now < GOOGLE_TEST_UNTIL, ends: when(GOOGLE_TEST_UNTIL) },
    via: Object.entries(viaCounts).map(([k, v]) => ({ key: k, label: VIAS[k] || "Other QR / links", ...v })),
    loved: { guests: lovedAny, counts: LOVED_CHIPS.map((x) => ({ item: x, count: lovedCounts[x] })), notes: lovedNotes.reverse().slice(0, 200) },
    store: { key: storeKey, name: store.name, city: store.city },
    days,
    summary: {
      ratings: rows.length,
      average: rows.length ? Math.round((sum / rows.length) * 100) / 100 : null,
      happy,
      happyShare: rows.length ? Math.round((happy / rows.length) * 100) : null,
      googleClicks: clicks,
      byStar,
    },
    daily: [...byDay.values()].reverse().map((d) => ({
      day: d.day, count: d.count, average: Math.round((d.sum / d.count) * 100) / 100, happy: d.happy,
    })),
    open: open.results.map((r) => ({
      token: r.token, rating: r.rating, comment: r.comment, name: r.name, phone: r.phone,
      channel: r.source || null, loggedBy: r.logged_by || null, makeRight: mrByResponse.get(r.id) || [],
      receivedAt: when(r.created_at), hoursOpen: Math.floor((now - (r.alerted_at || r.created_at)) / 3600000),
      followedUp: Boolean(r.followup_at),
    })),
    resolved: resolved.results.map((r) => ({
      token: r.token, rating: r.rating, comment: r.comment, name: r.name, phone: r.phone,
      channel: r.source || null, loggedBy: r.logged_by || null, makeRight: mrByResponse.get(r.id) || [],
      receivedAt: when(r.created_at), resolvedAt: when(r.resolved_at), resolvedBy: r.resolved_by, note: r.resolved_note,
    })),
    coupons: { issued: c.issued || 0, redeemed: c.redeemed || 0, expired: c.expired || 0, unused: c.unused || 0 },
    tests: tests.results[0] || { ratings: 0, coupons: 0, deals: 0 },
    makeRight: {
      sent: mrPeriod.length,
      redeemed: mrPeriod.filter((m) => m.redeemed_at).length,
      items: MAKE_RIGHT_ITEMS,
    },
    deals: {
      subscribed: deals.results.filter((d) => d.status === "subscribed").length,
      optedOut: deals.results.filter((d) => d.status === "opted_out").length,
      newInPeriod: deals.results.filter((d) => d.status === "subscribed" && d.opted_in_at > since).length,
      list: deals.results.map((d) => ({
        phone: d.phone.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3"),
        status: d.status,
        optedInAt: when(d.opted_in_at),
        optedOutAt: d.opted_out_at ? when(d.opted_out_at) : null,
        source: d.source === "survey_happy" ? "Survey (loved it)" : d.source === "survey_low_rating" ? "Survey (low rating)" : "Text reply",
      })),
    },
  });
}

// ---- Manager: every low rating since launch, for the download button ----
async function handleExportLow(context, body) {
  const { env, request } = context;
  const denied = await checkManager(env, request, body.password);
  if (denied) return denied;
  const storeKey = clean(body.store, 40) || "lehi";
  if (!STORES[storeKey]) return json({ error: "Unknown store." }, 400);
  const { results } = await env.DB.prepare(
    `SELECT created_at, rating, name, phone, comment, status, resolved_at, resolved_by, resolved_note, followup_at, source, logged_by,
            (SELECT group_concat(offer || CASE WHEN on_file = 1 THEN ', on file' ELSE '' END || ' (' || CASE WHEN redeemed_at IS NOT NULL THEN 'redeemed' ELSE 'not used' END || ')', '; ')
               FROM coupons WHERE response_id = responses.id AND kind = 'make_right') AS make_right
     FROM responses WHERE store = ? AND is_test = 0 AND rating < ? ORDER BY created_at DESC LIMIT 20000`
  ).bind(storeKey, HAPPY_FROM).all();
  const face = { 3: "It was OK", 1: "Not good" };
  return json({
    rows: results.map((r) => ({
      date: when(r.created_at),
      face: r.source ? channelLabel(r.source).replace(/^\S+ /, "") : face[r.rating] || r.rating + " stars (old)",
      loggedBy: r.logged_by || "",
      coupons: r.make_right || "",
      name: r.name || "",
      phone: r.phone || "",
      comment: r.comment || "",
      status: r.status === "resolved" ? "Resolved" : r.status === "open" ? "Open" : "No message left",
      followedUp: r.followup_at ? "Yes" : "",
      resolvedAt: r.resolved_at ? when(r.resolved_at) : "",
      resolvedBy: r.resolved_by || "",
      note: r.resolved_note || "",
    })),
  });
}

// ---- Manager: make-it-right coupons ----
function pickItem(body) {
  const item = clean(body.item, 40);
  if (item === "Other") {
    const other = clean(body.other, 40);
    return other ? { offer: other } : { error: "Type what the coupon is for." };
  }
  if (!MAKE_RIGHT_ITEMS.includes(item)) return { error: "Pick what the coupon is for." };
  return { offer: item };
}

// Makes the coupon, then texts the guest a one-tap link. If the text can't go out,
// the coupon is still made and the code is returned so the manager can give it to the guest.
async function sendMakeRight(env, origin, { r, phone, offer, by, consent }) {
  const now = Date.now();
  const expiresAt = now + COUPON_DAYS * DAY;
  const linkToken = randomString(14, "abcdefghijklmnopqrstuvwxyz0123456789");
  let code = null;
  for (let attempt = 0; attempt < 5 && !code; attempt++) {
    const c = newCouponCode();
    try {
      await env.DB.prepare(
        `INSERT INTO coupons (code, response_id, store, device, issued_at, expires_at, kind, offer, sent_by, consent, redeem_token)
         VALUES (?, ?, ?, NULL, ?, ?, 'make_right', ?, ?, ?, ?)`
      ).bind(c, r.id, r.store, now, expiresAt, offer, by, consent ? 1 : 0, linkToken).run();
      code = c;
    } catch {}
  }
  if (!code) return { error: "Could not make the coupon. Try again." };
  const expires = when(expiresAt);
  if (!smsOn(env)) return { texted: false, code, offer, expires, reason: "Texting is not switched on." };
  const store = STORES[r.store] || { name: "Chubby's", city: "" };
  const until = new Date(expiresAt).toLocaleDateString("en-US", { timeZone: "America/Denver", month: "short", day: "numeric" });
  const sent = await sendSms(env, phone,
    `${placeName(store)}: Sorry we missed the mark. Here's a ${offer.toLowerCase()} on us: ${origin}/r?c=${linkToken} Exp ${until}. Reply STOP to opt out.`);
  if (!sent) return { texted: false, code, offer, expires, reason: "The text didn't go through. The guest may have replied STOP." };
  await env.DB.prepare("UPDATE coupons SET sms_phone = ?, sms_sent_at = ? WHERE code = ?").bind(phone, now, code).run();
  return { texted: true, code, offer, expires };
}

// Keeps a make-it-right offer on file (no text). Staff find it by name or phone and redeem it in person.
async function makeOfferOnFile(env, { r, offer, by, name, phone }) {
  const now = Date.now();
  const expiresAt = now + COUPON_DAYS * DAY;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newCouponCode();
    try {
      await env.DB.prepare(
        `INSERT INTO coupons (code, response_id, store, device, issued_at, expires_at, kind, offer, sent_by, on_file, guest_name, guest_phone)
         VALUES (?, ?, ?, NULL, ?, ?, 'make_right', ?, ?, 1, ?, ?)`
      ).bind(code, r.id, r.store, now, expiresAt, offer, by, name || null, phone || null).run();
      return { code, offer, expires: when(expiresAt) };
    } catch {}
  }
  return { error: "Could not save the offer. Try again." };
}

const lastFour = (p) => { const d = String(p || "").replace(/\D/g, ""); return d.length >= 4 ? d.slice(-4) : ""; };

// Open offers on file (not redeemed, not expired). Staff (PIN) and managers (password) can list and redeem.
async function checkStaffOrManager(env, request, body) {
  return body.password !== undefined ? checkManager(env, request, body.password) : checkPin(env, request, body.pin);
}
async function handleOffers(context, body) {
  const { env, request } = context;
  const denied = await checkStaffOrManager(env, request, body);
  if (denied) return denied;
  const storeKey = clean(body.store, 40) || "lehi";
  const { results } = await env.DB.prepare(
    `SELECT c.code, c.offer, c.sent_by, c.issued_at, c.expires_at, c.guest_name, c.guest_phone, r.comment
     FROM coupons c LEFT JOIN responses r ON r.id = c.response_id
     WHERE c.store = ? AND c.on_file = 1 AND c.redeemed_at IS NULL AND c.expires_at >= ? ORDER BY c.issued_at DESC LIMIT 500`
  ).bind(storeKey, Date.now()).all();
  const isManager = body.password !== undefined;
  return json({
    offers: results.map((o) => ({
      code: o.code, offer: o.offer, by: o.sent_by, leftAt: when(o.issued_at), expires: when(o.expires_at),
      name: o.guest_name || "", phoneLast4: lastFour(o.guest_phone),
      // Managers also see the full number and what happened; cashiers only see the last 4 digits.
      phone: isManager ? o.guest_phone || "" : undefined, reason: isManager ? o.comment || "" : undefined,
    })),
  });
}
async function handleRedeemOffer(context, body) {
  const { env, request } = context;
  const denied = await checkStaffOrManager(env, request, body);
  if (denied) return denied;
  const code = clean(body.code, 20).toUpperCase().replace(/[^A-Z0-9]/g, "");
  const now = Date.now();
  const c = await env.DB.prepare("SELECT * FROM coupons WHERE code = ? AND on_file = 1").bind(code).first();
  if (!c) return json({ error: "Offer not found." }, 404);
  if (c.redeemed_at) return json({ result: "used", message: `Already redeemed on ${when(c.redeemed_at)}.` });
  if (c.expires_at < now) return json({ result: "expired", message: `Expired on ${when(c.expires_at)}.` });
  const done = await env.DB.prepare(
    "UPDATE coupons SET redeemed_at = ?, redeemed_via = 'on_file' WHERE code = ? AND redeemed_at IS NULL"
  ).bind(now, code).run();
  if (!done.meta.changes) return json({ result: "used", message: "Already redeemed a moment ago." });
  return json({ result: "valid", message: `Redeemed: ${couponOffer(c)} for ${c.guest_name || "the guest"}. ${couponRing(c)}` });
}

// Log a complaint that came in by phone or in person.
async function handleLogComplaint(context, body, origin) {
  const { env, request } = context;
  const denied = await checkManager(env, request, body.password);
  if (denied) return denied;
  const storeKey = clean(body.store, 40) || "lehi";
  if (!STORES[storeKey]) return json({ error: "Unknown store." }, 400);
  const source = body.channel === "in_person" ? "in_person" : body.channel === "phone" ? "phone" : null;
  if (!source) return json({ error: "Pick how the guest told us: phone call or in person." }, 400);
  const comment = clean(body.comment, 2000);
  if (!comment) return json({ error: "Describe what happened." }, 400);
  const by = clean(body.by, 60);
  if (!by) return json({ error: "Type your name." }, 400);
  const name = clean(body.name, 80);
  const phoneRaw = clean(body.phone, 30);
  const action = ["coupon", "offer", "resolve", "open"].includes(body.action) ? body.action : null;
  if (!action) return json({ error: "Pick what to do: text a coupon, leave an offer on file, mark resolved, or save as open." }, 400);

  let item = null, phone = null;
  if (action === "coupon") {
    item = pickItem(body);
    if (item.error) return json({ error: item.error }, 400);
    phone = normalizePhone(phoneRaw);
    if (!phone) return json({ error: "Enter the guest's 10-digit mobile number to text the coupon." }, 400);
    if (body.consent !== true) return json({ error: "Check the box once the guest agrees to get the text." }, 400);
  }
  if (action === "offer") {
    item = pickItem(body);
    if (item.error) return json({ error: item.error }, 400);
    if (!name && !phoneRaw) return json({ error: "Enter the guest's name or phone so staff can find the offer." }, 400);
  }

  const now = Date.now();
  const status = action === "open" ? "open" : "resolved";
  const note = clean(body.note, 1000);
  const r = await env.DB.prepare(
    `INSERT INTO responses (token, store, rating, device, created_at, status, comment, name, phone, alerted_at, source, logged_by,
                            resolved_at, resolved_by, resolved_note, is_test)
     VALUES (?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0) RETURNING *`
  ).bind(newToken(), storeKey, now, status, comment, name, phoneRaw, now, source, by,
    status === "resolved" ? now : null, status === "resolved" ? by : null, status === "resolved" ? note : null).first();

  if (action === "offer") {
    const off = await makeOfferOnFile(env, { r, offer: item.offer, by, name, phone: phoneRaw });
    if (off.error) return json({ error: off.error }, 500);
    await env.DB.prepare("UPDATE responses SET resolved_note = ? WHERE id = ?")
      .bind(`Offer on file: ${off.offer}` + (note ? ". " + note : ""), r.id).run();
    return json({ ok: true, status, offer: off });
  }
  if (action !== "coupon") return json({ ok: true, status });
  const sent = await sendMakeRight(env, origin, { r, phone, offer: item.offer, by, consent: true });
  if (sent.error) return json({ error: sent.error }, 500);
  const record = (sent.texted ? `Texted coupon: ${sent.offer}` : `Coupon ${sent.code}: ${sent.offer} (not texted)`) + (note ? ". " + note : "");
  await env.DB.prepare("UPDATE responses SET resolved_note = ? WHERE id = ?").bind(record, r.id).run();
  return json({ ok: true, status, coupon: sent });
}

// Text a make-it-right coupon to a guest from a complaint card (survey or logged).
async function handleSendCoupon(context, body, origin) {
  const { env, request } = context;
  const denied = await checkManager(env, request, body.password);
  if (denied) return denied;
  const r = await env.DB.prepare("SELECT * FROM responses WHERE token = ?").bind(clean(body.token, 64)).first();
  if (!r || r.status === "none") return json({ error: "Complaint not found." }, 404);
  const item = pickItem(body);
  if (item.error) return json({ error: item.error }, 400);
  const by = clean(body.by, 60);
  if (!by) return json({ error: "Type your name." }, 400);
  const phone = normalizePhone(r.phone);
  if (!phone) return json({ error: "This guest didn't leave a mobile number." }, 400);
  // Survey guests left their number to be contacted; for logged complaints, confirm the guest agreed.
  if (r.source && body.consent !== true) return json({ error: "Check the box once the guest agrees to get the text." }, 400);

  const sent = await sendMakeRight(env, origin, { r, phone, offer: item.offer, by, consent: body.consent === true });
  if (sent.error) return json({ error: sent.error }, 500);
  if (r.status === "open") {
    await env.DB.prepare(
      "UPDATE responses SET status = 'resolved', resolved_at = ?, resolved_by = ?, resolved_note = ? WHERE id = ?"
    ).bind(Date.now(), by, sent.texted ? `Texted coupon: ${sent.offer}` : `Coupon ${sent.code}: ${sent.offer} (not texted)`, r.id).run();
  }
  return json({ ok: true, coupon: sent });
}

// ---- Manager: delete everything made from the test link ----
async function handleDeleteTests(context, body) {
  const { env, request } = context;
  const denied = await checkManager(env, request, body.password);
  if (denied) return denied;
  const db = env.DB;
  const [c, r, d, l] = await db.batch([
    db.prepare("DELETE FROM coupons WHERE is_test = 1 OR response_id IN (SELECT id FROM responses WHERE is_test = 1)"),
    db.prepare("DELETE FROM responses WHERE is_test = 1"),
    db.prepare("DELETE FROM sms_deals WHERE is_test = 1"),
    db.prepare("DELETE FROM sms_consent_log WHERE is_test = 1"),
  ]);
  return json({ ok: true, deleted: { coupons: c.meta.changes, ratings: r.meta.changes, deals: d.meta.changes, log: l.meta.changes } });
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const route = url.pathname.replace(/^\/api\//, "").replace(/\/$/, "");
  const origin = url.origin;

  if (!env.DB) return json({ error: "The database is not connected yet." }, 503);

  try {
    await ensureSchema(env.DB);

    if (request.method === "GET" && route === "store") {
      const key = url.searchParams.get("s") || "lehi";
      const store = STORES[key];
      if (!store) return json({ error: "Unknown store." }, 404);
      return json({
        key, name: store.name, city: store.city, googleReviewUrl: store.googleReviewUrl, offer: OFFER, happyFrom: HAPPY_FROM,
        smsEnabled: smsOn(env), dealsConsentText: dealsConsentText(store),
      });
    }

    // Opening the link from the text only looks the coupon up. It never redeems it,
    // because phones open links on their own to make previews.
    if (request.method === "GET" && route === "coupon") {
      return json(couponView(await couponByLink(env, url.searchParams.get("c") || "")));
    }

    // Google link from the coupon text: count the tap, then send the guest on to Google.
    if (request.method === "GET" && route === "g") {
      const c = await couponByLink(env, url.searchParams.get("c") || "");
      if (c) {
        await env.DB.prepare(
          "UPDATE responses SET google_text_clicked_at = ? WHERE id = ? AND google_text_clicked_at IS NULL"
        ).bind(Date.now(), c.response_id).run();
      }
      const store = STORES[c ? c.store : "lehi"] || STORES.lehi;
      return Response.redirect(store.googleReviewUrl, 302);
    }

    if (route === "cron") {
      const key = url.searchParams.get("key") || request.headers.get("x-cron-key") || "";
      if (!env.CRON_KEY || !sameText(key, String(env.CRON_KEY))) return json({ error: "Not allowed." }, 401);
      return json(await runFollowups(env, origin));
    }

    // Google review alerts to Chat, every 10 minutes (.github/workflows/reviews.yml).
    // Add ?dry=1 to see what would be sent without posting or saving anything.
    if (route === "cron-reviews") {
      const key = url.searchParams.get("key") || request.headers.get("x-cron-key") || "";
      if (!env.CRON_KEY || !sameText(key, String(env.CRON_KEY))) return json({ error: "Not allowed." }, 401);
      try {
        return json(await runReviewAlerts(env, postToChat, { dry: url.searchParams.get("dry") === "1" }));
      } catch (err) {
        console.log("Review alerts:", err && err.message ? err.message : err);
        return json({ ok: false, error: "The review check failed. It runs again in a few minutes." }, 502);
      }
    }

    if (request.method !== "POST") return json({ error: "Not found." }, 404);
    if (route === "twilio-inbound") return await handleTwilioInbound(context);
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: "Bad request." }, 400);
    }
    if (!body || typeof body !== "object") return json({ error: "Bad request." }, 400);

    if (route === "rating") return await handleRating(context, body, origin);
    if (route === "feedback") return await handleFeedback(context, body, origin);
    if (route === "redeem") return await handleRedeem(context, body);
    if (route === "resolve") return await handleResolve(context, body);
    if (route === "click") return await handleClick(context, body);
    if (route === "loved") return await handleLoved(context, body);
    if (route === "textme") return await handleTextMe(context, body, origin);
    if (route === "redeem-link") return await handleRedeemLink(context, body);
    if (route === "results") return await handleResults(context, body);
    if (route === "delete-tests") return await handleDeleteTests(context, body);
    if (route === "export-low") return await handleExportLow(context, body);
    if (route === "log-complaint") return await handleLogComplaint(context, body, origin);
    if (route === "send-coupon") return await handleSendCoupon(context, body, origin);
    if (route === "offers") return await handleOffers(context, body);
    if (route === "redeem-offer") return await handleRedeemOffer(context, body);
    if (route === "training") {
      const denied = await checkManager(env, request, body.password);
      if (denied) return denied;
      return json({ html: TRAINING_HTML });
    }
    return json({ error: "Not found." }, 404);
  } catch (err) {
    console.log("Error:", err && err.stack ? err.stack : err);
    return json({ error: "Something went wrong on our side. Please try again." }, 500);
  }
}
