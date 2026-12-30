// Google review alerts for Google Chat.
//
// Called from /api/cron-reviews (see .github/workflows/reviews.yml, every 10 minutes).
// Each run reads the last few days of Google reviews through Windsor.ai and, for every
// store that has a Chat webhook set:
//   - posts each new 1-3 star review right away, marked URGENT
//   - posts one summary of the last 24 hours after 9 PM Utah time
// It only reads reviews and posts to Chat. It never replies on Google.
//
// Settings it reads from the Cloudflare project:
//   WINDSOR_API_KEY                     Windsor.ai API key (the same account the review inbox uses)
//   CHAT_WEBHOOK_REVIEWS_<STORE>        webhook link of that store's Chat space: the daily summary,
//                                       and the urgent alerts too unless the next one is set
//   CHAT_WEBHOOK_REVIEWS_<STORE>_OWNER  optional: webhook link of an owner-only space. When set,
//                                       urgent 1-3 star alerts go here and not to the store space.
// <STORE> is the name in capitals from the list below (LEHI, PLEASANT_GROVE, ...).
// A store with no CHAT_WEBHOOK_REVIEWS_<STORE> is skipped, so stores can be switched on one at a time.

// ---- Stores. `inbox` is the link to that store's review inbox, added to each message. ----
export const REVIEW_STORES = [
  { key: "LEHI", name: "Chubby's Express Lehi", locationId: "locations/9304979720220239600", inbox: "https://claude.ai/artifact/ApTnkQGSHZsqe8YKekiRQb" },
  { key: "PLEASANT_GROVE", name: "Chubby's Pleasant Grove", locationId: "locations/2595515929635415725", inbox: "" },
  { key: "OREM", name: "Chubby's Orem", locationId: "locations/16038877951682128508", inbox: "" },
  { key: "SARATOGA_SPRINGS", name: "Chubby's Saratoga Springs", locationId: "locations/465078738354067922", inbox: "" },
  { key: "RIVERTON", name: "Chubby's Riverton", locationId: "locations/5979903751497228020", inbox: "" },
  { key: "HERRIMAN", name: "Chubby's Herriman", locationId: "locations/1965764581780660640", inbox: "" },
  { key: "SPRINGVILLE", name: "Chubby's Springville", locationId: "locations/15952996447856321767", inbox: "" },
  { key: "PAYSON", name: "Chubby's Payson", locationId: "locations/7110866483653468896", inbox: "" },
  { key: "VINEYARD", name: "Chubby's Vineyard", locationId: "locations/16233036574028161723", inbox: "" },
  { key: "HEBER", name: "Chubby's Heber City", locationId: "locations/17169304496835882476", inbox: "" },
  { key: "TOOELE", name: "Chubby's Tooele", locationId: "locations/17345296417800822837", inbox: "" },
  { key: "ST_GEORGE", name: "Chubby's St. George", locationId: "locations/17960945717925896322", inbox: "" },
];

const URGENT_UP_TO = 3;        // 1-3 stars are posted right away
const SUMMARY_HOUR = 21;       // daily summary goes out after 9 PM Utah time
const LOOK_BACK_DAYS = 7;      // only reviews newer than this can be "new"
const MAX_ALERTS_PER_RUN = 5;  // per store, so one bad day can't flood a space
const MAX_POSTS_PER_RUN = 30;  // all stores together. Cloudflare's free plan allows 50 outside
                               // calls per run; anything over this goes out on the next run.
