// Chubby's feedback: the clock.
//
// A small Cloudflare Worker that runs on a schedule and asks the feedback site to do
// its timed jobs. It replaces GitHub's scheduler, which was running hours late.
//   every 10 minutes  /api/cron-reviews  Google review alerts to Chat
//   once an hour      /api/cron          re-send complaints open more than 24 hours
//
// It is not part of the website: set it up once in the Cloudflare dashboard
// (steps in README.md, "The clock"). Settings it reads:
//   CRON_KEY  secret, the same value as CRON_KEY in the feedback site's project
//   SITE      optional, defaults to https://feedback.chubbyscafe.com

async function ask(env, path) {
  const site = env.SITE || "https://feedback.chubbyscafe.com";
  try {
    const res = await fetch(site + path, { headers: { "x-cron-key": env.CRON_KEY || "" } });
    const text = await res.text();
    console.log(path, res.status, text.slice(0, 400));
  } catch (err) {
    console.log(path, "failed:", err && err.message ? err.message : err);
  }
}

export default {
  async scheduled(event, env) {
    await ask(env, "/api/cron-reviews");
    // The first run of each hour also does the hourly follow-up check.
    if (new Date(event.scheduledTime).getUTCMinutes() < 10) await ask(env, "/api/cron");
  },
  // Opening the Worker's address does nothing on purpose.
  async fetch() {
    return new Response("This Worker only runs on a schedule.", { status: 200 });
  },
};
