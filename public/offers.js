// "Offers on file": make-it-right offers kept for a guest's next visit (no text).
// Used on the staff page (staff PIN) and the results page (manager password).
// mountOffers(container, getAuth) -> { load }   getAuth() returns { pin } or { password }.
function mountOffers(root, getAuth) {
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = String(text); return e; };
  const search = mk("input", "offerSearch"); search.type = "search"; search.placeholder = "Search name or last 4 of phone";
  search.setAttribute("aria-label", "Search offers by name or phone");
  const msg = mk("p", "msg"); msg.hidden = true; msg.setAttribute("role", "status");
  const list = mk("div", "offerList");
  root.replaceChildren(search, msg, list);
  let offers = [];

  function draw() {
    const q = search.value.trim().toLowerCase();
    const digits = q.replace(/\D/g, "");
    const shown = offers.filter((o) => !q
      || o.name.toLowerCase().includes(q)
      || (digits && (o.phoneLast4.includes(digits) || String(o.phone || "").replace(/\D/g, "").includes(digits))));
    if (!offers.length) { list.replaceChildren(mk("p", "muted", "No open offers on file.")); return; }
    if (!shown.length) { list.replaceChildren(mk("p", "muted", "No offer matches that search.")); return; }
    list.replaceChildren(...shown.map((o) => {
      const card = mk("div", "offerCard");
      const top = mk("div", "offerTop");
      top.append(mk("strong", "", o.name || "No name"), mk("span", "muted", o.phone ? o.phone : o.phoneLast4 ? "phone ending " + o.phoneLast4 : "no phone"));
      card.append(top, mk("div", "offerItem", o.offer));
      if (o.reason) card.append(mk("div", "small muted", "Why: " + o.reason));
      card.append(mk("div", "small muted", `Left by ${o.by || "manager"} ${o.leftAt} · good through ${o.expires}`));
      const btn = mk("button", "btn offerBtn", "Redeem"); btn.type = "button";
      let armed = false;
      btn.addEventListener("click", async () => {
        if (!armed) { armed = true; btn.textContent = "Tap again to redeem"; setTimeout(() => { if (armed) { armed = false; btn.textContent = "Redeem"; } }, 5000); return; }
        armed = false; btn.disabled = true;
        try {
          const res = await fetch("/api/redeem-offer", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...getAuth(), code: o.code }) });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || "Something went wrong. Try again.");
          msg.className = "msg " + (data.result === "valid" ? "ok" : "bad"); msg.textContent = data.message; msg.hidden = false;
          await load(true);
        } catch (e) { msg.className = "msg bad"; msg.textContent = e.message; msg.hidden = false; btn.disabled = false; btn.textContent = "Redeem"; }
      });
      card.append(btn);
      return card;
    }));
  }

  async function load(keepMsg) {
    if (!keepMsg) msg.hidden = true;
    const store = new URLSearchParams(location.search).get("s") || "lehi";
    const res = await fetch("/api/offers", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...getAuth(), store }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Could not load offers.");
    offers = data.offers;
    draw();
    return offers.length;
  }
  search.addEventListener("input", draw);
  return { load };
}