const TIME_ZONE = "America/Denver";
const STARS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };
const FIELDS = ["location_id", "review_id", "review_reviewer", "review_star_rating", "review_create_time", "review_comment", "review_reply_comment"];
const DAY = 24 * 60 * 60 * 1000;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS review_seen (
     review_id TEXT PRIMARY KEY,
     store TEXT NOT NULL,
     stars INTEGER,
     created_at TEXT,
     seen_at INTEGER NOT NULL,
     alerted_at INTEGER
   )`,
  `CREATE INDEX IF NOT EXISTS idx_review_seen_store ON review_seen (store, seen_at)`,
  `CREATE TABLE IF NOT EXISTS review_daily (
     store TEXT NOT NULL,
     day TEXT NOT NULL,
     sent_at INTEGER NOT NULL,
     reviews INTEGER NOT NULL,
     PRIMARY KEY (store, day)
   )`,
];

// Review text comes from the public. Keep it as plain words: no Chat mentions,
// links or formatting can be built from it.
function plain(text, max) {
  const t = String(text || "").replace(/[<>*_~`]/g, "").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}

function utahParts(ms) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const get = (type) => parts.find((p) => p.type === type).value;
  return { day: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
}

const utahTime = (iso) =>
  new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));

const starWord = (n) => `${n}-star`;

function alertText(store, r) {
  return [
    `*URGENT: new ${starWord(r.stars)} Google review* at ${store.name}`,
    `*From:* ${plain(r.review_reviewer, 60) || "Anonymous"}   *Posted:* ${utahTime(r.review_create_time)}`,
    r.review_comment ? `"${plain(r.review_comment, 700)}"` : "(rating only, no comment)",
    store.inbox ? `Reply in the review inbox: ${store.inbox}` : "",
  ].filter(Boolean).join("\n");
}

function summaryText(store, rows) {
  const avg = (rows.reduce((a, r) => a + r.stars, 0) / rows.length).toFixed(1);
  const line = (r) =>
    `${r.stars}★ ${plain(r.review_reviewer, 40) || "Anonymous"}: ${r.review_comment ? plain(r.review_comment, 220) : "(rating only)"}${r.review_reply_comment ? "" : "  _no reply yet_"}`;
  const low = rows.filter((r) => r.stars <= URGENT_UP_TO).sort((a, b) => a.stars - b.stars);
  const rest = rows.filter((r) => r.stars > URGENT_UP_TO);
  const open = rows.filter((r) => !r.review_reply_comment).length;
  return [
    `*${store.name}: ${rows.length} new Google review${rows.length === 1 ? "" : "s"} in the last 24 hours, average ${avg} stars*`,
    low.length ? `*URGENT, 1-3 stars*\n${low.map(line).join("\n")}` : "",
    rest.length ? `*4-5 stars*\n${rest.map(line).join("\n")}` : "",
    `${open} still without a reply.${store.inbox ? ` Review inbox: ${store.inbox}` : ""}`,
  ].filter(Boolean).join("\n\n");
}

async function fetchReviews(env, now) {
  const url = new URL(`${env.WINDSOR_API_BASE || "https://connectors.windsor.ai"}/google_my_business`);
  url.searchParams.set("api_key", env.WINDSOR_API_KEY);
  url.searchParams.set("fields", FIELDS.join(","));
  url.searchParams.set("date_preset", `last_${LOOK_BACK_DAYS}dT`);
  // Without these Windsor.ai re-reads Google only every 6 hours. One hour is the
  // shortest the Standard plan allows (Professional allows "15min").
  url.searchParams.set("refresh_since", "3d");
  url.searchParams.set("refresh_interval", env.WINDSOR_REFRESH_INTERVAL || "1h");
  const res = await fetch(url, { signal: AbortSignal.timeout(25000) });
  if (!res.ok) throw new Error(`Windsor.ai answered ${res.status}`);
  const body = await res.json();
  const rows = Array.isArray(body) ? body : body && Array.isArray(body.data) ? body.data : null;
  if (!rows) {
    if (body && body.status === "pending") return null; // report still being built; the next run picks it up
    throw new Error("Windsor.ai sent no review rows");
  }
  const cut = now - LOOK_BACK_DAYS * DAY;
  const seen = new Set();
  return rows
    .map((r) => ({ ...r, stars: STARS[r.review_star_rating] || 0 }))
    .filter((r) => r.review_id && r.stars && r.review_create_time && Date.parse(r.review_create_time) >= cut && !seen.has(r.review_id) && seen.add(r.review_id));
}

