// Manager training content. Sent only after the manager password is checked
// (see the "training" route in api/[[path]].js), so it is not in the public page.
export const TRAINING_HTML = `
<section class="tsec" id="t-overview">
  <h2>1. How it works</h2>
  <ul>
    <li>Guests scan the counter sign or bag insert and tap a face: <b>Loved it</b>, <b>It was OK</b> or <b>Not good</b>.</li>
    <li><b>Loved it</b> guests are asked first to leave a Google review. They can type what they loved (optional); it's saved for the results page and copied for them to paste into their Google review. The big Google button says "Post to Google and receive a free cookie." Under the Google button it says to come back to the page for the cookie, and guests who were away on Google for a minute or more get a big "Your cookie is waiting!" banner when they return. An equally easy "No thanks, I only want a cookie" button is always there. The cookie screen comes next either way. Everyone else gets a "Let us make this right" form that goes to you.</li>
    <li>Loved it guests who get their cookie by text and haven't tapped Google yet also get a short Google review link in that text.</li>
    <li>Every guest gets a free cookie for taking the survey, by text or as an on-screen code, whatever face they tap.</li>
    <li>Guests can also check a separate box to get deals by text (up to 4 a month).</li>
  </ul>
</section>

<section class="tsec" id="t-testing">
  <h2>2. Testing the site</h2>
  <ul>
    <li>Use the <b>test link</b> for every test: <a href="/?s=lehi&amp;test=1" target="_blank" rel="noopener">feedback.chubbyscafe.com/?s=lehi&amp;test=1</a>, or scan the "Managers only" QR code in the office. A yellow <b>TEST MODE</b> banner shows at the top.</li>
    <li>Tests send <b>real texts</b> and every test gets a fresh coupon, so you can test from the same phone as often as you need.</li>
    <li>Tests <b>don't</b> post to Google Chat, don't get the 24-hour follow-up, and don't count in any number on the results page.</li>
    <li>When you're done, open the <a href="/results" target="_blank" rel="noopener">results page</a>, scroll to <b>Test data</b> and tap <b>Delete test data</b> twice. It removes only tests, never real guests.</li>
    <li>Never test from the normal guest link: those count as real ratings and send real alerts.</li>
  </ul>
  <p class="warn">Test coupons ring up a real free cookie. Don't redeem them at the register, and keep the test link and QR code where guests can't see them.</p>
</section>

<section class="tsec" id="t-low">
  <h2>3. Handling a low rating</h2>
  <ol>
    <li>An alert posts in Google Chat with the face the guest tapped, their comment, name and phone number, and a <b>Mark resolved</b> link.</li>
    <li><b>Call or text the guest within 24 hours.</b> Thank them, apologize, listen, and make it right.</li>
    <li>Tap <b>Mark resolved</b> in the alert. Enter the staff PIN, your name, and what you did for the guest. You can also mark it resolved from the Open complaints list on the results page.</li>
    <li>Anything still open after <b>24 hours</b> is posted again to the owner's follow-up space.</li>
  </ol>
  <h3>Complaints by phone or in person</h3>
  <ol>
    <li>On the results page, tap <b>+ Log a complaint</b>. Pick <b>Phone call</b> or <b>In person</b>, and enter the guest's name, mobile number, what happened and your name.</li>
    <li>Choose what to do: <b>text a make-it-right coupon</b>, <b>mark resolved</b> with no coupon, or <b>save as open</b> to follow up later.</li>
    <li>Before texting a coupon, ask: "Can we text you a coupon at this number?" Only check <b>The guest agreed</b> box if they say yes.</li>
  </ol>
  <h3>Make-it-right coupons</h3>
  <ul>
    <li>Choose a free cookie, side dish, soda, dessert or scone, or pick <b>Other</b> and type it in (for example the item missing from a to-go order).</li>
    <li>Any complaint with a phone number, from the survey or logged, has a <b>Text a coupon</b> button. Sending one marks an open complaint resolved.</li>
    <li>If the text can't go out, the page shows a coupon code to read to the guest instead.</li>
    <li>If the guest doesn't want a text, choose <b>Leave an offer on file</b>. When they come in, any cashier opens the <a href="/staff" target="_blank" rel="noopener">staff page</a>, searches their name or the last 4 digits of their phone under <b>Offers on file</b>, gives the item, taps <b>Redeem</b> twice, and rings it with <b>Make It Right</b>.</li>
  </ul>
  <p>Guest names and phone numbers are only for following up on their visit. Don't share them or add them to any other list.</p>
</section>

<section class="tsec" id="t-coupons">
  <h2>4. Coupons at the register</h2>
  <h3>Guest shows the text link</h3>
  <ol>
    <li>The guest opens the link from their text. It shows the free cookie and a button that says <b>Cashier: tap to redeem</b>.</li>
    <li>Tap the button on the guest's phone. A <b>Redeemed</b> screen appears with a live clock and a countdown, so you know it isn't a screenshot.</li>
  </ol>
  <h3>Guest shows an on-screen code</h3>
  <ol>
    <li>Open the <a href="/staff" target="_blank" rel="noopener">staff page</a>, enter the staff PIN and the guest's code, and tap <b>Check code</b>.</li>
    <li><b>Valid</b>: give the cookie (it's marked used automatically). <b>Already used</b>, <b>Expired</b> or <b>Unknown</b>: don't give it.</li>
  </ol>
  <h3>Guest has an offer on file (no text)</h3>
  <ol>
    <li>On the <a href="/staff" target="_blank" rel="noopener">staff page</a>, enter the staff PIN and open <b>Offers on file</b>.</li>
    <li>Search the guest's name or the last 4 digits of their phone, give the item shown, and tap <b>Redeem</b> twice.</li>
  </ol>
  <h3>Every time</h3>
  <ul>
    <li>The coupon screen shows what to give. Survey coupons are one cookie, <b>Chocolate Chip or Monster</b>, guest's choice.</li>
    <li>Ring survey cookies with the <b>Review Free Cookie</b> button in Genius, and make-it-right coupons with the <b>Make It Right</b> button. The screen tells you which.</li>
    <li>Each coupon works once and lasts 30 days. One coupon per guest per week.</li>
  </ul>
</section>

<section class="tsec" id="t-results">
  <h2>5. The results page</h2>
  <ul>
    <li><a href="/results" target="_blank" rel="noopener">feedback.chubbyscafe.com/results</a>, with the manager password. It shows guest names and phone numbers, so keep the password to managers.</li>
    <li><b>Summary</b>: how many guests rated, and how many tapped Loved it. <b>Google taps</b> counts taps on the Google button, not reviews actually posted. Sections below Summary and Open complaints are folded; tap a header to open it. <b>How guests got here</b> splits ratings by NFC tap, table sticker QR, and other QR codes and links. <b>What guests loved</b> lists what guests typed in the "What did you love?" box.</li>
    <li><b>Open complaints</b>: anything not resolved yet, oldest first. Work this list to zero. Complaints logged by a manager are tagged <b>Phone call</b> or <b>In person</b>. Use <b>+ Log a complaint</b> to add one.</li>
    <li><b>Offers on file</b>: free items waiting for a guest's next visit, with the full phone number and why the offer was given. You can redeem them here too.</li>
    <li><b>Coupons</b>: survey coupons issued, redeemed, unused and expired, plus how many make-it-right coupons were sent and redeemed.</li>
    <li><b>Deals text list</b>: guests who checked the deals box. Anyone marked <b>Opted out (STOP)</b> must not get deals texts.</li>
    <li><b>Resolved complaints</b>: who resolved each one, when, and what they did, including any coupon or offer. Tap <b>Download low ratings (all time)</b> for a spreadsheet of every It was OK and Not good rating and logged complaint since launch.</li>
    <li><b>Test data</b> (bottom of the page): how many tests there are, with the <b>Delete test data</b> button.</li>
  </ul>
  <p>Ten wrong password or PIN tries locks the page for 15 minutes.</p>
</section>

<section class="tsec" id="t-rules">
  <h2>6. Rules for every shift</h2>
  <ul>
    <li><b>Invite every guest</b>, happy or not: "How did we do? Scan this and get a free cookie."</li>
    <li><b>Never ask for a 5-star or "Loved it" rating</b>, and never say the cookie depends on the rating. Google can remove our reviews for it.</li>
    <li><b>Never sign a guest up for texts</b> or check the deals box for them. Signing up is always the guest's choice.</li>
    <li>If a guest asks to stop texts, tell them to reply <b>STOP</b> to any text.</li>
    <li>Keep the staff PIN and manager password in the back of house.</li>
  </ul>
</section>
`;