// `postToChat(url, text)` is passed in from the main file. `dry` reports what would
// be sent without posting or saving anything.
export async function runReviewAlerts(env, postToChat, { dry = false, now = Date.now() } = {}) {
  if (!env.WINDSOR_API_KEY) return { ok: false, error: "WINDSOR_API_KEY is not set." };
  const stores = REVIEW_STORES
    .map((s) => ({ ...s, space: env[`CHAT_WEBHOOK_REVIEWS_${s.key}`], owner: env[`CHAT_WEBHOOK_REVIEWS_${s.key}_OWNER`] }))
    .filter((s) => s.space);
  if (!stores.length) return { ok: true, stores: [], note: "No CHAT_WEBHOOK_REVIEWS_<STORE> is set yet." };

  const db = env.DB;
  await db.batch(SCHEMA.map((sql) => db.prepare(sql)));
  const all = await fetchReviews(env, now);
  if (!all) return { ok: true, pending: true };

  const { day, hour } = utahParts(now);
  const report = [];
  let postsLeft = MAX_POSTS_PER_RUN;
  for (const store of stores) {
    const rows = all.filter((r) => r.location_id === store.locationId)
      .sort((a, b) => Date.parse(a.review_create_time) - Date.parse(b.review_create_time));
    const out = { store: store.key, recent: rows.length, new: 0, alerts: 0, summary: false };
    const known = await db.prepare("SELECT review_id FROM review_seen WHERE store = ?").bind(store.key).all();
    const seen = new Set(known.results.map((x) => x.review_id));
    const fresh = rows.filter((r) => !seen.has(r.review_id));
    const save = (r, alertedAt) =>
      db.prepare("INSERT OR IGNORE INTO review_seen (review_id, store, stars, created_at, seen_at, alerted_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(r.review_id, store.key, r.stars, r.review_create_time, now, alertedAt);

    if (!seen.size) {
      // First run for this store: remember what is already there and alert on nothing,
      // so switching a store on does not replay a week of old reviews.
      out.firstRun = true;
      if (!dry && fresh.length) await db.batch(fresh.map((r) => save(r, null)));
    } else {
      out.new = fresh.length;
      let sent = 0;
      for (const r of fresh) {
        if (r.stars > URGENT_UP_TO) { if (!dry) await save(r, null).run(); continue; }
        if (sent >= MAX_ALERTS_PER_RUN || (!dry && postsLeft <= 0)) continue; // left for the next run
        sent++;
        if (dry) { out.alerts++; continue; }
        // Saved only once Chat has it, so a failed post is tried again next run.
        postsLeft--;
        if (await postToChat(store.owner || store.space, alertText(store, r))) {
          await save(r, now).run();
          out.alerts++;
        } else out.failed = (out.failed || 0) + 1;
      }
    }

    if (hour >= SUMMARY_HOUR) {
      const done = await db.prepare("SELECT 1 AS x FROM review_daily WHERE store = ? AND day = ?").bind(store.key, day).first();
      if (!done) {
        const last24 = rows.filter((r) => Date.parse(r.review_create_time) >= now - DAY);
        // A day with no reviews is marked done without posting, to keep the space quiet.
        let ok = dry || !last24.length;
        if (!ok && postsLeft > 0) {
          postsLeft--;
          ok = await postToChat(store.space, summaryText(store, last24));
        }
        if (ok) {
          out.summary = last24.length > 0;
          if (!dry) await db.prepare("INSERT OR IGNORE INTO review_daily (store, day, sent_at, reviews) VALUES (?, ?, ?, ?)").bind(store.key, day, now, last24.length).run();
        }
      }
    }
    report.push(out);
  }
  if (!dry) await db.prepare("DELETE FROM review_seen WHERE seen_at < ?").bind(now - 90 * DAY).run();
  return { ok: true, dry, stores: report };
}
