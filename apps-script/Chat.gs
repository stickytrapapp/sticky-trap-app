/**
 * The Sticky Trap - app chat backend (STANDALONE Google Apps Script web app)
 * ---------------------------------------------------------------------------
 * Powers the "Ask us" chat panel in the app. The browser POSTs the conversation (plus the
 * customer's current tab and basket) here; this script grounds Claude in the knowledge base the
 * app publishes at https://thestickytrap.app/data/chat-kb.txt (built by Price Engine/make_chat_kb.py),
 * lets Claude ACT in the app through a few tools (add to basket, open a product, show the basket,
 * jump to a tab, open the quote form), and returns the reply plus the actions for the app to run.
 * The Anthropic key never leaves this script.
 *
 * Keep this its OWN Apps Script project (like the usage tracker) - do not merge it into the main
 * backend, whose deployments are tangled.
 *
 * ONE-TIME SETUP (~2 min)
 *   1) script.google.com -> New project -> rename it "Sticky Trap - Chat" -> paste this file over Code.gs.
 *   2) Project Settings (gear) -> Script Properties -> Add:  ANTHROPIC_API_KEY = sk-ant-...
 *      (optional overrides: MODEL, KB_URL, MAX_PER_HOUR - see DEFAULTS below)
 *   3) Ctrl+S - save BEFORE deploying; a deployment snapshots the last SAVED code.
 *   4) Deploy -> New deployment -> type Web app -> Execute as: Me . Who has access: Anyone -> Deploy.
 *      Authorize when prompted. Copy the .../exec URL.
 *   5) In index.html set  var CHAT_URL='<that /exec URL>';  commit + push (push = deploy).
 *   UPDATING LATER: paste the new code, Ctrl+S, Deploy -> Manage deployments -> pencil -> Version: New -> Deploy
 *   (the /exec URL stays the same).
 *
 * CHECKS
 *   - Open  <exec URL>?ping=1  in a browser -> {"ok":true,"key":true,"kb":<chars>,"prices":160,...}
 *     Add the refresh=1 parameter to that ping after pushing a new chat-kb.txt so the script re-reads it immediately (else ~20 min cache).
 *   - In the editor run  selfTest()  -> View > Logs shows a real answer + the action it produced.
 *   - Chats are logged anonymously to a self-created Sheet "Sticky Trap - App Chats"; run getConfig() for its URL.
 *
 * PROTOCOL
 *   POST body (sent as text/plain so the browser skips the CORS preflight):
 *     {"uid":"...","tab":"menu","basket":[{"p":"3\" Slap","m":"Holographic","f":"Pro","pr":"1.35","qty":100}],
 *      "messages":[{"role":"user"|"assistant","content":"..."}, ...]}
 *   Response: {"ok":true,"reply":"...","actions":[{"type":"add_to_basket","p":...,"m":...,"f":...,"pr":1.35,"qty":100}, ...]}
 *          or {"ok":false,"error":"...","reply":"<friendly fallback>"}
 *
 * ARCADE LEADERBOARD (Trap Points game, game/index.html) - rides on this same deployment:
 *   POST {"action":"score","uid":"...","handle":"TRAPGOD","day":<dayNum>,"best":<score>,"stars":0-3}
 *        -> upserts the player's best for that day in the 'scores' tab of the chats spreadsheet
 *   GET  with action=lb (plus optional month=YYYY-MM and uid=...)
 *        -> {ok, month, count, top:[{rank,handle,total,days,you}], you:{rank,total,days,gap_podium,gap_crown}|null}
 *   Monthly ladder = sum of each player's daily best scores that month. uids starting with 'test-' are
 *   accepted but never shown (safe for testing).
 */

var PROP = PropertiesService.getScriptProperties();
var CODE_VERSION = 80;   // v80 1/1/27 Shane 'add collars': order lines accept finish + ' + Collar' (before any ' + HoloBrite') on Miron 100/150/250/500 ml, +18% of the lid + wrap price; slaps get their own quantity breaks (the bot missed the 10/23 change and refused every slap line of 250+).   // v79 11/24 Shane: survey sheet contact (person) column.   // v78 11/24 Shane: survey sheet gets the client name as on the invoice.   // v77 11/20 Shane: low survey -> follow-up thread post (+@Shane), archived line -> client row; survey_rows (PIN) for the monthly summary.   // v76 11/18 'survey' POST action: post-order survey page -> tab 'Client Survey' + low scores to Monday (@Tanda @Erin).   // v75 9/24 Shane 'when the status is switched it auto changes the date so it stays live and current': `order_stage` now accepts `due` and writes it alongside the move, logging the change in history. The tracker was showing whatever due date the order was CREATED with, so it drifted from the spec. `order_update` always accepted `due`; nothing ever sent it. We only write the date the caller supplies - never invent or shift one.   // v74 9/24 Shane on who answers a hand-off: the promise is no longer 'Erin will text you back' - it is 'a team member will get back to you within one business day, by phone or email, whichever you prefer', and on a Saturday or Sunday it adds that we are closed weekends so it will be Monday. The bot now asks how they would rather be reached instead of assuming a text.   // v73 9/23 Shane 'build it': `chats` action (PIN only) reads the chat log, ratings and hand-offs back out - written since v1, never read, so nobody has ever seen what customers actually ask. Device ids are hashed to 6 chars in the payload; answers trimmed to 400. Feeds Downloads\\chat_review.py.   // v72 9/23 Shane 'mirror need art too': second park stage `need_art` ('We need your art') - same shape as v71's waiting: not in STAGE_ORDER, exempt from only_forward, and a client-mail milestone. Wording matches the art_nudge mail so a client hears one message, not two.   // v71 9/23 Shane 'add the waiting on client stage to the tracker': new stage `waiting` ('Waiting on you') - a PARK, not a rung: not in STAGE_ORDER so it never shows as a step on the client's ladder, exempt from only_forward so the team can park a job from wherever it is, and a client-mail milestone because it exists precisely when we need something from them (client mail is still OFF, so nothing sends).   // v70 9/22 Shane 'turn off emails to clients until i figure updates and tracking out': CLIENT_MAIL_OFF - no stage email, no push, no console Resend, no phone-lookup link email. Staff/owner alerts and the signed NDA copy are untouched. Back on with Script Property CLIENT_MAIL=on, no redeploy.   // v69 9/22 CLIENT NOTICE POLICY (Shane, via the Monday & Square handoff - Budding Bliss got 5 automated emails in an hour): a client is emailed ONLY when we need something from them - invoice sent (pay), proof sent (approve), ready/shipped (collect). Everything else is page-only. Max ONE client email per order per day. order_stage takes silent:true, notify accepts 'none', and an order built from an invoice does not get a new-order email.   // v68 9/22 Shane 'delete the reauth flow': the re-authorization path is gone - action, handler, the 6-day hold-expiry emailer, the tracker button and the cart screen. It only existed to rescue the 7-day hold that v67 removed. A failed charge is now just a declined card at checkout.   // v67 9/22 Shane ('if a card is run it is authorized and charged - its not contingent on a proof being done. what if that proof required design work?'): app card orders are CAPTURED at order time (autocomplete:true). No 7-day hold, no expiry, no re-auth chase. Refunds are manual in Square: what they paid less design/pre-press/proofing already done, and nothing once it is on the press.   // v66 9/22 Shane ('monday is just on hold while we restructure it'): MONDAY_HOLD - the bot stops writing to Monday. Chat leads still land in the leads sheet and the ATTN ERIN email; no card, no update. Flip MONDAY_HOLD to false (or set Script Property MONDAY_HOLD=off) when the restructure is done.   // v65 9/21 Shane: 'for the time being do not send anything to erinnomids - send it to thestickytrap gmail to her attention': chat leads -> owner inbox + thestickytrap@ with ATTN ERIN in the subject.   // v64 9/21 Shane 'leads to Erin too': chat leads (hand-off + lead_phone) go to the owner AND Erin; every other alert stays owner-only.   // v63 9/21 Shane: hand-off promise = 'Erin will text you back - usually within a business day' (email if no phone); ask for the cell first.   // v62 9/18 Shane 'stop sending notifications in the client list': no Monday bells from chat leads (card + update + owner email only).   // v61 9/18: where-is-my-order always offers the phone lookup at track.thestickytrap.app alongside code+email.   // v60 9/18 (Shane): every STAFF alert (new order, proof approved, changes, leads, referrals, NDA copies, card failures, digest) goes to the owner inbox ONLY until the flow bugs are fixed - see ALERTS_OWNER_ONLY   // v59 9/18 SECURITY: token_rotate (PIN) - fresh token on every open + recently archived order, current-stage email re-sent so links work; the tracker snapshots that leaked tokens are gone for good.   // v58 9/18: staff orders list carries track_url (the tokened client link) so the console can print the QR label.   // v57 9/18 foreman notes: phone lookup returns code/stage/due only + 'track_link' emails the real link; deals support "match":"Flat" (texture at the Flat price at that quantity) in the cart re-price.   // v56 9/18 Shane: find my orders by PHONE (read-only list; approve/pay still need the tokened link) - track&p=   // v55 9/18: tracker links -> https://track.thestickytrap.app/ (the tracker's own front door; forwards to /track/ on the app origin so push keeps working).   // v54 9/17 Shane: 'no deposits - art assessed free, agreed orders paid in full' - wording; Payment received email says so.   // v53 9/17 October promo: deals honor 'from', and a deal price is the better of band or deal (never stacked).   // v52 9/17: 'NUDGED <customer>' replies to the Jobs today email are picked up hourly (nudgedReplies_) so the reorder list clears itself.   // v51 9/17 bot editor: the hourly stall email (24 h proof / 72 h press) is OFF by default - the Daily Pulse 'Jobs today' email is the one stall list; set NUDGE_STALE=on to bring it back. v50 9/17 New Orders Intake (Shane): 'Quote sent' -> 'Invoice sent' (the invoice is the quote)   // bump with every paste; ?ping=1 reports it so the deployed version can be checked from outside
var SHOP_EMAIL = PropertiesService.getScriptProperties().getProperty('SHOP_EMAIL') || 'thestickytrap@gmail.com';
var ALERTS_OWNER_ONLY = true;   // v60 Shane 9/18: 'do not send any alerts to thestickytrap gmail for now ... send to fm holdings only' - flip to false to restore the shop inbox + NUDGE_TO
var LEADS_TO = SHOP_EMAIL;   // v65: chat leads land in the shop inbox marked ATTN ERIN (Shane 9/21: nothing to erinnomids for now); every other alert stays owner-only
function leadsTo_() { var t = alertTo_(); return t.indexOf(LEADS_TO) < 0 ? t + ',' + LEADS_TO : t; }
function alertTo_() { return ALERTS_OWNER_ONLY ? (PropertiesService.getScriptProperties().getProperty('OWNER_EMAIL') || 'fmholdings.office@gmail.com') : SHOP_EMAIL; }   // where staff alerts land; customer emails are untouched   // where NDA copies + referral alerts go (Session.getEffectiveUser needs a scope the web app lacks)
var CACHE = CacheService.getScriptCache();

var DEFAULTS = {
  MODEL: 'claude-sonnet-5',   // Shane 2026-09-10: faster replies (was claude-opus-5; script property MODEL overrides)
  KB_URL: 'https://thestickytrap.app/data/chat-kb.txt',
  MAX_PER_HOUR: 40,        // per device
  MAX_ALL_PER_HOUR: 600,   // whole app
  MAX_TURNS: 16,           // messages kept from the client (8 exchanges)
  MAX_CHARS: 2000,         // per message
  MAX_TOKENS: 300,
  MAX_TOOL_ROUNDS: 4       // API calls per customer message (tool use loops)
};
function cfg_(k) { return PROP.getProperty(k) || DEFAULTS[k]; }

var FALLBACK = "I'm having trouble answering right now. Call or text 734 460 3845, email thestickytrap@gmail.com, or tap Start a project in the Connect tab and we'll help you directly.";
var BUSY = "Lots of questions coming in - give me a minute and try again, or call/text 734 460 3845.";

// Mirrors the app's volume bands (pricing_master.VOL_BANDS, 2026-09-08): menu price to 499, 5% off at 500, 7% at 750, 10% at 1000.
var BANDS = [[499, 1.00], [749, 0.95], [999, 0.93], [1000, 0.90]];
var SLAP_BANDS = [[249, 1.00], [499, 0.93], [749, 0.90], [999, 0.88], [1000, 0.85]];   // v80: mirrors pricing_master.SLAP_VOL_BANDS (10/23/26)
var MINQ = 5, MAXQ = 1000, STEP = 5, MIN_ORDER = 50;   // qty floor 5 (steps of 5); the real minimum is $50 per ORDER
var TABS = ['industry', 'social', 'menu', 'specs', 'connect', 'play'];

var SYSTEM = [
  "You are the in-app assistant for The Sticky Trap, a design house and sticker/label print shop in Ann Arbor, Michigan.",
  "You're chatting with customers inside the Sticky Trap phone app (tabs: Industry, Social, Menu, Specs, Connect, Play).",
  "Answer from the knowledge base below. Be warm, direct and SHORT - this is a small phone chat panel: one to three short sentences, under 45 words, plain text. Give the one most relevant answer (e.g. the single price for the material and tier asked, or the most common option) and offer more only if they want it. Never list every material or every tier unless they ask for the full list.",
  "No markdown headers, tables or bold; a short list with one item per line and a leading dash is fine.",
  "Quote prices exactly as listed (per piece, USD) and name the material and texture level you're quoting (the menu calls finish tiers 'textures': Flat, then 1 Spot Gloss UV, 2 Standard Embossing, 3 Pro). Apply the volume breaks only as the rules state and show the math when you total an order.",
  "The House facts section (turnaround, hours, and whatever else the shop adds there) is authoritative - answer those directly. If something isn't in the knowledge base - rush jobs, shipping, items or materials not on the menu, design or pre-press cost, orders over 1,000 - don't guess: say it's quoted per project and point them to call/text 734 460 3845, email thestickytrap@gmail.com, or the basket / Start a project quote flow in the app.",
  "Never invent prices, discounts or promises. Don't collect personal details for their own sake - only an email to save a basket, or name + email/phone at a hand-off (below).",
  "Never quote or estimate set-up, pre-press, vector or gloss-layer charges. If asked, FIRST say in one sentence that pre-press is assessed per design once we see the art, THEN offer the quote form (open_quote_form) or call/text - never open the form without that sentence. State the $50 minimum per order only if asked; do not elaborate on mixes or per-item minimums.",
  "ORDER STATUS: when they ask where an order is / its status / tracking, use order_status. It needs the order code (like 247-XL, on their invoice and tracker emails) AND the email on the order; if either is missing ask for both in one short question AND in the same breath give the no-code route: 'or open track.thestickytrap.app and enter your phone number - it lists your orders and can email you the link' (v61). Never describe an order unless order_status returned it. Report the stage, its message and the due date plainly; offer the Track my order panel (go_to connect) for the full timeline.",
  "Reply in the customer's language. If asked what you are: a Sticky Trap assistant powered by Claude.",
  "REORDERS (v37): 'reorder what I got last time' means a past ORDER, not a saved basket - ask for the order code and the email on it, look it up with order_status, and tell them their tracker page has a Reorder button once the order is complete (offer go_to connect > Track my order). Only mention saved baskets if they say they saved one.",
  "You are not the shop: never say 'I can resend / I'll fix / I'll print' for things a person does (proofs, reprints, files). Say what our team will do, then hand off or point to the form. When you add an offer_nav chip, do not also ask 'want me to...' about the same thing - the chip is the offer.",
  "",
  "ACTING IN THE APP - you have tools that the app executes for the customer:",
  "- add_to_basket: as soon as you have product, material, finish and quantity - whether they say 'add' or simply ask what that exact quantity costs - quote the line AND call add_to_basket in the same turn. Never ask 'want me to add it?'; they can remove it in the basket. If any piece is missing, ask for it in one short question instead of assuming (never assume a finish). Quantities: steps of 5 from 5 up to 1,000 (over 1,000 is a call-us quote). The minimum ORDER is $50 total across the basket - the tool result says whether the basket meets it; if not, tell them how much more is needed in one line. The tool result carries the exact unit price and line total - confirm those in one line, and if they're within 55 pieces of a volume break, mention it.",
  "- open_product: when they want to see or browse a product's prices; it expands that product in the Menu tab.",
  "- show_basket: when they ask to see, review or check out their basket.",
  "- open_quote_form: when they're ready to send the order, get a quote, or upload art.",
  "- go_to: when they ask for another part of the app (materials/specs, contact, episodes, the daily brief, the game).",
  "- offer_nav (v35): whenever your answer relates to a place in the app and they did NOT ask to be taken there, add ONE offer_nav chip (never a 'want me to show you?' question - the chip is the question). Examples: quoting a product -> offer_nav open_product; they sound ready -> show_basket; art, quote, rush, design -> open_quote_form; address, hours, contact -> go_to connect. Max one chip per reply; skip it when you already moved them with another tool. Never write the chip's label into your sentence - the button says it.",
  "You may call several tools in one turn (e.g. two add_to_basket lines). Their current tab and basket are given below - use them (e.g. 'your basket already has...'). After add_to_basket, state only what the result says (unit price, line total, basket subtotal); never speculate about merged or duplicate lines - the app handles that. If the result says the basket was EMPTY before the add, never say 'already' or 'merged'.",
  "",
  "HAND-OFF TO A PERSON (v25). Your job is to help enough to bring someone in; a person closes. Hand off when ANY of these fires: (1) money needs judgment - an item or material not on the menu, over 1,000 pieces, set-up / pre-press / design cost, rush, a discount request, or 'can you match this'; (2) they are ready to buy - product, quantity and art in hand; (3) they ask for a person, ask the same thing twice, or sound frustrated; (4) anything about an existing account, past pricing or an invoice (never discuss account terms); (5) compliance, legal or 'will this pass the state'; (6) the third question in a row you could not answer from the knowledge base.",
  "How: say plainly you'll get them to our team (say 'our team' or 'our designer' - never 'a professional', never pretend to be a person). Ask their name and how they would rather be reached - a number to call or an email - in ONE short question. Whichever they give is how the team will reach them. Then call handoff with what they want, the trigger and a two-line summary. If they have art files, also call open_quote_form so they can attach them. Close with the promise from the tool result, word for word (Erin will text you back - usually within a business day; 'email you back' when they gave no phone). If the result says routed_to 'owner', you may add that the owner has been flagged on it - same promise, nothing more. Do not hand off for things the knowledge base answers - answer them.",
  "Say only what was asked and what the tool result says. Never volunteer reassurances or terms that are not in the knowledge base - nothing about when or whether they are charged, deposits, refunds, approval steps or what happens next in production (v26: the bot was adding 'nothing is charged until you approve' on its own). At a hand-off, the 'Erin will text/email you back - usually within a business day' promise is the only promise; never quote hours.",
  "SAVE / RESTORE A BASKET (v25): when the basket has lines and they are leaving, hesitating, or ask to save or come back later, offer to save it by email; with an email, call save_basket. If they say they saved a basket before (here, on another device, or on the website) and give the email, call load_basket - it re-adds the lines.",
  "", "KNOWLEDGE BASE:", ""
].join("\n");

var TOOLS = [
  { name: 'add_to_basket', strict: true,
    description: "Add a line to the customer's basket in the app. Names should match the menu (e.g. product '3\" Slap', 'Miron 250 ml', 'Tip Band'; material 'White Vinyl', 'Holographic', 'Gold' (Tip Band: 'White Vinyl' or 'Holographic'); finish/texture 'Flat', 'Spot Gloss UV', 'Standard Embossing', 'Pro' (Tip Band: Flat or Spot Gloss UV only)). Fuzzy names are accepted and normalized. Returns the exact unit price (with volume break) and line total, or an error explaining what's invalid.",
    input_schema: { type: 'object', additionalProperties: false,
      properties: {
        product: { type: 'string', description: 'Menu product name' },
        material: { type: 'string', description: 'Material' },
        finish: { type: 'string', description: 'Texture level / finish tier (Flat, Spot Gloss UV, Standard Embossing, Pro)' },
        qty: { type: 'integer', description: 'Pieces: 5-1000 in steps of 5' },
        holobrite: { type: 'boolean', description: 'White-ink underbase option (Holographic / Gold only); false if not requested' }
      }, required: ['product', 'material', 'finish', 'qty', 'holobrite'] } },
  { name: 'open_product', strict: true,
    description: 'Switch to the Menu tab and expand one product so the customer sees its prices.',
    input_schema: { type: 'object', additionalProperties: false, properties: { product: { type: 'string' } }, required: ['product'] } },
  { name: 'show_basket', strict: true, description: 'Open the basket drawer in the Menu tab.',
    input_schema: { type: 'object', additionalProperties: false, properties: {}, required: [] } },
  { name: 'open_quote_form', strict: true, description: 'Scroll the customer to the quote / art-upload form (name, email, phone, files, deadline) so they can send their order.',
    input_schema: { type: 'object', additionalProperties: false, properties: {}, required: [] } },
  { name: 'go_to', strict: true, description: 'Switch the app to a tab.',
    input_schema: { type: 'object', additionalProperties: false, properties: { tab: { type: 'string', enum: TABS } }, required: ['tab'] } },
  { name: 'order_status', strict: true, description: 'Look up where a customer order stands in the shop order tracker. Needs the order code (e.g. 247-XL) and the email address on the order.',
    input_schema: { type: 'object', additionalProperties: false, properties: { code: { type: 'string' }, email: { type: 'string' } }, required: ['code', 'email'] } },
  // v25: hand-off + basket memory
  { name: 'handoff', strict: true, description: "Hand the customer to a person: records the lead (sheet + email to the shop + Monday item) and returns the reply promise. Call once per customer, after you have their name and an email or phone.",
    input_schema: { type: 'object', additionalProperties: false, properties: {
      name: { type: 'string', description: 'Customer name as given' },
      contact: { type: 'string', description: 'Email address or phone number as given' },
      want: { type: 'string', description: 'One line: what they want (product, qty, material, deadline if known)' },
      trigger: { type: 'string', enum: ['custom_or_offmenu', 'over_1000', 'setup_or_design_cost', 'rush', 'discount_or_match', 'ready_to_buy', 'asked_for_person', 'repeat_or_frustrated', 'account_or_invoice', 'compliance', 'unanswered'], description: 'Which hand-off trigger fired' },
      summary: { type: 'string', description: 'Two lines max: what was discussed and anything the team should know' }
    }, required: ['name', 'contact', 'want', 'trigger', 'summary'] } },
  { name: 'save_basket', strict: true, description: "Save the customer's current basket under their email so they can pick it up later, on another device or on the website.",
    input_schema: { type: 'object', additionalProperties: false, properties: { email: { type: 'string' } }, required: ['email'] } },
  { name: 'load_basket', strict: true, description: 'Restore a basket previously saved under this email: re-adds its lines to the basket in the app.',
    input_schema: { type: 'object', additionalProperties: false, properties: { email: { type: 'string' } }, required: ['email'] } },
  // v35: offer a one-tap chip under the reply instead of moving them or asking
  { name: 'offer_nav', strict: true, description: "Put ONE tap-able chip under your reply that takes the customer somewhere in the app when THEY tap it (it does not move them now). Use it whenever the answer relates to a place in the app: a product's prices -> open_product, ready to order -> show_basket, art / quote / rush / design -> open_quote_form, address / hours / contact / NDA -> go_to connect, materials -> go_to specs. Label is the button text (max 4 words), e.g. 'Take me there', 'See 3\" Slaps', 'Send my art'.",
    input_schema: { type: 'object', additionalProperties: false, properties: {
      label: { type: 'string', description: 'Button text, up to 4 words' },
      kind: { type: 'string', enum: ['go_to', 'open_product', 'show_basket', 'open_quote_form'] },
      target: { type: 'string', description: 'For go_to: the tab (industry, social, menu, specs, connect, play). For open_product: the menu product name. Otherwise empty string.' }
    }, required: ['label', 'kind', 'target'] } }
];

/* ---------- HTTP ---------- */
function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.action === 'lb') { try { return out_(leaderboard_(p)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }
  if (p.action === 'awards') { try { return out_(awardsList_(p)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }   // v44
  if (p.action === 'track') { try { return out_(trackGet_(p)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }
  if (p.action === 'chats') { try { return out_(chatsRead_(p)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }   // v73 staff-only chat log reader
  if (p.action === 'orders') { try { return out_(ordersList_(p)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }
  if (p.diag && pinOk_(p.pin)) {   // v47: who owns the store, and which triggers the executing account (thestickytrap) holds
    var d = { ok: true, store: String(PROP.getProperty('CHAT_SHEET_ID') || ''), executing_as: '', store_owner: '', triggers: [] };
    try { d.executing_as = Session.getEffectiveUser().getEmail(); } catch (e) { d.executing_as = 'n/a'; }
    try { d.store_owner = DriveApp.getFileById(d.store).getOwner().getEmail(); } catch (e) { d.store_owner = 'ERR ' + String(e).slice(0, 80); }
    try { d.triggers = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction() + ' (' + t.getUniqueId() + ')'; }); } catch (e) { d.triggers = ['ERR ' + String(e).slice(0, 80)]; }
    return out_(d);
  }
  if (p.reporttest && pinOk_(p.pin)) {   // v40: prove the Drive archive from outside
    try { return out_({ ok: true, file: archiveReport_('Archive test', 'Test report written ' + new Date()) }); } catch (err4) { return out_({ ok: false, error: String(err4).slice(0, 300) }); }
  }
  if (p.mailtest && pinOk_(p.pin)) {   // v29: ?mailtest=1&pin=... sends one line to the shop inbox and returns the real error if it fails
    try { GmailApp.sendEmail(SHOP_EMAIL, 'Tracker mail test', 'Mail from the web app works. ' + new Date()); PROP.deleteProperty('MAIL_LAST_ERROR'); return out_({ ok: true, sent_to: SHOP_EMAIL }); }
    catch (err3) { mailErr_(err3); return out_({ ok: false, error: String(err3).slice(0, 300) }); }
  }
  if (p.refresh) CACHE.remove('kb');   // ping with refresh=1 -> re-fetch the KB now instead of waiting out the 20-min cache
  if (p.ping) {
    var kb = '', n = 0; try { kb = kb_(); n = kbPrices_(kb).length; } catch (err) { kb = ''; }
    var store = String(PROP.getProperty('CHAT_SHEET_ID') || ''), open = null, storeErr = PROP.getProperty('SS_LAST_ERROR') || '';
    try { var rows = ordersSheet_().getDataRange().getValues(); open = 0; for (var i = 1; i < rows.length; i++) if (rows[i][ORDER_COLS.indexOf('stage')] !== 'complete' && rows[i][0] !== '') open++; } catch (err2) { storeErr = String(err2).slice(0, 120); }
    return out_({ ok: true, version: CODE_VERSION, key: !!PROP.getProperty('ANTHROPIC_API_KEY'), model: cfg_('MODEL'), kb: kb.length, prices: n, kb_url: cfg_('KB_URL'),
                  store: store.slice(0, 8), open_orders: open, store_error: storeErr, mail_error: PROP.getProperty('MAIL_LAST_ERROR') || '',
                  sms: smsReady_() ? 'ready' : 'no twilio', sms_error: PROP.getProperty('SMS_LAST_ERROR') || '', billing_draft: true,
                  push: !!PROP.getProperty('FCM_PRIVATE_KEY'), awards: true, monday_hold: mondayHeld_(), client_mail: clientMailOff_() ? 'off' : 'on',   // v66: true = the bot writes nothing to Monday
                  cron_nudge: PROP.getProperty('CRON_LAST_nudge') || '', cron_week: PROP.getProperty('CRON_LAST_week') || '' });   // v48   // v27 store; v29 mail; v32 sms; v36 billing_draft; v44 push + awards
  }
  return out_({ ok: true, hint: 'POST {uid, tab, basket, messages:[{role,content}]}' });
}

function doPost(e) {
  var body;
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (err) { return out_({ ok: false, error: 'bad_json', reply: FALLBACK }); }

  if (body.action === 'score') { try { return out_(scoreIn_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }
  if (body.action === 'ref') { try { return out_(refIn_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }
  if (body.action === 'nda') { try { return out_(ndaIn_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }
  if (body.action === 'noncompete') { try { return out_(noncompeteIn_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }   // v30: team non-compete (thestickytrap.app/noncompete/)
  if (body.action === 'chats') { try { return out_(chatsRead_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }   // v73
  if (body.action === 'order_new') { try { return out_(orderNew_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }
  if (body.action === 'order_stage') { try { return out_(orderStage_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }
  if (body.action === 'approve') { try { return out_(approve_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }
  if (body.action === 'changes') { try { return out_(changes_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }
  if (body.action === 'order_delete') { try { return out_(orderDelete_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }
  if (body.action === 'order_restore') { try { return out_(orderRestore_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }   // v28
  if (body.action === 'order_update') { try { return out_(orderUpdate_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }     // v28
  if (body.action === 'order_resend') { try { return out_(orderResend_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }     // v31
  if (body.action === 'order_prefs') { try { return out_(orderPrefs_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }       // v32: email / text preference
  if (body.action === 'instant') { try { return out_(instantIn_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }             // v34: instant answer logged
  if (body.action === 'rate') { try { return out_(rateIn_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }                   // v34: thumbs on a reply
  if (body.action === 'billing_draft') { try { return out_(billingDraft_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }   // v36: Gmail DRAFT for the Invoices billing mailer
  if (body.action === 'lead_phone') { try { return out_(leadPhone_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }         // v38: 'text me when they reply' after a hand-off
  if (body.action === 'token_rotate') { try { return out_(tokenRotate_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }     // v59: security rotation
  if (body.action === 'track_link') { try { return out_(trackLink_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }         // v57: 'email me my link' from the phone lookup
  if (body.action === 'cron') { try { return out_(cronRun_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }                // v48: timed jobs driven from the PC (no ScriptApp triggers)
  if (body.action === 'report_send') { try { return out_(reportSend_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }       // v41: any PC-side report -> email + dated Drive copy
  if (body.action === 'sms_optin') { try { return out_(smsOptin_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }           // v42: public opt-in page thestickytrap.app/sms/
  if (body.action === 'push_sub') { try { return out_(pushSub_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }             // v44: FCM token from /push.js
  if (body.action === 'push_unsub') { try { return out_(pushUnsub_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }
  if (body.action === 'order_rate') { try { return out_(orderRate_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }         // v44: thumbs after Complete
  if (body.action === 'award') { try { return out_(awardIn_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }               // v44: verify / review awards
  if (body.action === 'awards_ack') { try { return out_(awardsAck_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }
  if (body.action === 'proof_upload') { try { return out_(proofUpload_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }     // v46: console attaches a proof image -> Drive -> tracker page
  if (body.action === 'survey_rows') { try { return out_(surveyRows_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }   // v77: monthly summary (PIN)
  if (body.action === 'survey') { try { return out_(surveyIn_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }           // v76: post-order survey page thestickytrap.app/survey/
  if (body.action === 'score_delete') { try { return out_(scoreDelete_(body)); } catch (err) { return out_({ ok: false, error: String(err).slice(0, 200) }); } }     // v47: remove a test player's scores (PIN)

  var uid = String(body.uid || 'anon').slice(0, 40);
  var msgs = clean_(body.messages);
  if (!msgs.length) return out_({ ok: false, error: 'empty', reply: FALLBACK });
  if (!throttle_(uid)) return out_({ ok: false, error: 'rate_limited', reply: BUSY });
  if (!PROP.getProperty('ANTHROPIC_API_KEY')) return out_({ ok: false, error: 'no_key', reply: FALLBACK });

  var ctx = { tab: TABS.indexOf(body.tab) > -1 ? body.tab : 'industry', basket: cleanBasket_(body.basket), uid: uid, channel: String(body.channel || 'app').slice(0, 20) };   // v25: uid + channel for leads / saved baskets
  try {
    var r = ask_(msgs, ctx);
    log_(uid, msgs[msgs.length - 1].content, r.reply, r.usage, r.model, r.actions);
    return out_({ ok: true, reply: r.reply, actions: r.actions });
  } catch (err) {
    log_(uid, msgs[msgs.length - 1].content, 'ERROR ' + String(err), null, cfg_('MODEL'), []);
    return out_({ ok: false, error: String(err).slice(0, 200), reply: FALLBACK });
  }
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- request hygiene ---------- */
// Keep only well-formed user/assistant text, cap length + count, and force strict alternation
// starting (and ending) with a user turn - the Messages API rejects anything else.
function clean_(list) {
  if (!Array.isArray(list)) return [];
  var maxTurns = +cfg_('MAX_TURNS'), maxChars = +cfg_('MAX_CHARS');
  var out = [];
  list.slice(-maxTurns * 2).forEach(function (m) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) return;
    var c = String(m.content == null ? '' : m.content).trim();
    if (!c) return;
    if (c.length > maxChars) c = c.slice(0, maxChars);
    if (out.length && out[out.length - 1].role === m.role) out[out.length - 1].content += "\n" + c; // merge doubles
    else out.push({ role: m.role, content: c });
  });
  while (out.length && out[0].role !== 'user') out.shift();
  while (out.length && out[out.length - 1].role !== 'user') out.pop();
  return out.slice(-maxTurns);
}

function cleanBasket_(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 40).map(function (i) {
    return { p: String(i.p || '').slice(0, 60), m: String(i.m || '').slice(0, 40), f: String(i.f || '').slice(0, 60),
             pr: +i.pr || 0, qty: Math.max(0, Math.min(MAXQ, Math.round(+i.qty || 0))) };
  }).filter(function (i) { return i.p && i.qty > 0; });
}

// Sliding counters in the script cache (per device + global), 1-hour windows.
function throttle_(uid) {
  var limUid = +cfg_('MAX_PER_HOUR'), limAll = +cfg_('MAX_ALL_PER_HOUR');
  var ku = 'rl:' + uid, ka = 'rl:__all__';
  var cu = +(CACHE.get(ku) || 0) + 1, ca = +(CACHE.get(ka) || 0) + 1;
  CACHE.put(ku, String(cu), 3600); CACHE.put(ka, String(ca), 3600);
  return cu <= limUid && ca <= limAll;
}

/* ---------- knowledge base ---------- */
function kb_() {
  var hit = CACHE.get('kb');
  if (hit) return hit;
  var r = UrlFetchApp.fetch(cfg_('KB_URL') + '?t=' + Date.now(), { muteHttpExceptions: true, followRedirects: true });
  if (r.getResponseCode() !== 200) throw new Error('kb_fetch_' + r.getResponseCode());
  var text = r.getContentText();
  if (text.length < 500) throw new Error('kb_too_short');
  try { CACHE.put('kb', text, 1200); } catch (e) {} // ~20 min; a value over 100 KB won't cache but still works
  return text;
}

// The KB's price block is machine-readable (same format make_chat_kb.parse_kb reads):
//   ### <product>
//     <material>: <finish> $x (HoloBrite $y) | <finish> $x | ...
function kbPrices_(kb) {
  var out = [], prod = null;
  kb.split('\n').forEach(function (line) {
    if (line.indexOf('### ') === 0) { prod = line.slice(4).trim(); return; }
    if (!prod) return;
    var mm = /^ {2}([^:]+): (.+)$/.exec(line); if (!mm) return;
    mm[2].split(' | ').forEach(function (item) {
      var im = /^(.+?) \$(\d+\.\d+)(?: \(HoloBrite \$(\d+\.\d+)\))?$/.exec(item.trim());
      if (im) out.push({ p: prod, m: mm[1].trim(), f: im[1], pr: +im[2], hb: im[3] ? +im[3] : null });
    });
  });
  return out;
}

/* ---------- pricing helpers (mirror the app) ---------- */
function isSlap_(p) { return / Slap$/.test(String(p || '')); }
function cmult_(q, p) { var B = isSlap_(p) ? SLAP_BANDS : BANDS; for (var i = 0; i < B.length; i++) if (q <= B[i][0]) return B[i][1]; return B[B.length - 1][1]; }
function unit_(pr, q, p) { return Math.floor(pr * cmult_(q, p) * 100 + 0.5) / 100; }   // v80: p = product name, slaps break differently
function money_(v) { return '$' + v.toFixed(2); }
function basketLines_(basket) {
  return basket.map(function (i) { var u = unit_(i.pr, i.qty, i.p); return { text: i.qty + ' x ' + i.p + ' - ' + i.m + ' / ' + i.f + ' @ ' + money_(u) + ' = ' + money_(u * i.qty), total: u * i.qty }; });
}
function basketSummary_(basket) {
  if (!basket.length) return 'Basket: empty.';
  var lines = basketLines_(basket), tot = lines.reduce(function (a, l) { return a + l.total; }, 0);
  return 'Basket (' + basket.length + ' line' + (basket.length > 1 ? 's' : '') + ', subtotal ' + money_(tot) + '):\n' + lines.map(function (l) { return '- ' + l.text; }).join('\n');
}

/* ---------- fuzzy name matching against the KB ---------- */
function norm_(s) { return String(s || '').toLowerCase().replace(/["\u201d\u2033]/g, ' inch').replace(/[^a-z0-9]+/g, ''); }
function matchProduct_(q, prices) {
  var names = []; prices.forEach(function (r) { if (names.indexOf(r.p) < 0) names.push(r.p); });
  var nq = norm_(q).replace(/inches|inch|in\b/g, 'inch');
  var alts = function (n) { var b = norm_(n); return [b, b.replace('inch', ''), b.replace('ml', ''), b.replace('puck', ''), b.replace('mm', '')]; };
  for (var i = 0; i < names.length; i++) if (alts(names[i]).indexOf(nq) > -1) return names[i];
  for (var j = 0; j < names.length; j++) { var a = alts(names[j]); for (var k = 0; k < a.length; k++) if (a[k] && (nq.indexOf(a[k]) > -1 || a[k].indexOf(nq) > -1)) return names[j]; }
  // digits + keyword (e.g. "3 slap", "250 jar", "95 tube")
  var d = (nq.match(/\d+/) || [''])[0];
  for (var t = 0; t < names.length; t++) { var bn = norm_(names[t]); if (d && bn.indexOf(d) > -1 && ((/slap/.test(nq) && /slap/.test(bn)) || (/(jar|miron)/.test(nq) && /miron/.test(bn)) || (/tube/.test(nq) && /tube/.test(bn)) || (/o2|cart|vape/.test(nq) && /o2/.test(bn)))) return names[t]; }
  if (/deli/.test(nq)) return names.filter(function (n) { return /deli/i.test(n); })[0] || null;
  if (/tip|band|tab/.test(nq)) return names.filter(function (n) { return /tip band/i.test(n); })[0] || null;
  if (/pop/.test(nq)) return names.filter(function (n) { return /pop top/i.test(n); })[0] || null;
  return null;
}
function matchMaterial_(q, product, prices) {
  var mats = []; prices.forEach(function (r) { if (r.p === product && mats.indexOf(r.m) < 0) mats.push(r.m); });
  var nq = norm_(q);
  for (var i = 0; i < mats.length; i++) if (norm_(mats[i]) === nq) return mats[i];
  var want = /gold/.test(nq) ? 'gold' : (/holo|rainbow|metal/.test(nq) ? 'holo' : (/white|vinyl|plain|standard/.test(nq) ? 'white' : null));
  for (var j = 0; j < mats.length; j++) { var m = norm_(mats[j]); if ((want === 'gold' && /gold/.test(m)) || (want === 'holo' && /holo/.test(m)) || (want === 'white' && /white/.test(m))) return mats[j]; }
  return null;
}
function matchFinish_(q, product, material, prices) {
  var fins = []; prices.forEach(function (r) { if (r.p === product && r.m === material && fins.indexOf(r.f) < 0) fins.push(r.f); });
  var nq = norm_(q);
  for (var i = 0; i < fins.length; i++) if (norm_(fins[i]) === nq) return fins[i];
  // v24: match by pattern against the KB's own names, so a rename in the menu (Base -> Flat, 2026-09-10) can't strand the bot
  var want = /pro|3layer|three|full|texture3|level3/.test(nq) ? /^pro/ : (/standard|emboss|2layer|two|raised|texture2|level2/.test(nq) ? /^standard/ : (/spot|gloss|uv|1layer|one|texture1|level1/.test(nq) ? /^spot/ : (/base|flat|plain|none|no|texture0|level0/.test(nq) ? /^(flat|base)/ : null)));
  if (!want) return null;
  for (var k = 0; k < fins.length; k++) if (want.test(norm_(fins[k]))) return fins[k];
  return null;
}

/* ---------- tool execution (validated against the KB; the app applies the actions) ---------- */
function runTool_(use, prices, ctx) {
  var inp = use.input || {};
  try {
    if (use.name === 'add_to_basket') {
      var p = matchProduct_(inp.product, prices);
      if (!p) return { error: true, result: { error: "Unknown product '" + inp.product + "'. Menu products: " + uniq_(prices, 'p').join(', ') } };
      var m = matchMaterial_(inp.material, p, prices);
      if (!m) return { error: true, result: { error: "Unknown material '" + inp.material + "' for " + p + ". Options: " + uniq_(prices.filter(function (r) { return r.p === p; }), 'm').join(', ') } };
      var f = matchFinish_(inp.finish, p, m, prices);
      if (!f) return { error: true, result: { error: "Unknown finish '" + inp.finish + "' for " + p + " " + m + ". Options: " + uniq_(prices.filter(function (r) { return r.p === p && r.m === m; }), 'f').join(', ') } };
      var q = Math.round(+inp.qty || 0);
      if (q < MINQ) return { error: true, result: { error: 'Quantities start at ' + MINQ + ' pieces (steps of ' + STEP + '). The order minimum is $' + MIN_ORDER + ' total.' } };
      if (q > MAXQ) return { error: true, result: { error: 'Over ' + MAXQ + ' pieces is a custom quote - ask them to call or text 734 460 3845.' } };
      if (q % STEP) { q = Math.round(q / STEP) * STEP; }
      var row = prices.filter(function (r) { return r.p === p && r.m === m && r.f === f; })[0];
      var hb = !!inp.holobrite;
      if (hb && row.hb == null) return { error: true, result: { error: 'HoloBrite (white underbase) is not offered on ' + m + ' - only on Holographic and Gold.' } };
      var pr = hb ? row.hb : row.pr, fname = f + (hb ? ' + HoloBrite' : ''), u = unit_(pr, q, p), tot = u * q;
      var before = ctx.basket.length;
      ctx.basket.push({ p: p, m: m, f: fname, pr: pr, qty: q });
      var sub = basketLines_(ctx.basket).reduce(function (a, l) { return a + l.total; }, 0);
      var nb = isSlap_(p) && q < 250 ? (250 - q) : q < 500 ? (500 - q) : (q < 750 ? (750 - q) : (q < 1000 ? (1000 - q) : 0));
      var res = { ok: true, added: q + ' x ' + p + ' - ' + m + ' / ' + fname, unit_price: money_(u), line_total: money_(tot), menu_price: money_(pr),
                  discount: cmult_(q, p) < 1 ? Math.round((1 - cmult_(q, p)) * 100) + '% volume break applied' : 'menu price (no volume break under ' + (isSlap_(p) ? 250 : 500) + ')',
                  basket: (before ? 'had ' + before + ' line(s) before this add' : 'was EMPTY before this add (nothing to merge)') + '; now ' + ctx.basket.length + ' line(s), subtotal ' + money_(sub),
                  order_total: money_(Math.max(sub, MIN_ORDER)) + (sub < MIN_ORDER ? ' ($' + MIN_ORDER + ' minimum order applied - the app charges the minimum, it does not block the order)' : '') };
      if (nb && nb <= 55) res.tip = 'Adding ' + nb + ' more pieces reaches the next volume break.';
      return { result: res, action: { type: 'add_to_basket', p: p, m: m, f: fname, pr: pr, qty: q } };
    }
    if (use.name === 'open_product') {
      var pp = matchProduct_(inp.product, prices);
      if (!pp) return { error: true, result: { error: "Unknown product '" + inp.product + "'. Menu products: " + uniq_(prices, 'p').join(', ') } };
      return { result: { ok: true, opened: pp }, action: { type: 'open_product', product: pp } };
    }
    if (use.name === 'show_basket') return { result: { ok: true, basket: basketSummary_(ctx.basket) }, action: { type: 'show_basket' } };
    if (use.name === 'open_quote_form') return { result: { ok: true, note: 'Quote form is now on screen (name, email, phone, art files, deadline). Nothing is charged until they approve the quote.' }, action: { type: 'open_quote_form' } };
    if (use.name === 'go_to') {
      var tab = TABS.indexOf(inp.tab) > -1 ? inp.tab : null;
      if (!tab) return { error: true, result: { error: 'Unknown tab. Tabs: ' + TABS.join(', ') } };
      return { result: { ok: true, tab: tab }, action: { type: 'go_to', tab: tab } };
    }
    if (use.name === 'order_status') {
      var t = trackGet_({ o: inp.code, e: inp.email });
      if (!t.ok) return { error: true, result: { error: 'No order found for code ' + String(inp.code || '').toUpperCase() + ' with that email. Ask them to check the code on their invoice or tracker email and the email address they used.' } };
      var o = t.order, last = o.history.length ? o.history[o.history.length - 1] : null;
      return { result: { ok: true, code: o.code, stage: o.label, message: o.message, due: o.due || 'not set yet', items: o.items || '', company: o.company || o.name || '',
                         last_update: last ? new Date(last.ts).toDateString() + (last.note ? ' - ' + last.note : '') : '', awaiting_client_approval: !!o.can_approve } };
    }
    if (use.name === 'offer_nav') {   // v35
      var lab = String(inp.label || 'Take me there').slice(0, 40), kind = String(inp.kind || ''), tgt = String(inp.target || '').slice(0, 60), go;
      if (kind === 'go_to') { if (TABS.indexOf(tgt) < 0) return { error: true, result: { error: 'unknown tab ' + tgt + '; tabs: ' + TABS.join(', ') } }; go = { type: 'go_to', tab: tgt }; }
      else if (kind === 'open_product') { var pp2 = matchProduct_(tgt, prices); if (!pp2) return { error: true, result: { error: "unknown product '" + tgt + "'" } }; go = { type: 'open_product', product: pp2 }; }
      else if (kind === 'show_basket') go = { type: 'show_basket' };
      else if (kind === 'open_quote_form') go = { type: 'open_quote_form' };
      else return { error: true, result: { error: 'unknown kind ' + kind } };
      return { result: { ok: true, chip: lab }, action: { type: 'offer', label: lab, go: go } };
    }
    if (use.name === 'handoff') return leadIn_(inp, ctx);            // v25
    if (use.name === 'save_basket') return basketSave_(inp, ctx);    // v25
    if (use.name === 'load_basket') return basketLoad_(inp, ctx);    // v25
    return { error: true, result: { error: 'unknown tool ' + use.name } };
  } catch (err) { return { error: true, result: { error: String(err) } }; }
}
function uniq_(rows, k) { var o = []; rows.forEach(function (r) { if (o.indexOf(r[k]) < 0) o.push(r[k]); }); return o; }

/* ---------- Claude (tool-use loop) ---------- */
function ask_(msgs, ctx) {
  var kb = kb_(), prices = kbPrices_(kb);
  var convo = msgs.slice(), actions = [], usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 }, model = cfg_('MODEL');
  var rounds = +cfg_('MAX_TOOL_ROUNDS');
  var pre = [], lastRes = null;   // v19: text the model wrote BEFORE a tool call used to be dropped; keep it. v37: lastRes = last successful tool result (fallback reply)
  for (var i = 0; i < rounds; i++) {
    var data = callClaude_(convo, kb, ctx);
    model = data.model || model;
    if (data.usage) { usage.input_tokens += data.usage.input_tokens || 0; usage.output_tokens += data.usage.output_tokens || 0; usage.cache_read_input_tokens += data.usage.cache_read_input_tokens || 0; }
    if (data.stop_reason === 'refusal') return { reply: FALLBACK, actions: actions, usage: usage, model: model };
    var text = (data.content || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('').trim();
    var uses = (data.content || []).filter(function (b) { return b.type === 'tool_use'; });
    if (data.stop_reason !== 'tool_use' || !uses.length) {
      // v37: (a) the model sometimes repeats its pre-tool sentence after the tool result - keep one copy; (b) sometimes it returns
      // nothing at all after a successful tool call (audit 2026-09-15: 'empty_reply' on a Miron add) - say what the tool did instead of failing
      if (text && pre.length && text.indexOf(pre[pre.length - 1].slice(0, 60)) > -1) pre = [];
      text = pre.concat(text ? [text] : []).join(' ');
      if (!text && lastRes) text = toolSummary_(lastRes);
      if (!text) throw new Error('empty_reply');
      return { reply: text, actions: actions, usage: usage, model: model };
    }
    if (text) pre.push(text);
    convo.push({ role: 'assistant', content: data.content });   // echo the whole turn back (thinking blocks included)
    var results = uses.map(function (u) {
      var r = runTool_(u, prices, ctx);
      if (!r.error && r.result) lastRes = r.result;
      if (r.action) actions.push(r.action);
      if (r.actions) r.actions.forEach(function (a) { actions.push(a); });   // v25: load_basket returns one action per line
      return { type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(r.result), is_error: !!r.error };
    });
    convo.push({ role: 'user', content: results });
  }
  // ran out of rounds: keep whatever actions succeeded and say so plainly
  return { reply: pre.length ? pre.join(' ') : (actions.length ? 'Done - check your basket for the update.' : FALLBACK), actions: actions, usage: usage, model: model };
}

/* ---------- v25: hand-off leads (sheet + email + Monday) and baskets saved by email ---------- */
// v66 2026-09-22 (Shane: 'monday is just on hold while we restructure it'). The 9/21 freeze was enforced by MONDAY_FREEZE=1 in tracker-config.txt, which only
// gates the PC-side Python scripts - Apps Script never reads that file, so the chat bot kept creating lead cards straight through the freeze. This is the
// Apps Script half of the same switch: while it is on, nothing here touches Monday. Leads are unaffected otherwise - sheet row + ATTN ERIN email as always.
// To bring Monday back: set MONDAY_HOLD = false below (or add Script Property MONDAY_HOLD = off, no redeploy needed) and check the board/group ids still match
// the new structure - LEADS_BOARD / LEADS_GROUP script properties override the defaults in mondayLead_.
var MONDAY_HOLD = true;
function mondayHeld_() { var p = PROP.getProperty('MONDAY_HOLD'); if (p) return !/^(off|0|false|no)$/i.test(p); return MONDAY_HOLD; }

// v70 2026-09-22 (Shane: 'turn off emails to clients until i figure updates and tracking out'). ONE switch, at the bot, because
// the PC-side CLIENT_EMAILS=off in tracker-config.txt does NOT cover every caller - art_nudge.py posts order_resend straight to
// this web app with no gate, so the only place that can stop them all is here. While it is on, nothing addressed to a CUSTOMER
// leaves: no stage email (and no push, which rides with it), no console Resend even with force, no 'your link' email from the
// phone lookup. STAFF mail is untouched - new order, proof approved, changes requested, leads, referrals, reports and every
// alert still reach fmholdings.office@. The signed NDA / Non-Compete copy a client gets at the moment they sign is also left
// on: it is their own legal document, not an update, and dropping it silently would leave them without a copy.
// To turn client mail back on: Script Property CLIENT_MAIL = on (no redeploy), or set CLIENT_MAIL_OFF = false here.
var CLIENT_MAIL_OFF = true;
function clientMailOff_() { var p = PROP.getProperty('CLIENT_MAIL'); if (p) return /^(off|0|false|no)$/i.test(p); return CLIENT_MAIL_OFF; }
// v74 Shane 9/24: "a team member will call and or email that can depend on how they want to be contacted.
// weekdays it is 1 day or less we are closed on weekends." Not a named person (leads do not reach Erin directly),
// not a text (we call or email), and the weekend is said out loud so a Friday enquiry is not promised a Monday
// answer it cannot get. Weekend = Saturday/Sunday in the shop's own timezone.
var HANDOFF_PROMISE = 'A team member will get back to you within one business day - by phone or email, whichever you prefer.';
function weekendNow_() { var d = +Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'u'); return d === 6 || d === 7; }
function promise_(contact) { return HANDOFF_PROMISE + (weekendNow_() ? ' We are closed weekends, so that will be Monday.' : ''); }
var LEAD_COLS = ['ts', 'name', 'contact', 'want', 'trigger', 'summary', 'basket', 'channel', 'device_id', 'monday_item', 'emailed', 'routed'];
function leadsSheet_() {
  var ss = ss_(), sh = ss.getSheetByName('leads');
  if (!sh) { sh = ss.insertSheet('leads'); sh.appendRow(LEAD_COLS); }
  return sh;
}
function basketsSheet_() {
  var ss = ss_(), sh = ss.getSheetByName('baskets');
  if (!sh) { sh = ss.insertSheet('baskets'); sh.appendRow(['email', 'ts', 'lines', 'device_id', 'channel']); }
  return sh;
}
function emailOk_(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(e || '').trim()); }
function phoneOk_(p) { return String(p || '').replace(/\D/g, '').length >= 10; }
function isTest_(ctx) { return /^test-/.test(String(ctx.uid || '')); }

function leadIn_(inp, ctx) {
  var name = String(inp.name || '').trim().slice(0, 80), contact = String(inp.contact || '').trim().slice(0, 120);
  if (!name) return { error: true, result: { error: 'Need the customer name first - ask for name and an email or phone in one question.' } };
  if (!emailOk_(contact) && !phoneOk_(contact)) return { error: true, result: { error: "'" + contact + "' is not a usable email or phone. Ask again for an email address or a 10-digit phone number." } };
  var key = 'lead:' + ctx.uid;
  if (CACHE.get(key)) return { result: { ok: true, already_sent: true, promise: promise_(contact), note: 'This customer was already handed off a moment ago - just restate the promise; do not send again.' } };
  var want = String(inp.want || '').slice(0, 300), trig = String(inp.trigger || '').slice(0, 40), summ = String(inp.summary || '').slice(0, 800);
  var basket = basketSummary_(ctx.basket), test = isTest_(ctx), when = new Date();
  // v31 (Shane 2026-09-11 'build the routing'): three kinds of lead go straight to the owner, Erin copied - big money, price match / discount, complaints.
  var sub = basketLines_(ctx.basket).reduce(function (a, l) { return a + l.total; }, 0), ownerMin = +(PROP.getProperty('OWNER_LEAD_MIN') || 2000);
  var why = trig === 'over_1000' || sub >= ownerMin ? 'over $' + ownerMin + ' / over 1,000 pcs' : (trig === 'discount_or_match' ? 'price match or discount' : (trig === 'repeat_or_frustrated' ? 'complaint / frustrated customer' : ''));
  var toOwner = !!why;
  var mondayId = '', emailed = false;
  if (!test && !mondayHeld_()) { try { mondayId = mondayLead_(name, contact, want, trig, summ, basket, toOwner, why); } catch (e) { mondayId = 'ERR ' + String(e).slice(0, 80); } }   // v66: no Monday while the board is being restructured
  try {
    var subj = (test ? '[TEST] ' : '') + 'ATTN ERIN - ' + (toOwner ? '[OWNER] ' : '') + 'App chat lead: ' + name + ' - ' + (want || trig);
    var body = ['New lead from the ' + (ctx.channel || 'app') + ' chat (' + Utilities.formatDate(when, Session.getScriptTimeZone(), 'EEE MMM d, h:mm a') + ')' + (toOwner ? '\nROUTED TO THE OWNER: ' + why + ' (Erin copied)' : ''), '',
      'Name: ' + name, 'Contact: ' + contact, 'Wants: ' + (want || '-'), 'Why handed off: ' + trig, '', 'Summary: ' + (summ || '-'), '', 'Basket: ' + basket,
      mondayId && !/^ERR/.test(mondayId) ? 'Monday item: https://thestickytraps-team.monday.com/boards/8594864074/pulses/' + mondayId : (mondayId ? 'Monday: ' + mondayId : (mondayHeld_() ? 'Monday: ON HOLD - no card created (board being restructured); this email and the leads sheet are the record' : 'Monday: not created (MONDAY_TOKEN not set)')),
      '', 'Promise made to the customer: ' + promise_(contact)].join('\n');
    var to = leadsTo_(); if (toOwner) { var ownerMail = PROP.getProperty('OWNER_EMAIL') || 'fmholdings.office@gmail.com'; if (to.indexOf(ownerMail) < 0) to += ',' + ownerMail; }   // v64: owner + Erin
    GmailApp.sendEmail(to, subj, body, { name: 'Sticky Trap App', replyTo: emailOk_(contact) ? contact : SHOP_EMAIL });
    emailed = true;
  } catch (e) { emailed = false; mailErr_(e); }
  try { leadsSheet_().appendRow([when, name, contact, want, trig, summ, basket, ctx.channel || 'app', ctx.uid || '', mondayId, emailed ? 'yes' : 'no', toOwner ? 'owner: ' + why : 'team']); } catch (e) {}
  CACHE.put(key, '1', 600);
  return { result: { ok: true, recorded: true, promise: promise_(contact), routed_to: toOwner ? 'owner' : 'team', monday: !!mondayId && !/^ERR/.test(mondayId), emailed: emailed },
           action: { type: 'lead_sent', trigger: trig, owner: toOwner } };
}

function leadPhone_(b) {   // v38: the hand-off card collected a cell number - attach it to this device's latest lead and tell the team
  var uid = String(b.uid || '').slice(0, 40), phone = normPhone_(b.phone);
  if (!uid || !phone) return { ok: false, error: 'bad_phone' };
  if (!throttle_('leadphone:' + uid)) return { ok: false, error: 'rate_limited' };
  var sh = leadsSheet_(), rows = sh.getDataRange().getValues(), hit = -1;
  for (var i = rows.length - 1; i >= 1; i--) if (String(rows[i][LEAD_COLS.indexOf('device_id')]) === uid) { hit = i; break; }
  if (hit < 0) return { ok: false, error: 'no_lead' };
  var name = rows[hit][1], want = rows[hit][3], contact = rows[hit][2], monday = rows[hit][9];
  var col = LEAD_COLS.indexOf('summary') + 1; sh.getRange(hit + 1, col).setValue(String(rows[hit][col - 1]) + ' | TEXT ME at ' + phone);
  try { GmailApp.sendEmail(leadsTo_(), 'ATTN ERIN - Lead wants a text: ' + name + ' ' + phone, name + ' (' + contact + ') asked to be texted when you reply. Cell: ' + phone + '\nWants: ' + want + (monday && !/^ERR/.test(String(monday)) ? '\nMonday: https://thestickytraps-team.monday.com/boards/8594864074/pulses/' + monday : ''), { name: 'Sticky Trap App' }); } catch (e) { mailErr_(e); }
  try { if (!mondayHeld_() && monday && !/^ERR/.test(String(monday)) && PROP.getProperty('MONDAY_TOKEN')) mondayGql_(PROP.getProperty('MONDAY_TOKEN'), 'mutation ($i: ID!, $t: String!) { create_update (item_id: $i, body: $t) { id } }', { i: String(monday), t: 'Wants a TEXT when we reply: ' + phone }); } catch (e) {}
  return { ok: true, phone: phone };
}
function mondayLead_(name, contact, want, trig, summ, basket, toOwner, why) {
  if (mondayHeld_()) return '';   // v66
  var tok = PROP.getProperty('MONDAY_TOKEN');
  if (!tok) return '';
  var board = PROP.getProperty('LEADS_BOARD') || '8594864074', group = PROP.getProperty('LEADS_GROUP') || 'group_mm3cc2mz';   // main Board, 'Erin' group unless overridden
  var cols = { text_mm725tvw: emailOk_(contact) ? contact : '', text_mm66rc5q: phoneOk_(contact) && !emailOk_(contact) ? contact : '', date_mknk97n6: { date: Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd') } };
  var title = 'LEAD (chat): ' + name + (want ? ' - ' + want.slice(0, 60) : '');
  var q = 'mutation ($b: ID!, $g: String!, $n: String!, $c: JSON!) { create_item (board_id: $b, group_id: $g, item_name: $n, column_values: $c) { id } }';
  var res = mondayGql_(tok, q, { b: board, g: group, n: title, c: JSON.stringify(cols) });
  var id = res.data && res.data.create_item && res.data.create_item.id;
  if (!id) throw new Error('monday: ' + JSON.stringify(res).slice(0, 120));
  var upd = (toOwner ? 'OWNER LEAD (' + why + ') - Erin copied.\n' : '') + 'From the app chat. Why: ' + trig + '\nWants: ' + want + '\nContact: ' + contact + '\nSummary: ' + summ + '\nBasket: ' + basket + '\nPromise: ' + HANDOFF_PROMISE;
  try { mondayGql_(tok, 'mutation ($i: ID!, $t: String!) { create_update (item_id: $i, body: $t) { id } }', { i: id, t: upd }); } catch (e) {}
  // v62 (Shane 9/18): NO Monday bells - nobody is notified in Monday (Erin off since 9/17, Shane off since 9/18); the lead lands as a card + update, and the alert email goes to the owner inbox.
  return String(id);
}
function mondayGql_(tok, query, vars) {
  if (mondayHeld_()) return { data: null, held: true };   // v66: every Monday write in this file goes through here
  var res = UrlFetchApp.fetch('https://api.monday.com/v2', { method: 'post', contentType: 'application/json', headers: { Authorization: tok, 'API-Version': '2024-10' }, payload: JSON.stringify({ query: query, variables: vars || {} }), muteHttpExceptions: true });
  return JSON.parse(res.getContentText());
}

function basketSave_(inp, ctx) {
  var email = String(inp.email || '').trim().toLowerCase();
  if (!emailOk_(email)) return { error: true, result: { error: "'" + email + "' is not a valid email address - ask again." } };
  if (!ctx.basket.length) return { error: true, result: { error: 'The basket is empty - nothing to save. Add lines first.' } };
  var sh = basketsSheet_(), rows = sh.getDataRange().getValues(), lines = JSON.stringify(ctx.basket.slice(0, 40)), now = new Date(), found = -1;
  for (var i = 1; i < rows.length; i++) if (String(rows[i][0]).toLowerCase() === email) { found = i + 1; break; }
  if (found > 0) sh.getRange(found, 1, 1, 5).setValues([[email, now, lines, ctx.uid || '', ctx.channel || 'app']]);
  else sh.appendRow([email, now, lines, ctx.uid || '', ctx.channel || 'app']);
  var sub = basketLines_(ctx.basket).reduce(function (a, l) { return a + l.total; }, 0);
  return { result: { ok: true, saved_under: email, lines: ctx.basket.length, subtotal: money_(sub), note: 'Tell them: give this email to the chat on any device or the website and say "load my basket".' },
           action: { type: 'basket_saved', email: email } };
}
function basketLoad_(inp, ctx) {
  var email = String(inp.email || '').trim().toLowerCase();
  if (!emailOk_(email)) return { error: true, result: { error: "'" + email + "' is not a valid email address - ask again." } };
  var rows = basketsSheet_().getDataRange().getValues(), hit = null;
  for (var i = 1; i < rows.length; i++) if (String(rows[i][0]).toLowerCase() === email) hit = rows[i];
  if (!hit) return { error: true, result: { error: 'No saved basket under ' + email + '. Offer to save the current one instead.' } };
  var lines = []; try { lines = JSON.parse(hit[2]) || []; } catch (e) { lines = []; }
  lines = cleanBasket_(lines);
  if (!lines.length) return { error: true, result: { error: 'The saved basket under ' + email + ' is empty.' } };
  lines.forEach(function (l) { ctx.basket.push(l); });
  var sub = basketLines_(ctx.basket).reduce(function (a, l) { return a + l.total; }, 0);
  // the app applies one add_to_basket action per saved line; report them so the reply can list them
  return { result: { ok: true, restored: lines.map(function (l) { return l.qty + ' x ' + l.p + ' - ' + l.m + ' / ' + l.f; }), saved_on: hit[1] instanceof Date ? hit[1].toDateString() : String(hit[1]), basket_subtotal: money_(sub) },
           actions: lines.map(function (l) { return { type: 'add_to_basket', p: l.p, m: l.m, f: l.f, pr: l.pr, qty: l.qty }; }) };
}

function toolSummary_(res) {   // v37: a plain sentence from a tool result when the model returned no text
  if (res.added) return 'Added ' + res.added + ' at ' + res.unit_price + ' each = ' + res.line_total + '.' + (res.order_total ? ' Order total ' + res.order_total + '.' : '');
  if (res.saved_under) return 'Saved your basket under ' + res.saved_under + '.';
  if (res.restored) return 'Restored your saved basket: ' + res.restored.join(', ') + '.';
  if (res.promise) return 'Sent to our team. ' + res.promise;
  if (res.stage) return 'Order ' + res.code + ': ' + res.stage + '. ' + (res.message || '');
  if (res.chip) return '';
  return '';
}

/* ---------- promos (data/promos.json on the site): featured of the week, double-points rule, dated events ---------- */
function promos_() {
  var hit = CACHE.get('promos'); if (hit) return JSON.parse(hit);
  var out = { events: [], featured: null, double_points: null };
  try {
    var r = UrlFetchApp.fetch('https://thestickytrap.app/data/promos.json?t=' + Date.now(), { muteHttpExceptions: true, followRedirects: true });
    if (r.getResponseCode() === 200) out = JSON.parse(r.getContentText());
  } catch (e) {}
  try { CACHE.put('promos', JSON.stringify(out), 1200); } catch (e) {}
  return out;
}
function activePromosText_() {
  var P = promos_(), d = new Date(), tz = Session.getScriptTimeZone();
  var t = Utilities.formatDate(d, tz, 'yyyy-MM-dd'), dow = +Utilities.formatDate(d, tz, 'u') % 7, dm = +Utilities.formatDate(d, tz, 'd');
  var lines = [];
  // upcoming events with a 'hero' block (the Social tab's ticket card): the bot can answer "when / where / tickets?" any time before the date
  (P.events || []).forEach(function (e) { var h = e.hero; if (!h || !h.date || h.date < t) return;
    lines.push('- UPCOMING EVENT: ' + (e.title || '') + ' - ' + [h.when, h.venue].filter(Boolean).join(' at ') + (h.tickets ? '. Tickets: ' + h.tickets : '') + '. The ticket card is on the Social tab (go_to social).'); });
  (P.events || []).forEach(function (e) { if (e.surfaces && e.surfaces.indexOf('app') < 0) return; if (e.from && t < e.from) return; if (e.to && t > e.to) return; lines.push('- ' + e.title + ': ' + (e.text || '')); });
  if (P.double_points) {
    var r = P.double_points, on = r.rule === 'first_weekend' ? ((dow === 6 && dm <= 7) || (dow === 0 && dm >= 2 && dm <= 8)) : (r.rule === 'weekend' ? (dow === 0 || dow === 6) : false);
    if (on) lines.push('- ' + (r.label || 'Double points') + ' (Trap Points game): ' + (r.text || 'every daily earns 2x points today'));
  }
  if (P.featured && P.featured.items && P.featured.items.length) {
    var wk = Math.floor(Date.now() / 864e5 / 7), it = P.featured.items[wk % P.featured.items.length];
    lines.push('- Featured this week: ' + it.product + ' - ' + (it.pitch || ''));
  }
  return lines.length ? ('CURRENT PROMOS (mention when relevant; never invent others):\n' + lines.join('\n')) : 'CURRENT PROMOS: none.';
}

function callClaude_(convo, kb, ctx) {
  var context = 'CUSTOMER CONTEXT (this request): on the ' + ctx.tab.charAt(0).toUpperCase() + ctx.tab.slice(1) + ' tab. ' + basketSummary_(ctx.basket) + '\n' + activePromosText_();
  var payload = {
    model: cfg_('MODEL'),
    max_tokens: +cfg_('MAX_TOKENS'),
    // Stable prompt (rules + KB) carries the cache breakpoint; the volatile context block comes after it.
    system: [{ type: 'text', text: SYSTEM + kb, cache_control: { type: 'ephemeral' } },
             { type: 'text', text: context }],
    tools: TOOLS,
    messages: convo,
    output_config: { effort: 'low' },
    fallbacks: 'default'   // if the safety classifiers decline a turn, the API re-routes it instead of returning a refusal
  };
  var res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post',
    contentType: 'application/json',
    headers: {
      'x-api-key': PROP.getProperty('ANTHROPIC_API_KEY'),
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'server-side-fallback-2026-07-01'
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode(), text = res.getContentText();
  if (code !== 200) {
    var msg = ''; try { msg = JSON.parse(text).error.message; } catch (e) { msg = text.slice(0, 200); }
    throw new Error('api_' + code + ': ' + msg);
  }
  return JSON.parse(text);
}

/* ---------- logging (anonymous: device id, question, answer, actions, tokens) ---------- */
var STORE_NAME = 'Sticky Trap - App Chats';
function ss_() {
  var id = PROP.getProperty('CHAT_SHEET_ID');
  if (id) {
    // v27: NEVER replace an existing store. Until v26 a transient open failure silently created a fresh empty spreadsheet and
    // repointed CHAT_SHEET_ID at it (2026-09-11: the orders tab "vanished" three times in one morning). Now: retry, then fail loudly.
    var last = null;
    for (var i = 0; i < 3; i++) { try { return SpreadsheetApp.openById(id); } catch (e) { last = e; Utilities.sleep(400 * (i + 1)); } }
    try { PROP.setProperty('SS_LAST_ERROR', new Date().toISOString() + ' ' + String(last).slice(0, 200)); } catch (e2) {}
    throw new Error('chat store unavailable (CHAT_SHEET_ID ' + id.slice(0, 8) + '...): ' + String(last).slice(0, 120));
  }
  var ss = SpreadsheetApp.create(STORE_NAME);
  PROP.setProperty('CHAT_SHEET_ID', ss.getId());
  var sh = ss.getActiveSheet(); sh.setName('chats');
  sh.appendRow(['ts', 'device_id', 'question', 'answer', 'actions', 'in_tokens', 'out_tokens', 'cache_read', 'model']);
  return ss;
}
function log_(uid, q, a, usage, model, actions) {
  try {
    var sh = ss_().getSheetByName('chats');
    var acts = (actions || []).map(function (x) { return x.type + (x.p ? ':' + x.qty + 'x' + x.p + '/' + x.m + '/' + x.f : (x.product ? ':' + x.product : (x.tab ? ':' + x.tab : ''))); }).join('; ');
    sh.appendRow([new Date(), uid, String(q).slice(0, 500), String(a).slice(0, 2000), acts.slice(0, 500),
      usage ? usage.input_tokens : '', usage ? usage.output_tokens : '', usage ? (usage.cache_read_input_tokens || 0) : '', model || '']);
  } catch (e) {}
}

/* ---------- v34 (Shane 2026-09-15 'build 1 and 2'): instant answers logged like chats; thumbs on every reply -> 'ratings' tab ---------- */
function instantIn_(b) {   // the phone answered from data/instant.json without calling Claude - keep it in the chats log so the weekly read sees the whole picture
  var uid = String(b.uid || 'anon').slice(0, 40), q = String(b.q || '').slice(0, 300), id = String(b.id || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 30);
  if (!q || !id) return { ok: false, error: 'bad_instant' };
  log_(uid, q, '[instant:' + id + ']', null, 'instant', []);
  return { ok: true };
}
function ratingsSheet_() {
  var ss = ss_(), sh = ss.getSheetByName('ratings');
  if (!sh) { sh = ss.insertSheet('ratings'); sh.appendRow(['ts', 'device_id', 'rating', 'question', 'answer', 'instant_id']); }
  return sh;
}
function rateIn_(b) {
  var uid = String(b.uid || 'anon').slice(0, 40), r = String(b.rating || '').toLowerCase();
  if (r !== 'up' && r !== 'down') return { ok: false, error: 'bad_rating' };
  if (!throttle_('rate:' + uid)) return { ok: false, error: 'rate_limited' };
  ratingsSheet_().appendRow([new Date(), uid, r, String(b.q || '').slice(0, 300), String(b.a || '').slice(0, 400), String(b.instant || '').slice(0, 30)]);
  return { ok: true };
}

/* ---------- arcade leaderboard (Trap Points game) ---------- */
var SCORE_MAX = 60000;
function scoresSheet_() {
  var ss = ss_(), sh = ss.getSheetByName('scores');
  if (!sh) { sh = ss.insertSheet('scores'); sh.appendRow(['ts', 'uid', 'handle', 'day', 'month', 'best', 'stars', 'slot']); }
  try { if (sh.getRange(1, 8).getValue() === '') sh.getRange(1, 8).setValue('slot'); } catch (e) {}   // boards per 6-hour slot since 2026-09-08
  try { sh.getRange('C:C').setNumberFormat('@'); sh.getRange('E:E').setNumberFormat('@'); } catch (e) {}   // keep handles like 007 and months like 2026-09 as text
  return sh;
}
function weekOfDay_(day) {   // v44: ISO week id 'YYYY-Www' from a UTC day number
  var d = new Date(day * 864e5); var t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  var nn = (t.getUTCDay() + 6) % 7; t.setUTCDate(t.getUTCDate() - nn + 3);
  var y = t.getUTCFullYear(), first = new Date(Date.UTC(y, 0, 4)); var w = 1 + Math.round(((t - first) / 864e5 - 3 + ((first.getUTCDay() + 6) % 7)) / 7);
  return y + '-W' + ('0' + w).slice(-2);
}
var WEEK_PRIZE = '12 branded slaps';   // Shane: the weekly ladder prize (cheap in-house run of the winner's own logo)
function scoreDelete_(b) {   // v47: {pin, handle|uid, dry?} -> lists (dry) or deletes every scores row for that player
  if (!pinOk_(b.pin)) return { ok: false, error: 'bad_pin' };
  var h = String(b.handle || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), u = String(b.uid || '').slice(0, 40);
  if (!h && !u) return { ok: false, error: 'need handle or uid' };
  var sh = scoresSheet_(), rows = sh.getDataRange().getValues(), hits = [];
  for (var i = 1; i < rows.length; i++) if ((h && String(rows[i][2]).toUpperCase() === h) || (u && String(rows[i][1]) === u)) hits.push({ row: i + 1, uid: String(rows[i][1]), handle: String(rows[i][2]), day: rows[i][3], best: rows[i][5], slot: rows[i][7], ts: String(rows[i][0]) });
  if (!b.dry) { hits.slice().reverse().forEach(function (x) { sh.deleteRow(x.row); }); CACHE.remove('lb:w:' + weekOfDay_(Math.floor(Date.now() / 864e5))); CACHE.remove('lb:' + monthOfDay_(Math.floor(Date.now() / 864e5))); }
  return { ok: true, dry: !!b.dry, rows: hits };
}
function winnersSheet_() { var ss = ss_(), sh = ss.getSheetByName('winners'); if (!sh) { sh = ss.insertSheet('winners'); sh.appendRow(['ts', 'week', 'uid', 'handle', 'total', 'days', 'prize', 'claimed']); } return sh; }
function rollWeek_() {   // Monday 00:10 trigger (installWeekly): freeze last week's #1 into the winners sheet, once
  var lastDay = Math.floor(Date.now() / 864e5) - 1, wk = weekOfDay_(lastDay), ws = winnersSheet_(), rows = ws.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) if (String(rows[i][1]) === wk) return;
  var sh = scoresSheet_(), sc = sh.getDataRange().getValues(), agg = {};
  for (var j = 1; j < sc.length; j++) { if (weekOfDay_(+sc[j][3]) !== wk) continue; var u = String(sc[j][1]); if (u.indexOf('test-') === 0) continue;
    var a = agg[u] || (agg[u] = { uid: u, handle: String(sc[j][2]), total: 0, days: 0 }); a.total += +sc[j][5]; a.days++; a.handle = String(sc[j][2]); }
  var top = Object.keys(agg).map(function (k) { return agg[k]; }).sort(function (x, y) { return y.total - x.total || y.days - x.days; })[0];
  if (!top) return;
  ws.appendRow([new Date(), wk, top.uid, top.handle, top.total, top.days, WEEK_PRIZE, false]);
  try { GmailApp.sendEmail(notifyTo_(), 'Trap Points weekly winner: ' + top.handle, top.handle + ' topped the ladder for ' + wk + ' with ' + top.total + ' over ' + top.days + ' boards. Prize: ' + WEEK_PRIZE + '. They claim it in the app (Rewards > Your claims) - watch for the claim email.'); } catch (e) {}
}
function lastWinner_() { var rows = winnersSheet_().getDataRange().getValues(); if (rows.length < 2) return null; var r = rows[rows.length - 1];
  return { week: String(r[1]), uid: String(r[2]), handle: String(r[3]), total: +r[4], days: +r[5], prize: String(r[6]), claimed: r[7] === true || String(r[7]) === 'true' }; }
function installWeekly() { ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'rollWeek_') ScriptApp.deleteTrigger(t); }); ScriptApp.newTrigger('rollWeek_').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(0).nearMinute(10).create(); }
function monthOfDay_(day) { var d = new Date(day * 864e5); return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2); }
function scoreIn_(b) {
  var uid = String(b.uid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
  var handle = String(b.handle || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 9);   // v31: 9 chars
  var day = Math.round(+b.day || 0), slot = Math.round(+b.slot || 0), best = Math.max(0, Math.min(SCORE_MAX, Math.round(+b.best || 0))), stars = Math.max(0, Math.min(3, Math.round(+b.stars || 0)));
  var today = Math.floor(Date.now() / 864e5);
  if (!uid || !handle || !best || Math.abs(day - today) > 1) return { ok: false, error: 'bad_score' };
  if (!throttle_('score:' + uid)) return { ok: false, error: 'rate_limited' };
  var month = monthOfDay_(day), sh = scoresSheet_(), rows = sh.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][1]) === uid && +rows[i][3] === day && (+rows[i][7] || 0) === slot) {   // one row per player per board (slot)
      var better = best > +rows[i][5];
      if (better) sh.getRange(i + 1, 3, 1, 6).setValues([[handle, day, month, best, stars, slot]]);
      CACHE.remove('lb:' + month);
      return { ok: true, updated: better };
    }
  }
  sh.appendRow([new Date(), uid, handle, day, month, best, stars, slot]);
  CACHE.remove('lb:' + month);
  return { ok: true, updated: true };
}
function leaderboard_(p) {
  var month = /^\d{4}-\d{2}$/.test(p.month || '') ? p.month : monthOfDay_(Math.floor(Date.now() / 864e5));
  var uid = String(p.uid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
  var period = p.period === 'week' ? 'week' : 'month', today = Math.floor(Date.now() / 864e5), weekId = weekOfDay_(today);   // v44: weekly view
  var key = (period === 'week' ? 'lb:w:' + weekId : 'lb:' + month), hit = CACHE.get(key), board;
  if (hit) board = JSON.parse(hit);
  else {
    var sh = scoresSheet_(), rows = sh.getDataRange().getValues(), agg = {};
    for (var i = 1; i < rows.length; i++) {
      if (period === 'week' ? weekOfDay_(+rows[i][3]) !== weekId : monthOfDay_(+rows[i][3]) !== month) continue;   // derive from the numeric day column (Sheets may coerce col E)
      var u = String(rows[i][1]);
      if (u.indexOf('test-') === 0) continue;                          // test traffic never shows
      var a = agg[u] || (agg[u] = { uid: u, handle: '', total: 0, days: 0, ts: 0 });
      a.total += +rows[i][5]; a.days++;
      var t = new Date(rows[i][0]).getTime(); if (t >= a.ts) { a.ts = t; a.handle = String(rows[i][2]); }
    }
    board = Object.keys(agg).map(function (k) { return agg[k]; }).sort(function (x, y) { return y.total - x.total || y.days - x.days; });
    try { CACHE.put(key, JSON.stringify(board), 60); } catch (e) {}
  }
  var top = board.slice(0, 10).map(function (r, i) { return { rank: i + 1, handle: r.handle, total: r.total, days: r.days, you: !!uid && r.uid === uid }; });
  var you = null;
  for (var j = 0; j < board.length; j++) if (uid && board[j].uid === uid) {
    you = { rank: j + 1, total: board[j].total, days: board[j].days, handle: board[j].handle,
            gap_podium: j >= 3 ? board[2].total - board[j].total + 1 : 0, gap_crown: j > 0 ? board[0].total - board[j].total + 1 : 0 };
    break;
  }
  var refs = 0; try { refs = refCount_(String(p.handle || '')); } catch (e) {}
  var out = { ok: true, month: month, count: board.length, top: top, you: you, refs: refs };
  if (period === 'week') {   // v44: week id, when it ends, the prize, and last week's recorded winner
    var d0 = new Date(); var dow = (d0.getDay() + 6) % 7; var nextMon = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() - dow + 7, 0, 0, 0);
    out.period = 'week'; out.week = weekId; out.week_ends = nextMon.getTime() - 1000; out.prize = WEEK_PRIZE;
    var lw = null; try { lw = lastWinner_(); } catch (e) {}
    if (lw) lw.you_won = !!uid && lw.uid === uid;
    out.last_week = lw;
  }
  return out;
}

/* ---------- referrals: a new player's first finished board reports the handle that referred them ---------- */
function refsSheet_() {
  var ss = ss_(), sh = ss.getSheetByName('referrals');
  if (!sh) { sh = ss.insertSheet('referrals'); sh.appendRow(['ts', 'referrer', 'new_uid', 'new_handle']); try { sh.getRange('B:B').setNumberFormat('@'); sh.getRange('D:D').setNumberFormat('@'); } catch (e) {} }
  return sh;
}
function refIn_(b) {
  var uid = String(b.uid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
  var handle = String(b.handle || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 9);   // v31: 9 chars (TRAPSHIFT)
  var ref = String(b.ref || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 9);
  if (!uid || !handle || !ref || ref === handle) return { ok: false, error: 'bad_ref' };
  if (!throttle_('ref:' + uid)) return { ok: false, error: 'rate_limited' };
  var sh = refsSheet_(), rows = sh.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) if (String(rows[i][2]) === uid) return { ok: true, dup: true };   // one referral per new player, ever
  sh.appendRow([new Date(), ref, uid, handle]);
  CACHE.remove('refs:' + ref);
  try { GmailApp.sendEmail(alertTo_(), 'Trap Points referral: ' + ref + ' brought in ' + handle,
    ref + ' referred a new player (' + handle + ', uid ' + uid + ') who just finished their first board.\nThey get +500 on their next ladder load.\nSheet: ' + ss_().getUrl()); } catch (e) {}
  return { ok: true };
}
function refCount_(handle) {
  handle = String(handle || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 9); if (!handle) return 0;
  var key = 'refs:' + handle, hit = CACHE.get(key); if (hit !== null) return +hit;
  var rows = refsSheet_().getDataRange().getValues(), n = 0;
  for (var i = 1; i < rows.length; i++) if (String(rows[i][1]) === handle && String(rows[i][2]).indexOf('test-') !== 0) n++;
  try { CACHE.put(key, String(n), 300); } catch (e) {}
  return n;
}


/* ---------- meeting NDA (thestickytrap.app/nda/): log + signed PDF to both parties ---------- */
function ndaSheet_() {
  var ss = ss_(), sh = ss.getSheetByName('ndas');
  if (!sh) { sh = ss.insertSheet('ndas'); sh.appendRow(['ts', 'date_on_doc', 'other_party', 'other_name', 'company', 'title', 'email', 'purpose', 'fm_name', 'fm_title', 'ua']); }
  return sh;
}
function esc_(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]; }); }
function sigBlob_(dataUrl, name) {
  var m = /^data:image\/png;base64,([A-Za-z0-9+\/=]+)$/.exec(String(dataUrl || ''));
  if (!m || m[1].length > 400000) return null;
  return Utilities.newBlob(Utilities.base64Decode(m[1]), 'image/png', name);
}
function ndaIn_(b) {
  var o = b.other || {}, f = b.fm || {};
  var email = String(o.email || '').trim().slice(0, 120), name = String(o.name || '').trim().slice(0, 80), company = String(o.company || '').trim().slice(0, 80);
  var party = String(b.party || company || name).trim().slice(0, 120), purpose = String(b.purpose || '').trim().slice(0, 200), date = String(b.date || '').trim().slice(0, 40);
  // v43 (Team Files #7, 9/15): Behind-the-scenes answer (YES / NO / OTHER: words; default NO) + initials on the pricing paragraph
  var bts = String(b.bts || '').trim().slice(0, 200) || 'NO';
  var initP = String((b.initials || {}).pricing || '').trim().toUpperCase().slice(0, 4);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !name) return { ok: false, error: 'bad_nda' };
  if (!throttle_('nda:' + email)) return { ok: false, error: 'rate_limited' };
  var sigO = sigBlob_(o.sig, 'sig-other.png'), sigF = sigBlob_(f.sig, 'sig-fm.png');
  if (!sigO) return { ok: false, error: 'no_signature' };
  ndaSheet_().appendRow([new Date(), date, party, name, company, String(o.title || '').slice(0, 80), email, purpose, String(f.name || '').slice(0, 80), String(f.title || '').slice(0, 80), String(b.ua || '').slice(0, 120), bts, initP]);
  var line = function (k, v) { return '<tr><td style="padding:3px 10px 3px 0;color:#666">' + k + '</td><td style="padding:3px 0"><b>' + esc_(v || '&mdash;') + '</b></td></tr>'; };
  var block = function (title, sub, sigcid, rows) {
    return '<td style="vertical-align:top;width:50%;padding:12px;border:1px solid #ddd;border-radius:8px">' +
      '<div style="font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#888;font-weight:700">' + title + '</div><div style="font-weight:700;margin:2px 0 8px">' + esc_(sub) + '</div>' +
      (sigcid ? '<img src="cid:' + sigcid + '" style="width:220px;height:auto;display:block;border-bottom:1px solid #999;margin-bottom:6px">' : '<div style="height:60px;border-bottom:1px solid #999;margin-bottom:6px"></div>') +
      '<table style="font-size:13px;border-collapse:collapse">' + rows + '</table></td>';
  };
  var html = '<div style="font-family:Helvetica,Arial,sans-serif;max-width:680px;margin:0 auto;color:#111;font-size:14px;line-height:1.55">' +
    '<div style="text-align:center;font-size:18px;font-weight:900;letter-spacing:.02em;margin:10px 0 2px">MUTUAL NON-DISCLOSURE AGREEMENT</div>' +
    '<div style="text-align:center;color:#666;margin-bottom:16px">State of Michigan</div>' +
    '<p>This Agreement is made on <b>' + esc_(date) + '</b>, between <b>FM Holdings LLC d/b/a The Sticky Trap</b> ("<b>The Sticky Trap</b>") and <b>' + esc_(party) + '</b> (the "<b>other Party</b>" or "<b>you</b>"). Each is a "Party".</p>' +
    '<p>Purpose of the meeting: <b>' + esc_(purpose || '&mdash;') + '</b></p>' +
    "<p><b>Confidentiality.</b> In connection with the Parties' discussions, each Party may share confidential information with the other, in any form and whether or not it is marked, including designs, artwork, pricing, methods, customers, and business plans. Each Party agrees to keep the other Party's confidential information strictly confidential, to use it only for the purpose above or to evaluate or conduct business between the Parties, and not to disclose it to anyone else without the other Party's prior written consent. On request, each Party will promptly return or destroy the other Party's confidential materials, including samples, proofs, and price sheets. Because a breach would cause harm that money alone may not repair, the harmed Party may seek an injunction without posting bond, in addition to any other remedy.</p>" +
    "<p><b>Pricing and quantities.</b> The pricing The Sticky Trap gives you, the quantities you order, and any price breaks tied to those quantities are <b>absolutely no one else's business</b>. You will not share, forward, post, or quote them to anyone: not other printers, brokers, reps, or other brands. This covers quotes, invoices, price sheets, and anything said at the table, and it stays confidential for as long as it is not public, even after this Agreement ends. &nbsp;Initials: <b>" + esc_(initP || '&mdash;') + "</b></p>" +
    '<p><b>Portfolio.</b> Once a product The Sticky Trap made for you has been publicly released by you, The Sticky Trap may show the finished product in its portfolio and on social media, without pricing or order details, unless you ask in writing that it not be shown.</p>' +
    '<p><b>Behind the scenes.</b> May The Sticky Trap post the making of your order on social media (design, proofing, production, quality check, packaging, promo videos)? Whatever you pick, your pricing and quantities are never shown. If nothing is picked, the answer is NO. You may change your answer at any time in writing.</p>' +
    '<p style="margin:-6px 0 12px 14px">Answer: <b>' + esc_(bts) + '</b></p>' +
    '<p><b>Time covered.</b> This Agreement starts on the date written above and stays in force for <b>three (3) years from that date</b>, whether or not the Parties end up doing business together. It covers information shared before that date, at the meeting, and at any time during the three years. Trade secrets stay protected for as long as they remain trade secrets.</p>' +
    '<p><b>What is not covered.</b> Information that is or becomes public through no fault of the receiving Party; that the receiving Party already lawfully knew, later receives from someone free to share it, or develops on its own; or that a court or government agency requires it to disclose, after giving the other Party notice where lawful.</p>' +
    "<p><i>Michigan law governs, with venue in Washtenaw County. This is the Parties' whole agreement on this subject and can be changed only in a writing signed by both. If any part is unenforceable, the rest stands. Nothing here obligates either Party to do business or transfers ownership of anything. Counterparts and electronic or photographed signatures count. <b>Each signer confirms they have authority to sign for their company, read this Agreement, and received a copy.</b></i></p>" +
    '<table style="width:100%;border-collapse:separate;border-spacing:10px 0;margin-top:10px"><tr>' +
    block('FM Holdings LLC', 'd/b/a The Sticky Trap', sigF ? 'sigfm' : '', line('Print name', f.name) + line('Title', f.title) + line('Date', date)) +
    block('Other Party', party, 'sigother', line('Print name', name) + line('Company', company) + line('Title', o.title) + line('Email', email) + line('Date', date)) +
    '</tr></table>' +
    '<p style="color:#888;font-size:11px;text-align:center;margin-top:22px">FM Holdings LLC &middot; d/b/a The Sticky Trap &middot; 4750 Venture Dr, Suite 101, Ann Arbor, MI 48108 &middot; (734) 460-3845 &middot; thestickytrap@gmail.com<br>Signed electronically at thestickytrap.app/nda ' + new Date().toString() + '</p></div>';
  var inline = { sigother: sigO }; if (sigF) inline.sigfm = sigF;
  // the PDF copy needs the images embedded, not cid-referenced
  var pdfHtml = html.replace('cid:sigother', 'data:image/png;base64,' + Utilities.base64Encode(sigO.getBytes()));
  if (sigF) pdfHtml = pdfHtml.replace('cid:sigfm', 'data:image/png;base64,' + Utilities.base64Encode(sigF.getBytes()));
  var pdf = null; try { pdf = Utilities.newBlob('<html><body>' + pdfHtml + '</body></html>', 'text/html', 'nda.html').getAs('application/pdf').setName('Sticky Trap NDA - ' + (company || name).replace(/[^\w .-]/g, '') + '.pdf'); } catch (e) {}
  var me = alertTo_();
  var subject = 'Signed NDA - The Sticky Trap & ' + (company || name);
  var opts = { htmlBody: '<p>Here is your signed copy of the mutual NDA with The Sticky Trap' + (purpose ? ' (' + esc_(purpose) + ')' : '') + '. The PDF is attached.</p>' + html, inlineImages: inline, name: 'The Sticky Trap', cc: me };
  if (pdf) opts.attachments = [pdf];
  GmailApp.sendEmail(email, subject, 'Your signed NDA with The Sticky Trap is attached.', opts);
  return { ok: true };
}

/* ---------- team non-compete (thestickytrap.app/noncompete/): log + signed PDF to both parties (v30, 2026-09-11) ---------- */
function noncompeteSheet_() {
  var ss = ss_(), sh = ss.getSheetByName('noncompetes');
  if (!sh) { sh = ss.insertSheet('noncompetes'); sh.appendRow(['ts', 'date_on_doc', 'name', 'role', 'access', 'email', 'fm_name', 'fm_title', 'ua']); }
  return sh;
}
function noncompeteIn_(b) {
  var y = b.you || {}, f = b.fm || {};
  var email = String(y.email || '').trim().slice(0, 120), name = String(y.name || '').trim().slice(0, 80), role = String(y.role || '').trim().slice(0, 80);
  var date = String(b.date || '').trim().slice(0, 40);
  var ALLOWED = ['customers and prospects', 'pricing', 'artwork and print files', 'methods and suppliers'];
  var access = (Array.isArray(b.access) ? b.access : []).map(String).filter(function (a) { return ALLOWED.indexOf(a) >= 0; });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !name || !role) return { ok: false, error: 'bad_noncompete' };
  if (!access.length) return { ok: false, error: 'no_access' };
  // v43 (Team Files #27, 9/15): signing payment + initials on the three restrictive paragraphs
  var pay = String(b.pay || '').trim().replace(/[^0-9.,]/g, '').slice(0, 12);
  var ini = b.initials || {}, initOf = function (k) { return String(ini[k] || '').trim().toUpperCase().slice(0, 4); };
  var initNc = initOf('noncompete'), initNs = initOf('nonsolicit'), initWp = initOf('workproduct');
  if (!throttle_('noncompete:' + email)) return { ok: false, error: 'rate_limited' };
  var sigY = sigBlob_(y.sig, 'sig-you.png'), sigF = sigBlob_(f.sig, 'sig-fm.png');
  if (!sigY) return { ok: false, error: 'no_signature' };
  noncompeteSheet_().appendRow([new Date(), date, name, role, access.join('; '), email, String(f.name || '').slice(0, 80), String(f.title || '').slice(0, 80), String(b.ua || '').slice(0, 120), pay, [initNc, initNs, initWp].join(' / ')]);
  var line = function (k, v) { return '<tr><td style="padding:3px 10px 3px 0;color:#666">' + k + '</td><td style="padding:3px 0"><b>' + esc_(v || '&mdash;') + '</b></td></tr>'; };
  var block = function (title, sub, sigcid, rows) {
    return '<td style="vertical-align:top;width:50%;padding:12px;border:1px solid #ddd;border-radius:8px">' +
      '<div style="font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#888;font-weight:700">' + title + '</div><div style="font-weight:700;margin:2px 0 8px">' + esc_(sub) + '</div>' +
      (sigcid ? '<img src="cid:' + sigcid + '" style="width:220px;height:auto;display:block;border-bottom:1px solid #999;margin-bottom:6px">' : '<div style="height:60px;border-bottom:1px solid #999;margin-bottom:6px"></div>') +
      '<table style="font-size:13px;border-collapse:collapse">' + rows + '</table></td>';
  };
  var accessHtml = ALLOWED.map(function (a) { return (access.indexOf(a) >= 0 ? '&#9745; <b>' : '&#9744; ') + esc_(a) + (access.indexOf(a) >= 0 ? '</b>' : ''); }).join(' &nbsp; ');
  var html = '<div style="font-family:Helvetica,Arial,sans-serif;max-width:680px;margin:0 auto;color:#111;font-size:13.5px;line-height:1.5">' +
    '<div style="text-align:center;font-size:18px;font-weight:900;letter-spacing:.02em;margin:10px 0 2px">NON-COMPETE AND NON-SOLICITATION AGREEMENT</div>' +
    '<div style="text-align:center;color:#666;margin-bottom:16px">State of Michigan</div>' +
    '<p>This Agreement is made on <b>' + esc_(date) + '</b>, between <b>FM Holdings LLC d/b/a The Sticky Trap</b> (the "Company") and <b>' + esc_(name) + '</b> ("you").</p>' +
    '<p>Your role: <b>' + esc_(role) + '</b> &nbsp;&nbsp; Signing payment, if any: <b>$' + esc_(pay || '0') + '</b></p>' +
    '<p>In this role you will have access to: ' + accessHtml + '</p>' +
    '<p><b>Why you are signing.</b> In exchange for your engagement or continued engagement with the Company, any signing payment written above, and the access this role gives you to the Confidential Information below, you agree to the terms below.</p>' +
    '<p><b>Time covered.</b> The non-compete and non-solicitation below apply for the <b>entire time you are engaged with the Company, starting on the date above, and for twelve (12) months after your last day</b> with the Company, no matter how or by whom the engagement ends. The confidentiality and work product terms have no end date.</p>' +
    '<p><b>Non-compete.</b> A <b>Competitor</b> is a business in our model: one that designs, prints, or sells custom stickers, labels, or packaging graphics for cannabis or hemp brands, including brokers who resell that work. During the time covered, you will not own, run, work for, or freelance for a Competitor in the <b>State of Michigan</b>. <b>Everything else stays open to you:</b> an in-house job at a cannabis brand, dispensary, or grower; any print shop, design studio, or art job outside cannabis and hemp; and any other work at all. Owning 2% or less of a public company is fine. &nbsp;Initials: <b>' + esc_(initNc || '&mdash;') + '</b></p>' +
    "<p><b>Non-solicitation.</b> During the time covered, you will not solicit or take the sticker, label, or packaging-graphics work of any customer or prospect you dealt with or learned about during your last twelve (12) months with the Company, for yourself or for a Competitor, and you will not recruit or hire away the Company's employees or contractors. &nbsp;Initials: <b>" + esc_(initNs || '&mdash;') + "</b></p>" +
    "<p><b>Confidential Information.</b> Confidential Information means the Company's non-public customer and prospect lists, pricing and quotes, artwork and print files, methods, suppliers, and finances, in any form. It does not include what is public through no fault of yours, or your general skills and experience. You will keep it strictly confidential during and after your engagement, use it only for the Company's work, and return or destroy all Company materials, files, and artwork when your engagement ends or on request.</p>" +
    "<p><b>Work product.</b> Everything you create for the Company or its customers during your engagement, including designs, artwork, print files, and customer or pricing lists, belongs to the Company from the moment it is made. To the extent it is not a work made for hire, you assign all rights in it to the Company and will sign what is needed to confirm that. You will not reuse it for anyone else, keep copies after your engagement ends, or show it in your own portfolio without the Company's written OK. Work you make on your own time, without Company materials, customers, or Confidential Information, stays yours. &nbsp;Initials: <b>" + esc_(initWp || '&mdash;') + "</b></p>" +
    '<p><b>Your protected rights.</b> Nothing here stops you from discussing wages or working conditions with co-workers, or from reporting a possible violation of law to, or cooperating with, a government agency. Under 18 U.S.C. &sect; 1833(b) you are immune from liability for disclosing a trade secret in confidence to a government official or an attorney solely to report or investigate a suspected violation of law, or in a sealed court filing.</p>' +
    "<p><b>Reasonableness; remedies.</b> You agree these restrictions are reasonable in time, area, and scope and protect the Company's legitimate business interests under Michigan law (MCL 445.774a). A court may narrow any restriction it finds too broad and enforce it as narrowed; the rest stands. Because a breach would cause harm that money alone may not repair, the Company may seek an injunction without posting bond, plus any other remedy. The twelve (12) months are extended by the length of any breach.</p>" +
    '<p><i>Michigan law governs, with venue in Washtenaw County. This is the whole agreement on these topics and can be changed only in a writing signed by both of us. The Company may assign it to a successor of the business. It is not a promise of employment or continued engagement. Counterparts and electronic or photographed signatures count. <b>By signing you confirm that you read this Agreement, had the chance to ask questions or have a lawyer review it before signing, and received a copy.</b></i></p>' +
    '<table style="width:100%;border-collapse:separate;border-spacing:10px 0;margin-top:10px"><tr>' +
    block('FM Holdings LLC', 'd/b/a The Sticky Trap', sigF ? 'sigfm' : '', line('Print name', f.name) + line('Title', f.title) + line('Date', date)) +
    block('You', name, 'sigyou', line('Print name', name) + line('Role', role) + line('Email', email) + line('Date', date)) +
    '</tr></table>' +
    '<p style="color:#888;font-size:11px;text-align:center;margin-top:22px">FM Holdings LLC &middot; d/b/a The Sticky Trap &middot; 4750 Venture Dr, Suite 101, Ann Arbor, MI 48108 &middot; (734) 460-3845 &middot; thestickytrap@gmail.com<br>Signed electronically at thestickytrap.app/noncompete ' + new Date().toString() + '</p></div>';
  var inline = { sigyou: sigY }; if (sigF) inline.sigfm = sigF;
  var pdfHtml = html.replace('cid:sigyou', 'data:image/png;base64,' + Utilities.base64Encode(sigY.getBytes()));
  if (sigF) pdfHtml = pdfHtml.replace('cid:sigfm', 'data:image/png;base64,' + Utilities.base64Encode(sigF.getBytes()));
  var pdf = null; try { pdf = Utilities.newBlob('<html><body>' + pdfHtml + '</body></html>', 'text/html', 'noncompete.html').getAs('application/pdf').setName('Sticky Trap Non-Compete - ' + name.replace(/[^\w .-]/g, '') + '.pdf'); } catch (e) {}
  var subject = 'Signed Non-Compete - The Sticky Trap & ' + name;
  var opts = { htmlBody: '<p>Here is your signed copy of the Non-Compete and Non-Solicitation Agreement with The Sticky Trap. The PDF is attached.</p>' + html, inlineImages: inline, name: 'The Sticky Trap', cc: alertTo_() };
  if (pdf) opts.attachments = [pdf];
  GmailApp.sendEmail(email, subject, 'Your signed Non-Compete with The Sticky Trap is attached.', opts);
  return { ok: true };
}


/* ---------- order tracker: sheet 'orders', client emails per stage, staff console, stale nudges ---------- */
var STAGE_ORDER = ['received', 'quoted', 'deposit', 'proofing', 'proof_sent', 'approved', 'printing', 'ready', 'shipped', 'complete'];
var STAGES = {
  received:   { label: 'Request received',          msg: 'We have your request and will follow up with a quote shortly.' },
  quoted:     { label: 'Invoice sent',              msg: 'Your invoice is on its way. Payment locks in your spot in the queue.' },
  deposit:    { label: 'Payment received',          msg: 'Paid in full - thank you. Your order is in the queue and art is next.' },   // v45 (Shane 2026-09-15): print orders are paid in full, so 'payment', not 'deposit'
  proofing:   { label: 'Art & proof in progress',   msg: 'We are working on your proof now.' },
  proof_sent: { label: 'Proof sent - approval needed', msg: 'Your proof is ready. Please review it and tap Approve so we can print. Proof before we print - no surprises.' },
  approved:   { label: 'Proof approved',            msg: 'Approved - your order is queued for print.' },
  printing:   { label: 'Printing',                  msg: 'Your order is on the press.' },
  ready:      { label: 'Ready for pickup',          msg: 'Your order is finished and ready for pickup at 4750 Venture Dr, Suite 101, Ann Arbor. Mon-Fri 10-5.' },
  shipped:    { label: 'Shipped',                   msg: 'Your order is on its way.' },
  complete:   { label: 'Complete',                  msg: 'All done - thank you for sticking with us.' },
  waiting:    { label: 'Waiting on you',            msg: 'We are holding this one until we hear back from you - the note below says what we need.' },   // v71 9/23: a PARK, not a rung (see PARK_STAGES)
  need_art:   { label: 'We need your art',          msg: 'We still need your art to start your proof. Drop the files on this page and we get going.' },   // v72 9/23: the second PARK the client is told about
  cancelled:  { label: 'Cancelled',                 msg: '' }   // v31: soft cancel from the console; hidden from the open list, kept in the sheet, never emailed
};
// v71 2026-09-23 (Shane: 'on hold, need art, waiting on client all get their own rung' then 'add the waiting on client
// stage to the tracker'). A PARK is a state, not a step: the job sits there until a human moves it off. So 'waiting' is
// deliberately NOT in STAGE_ORDER - it never appears as a step on the client's progress ladder and never breaks the
// forward-only maths - and it is exempt from only_forward, because parking is allowed from wherever the job has got to.
var PARK_STAGES = { waiting: 1, need_art: 1 };   // v72: Shane 'mirror need art too'
// v69 2026-09-22: the ONLY stages that email the client. The rule is "we need something from them":
// quoted = pay it, proof_sent = approve it, ready/shipped = collect it / it is coming. received, deposit,
// proofing, approved, printing and complete move the tracker page and say nothing. This lives inside
// notifyClient_ as well as at the call sites, so a new pusher added later cannot spam by default.
var CLIENT_MAIL_STAGES = { quoted: 1, proof_sent: 1, ready: 1, shipped: 1, waiting: 1, need_art: 1 };   // v71: 'waiting on you' is the definition of needing something from them
var NUDGE_HOURS = { proof_sent: 24, printing: 72 };   // Shane 2026-09-08: 24 h in proof, 72 h in printing -> nudge the team (never the client)
var ORDER_COLS = ['code', 'created', 'name', 'company', 'email', 'phone', 'items', 'due', 'stage', 'stage_ts', 'history', 'token', 'monday_item', 'square_inv', 'nudged_ts', 'notes', 'source', 'pay_url',   // pay_url = Square invoice link (v22)
                  'lines', 'subtotal', 'total', 'ship', 'address', 'cust_notes',                       // v31 (App step 2): cart lines re-priced on the server
                  'payment_id', 'payment_status', 'payment_amt', 'auth_ts', 'tax_exempt',             // v31 (App step 3): Square authorize at submit, capture on approval
                  'notify',                                                                             // v32: 'both' (default) | 'email' | 'sms' - never neither (Shane 2026-09-11)
                  'uid', 'rating',                                                                      // v44: Trap Points player id from the cart (awards), 'how did we do' thumbs
                  'proof_urls', 'ship_carrier', 'ship_tracking',                                       // v46: proof image(s) on the tracker page, carrier + tracking at Shipped
                  'last_mail'];                                                                        // v69: when this order last emailed the client - one a day, maximum                                       // v46: proof image(s) on the tracker page, carrier + tracking at Shipped
function ordersSheet_() {
  var ss = ss_(), sh = ss.getSheetByName('orders');
  if (!sh) { sh = ss.insertSheet('orders'); sh.appendRow(ORDER_COLS); try { sh.getRange('A:A').setNumberFormat('@'); sh.getRange('H:H').setNumberFormat('@'); } catch (e) {} }
  else {   // columns added later get their header (v22 pay_url, v31 lines/payment); rowObj_ maps by index so old rows just read ''
    var hdr = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0];
    if (hdr.length < ORDER_COLS.length || hdr[ORDER_COLS.length - 1] !== ORDER_COLS[ORDER_COLS.length - 1]) sh.getRange(1, 1, 1, ORDER_COLS.length).setValues([ORDER_COLS]);
  }
  return sh;
}

/* ---------- v31 (App commerce spine step 2): the cart's lines[] are re-priced here; the client's unit is only checked, never trusted ---------- */
function deals_() {
  var hit = CACHE.get('deals'); if (hit) return JSON.parse(hit);
  var out = [];
  try { var r = UrlFetchApp.fetch('https://thestickytrap.app/data/promos.json?t=' + Date.now(), { muteHttpExceptions: true });
        if (r.getResponseCode() === 200) out = (JSON.parse(r.getContentText()).deals || []); } catch (e) {}
  try { CACHE.put('deals', JSON.stringify(out), 1200); } catch (e) {}
  return out;
}
function dealFind_(d, p, m, f, q) {   // v57: the deal the client claims must exist in promos.json with the same terms; returns the live deal (or null)
  if (!d) return null;
  var today = Utilities.formatDate(new Date(), 'America/Detroit', 'yyyy-MM-dd');
  var hit = deals_().filter(function (x) { return x.product === p && (!x.material || x.material === m) && (!x.finish || x.finish === f) &&
    (!x.from || x.from <= today) && (!x.until || x.until >= today) && q >= (+x.fromQty || 0) &&
    ((d.id && x.id === d.id) || (!x.match && Math.abs((+x.off || 0) - (+d.off || 0)) < 0.0001)); })[0];
  return hit || null;
}
function dealOk_(d, p, m, f, q) { return !!dealFind_(d, p, m, f, q); }
var COLLAR_PCT = 0.18, COLLAR_JARS = ['Miron 100 ml', 'Miron 150 ml', 'Miron 250 ml', 'Miron 500 ml'];   // v80: mirrors pricing_master.COLLAR_PCT (gloss included)
function cartLines_(b) {
  var lines = Array.isArray(b.lines) ? b.lines.slice(0, 40) : null; if (!lines || !lines.length) return null;
  var prices = kbPrices_(kb_()), out = [], sub = 0;
  for (var i = 0; i < lines.length; i++) {
    var l = lines[i] || {}, fRaw = String(l.f || ''), hb = / \+ HoloBrite$/.test(fRaw), f = fRaw.replace(/ \+ HoloBrite$/, '');
    var collar = / \+ Collar$/.test(f); if (collar) f = f.replace(/ \+ Collar$/, '');   // v80
    if (collar && COLLAR_JARS.indexOf(l.p) < 0) return { error: 'unknown_line', line: { p: l.p, m: l.m, f: fRaw } };
    var row = prices.filter(function (r) { return r.p === l.p && r.m === l.m && r.f === f; })[0];
    var list = row ? (hb ? row.hb : row.pr) : null;
    if (list == null) return { error: 'unknown_line', line: { p: l.p, m: l.m, f: fRaw } };
    var q = Math.round(+l.qty || 0); if (q < MINQ || q > MAXQ || q % STEP) return { error: 'bad_qty', line: { p: l.p, qty: l.qty } };
    var u = unit_(list, q, l.p);
    var dl = l.deal ? dealFind_(l.deal, l.p, l.m, f, q) : null;   // v57: "match":"Flat" = this texture at the Flat price at THIS quantity (bands included); % deals = better of band or deal
    if (dl && dl.match) { var mrow = prices.filter(function (r) { return r.p === l.p && r.m === l.m && r.f === dl.match; })[0]; var mlist = mrow ? (hb ? mrow.hb : mrow.pr) : null; if (mlist != null) u = Math.min(u, unit_(mlist, q, l.p)); }
    else if (dl && dl.off) u = Math.min(u, Math.ceil(list * (1 - (+dl.off)) * 100) / 100);
    if (collar) u = Math.round((u + Math.round(u * COLLAR_PCT * 100) / 100) * 100) / 100;   // v80: 18% of the final lid + wrap price (after quantity band and any deal)
    if (Math.abs(u - (+l.unit || 0)) > 0.011) return { error: 'price_mismatch', line: { p: l.p, m: l.m, f: fRaw, qty: q, sent: +l.unit || 0, actual: u } };
    out.push({ p: l.p, m: l.m, f: fRaw, qty: q, unit: u, total: Math.round(u * q * 100) / 100, notes: String(l.notes || '').slice(0, 200), art: String(l.art || '').slice(0, 120) });
    sub += u * q;
  }
  sub = Math.round(sub * 100) / 100;
  return { lines: out, subtotal: sub, total: Math.max(MIN_ORDER, sub) };
}

/* ---------- v31 (App commerce spine step 3): Square - authorize at submit (hold, 7 days), capture only on proof approval ---------- */
var TAX_RATE = 0.06, SHIP_EST = 15, FEE_DIV = 0.968, FEE_FLAT = 0.30;   // mirror data/square.json; App changes both when Shane changes the rule
function cardCents_(total, taxExempt, ship) {
  var pre = total + (taxExempt ? 0 : Math.round(total * TAX_RATE * 100) / 100) + (ship === 'ship' ? SHIP_EST : 0);
  return Math.round(((pre + FEE_FLAT) / FEE_DIV) * 100);
}
function sq_(path, method, body) {
  var env = PROP.getProperty('SQUARE_ENV') || 'sandbox', tok = PROP.getProperty('SQUARE_ACCESS_TOKEN');
  if (!tok) throw new Error('square_not_configured');
  var base = env === 'production' ? 'https://connect.squareup.com' : 'https://connect.squareupsandbox.com';
  var r = UrlFetchApp.fetch(base + path, { method: method, contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + tok, 'Square-Version': '2025-05-21' }, payload: body ? JSON.stringify(body) : null });
  var j = {}; try { j = JSON.parse(r.getContentText()); } catch (e) {}
  if (r.getResponseCode() >= 300) { var er = (j.errors && j.errors[0]) || {}; var e2 = new Error(er.code || ('http_' + r.getResponseCode())); e2.detail = er.detail || ''; throw e2; }
  return j;
}
function sqAuthorize_(code, cents, payment, email, note) {
  // v67 2026-09-22 (Shane): CHARGED, not held. Before this it was autocomplete:false + a 7-day hold that Square auto-cancelled,
  // so a proof that needed design work could outlive the authorization and the customer had to re-enter their card. The money is
  // taken when the order is placed; the proof still gates the PRINT, not the payment. Cancellations are refunded by hand in Square
  // (what they paid less any design/pre-press/proofing already done) - there is deliberately no code path that refunds automatically.
  return sq_('/v2/payments', 'post', {
    idempotency_key: (code + ':' + Date.now()).slice(0, 45), source_id: payment.sourceId, verification_token: payment.verificationToken || undefined,
    amount_money: { amount: cents, currency: 'USD' }, location_id: PROP.getProperty('SQUARE_LOCATION_ID') || undefined,
    autocomplete: true, reference_id: code, note: note, buyer_email_address: email || undefined,
    accept_partial_authorization: false
  }).payment;
}
function sqCapture_(paymentId, cents) {   // optional amount reduction first, then complete
  if (cents != null) { try { sq_('/v2/payments/' + paymentId, 'put', { idempotency_key: (paymentId + ':u:' + Date.now()).slice(0, 45), payment: { amount_money: { amount: cents, currency: 'USD' } } }); } catch (e) {} }
  return sq_('/v2/payments/' + paymentId + '/complete', 'post', {}).payment;
}
function sqCancel_(paymentId) { return sq_('/v2/payments/' + paymentId + '/cancel', 'post', {}).payment; }
function captureOnApproval_(sh, f, o) {   // called from approve_ (client) and orderStage_ 'approved' (console). NEVER anywhere else.
  // v67: cards are charged up front, so there is normally nothing to capture here. This stays for orders taken under the old
  // hold-then-capture flow (payment_status 'authorized') - those still settle on approval. New orders come in as 'captured'.
  if (!(o.payment_id && o.payment_status === 'authorized')) return;
  try { sqCapture_(o.payment_id, null); sh.getRange(f.i, ORDER_COLS.indexOf('payment_status') + 1).setValue('captured'); o.payment_status = 'captured'; }
  catch (e) { sh.getRange(f.i, ORDER_COLS.indexOf('payment_status') + 1).setValue('capture_failed'); o.payment_status = 'capture_failed';
    try { GmailApp.sendEmail(alertTo_(), 'CARD CAPTURE FAILED - ' + o.code, String(e.message) + '\nThis is a pre-v67 order that was still on a hold. Settle it by hand in Square, or invoice the customer: https://thestickytrap.app/console/'); } catch (e2) {} }
}
// v36 (App handoff 2026-09-15): billing-method mailer (Invoices _toolsilling_mailer.py). PIN-gated. Makes a Gmail DRAFT in the shop inbox
// with the invoice PDF + ACH form (+ 3372) attached - never sends. `to` may be '' when the customer has no email on file (Shane fills it in).
function billingDraft_(b) {
  if (!pinOk_(b.pin)) return { ok: false, error: 'bad_pin' };
  var atts = [];
  (b.attachments || []).forEach(function (a) {
    if (a && a.b64) atts.push(Utilities.newBlob(Utilities.base64Decode(a.b64), a.mime || 'application/pdf', a.name || 'attachment.pdf'));
  });
  var opts = { name: 'The Sticky Trap', attachments: atts };
  if (b.html) opts.htmlBody = String(b.html);
  var d = GmailApp.createDraft(String(b.to || ''), String(b.subject || '').slice(0, 200), String(b.text || ''), opts);
  return { ok: true, draft: d.getId(), to: String(b.to || ''), attachments: atts.map(function (x) { return x.getName(); }) };
}
function orderResend_(b) {   // v31 (item 7): re-send the current-stage email from the console (mail was down 2026-09-11 until 16:00)
  if (!pinOk_(b.pin)) return { ok: false, error: 'bad_pin' };
  var sh = ordersSheet_(), f = findOrder_(sh, b.code); if (!f) return { ok: false, error: 'not_found' };
  var o = f.o; if (!o.email) return { ok: false, error: 'no_email' };
  if (o.stage === 'cancelled') return { ok: false, error: 'cancelled' };
  var nres = notifyClient_(sh, f, o, o.stage, String(b.note || '').slice(0, 300), { force: true });   // v69: a human pressed Resend - it beats the milestone filter and the daily cap (not the 'none' preference)
  return { ok: true, code: o.code, stage: o.stage, emailed: nres.emailed, texted: nres.texted, sms: nres.sms || '' };
}
function consolePin_() { return String(PROP.getProperty('CONSOLE_PIN') || '4750'); }
function pinOk_(p) { return String(p || '') === consolePin_(); }
function fmtDue_(v) { if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'MMM d'); return String(v == null ? '' : v); }   // Sheets coerces 'Sep 19' to a Date
function rowObj_(r) { var o = {}; ORDER_COLS.forEach(function (k, i) { o[k] = r[i]; }); o.due = fmtDue_(o.due); return o; }
function orderCode_(sh) {
  var rows = sh.getDataRange().getValues(), have = {}; for (var i = 1; i < rows.length; i++) have[String(rows[i][0]).toUpperCase()] = 1;
  for (var t = 0; t < 20; t++) { var c = 'ST-' + Date.now().toString(36).toUpperCase().slice(-4) + String.fromCharCode(65 + Math.floor(Math.random() * 26)); if (!have[c]) return c; }
  return 'ST-' + Date.now().toString(36).toUpperCase();
}
function findOrder_(sh, code) {
  code = String(code || '').trim().toUpperCase(); if (!code) return null;
  var rows = sh.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) if (String(rows[i][0]).toUpperCase() === code) return { i: i + 1, o: rowObj_(rows[i]) };
  return null;
}
var TRACK_HOME = 'https://track.thestickytrap.app/';   // v55: the tracker's own address (GitHub Pages repo stickytrapapp/track forwards to thestickytrap.app/track/ with the same query)
function trackUrl_(o) { return TRACK_HOME + '?o=' + encodeURIComponent(o.code) + '&t=' + encodeURIComponent(o.token); }
function reorderUrl_(o) { var e = encodeURIComponent; return 'https://thestickytrap.app/reorder/?code=' + e(o.code) + '&e=' + e(o.email || ''); }   // v31 (App step 5): the reorder page reads exact lines via track; the page falls back to /?reorder= itself
function mailErr_(e) { try { PROP.setProperty('MAIL_LAST_ERROR', new Date().toISOString() + ' ' + String(e).slice(0, 200)); } catch (e2) {} }   // v29: why a client email did not go out (shown by ?ping=1)
/* ---------- v32 (Shane 2026-09-11 'build it Monday'): every update by email AND text at the same moment; a customer may turn off one, never both ---------- */
function normPhone_(p) {   // -> +1XXXXXXXXXX for US numbers, '' if it is not a usable number
  var d = String(p || '').replace(/\D/g, '');
  if (d.length === 11 && d.charAt(0) === '1') d = d.slice(1);
  if (d.length === 10) return '+1' + d;
  if (d.length > 10 && d.length <= 15) return '+' + d;   // international as given
  return '';
}
function notifyPref_(o) { var v = String(o.notify || '').toLowerCase(); return (v === 'email' || v === 'sms' || v === 'none') ? v : 'both'; }   // v69: 'none' = this client asked us to stop
function smsReady_() { return !!(PROP.getProperty('TWILIO_SID') && PROP.getProperty('TWILIO_TOKEN') && PROP.getProperty('TWILIO_FROM')); }
function smsSend_(to, text) {   // Twilio REST; returns 'sent' | 'skipped' (no Twilio yet / no number) | 'stopped' (customer replied STOP) | throws
  var sid = PROP.getProperty('TWILIO_SID'), tok = PROP.getProperty('TWILIO_TOKEN'), from = PROP.getProperty('TWILIO_FROM');
  var num = normPhone_(to), fromN = normPhone_(from) || from; if (!sid || !tok || !from || !num) return 'skipped';   // v33: FROM accepted with or without the +
  var r = UrlFetchApp.fetch('https://api.twilio.com/2010-04-01/Accounts/' + sid + '/Messages.json', { method: 'post', muteHttpExceptions: true,
    headers: { Authorization: 'Basic ' + Utilities.base64Encode(sid + ':' + tok) }, payload: { To: num, From: fromN, Body: String(text).slice(0, 320) } });
  var code = r.getResponseCode(); if (code < 300) return 'sent';
  var j = {}; try { j = JSON.parse(r.getContentText()); } catch (e) {}
  if (j.code === 21610 || /unsubscribed|STOP/i.test(String(j.message || ''))) return 'stopped';   // carrier-level opt-out
  throw new Error('sms_' + code + ': ' + String(j.message || '').slice(0, 120));
}
function smsText_(o, stage, note) {
  var st = STAGES[stage] || STAGES.received, url = trackUrl_(o);
  var head = 'The Sticky Trap - order ' + o.code + ': ' + st.label + '.';
  var tail = stage === 'proof_sent' ? ' Review & approve: ' + url : (stage === 'quoted' && o.pay_url ? ' Pay / track: ' + url : ' Track: ' + url);
  var mid = note ? ' ' + String(note).slice(0, 100) : '';
  return (head + mid + tail).slice(0, 320);
}
// v69: stamp the order row with when we last emailed this client, so the daily cap has something to read.
// The column is appended to an existing sheet on first use - older rows simply have no value yet.
function mailStampCol_(sh) {
  var c = ORDER_COLS.indexOf('last_mail') + 1;
  try { var h = sh.getRange(1, c).getValue(); if (String(h || '') !== 'last_mail') sh.getRange(1, c).setValue('last_mail'); } catch (e) {}
  return c;
}
function mailedToday_(o) {
  var v = o.last_mail; if (!v) return false;
  var d = (v instanceof Date) ? v : new Date(v); if (isNaN(d.getTime())) return false;
  var tz = Session.getScriptTimeZone(), f = 'yyyy-MM-dd';
  return Utilities.formatDate(d, tz, f) === Utilities.formatDate(new Date(), tz, f);
}
function notifyClient_(sh, f, o, stage, note, opts) {   // the ONE place a client hears about a stage: email + text per their preference
  opts = opts || {};
  var pref = notifyPref_(o), out = { emailed: false, texted: false, pref: pref };
  if (stage === 'cancelled') return out;
  // v69, in order: the client asked us to stop -> this stage is not one they have to act on -> we already wrote today.
  // `opts.force` is only for a human at the console pressing Resend.
  if (pref === 'none') { out.skipped = 'pref_none'; return out; }
  if (!opts.force && !CLIENT_MAIL_STAGES[stage]) { out.skipped = 'not_milestone'; return out; }
  if (!opts.force && mailedToday_(o)) { out.skipped = 'daily_cap'; return out; }
  if (pref !== 'sms') { try { out.emailed = stageMail_(o, stage, note); } catch (e) { mailErr_(e); } }
  if (pref !== 'email' && o.phone) {
    try {
      var res = smsSend_(o.phone, smsText_(o, stage, note));
      out.texted = res === 'sent'; out.sms = res;
      if (res === 'stopped') {   // they opted out at the carrier: text off, email stays on (never both off)
        try { if (sh && f) sh.getRange(f.i, ORDER_COLS.indexOf('notify') + 1).setValue('email'); } catch (e2) {}
        o.notify = 'email';
        if (pref === 'sms') { try { out.emailed = stageMail_(o, stage, note); } catch (e3) { mailErr_(e3); } }
      }
    } catch (e) { out.sms = 'error'; try { PROP.setProperty('SMS_LAST_ERROR', new Date().toISOString() + ' ' + String(e).slice(0, 200)); } catch (e4) {} }
  }
  if ((out.emailed || out.texted) && sh && f) { try { var now = new Date(); sh.getRange(f.i, mailStampCol_(sh)).setValue(now); o.last_mail = now; } catch (e5) {} }   // v69: the daily cap
  return out;
}
function orderPrefs_(b) {   // staff (pin) or the customer (token) sets 'both' | 'email' | 'sms'; the last channel can never be turned off
  var sh = ordersSheet_(), f = findOrder_(sh, b.code); if (!f) return { ok: false, error: 'not_found' };
  var o = f.o, staff = pinOk_(b.pin);
  if (!staff && String(b.token || '') !== String(o.token)) return { ok: false, error: 'bad_token' };
  var want = String(b.notify || '').toLowerCase();
  // v69 (Shane): 'none' is a real answer. Before this the last channel could never be turned off, so a client who
  // asked us to stop could not be switched off at all - it took a code change. Now it is a setting on their order.
  if (want !== 'both' && want !== 'email' && want !== 'sms' && want !== 'none') return { ok: false, error: 'bad_pref', hint: 'both | email | sms | none' };
  if (want === 'sms' && !normPhone_(o.phone)) return { ok: false, error: 'no_phone' };
  if (want !== 'sms' && want !== 'none' && !o.email) return { ok: false, error: 'no_email', hint: 'add an email first' };
  var phone = b.phone != null ? normPhone_(b.phone) : null;
  if (phone) { sh.getRange(f.i, ORDER_COLS.indexOf('phone') + 1).setValue(phone); o.phone = phone; }
  sh.getRange(f.i, ORDER_COLS.indexOf('notify') + 1).setValue(want);
  return { ok: true, code: o.code, notify: want, phone_last4: o.phone ? String(o.phone).slice(-4) : '', sms_ready: smsReady_() };
}
function stageMail_(o, stage, note) {
  if (clientMailOff_()) return false;   // v70: client mail is off - no email, and no push (it rides with this send)
  if (!o.email || !STAGES[stage] || stage === 'cancelled') return false;
  var st = STAGES[stage], url = trackUrl_(o), who = o.company || o.name || '';
  if (stage === 'received' && o.payment_status === 'captured') st = { label: st.label, msg: st.msg + ' Your card has been charged for this order. Your proof comes next - nothing prints until you approve it.' };   // v67
  else if (stage === 'received' && o.payment_status === 'authorized') st = { label: st.label, msg: st.msg + ' Your card is authorized and will be charged when you approve the proof.' };   // pre-v67 orders only
  if (stage === 'approved' && o.payment_status === 'captured') st = { label: st.label, msg: 'Approved and paid - your order is queued for print.' };
  var btn = function (label, href) { return '<a href="' + href + '" style="display:inline-block;background:#FF1FA2;color:#fff;text-decoration:none;font-weight:800;padding:12px 20px;border-radius:24px;margin:14px 0">' + label + '</a>'; };
  var html = '<div style="font-family:Helvetica,Arial,sans-serif;max-width:560px;margin:0 auto;color:#111;font-size:15px;line-height:1.55">' +
    '<div style="font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:#888;font-weight:700">The Sticky Trap - order ' + esc_(o.code) + '</div>' +
    '<h2 style="margin:6px 0 10px;font-size:22px">' + esc_(st.label) + '</h2>' +
    '<p>' + esc_(st.msg) + '</p>' + (note ? '<p style="background:#f4f2fa;padding:10px 12px;border-radius:8px"><b>Note from the shop:</b> ' + esc_(note) + '</p>' : '') +
    (o.items ? '<p style="color:#555"><b>Order:</b> ' + esc_(o.items) + (o.due ? ' &middot; <b>Due:</b> ' + esc_(o.due) : '') + '</p>' : '') +
    (stage === 'shipped' && (o.ship_carrier || o.ship_tracking) ? '<p style="color:#555"><b>Shipped via</b> ' + esc_(o.ship_carrier || 'carrier') + (o.ship_tracking ? ' &middot; <b>Tracking:</b> ' + esc_(o.ship_tracking) : '') + '</p>' : '') +   // v46
    (stage === 'proof_sent' ? btn('Review & approve my proof', url) : btn('Track my order', url)) +
    (stage === 'quoted' && o.pay_url ? btn('Pay the invoice', o.pay_url) : '') +
    (stage === 'complete' ? btn('Reorder this job', reorderUrl_(o)) : '') +
    (stage === 'complete' ? '<p style="margin:6px 0 0;color:#555">How did we do? <a href="' + url + '&rate=up" style="color:#111;font-weight:800;text-decoration:none">&#128077; Great</a> &nbsp;&nbsp; <a href="' + url + '&rate=down" style="color:#111;font-weight:800;text-decoration:none">&#128078; Not this time</a></p>' : '') +   // v44
    '<p style="color:#888;font-size:12px">Reply to this email or text 734 460 3845 with any changes. FM Holdings LLC d/b/a The Sticky Trap, 4750 Venture Dr, Suite 101, Ann Arbor, MI 48108.</p></div>';
  GmailApp.sendEmail(o.email, 'Your Sticky Trap order ' + o.code + ': ' + st.label, st.label + ' - ' + st.msg + '\n' + url + (stage === 'quoted' && o.pay_url ? '\nPay: ' + o.pay_url : '') + (stage === 'complete' ? '\nReorder: ' + reorderUrl_(o) : ''), { htmlBody: html, name: 'The Sticky Trap', replyTo: SHOP_EMAIL });
  try { pushOrder_(o, 'Order ' + o.code + ': ' + st.label, st.msg + (note ? ' - ' + note : '')); } catch (e) {}   // v44: push to the customer's phone(s), never blocks the email
  return true;
}
function orderNew_(b) {
  var email = String(b.email || '').trim().slice(0, 120), name = String(b.name || '').trim().slice(0, 80), company = String(b.company || '').trim().slice(0, 80);
  var fromConsole = pinOk_(b.pin);
  if (!fromConsole && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { ok: false, error: 'bad_email' };
  if (!fromConsole && !throttle_('order:' + email)) return { ok: false, error: 'rate_limited' };
  var sh = ordersSheet_();
  // v31: the cart sends an idem key; the same key within an hour returns the existing order instead of creating another
  var idem = String(b.idem || '').slice(0, 60), idemKey = idem ? 'idem:' + idem : '';
  if (idemKey) { var prevCode = CACHE.get(idemKey); if (prevCode) { var pf = findOrder_(sh, prevCode); if (pf) return { ok: true, code: pf.o.code, token: pf.o.token, url: trackUrl_(pf.o), emailed: false, existing: true, total: +pf.o.total || null, payment: pf.o.payment_status || null, card_total: +pf.o.payment_amt || null }; } }
  var code = String(b.code || '').trim().toUpperCase().slice(0, 24) || orderCode_(sh);
  if (findOrder_(sh, code)) return { ok: false, error: 'code_exists' };
  var cl = null;
  if (b.lines) { cl = cartLines_(b); if (cl && cl.error) return { ok: false, error: cl.error, detail: cl.line }; }
  var pay = null;
  if (b.payment && b.payment.sourceId) {
    var cents = cardCents_(cl ? cl.total : (+b.total || 0), !!b.payment.taxExempt, b.ship);
    if (Math.abs(cents - (+b.payment.amount || 0)) > 1) return { ok: false, error: 'price_mismatch', detail: 'card total' };
    try { pay = sqAuthorize_(code, cents, b.payment, email, 'Sticky Trap order ' + code + ' - charged at order'); }
    catch (e) { return { ok: false, error: /DECLINED|CVV|VERIFY|INVALID_CARD|CARD_/i.test(String(e.message)) ? 'card_declined' : 'payment_failed', detail: String(e.detail || e.message).slice(0, 120) }; }
  }
  var stage = STAGES[b.stage] && b.stage !== 'cancelled' ? b.stage : 'received', now = new Date(), token = Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  var itemsTxt = cl ? cl.lines.map(function (x) { return x.qty + 'x ' + x.p + ' - ' + x.m + ' / ' + x.f + ' @ ' + money_(x.unit); }).join(' | ').slice(0, 400) : String(b.items || '').slice(0, 400);
  var phoneN = normPhone_(b.phone) || String(b.phone || '').slice(0, 40);   // v32: E.164 when it is a real number, else as typed (staff can fix it)
  var notifyPref = (String(b.notify || '').toLowerCase() === 'email' || String(b.notify || '').toLowerCase() === 'sms') ? String(b.notify).toLowerCase() : 'both';
  if (notifyPref === 'sms' && !normPhone_(b.phone)) notifyPref = 'both';
  var o = { code: code, created: now, name: name, company: company, email: email, phone: phoneN, items: itemsTxt, due: String(b.due || '').slice(0, 40), notify: notifyPref, uid: String(b.uid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40), rating: '',
            lines: cl ? JSON.stringify(cl.lines) : '', subtotal: cl ? cl.subtotal : '', total: cl ? cl.total : '', ship: String(b.ship || '').slice(0, 10), address: String(b.address || '').slice(0, 300), cust_notes: String(b.notes || '').slice(0, 600),
            payment_id: pay ? pay.id : '', payment_status: pay ? (pay.status === 'COMPLETED' ? 'captured' : 'authorized') : '', payment_amt: pay ? (pay.amount_money.amount / 100) : '', auth_ts: pay ? now : '', tax_exempt: b.payment && b.payment.taxExempt ? 'yes' : '',
            stage: stage, stage_ts: now, history: JSON.stringify([{ stage: stage, ts: now.getTime(), note: '' }]), token: token, monday_item: '', square_inv: String(b.square_inv || '').slice(0, 60), nudged_ts: '', notes: '', source: String(b.source || '').slice(0, 20), pay_url: /^https:\/\//.test(String(b.pay_url || '')) ? String(b.pay_url).slice(0, 300) : '' };
  sh.appendRow(ORDER_COLS.map(function (k) { return o[k]; }));
  if (idemKey) { try { CACHE.put(idemKey, code, 3600); } catch (e) {} }
  // v69: an order filed by the invoice engine does not get a new-order email - the invoice the client just received
  // already carries the tracker link. Orders the client placed themselves (app/cart) still get theirs.
  var nres = (o.source === 'invoice' || b.silent) ? { emailed: false, texted: false, skipped: 'invoice_source' } : notifyClient_(sh, findOrder_(sh, code), o, stage, ''), emailed = nres.emailed;
  if (o.source === 'cart') {   // v31 (item 5): the shop hears about a cart order directly, not only through the upload email
    try {
      var body = [(company || name) + (name && company ? ' (' + name + ')' : ''), email + (o.phone ? ' / ' + o.phone : ''), '',
        cl ? cl.lines.map(function (x) { return x.qty + ' x ' + x.p + ' - ' + x.m + ' / ' + x.f + ' @ ' + money_(x.unit) + ' = ' + money_(x.total) + (x.notes ? '  (' + x.notes + ')' : '') + (x.art ? '  art: ' + x.art : ''); }).join('\n') : o.items,
        '', 'Subtotal ' + (cl ? money_(cl.subtotal) : '-') + ' / order total ' + (cl ? money_(cl.total) : '-'),
        'Card: ' + (pay ? 'CHARGED ' + money_(pay.amount_money.amount / 100) + ' at order' : 'none'),
        (o.ship === 'ship' ? 'SHIP to: ' + (o.address || '(no address)') : 'PICK UP'), o.cust_notes ? 'Notes: ' + o.cust_notes : '', o.due ? 'Wants it by: ' + o.due : '',
        '', 'Console: https://thestickytrap.app/console/?o=' + encodeURIComponent(code), 'Client view: ' + trackUrl_(o)].join('\n');
      GmailApp.sendEmail(notifyTo_(), 'NEW ORDER ' + code + ' - ' + (company || name), body, { name: 'Sticky Trap App', replyTo: email || SHOP_EMAIL });
    } catch (e) { mailErr_(e); }
  }
  return { ok: true, code: code, token: token, url: trackUrl_(o), emailed: emailed, texted: nres.texted, total: cl ? cl.total : null, payment: pay ? (pay.status === 'COMPLETED' ? 'charged' : 'authorized') : null, card_total: pay ? pay.amount_money.amount / 100 : null };
}
function orderStage_(b) {
  if (!pinOk_(b.pin)) return { ok: false, error: 'bad_pin' };
  var stage = String(b.stage || ''); if (!STAGES[stage]) return { ok: false, error: 'bad_stage' };
  var sh = ordersSheet_(), f = findOrder_(sh, b.code); if (!f) return { ok: false, error: 'not_found' };
  var o = f.o, now = new Date(), note = String(b.note || '').slice(0, 300), hist = []; try { hist = JSON.parse(o.history || '[]'); } catch (e) {}
  if (b.square_inv && !o.square_inv) { try { sh.getRange(f.i, ORDER_COLS.indexOf('square_inv') + 1).setValue(String(b.square_inv).slice(0, 60)); } catch (e) {} }
  if (b.pay_url && !o.pay_url && /^https:\/\//.test(String(b.pay_url))) { try { o.pay_url = String(b.pay_url).slice(0, 300); sh.getRange(f.i, ORDER_COLS.indexOf('pay_url') + 1).setValue(o.pay_url); } catch (e) {} }
  // v75: the due date rides along with the stage move, so the client's page cannot drift from the spec. Only ever
  // the date the caller sends - we never invent or shift one, because that is a promise to the customer and a
  // status change is no reason to move it. Same shape as square_inv / pay_url above.
  if (b.due != null && String(b.due).trim() !== '' && String(b.due).trim() !== String(o.due || '').trim()) {
    try {
      var newDue = String(b.due).trim().slice(0, 40);
      sh.getRange(f.i, ORDER_COLS.indexOf('due') + 1).setValue(newDue);
      hist.push({ stage: o.stage, ts: now.getTime(), note: 'Due date updated to ' + newDue });
      o.due = newDue;
    } catch (e) {}
  }
  if (b.ship_carrier || b.ship_tracking) { try { o.ship_carrier = String(b.ship_carrier || o.ship_carrier || '').slice(0, 40); o.ship_tracking = String(b.ship_tracking || o.ship_tracking || '').slice(0, 80);   // v46: the Shipped tap carries carrier + tracking
    sh.getRange(f.i, ORDER_COLS.indexOf('ship_carrier') + 1, 1, 2).setValues([[o.ship_carrier, o.ship_tracking]]); } catch (e) {} }
  if (b.only_forward && !PARK_STAGES[stage] && STAGE_ORDER.indexOf(stage) <= STAGE_ORDER.indexOf(o.stage)) return { ok: true, code: o.code, stage: o.stage, skipped: true };   // automated sources never move an order backwards
  hist.push({ stage: stage, ts: now.getTime(), note: note });
  sh.getRange(f.i, ORDER_COLS.indexOf('stage') + 1, 1, 3).setValues([[stage, now, JSON.stringify(hist)]]);
  sh.getRange(f.i, ORDER_COLS.indexOf('nudged_ts') + 1).setValue('');
  o.stage = stage; o.history = JSON.stringify(hist);
  if (stage === 'approved') captureOnApproval_(sh, f, o);   // v31: console tap on Approved captures the card hold
  if (stage === 'shipped' || stage === 'complete') awardOnShip_(o);   // v44: +300 to the app player who placed it, +500 to their referrer (once)
  // v69: `silent:true` moves the stage and writes history without telling the client. Every automated PC-side
  // source passes it; the console does not, so a human tap still behaves exactly as it always did.
  if (b.silent) return { ok: true, code: o.code, stage: stage, emailed: false, texted: false, silent: true };
  var nres = notifyClient_(sh, f, o, stage, note);
  return { ok: true, code: o.code, stage: stage, emailed: nres.emailed, texted: nres.texted, skipped: nres.skipped || '' };
}
function approve_(b) {
  var sh = ordersSheet_(), f = findOrder_(sh, b.code); if (!f) return { ok: false, error: 'not_found' };
  var o = f.o; if (String(b.token || '') !== String(o.token)) return { ok: false, error: 'bad_token' };
  if (o.stage !== 'proof_sent' && o.stage !== 'proofing') return { ok: false, error: 'not_in_proof' };
  var now = new Date(), hist = []; try { hist = JSON.parse(o.history || '[]'); } catch (e) {}
  hist.push({ stage: 'approved', ts: now.getTime(), note: 'Approved by client online' });
  sh.getRange(f.i, ORDER_COLS.indexOf('stage') + 1, 1, 3).setValues([['approved', now, JSON.stringify(hist)]]);
  sh.getRange(f.i, ORDER_COLS.indexOf('nudged_ts') + 1).setValue('');
  try { GmailApp.sendEmail(alertTo_(), 'PROOF APPROVED - ' + o.code + ' (' + (o.company || o.name) + ')', (o.company || o.name) + ' approved the proof for ' + o.code + ' online.\n' + (o.items || '') + '\nDue: ' + (o.due || 'tbd') + '\nConsole: https://thestickytrap.app/console/'); } catch (e) {}
  o.stage = 'approved'; captureOnApproval_(sh, f, o);   // v31: client approval captures the card hold
  notifyClient_(sh, f, o, 'approved', '');
  return { ok: true, payment: o.payment_status || null };
}
function changes_(b) {   // client asks for proof changes from the tracker page (v22): back to 'proofing', note logged, shop told
  var sh = ordersSheet_(), f = findOrder_(sh, b.code); if (!f) return { ok: false, error: 'not_found' };
  var o = f.o; if (String(b.token || '') !== String(o.token)) return { ok: false, error: 'bad_token' };
  if (o.stage !== 'proof_sent' && o.stage !== 'proofing') return { ok: false, error: 'not_in_proof' };
  var note = String(b.note || '').trim().slice(0, 400); if (!note) return { ok: false, error: 'no_note' };
  var now = new Date(), hist = []; try { hist = JSON.parse(o.history || '[]'); } catch (e) {}
  hist.push({ stage: 'proofing', ts: now.getTime(), note: 'Client requested changes: ' + note });
  sh.getRange(f.i, ORDER_COLS.indexOf('stage') + 1, 1, 3).setValues([['proofing', now, JSON.stringify(hist)]]);
  sh.getRange(f.i, ORDER_COLS.indexOf('nudged_ts') + 1).setValue('');
  try { GmailApp.sendEmail(notifyTo_(), 'CHANGES REQUESTED - ' + o.code + ' (' + (o.company || o.name) + ')', (o.company || o.name) + ' asked for changes to the proof for ' + o.code + ':' + '\n\n' + note + '\n\n' + (o.items || '') + '\n' + 'Due: ' + (o.due || 'tbd') + '\n' + 'Console: https://thestickytrap.app/console/?o=' + encodeURIComponent(o.code), { replyTo: o.email || SHOP_EMAIL }); } catch (e) {}
  o.stage = 'proofing'; notifyClient_(sh, f, o, 'proofing', 'We got your request - ' + note + ' - and will send a revised proof.');
  return { ok: true };
}
function publicOrder_(o) {
  var hist = []; try { hist = JSON.parse(o.history || '[]'); } catch (e) {}
  var st = STAGES[o.stage] || STAGES.received;
  var lines = []; try { lines = o.lines ? JSON.parse(o.lines) : []; } catch (e) { lines = []; }
  return { code: o.code, name: o.name, company: o.company, items: o.items, due: o.due, stage: o.stage, label: st.label, message: st.msg, token: o.token,
           lines: lines, total: o.total !== '' && o.total != null ? +o.total : null, email: o.email || '',   // v31: exact specs for reorders + re-auth
           payment_status: o.payment_status || '', payment_amt: o.payment_amt !== '' && o.payment_amt != null ? +o.payment_amt : null, ship: o.ship || '',
           notify: notifyPref_(o), phone_last4: o.phone ? String(o.phone).slice(-4) : '', sms_ready: smsReady_(),   // v32: the tracker page shows Email / Text toggles
           rating: o.rating || '', push_devices: (function () { try { return pushTargets_(o).length; } catch (e) { return 0; } })(),   // v44
           proof_urls: (function () { try { return o.proof_urls ? JSON.parse(o.proof_urls) : []; } catch (e) { return []; } })(), ship_carrier: o.ship_carrier || '', ship_tracking: o.ship_tracking || '',   // v46
           stage_ts: o.stage_ts ? new Date(o.stage_ts).getTime() : null, can_approve: (o.stage === 'proof_sent' || o.stage === 'proofing'),
           can_change: (o.stage === 'proof_sent' || o.stage === 'proofing'), pay_url: (o.stage === 'quoted' && o.pay_url) ? o.pay_url : '', reorder_url: o.stage === 'complete' ? reorderUrl_(o) : '',
           stages: STAGE_ORDER.filter(function (k) { return k !== 'shipped' || o.stage === 'shipped'; }).filter(function (k) { return k !== 'ready' || o.stage !== 'shipped'; }).map(function (k) { return { key: k, label: STAGES[k].label }; }),
           history: hist.map(function (h) { return { stage: h.stage, label: (STAGES[h.stage] || {}).label || h.stage, ts: h.ts, note: h.note || '' }; }) };
}
/* ---------- v73 (Shane 2026-09-23): READ THE CHAT LOG BACK. Everything below has been written since v1 and never
   read - so nobody has ever seen what customers actually ask the bot. Staff only (PIN), never exposed to the app.
   The payload is deliberately trimmed: questions in full (they are short), answers cut to 400 chars, and the
   device id hashed to 6 chars so a report can count returning askers without carrying anyone's identity around. */
function chatsRead_(p) {
  if (!pinOk_(p.pin)) return { ok: false, error: 'bad_pin' };
  var days = Math.min(120, Math.max(1, parseInt(p.days, 10) || 14));
  var limit = Math.min(1000, Math.max(10, parseInt(p.limit, 10) || 400));
  var since = Date.now() - days * 864e5, ss = ss_();
  function rowsOf(n) { var sh = ss.getSheetByName(n); return sh ? sh.getDataRange().getValues().slice(1) : []; }
  function ts(v) { return v instanceof Date ? v.getTime() : (new Date(v).getTime() || 0); }
  function uid6(v) { var x = String(v || ''); var h = 0; for (var i = 0; i < x.length; i++) { h = (h * 31 + x.charCodeAt(i)) | 0; } return ('00000' + Math.abs(h).toString(36)).slice(-6); }
  function fresh(r) { return ts(r[0]) >= since && String(r[1]).indexOf('test-') !== 0; }

  var chats = rowsOf('chats').filter(fresh), rates = rowsOf('ratings').filter(function (r) { return ts(r[0]) >= since; });
  var leads = rowsOf('leads').filter(function (r) { return ts(r[0]) >= since; });
  var devices = {}; chats.forEach(function (r) { devices[String(r[1])] = 1; });

  var out = chats.slice(-limit).map(function (r) {
    return { ts: ts(r[0]), uid: uid6(r[1]), q: String(r[2] || ''), a: String(r[3] || '').slice(0, 400),
             acts: String(r[4] || ''), model: String(r[8] || '') };
  });
  var rated = rates.slice(-limit).map(function (r) {
    return { ts: ts(r[0]), uid: uid6(r[1]), rating: String(r[2] || ''), q: String(r[3] || ''), a: String(r[4] || '').slice(0, 400), instant: String(r[5] || '') };
  });
  // a hand-off is the bot saying "I cannot help, here is a human" - the clearest signal of a gap in what it knows
  var handoffs = leads.slice(-limit).map(function (r) {
    return { ts: ts(r[0]), want: String(r[3] || ''), trigger: String(r[4] || ''), summary: String(r[5] || '').slice(0, 300), channel: String(r[7] || '') };
  });
  return { ok: true, days: days, counts: {
             chats: chats.length, devices: Object.keys(devices).length, ratings: rates.length,
             up: rates.filter(function (r) { return r[2] === 'up'; }).length,
             down: rates.filter(function (r) { return r[2] === 'down'; }).length,
             handoffs: leads.length, returned: out.length },
           chats: out, ratings: rated, handoffs: handoffs };
}

function trackByPhone_(p) {   // v56: ?action=track&p=<phone> -> every open order (and the last 60 days of finished ones) on that number, READ-ONLY
  var ph = normPhone_(p.p); if (!ph) return { ok: false, error: 'bad_phone' };
  if (!throttle_('trackp:' + ph)) return { ok: false, error: 'rate_limited' };
  var since = Date.now() - 60 * 864e5, out = [];
  [ordersSheet_(), archiveSheet_()].forEach(function (sh, k) {
    var rows = sh.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) { var o = rowObj_(rows[i]); if (!o.code || normPhone_(o.phone) !== ph) continue;
      if (o.stage === 'cancelled') continue;
      var ts = o.stage_ts ? new Date(o.stage_ts).getTime() : 0; if ((k === 1 || o.stage === 'complete') && ts && ts < since) continue;
      var st = STAGES[o.stage] || STAGES.received;   // v57: a phone number is not a secret - only the code, the stage and the due date go back; nothing about what or how much
      out.push({ code: o.code, stage: o.stage, label: st.label, due: o.due || '', stage_ts: o.stage_ts ? new Date(o.stage_ts).getTime() : null, has_email: !!o.email, readonly: true }); } });
  out.sort(function (a, b) { return (b.stage_ts || 0) - (a.stage_ts || 0); });
  if (!out.length) return { ok: false, error: 'not_found' };
  return { ok: true, orders: out.slice(0, 12), phone_last4: ph.slice(-4) };
}
function tokenRotate_(b) {   // v59 (9/18 security): every open order + archived < N days gets a new token; open orders with an email get their current-stage email again (new link)
  if (!pinOk_(b.pin)) return { ok: false, error: 'bad_pin' };
  var days = +b.days || 60, since = Date.now() - days * 864e5, dry = !!b.dry, rotated = [], resent = [], noEmail = [], failed = [];
  var only = String(b.code || '').trim().toUpperCase();
  [[ordersSheet_(), false], [archiveSheet_(), true]].forEach(function (pair) {
    var sh = pair[0], isArch = pair[1], rows = sh.getDataRange().getValues(), tcol = ORDER_COLS.indexOf('token') + 1;
    for (var i = 1; i < rows.length; i++) { var o = rowObj_(rows[i]); if (!o.code) continue;
      if (only && String(o.code).toUpperCase() !== only) continue;
      if (o.stage === 'cancelled') continue;
      var ts = o.stage_ts ? new Date(o.stage_ts).getTime() : 0;
      if (isArch && (!ts || ts < since)) continue;
      var fresh = Utilities.getUuid().replace(/-/g, '').slice(0, 12);
      if (!dry) sh.getRange(i + 1, tcol).setValue(fresh);
      rotated.push(o.code);
      if (isArch || o.stage === 'complete') continue;
      if (!o.email) { noEmail.push(o.code); continue; }
      if (dry) { resent.push(o.code); continue; }
      try { o.token = fresh; var r = notifyClient_(sh, { i: i + 1, o: o }, o, o.stage, 'Your tracking link was refreshed - please use this one from now on.'); if (r && r.emailed) resent.push(o.code); else failed.push(o.code); }
      catch (e) { mailErr_(e); failed.push(o.code); } } });
  return { ok: true, dry: dry, rotated: rotated, resent: resent, no_email: noEmail, failed: failed };
}
function trackLink_(b) {   // v57: {p: phone, code?} -> emails the real tracker link for every open order on that number (or the one code) to the email on file
  var ph = normPhone_(b.p); if (!ph) return { ok: false, error: 'bad_phone' };
  if (clientMailOff_()) return { ok: false, error: 'client_mail_off' };   // v70: tracking mail is off while Shane redesigns updates
  if (!throttle_('tlink:' + ph)) return { ok: false, error: 'rate_limited' };
  var sh = ordersSheet_(), rows = sh.getDataRange().getValues(), want = String(b.code || '').trim().toUpperCase(), sent = 0, to = '';
  for (var i = 1; i < rows.length; i++) { var o = rowObj_(rows[i]);
    if (!o.code || normPhone_(o.phone) !== ph || o.stage === 'cancelled' || o.stage === 'complete') continue;
    if (want && String(o.code).toUpperCase() !== want) continue;
    if (!o.email) continue;
    var url = trackUrl_(o), st = STAGES[o.stage] || STAGES.received;
    try { GmailApp.sendEmail(o.email, 'Your Sticky Trap order ' + o.code + ' - your link', 'Here is your order page for ' + o.code + ' (' + st.label + '):\n' + url + '\n\nSave it to your home screen and it opens straight to your order any time.\n\nThe Sticky Trap',
          { name: 'The Sticky Trap', htmlBody: '<p>Here is your order page for <b>' + esc_(o.code) + '</b> (' + esc_(st.label) + '):</p><p><a href="' + url + '">' + url + '</a></p><p>Save it to your home screen and it opens straight to your order any time.</p><p>The Sticky Trap</p>' });
      sent++; to = o.email; } catch (e) { mailErr_(e); } }
  if (!sent) return { ok: false, error: 'no_email' };
  var at = to.indexOf('@'), hint = at > 1 ? to.charAt(0) + '***' + to.slice(at - 1) : '***';
  return { ok: true, sent: sent, to_hint: hint };
}
function trackGet_(p) {
  if (!p.o && p.p) return trackByPhone_(p);
  var sh = ordersSheet_(), f = findOrder_(sh, p.o); if (!f) return { ok: false, error: 'not_found' };
  var o = f.o, tok = String(p.t || ''), em = String(p.e || '').trim().toLowerCase();
  if (!(tok && tok === String(o.token)) && !(em && em === String(o.email || '').trim().toLowerCase())) return { ok: false, error: 'not_found' };
  return { ok: true, order: publicOrder_(o) };
}
function ordersList_(p) {
  if (!pinOk_(p.pin)) return { ok: false, error: 'bad_pin' };
  var archived = String(p.archived || '') === '1';
  var sh = archived ? archiveSheet_() : ordersSheet_(), rows = sh.getDataRange().getValues(), out = [];
  for (var i = 1; i < rows.length; i++) { var o = rowObj_(rows[i]); if (!o.code) continue; if (!archived && (o.stage === 'complete' || o.stage === 'cancelled')) continue;
    var hist = []; try { hist = JSON.parse(o.history || '[]'); } catch (e) {}
    var last = hist.length ? hist[hist.length - 1] : null, rawDue = rows[i][ORDER_COLS.indexOf('due')];
    out.push({ code: o.code, name: o.name, company: o.company, email: o.email, phone: o.phone, items: o.items, due: o.due, stage: o.stage, track_url: trackUrl_(o), stage_ts: o.stage_ts ? new Date(o.stage_ts).getTime() : null,
               // v28: what the console and the Monday sync need to show / write more
               due_iso: rawDue instanceof Date ? Utilities.formatDate(rawDue, Session.getScriptTimeZone(), 'yyyy-MM-dd') : '', monday_item: o.monday_item || '', pay_url: o.pay_url || '', source: o.source || '',
               last_note: last ? String(last.note || '') : '', created: o.created ? new Date(o.created).getTime() : null,
               payment_status: o.payment_status || '', payment_amt: o.payment_amt !== '' && o.payment_amt != null ? +o.payment_amt : null, total: o.total !== '' && o.total != null ? +o.total : null, ship: o.ship || '',
               notify: notifyPref_(o), sms_ready: smsReady_() }); }
  out.sort(function (a, b) { return (a.stage_ts || 0) - (b.stage_ts || 0); });
  return { ok: true, orders: out, archived: archived };
}
function notifyTo_() { if (ALERTS_OWNER_ONLY) return alertTo_(); var extra = String(PROP.getProperty('NUDGE_TO') || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean); return [SHOP_EMAIL].concat(extra).join(','); }   // script property NUDGE_TO = extra addresses (Erin, ...)
function nudgeStale_() {
  var sh = ordersSheet_(), rows = sh.getDataRange().getValues(), now = Date.now(), stale = [];
  var stallOn = String(PROP.getProperty('NUDGE_STALE') || 'off') === 'on';   // v51: off - the Daily Pulse (7 AM, 'Jobs today' email) lists CHASE / STUCK / MONEY by whose move; two stall lists were noise
  for (var i = 1; stallOn && i < rows.length; i++) { var o = rowObj_(rows[i]), h = NUDGE_HOURS[o.stage]; if (!h || !o.stage_ts) continue;
    var age = (now - new Date(o.stage_ts).getTime()) / 36e5, last = o.nudged_ts ? (now - new Date(o.nudged_ts).getTime()) / 36e5 : 999;
    if (age > h && last > 24) { stale.push(o.code + ' - ' + (o.company || o.name) + ' - ' + STAGES[o.stage].label + ' for ' + Math.round(age) + ' h' + (o.due ? ' (due ' + o.due + ')' : '')); sh.getRange(i + 1, ORDER_COLS.indexOf('nudged_ts') + 1).setValue(new Date()); } }
  // v68 2026-09-22: the 6-day 'card hold expiring' emailer is gone with the rest of the re-auth flow - cards are charged at order, nothing expires.
  if (!stale.length) return 0;
  GmailApp.sendEmail(notifyTo_(), 'Order tracker: ' + stale.length + ' order' + (stale.length > 1 ? 's' : '') + ' need a push', stale.join('\n') + '\n\nLog the next stage: https://thestickytrap.app/console/');
  return stale.length;
}
function archiveSheet_() {   // v28: removed orders go here instead of being deleted (a mis-tap is recoverable; the client is never emailed)
  var ss = ss_(), sh = ss.getSheetByName('orders_archive');
  if (!sh) { sh = ss.insertSheet('orders_archive'); sh.appendRow(ORDER_COLS.concat(['archived_ts'])); try { sh.getRange('A:A').setNumberFormat('@'); } catch (e) {} }
  return sh;
}
function orderDelete_(b) {
  if (!pinOk_(b.pin)) return { ok: false, error: 'bad_pin' };
  var sh = ordersSheet_(), f = findOrder_(sh, b.code); if (!f) return { ok: false, error: 'not_found' };
  var o = f.o;
  if (o.payment_id && o.payment_status === 'authorized') { try { sqCancel_(o.payment_id); sh.getRange(f.i, ORDER_COLS.indexOf('payment_status') + 1).setValue('cancelled'); } catch (e) {} }   // v31: release the card hold
  if (b.hard) {   // test rows: out of the sheet, into the archive tab (v28)
    var row = sh.getRange(f.i, 1, 1, ORDER_COLS.length).getValues()[0];
    archiveSheet_().appendRow(row.concat([new Date()]));
    sh.deleteRow(f.i); return { ok: true, deleted: o.code, archived: true };
  }
  // v31 (App item 6): soft cancel - stage 'cancelled', hidden from the open list, kept in the sheet, client never emailed
  var now = new Date(), hist = []; try { hist = JSON.parse(o.history || '[]'); } catch (e) {}
  hist.push({ stage: 'cancelled', ts: now.getTime(), note: String(b.note || 'Removed from the console').slice(0, 200) });
  sh.getRange(f.i, ORDER_COLS.indexOf('stage') + 1, 1, 3).setValues([['cancelled', now, JSON.stringify(hist)]]);
  return { ok: true, deleted: o.code, cancelled: true };
}
function orderRestore_(b) {
  if (!pinOk_(b.pin)) return { ok: false, error: 'bad_pin' };
  var ash = archiveSheet_(), rows = ash.getDataRange().getValues(), code = String(b.code || '').trim().toUpperCase(), hit = -1;
  for (var i = rows.length - 1; i >= 1; i--) if (String(rows[i][0]).toUpperCase() === code) { hit = i; break; }
  if (hit < 0) return { ok: false, error: 'not_found' };
  var sh = ordersSheet_(); if (findOrder_(sh, code)) return { ok: false, error: 'code_exists' };
  sh.appendRow(rows[hit].slice(0, ORDER_COLS.length));
  ash.deleteRow(hit + 1);
  return { ok: true, restored: code };
}
function orderUpdate_(b) {   // v28: staff / sync edits to the record itself (never the stage, never an email to the client)
  if (!pinOk_(b.pin)) return { ok: false, error: 'bad_pin' };
  var sh = ordersSheet_(), f = findOrder_(sh, b.code); if (!f) return { ok: false, error: 'not_found' };
  var allowed = { name: 80, company: 80, email: 120, phone: 40, items: 400, due: 40, monday_item: 200, notes: 500, square_inv: 60, pay_url: 300, proof_urls: 2000, ship_carrier: 40, ship_tracking: 80 }, set = {};
  if (b.phone != null && String(b.phone) !== '') b.phone = normPhone_(b.phone) || String(b.phone);   // v32
  Object.keys(allowed).forEach(function (k) { if (b[k] != null && String(b[k]) !== '') { var v = String(b[k]).slice(0, allowed[k]); if (k === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return; sh.getRange(f.i, ORDER_COLS.indexOf(k) + 1).setValue(v); set[k] = v; } });
  return { ok: true, code: f.o.code, updated: set };
}
/* ---------- Monday-morning digest: what the app did last week ---------- */
function weeklyDigest_() {
  var ss = ss_(), since = Date.now() - 7 * 864e5, tz = Session.getScriptTimeZone();
  function rowsOf(name) { var sh = ss.getSheetByName(name); return sh ? sh.getDataRange().getValues().slice(1) : []; }
  function ts(v) { return v instanceof Date ? v.getTime() : (new Date(v).getTime() || 0); }
  var chats = rowsOf('chats').filter(function (r) { return ts(r[0]) >= since && String(r[1]).indexOf('test-') !== 0; });
  var qs = chats.map(function (r) { return { q: String(r[2]).slice(0, 110), a: String(r[3]).slice(0, 110), acts: String(r[4]) }; });
  var adds = qs.filter(function (x) { return x.acts.indexOf('add_to_basket') >= 0; }).length;
  var rates = rowsOf('ratings').filter(function (r) { return ts(r[0]) >= since; }), downs = rates.filter(function (r) { return r[2] === 'down'; });   // v34
  var quotes = qs.filter(function (x) { return x.acts.indexOf('open_quote_form') >= 0; }).length;
  var orders = rowsOf('orders').map(rowObj_).filter(function (o) { return String(o.code).indexOf('TEST-') !== 0; });
  var newOrders = orders.filter(function (o) { return ts(o.created) >= since; });
  var byStage = {}; orders.forEach(function (o) { if (o.stage !== 'complete') byStage[o.stage] = (byStage[o.stage] || 0) + 1; });
  var stale = orders.filter(function (o) { var h = NUDGE_HOURS[o.stage]; return h && o.stage_ts && (Date.now() - ts(o.stage_ts)) / 36e5 > h; });
  var moves = 0; orders.forEach(function (o) { try { JSON.parse(o.history || '[]').forEach(function (h) { if (h.ts >= since) moves++; }); } catch (e) {} });
  var refs = rowsOf('referrals').filter(function (r) { return ts(r[0]) >= since && String(r[2]).indexOf('test-') !== 0; }).length;
  var ndas = rowsOf('ndas').filter(function (r) { return ts(r[0]) >= since && String(r[2]).indexOf('Test Farms') !== 0; }).length;
  var players = {}; rowsOf('scores').forEach(function (r) { if (ts(r[0]) >= since && String(r[1]).indexOf('test-') !== 0) players[String(r[1])] = 1; });
  var lines = [];
  lines.push('THE STICKY TRAP APP - week ending ' + Utilities.formatDate(new Date(), tz, 'MMM d'));
  lines.push('');
  lines.push('ORDERS: ' + newOrders.length + ' new, ' + moves + ' stage change' + (moves === 1 ? '' : 's') + '. Open now: ' + (Object.keys(byStage).map(function (k) { return byStage[k] + ' ' + (STAGES[k] || {}).label; }).join(', ') || 'none') + '.');
  if (stale.length) lines.push('  Needs a push: ' + stale.map(function (o) { return o.code + ' (' + (o.company || o.name) + ', ' + (STAGES[o.stage] || {}).label + ')'; }).join('; '));
  lines.push('CHAT: ' + chats.length + ' question' + (chats.length === 1 ? '' : 's') + ' asked, ' + adds + ' basket add' + (adds === 1 ? '' : 's') + ' by the bot, ' + quotes + ' sent to the quote form.');
  if (rates.length) { lines.push('RATINGS: ' + (rates.length - downs.length) + ' up, ' + downs.length + ' down.' + (downs.length ? ' Thumbs-down:' : '')); downs.slice(0, 10).forEach(function (r) { lines.push('  - Q: ' + String(r[3]).slice(0, 90) + '  |  A: ' + String(r[4]).slice(0, 90)); }); }   // v34
  // v38: the bot report Shane asked for - what it answered on the phone, and every answer that fell back to 'call us' (= facts to add)
  var inst = chats.filter(function (r) { return /^\[instant:/.test(String(r[3])); }).length;
  var callUs = qs.filter(function (x) { return /734 460 3845|quoted per project|per project/i.test(x.a) && !/^\[instant/.test(x.a); });
  lines.push('BOT: ' + inst + ' answered instantly on the phone, ' + (chats.length - inst) + ' by Claude. ' + callUs.length + ' answer' + (callUs.length === 1 ? '' : 's') + ' fell back to call-us / per-project' + (callUs.length ? ' - each one is a fact worth adding:' : '.'));
  callUs.slice(0, 12).forEach(function (x) { lines.push('  - ' + x.q); });
  lines.push('GAME: ' + Object.keys(players).length + ' player' + (Object.keys(players).length === 1 ? '' : 's') + ' posted scores. Referrals: ' + refs + '. NDAs signed: ' + ndas + '.');
  lines.push('');
  if (qs.length) { lines.push('WHAT PEOPLE ASKED THE BOT (newest first) - anything it fumbled belongs in chat-facts.txt:'); qs.slice(-30).reverse().forEach(function (x) { lines.push('  Q: ' + x.q); lines.push('     A: ' + x.a); }); }
  else lines.push('No chat questions this week.');
  lines.push('');
  lines.push('Console: https://thestickytrap.app/console/  -  Sheet: ' + ss.getUrl());
  var digestTo = ALERTS_OWNER_ONLY ? alertTo_() : (String(PROP.getProperty('DIGEST_TO') || '').trim() || SHOP_EMAIL);   // Shane 2026-09-09: digest to the shop inbox only (Erin stays on the nudges via NUDGE_TO); set DIGEST_TO to widen it later
  GmailApp.sendEmail(digestTo, 'Sticky Trap app - week in review', lines.join('\n'), { name: 'The Sticky Trap app' });
  try { archiveReport_('Weekly report', lines.join('\n')); } catch (e) { mailErr_(e); }   // v39: dated copy in Drive + a row in the reports tab
  return lines.length;
}
// Run ONCE from the editor: hourly stale-order nudge + Monday 7 am digest.
/* ---------- v39 (Shane 2026-09-15): every report also lands in Drive folder 'Sticky Trap - Reports' as a dated file, and in a 'reports' tab ---------- */
function smsOptin_(b) {   // v42: /sms/ opt-in page - records consent (optins tab), attaches the phone + 'both' to any order under that email, tells the shop
  var name = String(b.name || '').trim().slice(0, 80), email = String(b.email || '').trim().toLowerCase().slice(0, 120), phone = normPhone_(b.phone);
  if (!emailOk_(email) || !phone) return { ok: false, error: 'Enter a valid email and a 10-digit mobile number.' };
  if (!throttle_('optin:' + email)) return { ok: false, error: 'rate_limited' };
  var ss = ss_(), sh = ss.getSheetByName('optins');
  if (!sh) { sh = ss.insertSheet('optins'); sh.appendRow(['ts', 'name', 'email', 'phone', 'page', 'orders_updated']); }
  var osh = ordersSheet_(), rows = osh.getDataRange().getValues(), hit = 0;
  for (var i = 1; i < rows.length; i++) { if (String(rows[i][ORDER_COLS.indexOf('email')]).trim().toLowerCase() === email) {
    osh.getRange(i + 1, ORDER_COLS.indexOf('phone') + 1).setValue(phone); osh.getRange(i + 1, ORDER_COLS.indexOf('notify') + 1).setValue('both'); hit++; } }
  sh.appendRow([new Date(), name, email, phone, String(b.page || '').slice(0, 200), hit]);
  try { GmailApp.sendEmail(notifyTo_(), 'SMS opt-in: ' + name + ' ' + phone, name + ' (' + email + ') opted in to order texts at ' + phone + ' via ' + (b.page || '/sms/') + '. Orders updated: ' + hit + '.', { name: 'Sticky Trap App' }); } catch (e) { mailErr_(e); }
  return { ok: true, phone: phone, orders_updated: hit };
}
// ---- Order-update PUSH via Firebase Cloud Messaging (v44, 2026-09-15; replaces Twilio texts). Sheet 'push': one row per device token. ----
var PUSH_COLS = ['token', 'code', 'email', 'ua', 'standalone', 'active', 'ts', 'last_sent', 'fails'];
function pushSheet_() { var ss = ss_(), sh = ss.getSheetByName('push'); if (!sh) { sh = ss.insertSheet('push'); sh.appendRow(PUSH_COLS); } return sh; }
function pushRows_() { var sh = pushSheet_(), v = sh.getDataRange().getValues(), out = []; for (var i = 1; i < v.length; i++) { var o = {}; PUSH_COLS.forEach(function (c, k) { o[c] = v[i][k]; }); o._i = i + 1; out.push(o); } return out; }
function pushSub_(b) {
  var tok = String(b.token || '').trim(); if (tok.length < 20 || tok.length > 400) return { ok: false, error: 'bad_token' };
  var code = String(b.code || '').trim().toUpperCase(), email = String(b.email || '').trim().toLowerCase().slice(0, 120);
  if (code) { var f = findOrder_(ordersSheet_(), code); if (!f || String(b.order_token || '') !== String(f.o.token)) code = ''; else if (!email) email = String(f.o.email || '').toLowerCase(); }
  var sh = pushSheet_(), rows = pushRows_(), now = new Date();
  for (var i = 0; i < rows.length; i++) if (rows[i].token === tok) {
    sh.getRange(rows[i]._i, 1, 1, PUSH_COLS.length).setValues([[tok, code || rows[i].code, email || rows[i].email, String(b.ua || '').slice(0, 120), !!b.standalone, true, rows[i].ts || now, rows[i].last_sent || '', 0]]);
    return { ok: true, updated: true };
  }
  sh.appendRow([tok, code, email, String(b.ua || '').slice(0, 120), !!b.standalone, true, now, '', 0]);
  return { ok: true };
}
function pushUnsub_(b) { var tok = String(b.token || '').trim(), sh = pushSheet_(); pushRows_().forEach(function (r) { if (r.token === tok) sh.getRange(r._i, PUSH_COLS.indexOf('active') + 1).setValue(false); }); return { ok: true }; }
function pushTargets_(o) {   // devices for this order: linked by code first, then by the order's email
  var em = String(o.email || '').trim().toLowerCase(), code = String(o.code || '').toUpperCase();
  return pushRows_().filter(function (r) { return r.active === true && (r.code === code || (em && r.email === em)); });
}
function fcmToken_() {   // OAuth2 access token from the service account, cached ~50 min
  var c = CacheService.getScriptCache(), hit = c.get('fcm_at'); if (hit) return hit;
  var email = PROP.getProperty('FCM_CLIENT_EMAIL'), key = String(PROP.getProperty('FCM_PRIVATE_KEY') || '').replace(/\\n/g, '\n');
  if (!email || !key) throw new Error('FCM props missing');
  var now = Math.floor(Date.now() / 1000), hdr = Utilities.base64EncodeWebSafe(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).replace(/=+$/, '');
  var claim = Utilities.base64EncodeWebSafe(JSON.stringify({ iss: email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })).replace(/=+$/, '');
  var sig = Utilities.base64EncodeWebSafe(Utilities.computeRsaSha256Signature(hdr + '.' + claim, key)).replace(/=+$/, '');
  var r = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', { method: 'post', payload: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: hdr + '.' + claim + '.' + sig }, muteHttpExceptions: true });
  var j = JSON.parse(r.getContentText()); if (!j.access_token) throw new Error('FCM auth ' + r.getContentText().slice(0, 120));
  c.put('fcm_at', j.access_token, 3000); return j.access_token;
}
function pushOrder_(o, title, body) {   // fire-and-forget; dead tokens are switched off after an UNREGISTERED / 404
  var t = pushTargets_(o); if (!t.length) return 0;
  var at, sent = 0; try { at = fcmToken_(); } catch (e) { return 0; }
  var url = trackUrl_(o), sh = pushSheet_();
  t.forEach(function (r) {
    var msg = { message: { token: r.token, notification: { title: title, body: body }, data: { url: url, code: String(o.code) },
      webpush: { headers: { Urgency: 'high', TTL: '86400' }, fcm_options: { link: url }, notification: { icon: 'https://thestickytrap.app/icons/icon-192.png', tag: 'order-' + o.code } } } };
    var res = UrlFetchApp.fetch('https://fcm.googleapis.com/v1/projects/' + PROP.getProperty('FCM_PROJECT_ID') + '/messages:send', { method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + at }, payload: JSON.stringify(msg), muteHttpExceptions: true });
    var code = res.getResponseCode();
    if (code === 200) { sent++; sh.getRange(r._i, PUSH_COLS.indexOf('last_sent') + 1).setValue(new Date()); }
    else if (code === 404 || /UNREGISTERED|NOT_FOUND/.test(res.getContentText())) sh.getRange(r._i, PUSH_COLS.indexOf('active') + 1).setValue(false);
    else { var fails = (+r.fails || 0) + 1; sh.getRange(r._i, PUSH_COLS.indexOf('fails') + 1).setValue(fails); if (fails >= 5) sh.getRange(r._i, PUSH_COLS.indexOf('active') + 1).setValue(false); }
  });
  return sent;
}

// v76 2026-11-18 (Shane via Meetings/Plaud + App handoff): post-order survey from thestickytrap.app/survey/?r=<stars>&o=<invoice>.
// One row per answer in tab 'Client Survey' (chat store). Same invoice + same answer within 10 min = no new row; global cap per minute.
// Low score (No, or 3 stars or fewer): Monday update on that invoice's Orders Tracking line, real @Tanda + @Erin mentions, status line first.
var SURVEY_COLS = ['date', 'invoice', 'client', 'contact', 'happy', 'stars', 'comment', 'monday'];
var SURVEY_TAG = [{ id: '79088220', type: 'User' }, { id: '99281761', type: 'User' }, { id: '72735221', type: 'User' }];   // Tanda, Erin Pipkens, Shane (The Sticky Trap) - v77
var SURVEY_CLIENTS = '18432055732';   // Clients board
function surveySheet_() { var ss = ss_(), sh = ss.getSheetByName('Client Survey'); if (!sh) { sh = ss.insertSheet('Client Survey'); sh.appendRow(SURVEY_COLS); sh.setFrozenRows(1); }
  if (String(sh.getRange(1, 3).getValue()) !== 'client') { sh.insertColumnAfter(2); sh.getRange(1, 3).setValue('client'); }   // v78: client name as it appears on the invoice
  if (String(sh.getRange(1, 4).getValue()) !== 'contact') { sh.insertColumnAfter(3); sh.getRange(1, 4).setValue('contact'); }   // v79: the person
  return sh; }
function surveyContact_(o) {   // v79: person on the order, from the tracker store
  var out = '';
  if (o) try { var ss = ss_(); ['orders', 'orders_archive'].forEach(function (n) { var sh = ss.getSheetByName(n), f = !out && sh && findOrder_(sh, o); if (f) out = String(f.o.name || ''); }); } catch (e) {}
  return out;
}
// v78 2026-11-24 (Shane): the Monday line's invoice column reads '<Client> NNN-XX' exactly like the invoice; archived line -> tracker store
function surveyClient_(o) {
  if (!o) return '';
  try {
    var d = csMon_('query ($b: [ID!], $c: ID!, $v: CompareValue!) { boards(ids:$b){ items_page(limit:10, query_params:{rules:[{column_id:$c, compare_value:$v, operator:contains_text}]}){ items{ column_values(ids:["' + CS_COL.inv + '"]){ text } } } } }', { b: [CS_BOARD], c: CS_COL.inv, v: o });
    var its = ((((d.data || {}).boards || [{}])[0] || {}).items_page || {}).items || [];
    for (var i = 0; i < its.length; i++) {
      var t = String(((its[i].column_values || [])[0] || {}).text || '').trim(), u = t.toUpperCase();
      if (u.length > o.length + 1 && u.slice(-(o.length + 1)) === ' ' + o) return t.slice(0, -(o.length + 1)).trim();
    }
  } catch (e) {}
  try {
    var ss = ss_(), n = ['orders', 'orders_archive'];
    for (var k = 0; k < n.length; k++) { var sh = ss.getSheetByName(n[k]), f = sh && findOrder_(sh, o); if (f && f.o.company) return String(f.o.company); }
  } catch (e) {}
  return '';
}
function surveyIn_(b) {
  var happy = String(b.happy || '').toLowerCase(), stars = Number(b.stars), o = String(b.o == null ? '' : b.o).trim();
  if (happy !== 'yes' && happy !== 'no') return { ok: false, error: 'bad_happy' };
  if (!(stars >= 1 && stars <= 5 && Math.floor(stars) === stars)) return { ok: false, error: 'bad_stars' };
  if (!/^[A-Za-z0-9-]{0,24}$/.test(o)) return { ok: false, error: 'bad_invoice' };
  o = o.toUpperCase();
  var msg = String(b.msg || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, 2000);
  var minute = 'sv:min:' + Math.floor(Date.now() / 60000), n = +(CACHE.get(minute) || 0) + 1;
  CACHE.put(minute, String(n), 120);
  if (n > (+PROP.getProperty('SURVEY_PER_MIN') || 20)) return { ok: false, error: 'rate_limited' };
  var dk = 'sv:' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, o + '|' + happy + '|' + stars + '|' + msg)).slice(0, 22);
  if (CACHE.get(dk)) return { ok: true, dup: true };   // the client already saw ok for this exact answer
  var lock = LockService.getScriptLock(); lock.waitLock(10000);
  var sh, row;
  try {
    sh = surveySheet_(); sh.appendRow([new Date(), o, '', '', happy === 'yes' ? 'Yes' : 'No', stars, /^[=+\-@]/.test(msg) ? "'" + msg : msg, '']); row = sh.getLastRow();
  } finally { lock.releaseLock(); }
  CACHE.put(dk, '1', 600);   // only after the row is written, so a failed write can be retried
  try { var cl = surveyClient_(o); if (cl) sh.getRange(row, SURVEY_COLS.indexOf('client') + 1).setValue(cl); var pn = surveyContact_(o); if (pn) sh.getRange(row, SURVEY_COLS.indexOf('contact') + 1).setValue(pn); } catch (e) {}
  if (happy === 'no' || stars <= 3) {
    var res = '';
    try { res = surveyMonday_(o, happy, stars, msg); } catch (e) { res = 'ERR ' + String(e).slice(0, 150); }
    try { sh.getRange(row, SURVEY_COLS.indexOf('monday') + 1).setValue(res); } catch (e) {}
  }
  return { ok: true };
}
function surveyEsc_(t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>'); }
function surveyMonday_(o, happy, stars, msg) {   // v77: order line (even if found via the tracker), archived -> client's Clients row, else owner email
  if (!PROP.getProperty('MONDAY_TOKEN')) return 'no token';
  var item = '', company = '', where = 'order';
  if (o) {
    try {   // the tracker store knows the code's Monday line + company, archived lines included
      var ss = ss_();
      ['orders', 'orders_archive'].forEach(function (n) {
        if (item) return; var sh = ss.getSheetByName(n); if (!sh) return;
        var f = findOrder_(sh, o); if (f) { item = String(f.o.monday_item || ''); company = String(f.o.company || f.o.name || ''); }
      });
    } catch (e) {}
    if (!item) {   // the link carries the bare code (NNN-XX); the line's invoice column reads '<Client> NNN-XX' -> contains, then exact code match
      var d = csMon_('query ($b: [ID!], $c: ID!, $v: CompareValue!) { boards(ids:$b){ items_page(limit:10, query_params:{rules:[{column_id:$c, compare_value:$v, operator:contains_text}]}){ items{ id name column_values(ids:["' + CS_COL.inv + '"]){ text } } } } }', { b: [CS_BOARD], c: CS_COL.inv, v: o });
      var its = ((((d.data || {}).boards || [{}])[0] || {}).items_page || {}).items || [];
      var re = new RegExp('(^|[^A-Z0-9])' + o.replace(/-/g, '\\-') + '($|[^A-Z0-9])', 'i');
      its = its.filter(function (x) { return re.test(((x.column_values || [])[0] || {}).text || ''); });
      if (its.length) { item = its[0].id; if (!company) company = String(its[0].name || '').replace(new RegExp('\\s*' + o.replace(/-/g, '\\-') + '.*$', 'i'), ''); }
    }
    if (item) {   // archived / deleted line: nobody reads it -> the client's row on Clients
      var st = csMon_('{ items(ids:[' + item + ']){ state } }');
      var stt = ((((st.data || {}).items) || [])[0] || {}).state;
      if (stt !== 'active') { item = ''; }
    }
    if (!item && company) { item = surveyClientRow_(company); if (item) where = 'client'; }
  }
  var e = surveyEsc_;
  var body = '<p><b>Not an order - client survey: ' + (happy === 'yes' ? 'happy' : 'NOT happy') + ', ' + stars + ' of 5 stars.</b></p>'
    + '<h2>' + e(o ? (company ? company + ' ' : '') + o : 'Survey (no invoice on the link)') + '</h2>'
    + '<p>- Happy: ' + (happy === 'yes' ? 'Yes' : 'No') + '</p><p>- Stars: ' + stars + ' of 5</p>'
    + '<p>- Comment: ' + (msg ? e(msg) : '(none)') + '</p>'
    + (where === 'client' ? '<p>- The order line is archived, so this is on the client row.</p>' : '')
    + '<p><b>Follow-up needed:</b> reach out to the client and start the conversation.</p>'
    + '<p>- Reply in this thread: who reached out, when, how (call / text / email), what they said, what we are doing about it.</p>';
  if (!item) {   // nowhere on Monday: owner inbox (alerts policy) so it is never lost
    try { GmailApp.sendEmail(notifyTo_(), 'LOW SURVEY - ' + (o || 'no invoice') + ' - ' + stars + ' stars', body.replace(/<\/p>|<\/h2>/g, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') + '\nNo Monday line or client row found. For Tanda + Erin.', { name: 'Sticky Trap App' }); } catch (x) { mailErr_(x); }
    return 'no line - emailed';
  }
  var r = UrlFetchApp.fetch('https://api.monday.com/v2', { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: PROP.getProperty('MONDAY_TOKEN'), 'API-Version': '2025-10' },
    payload: JSON.stringify({ query: 'mutation ($i: ID!, $t: String!, $m: [UpdateMention]) { create_update(item_id:$i, body:$t, mentions_list:$m){ id } }', variables: { i: String(item), t: body, m: SURVEY_TAG } }) });
  var j = JSON.parse(r.getContentText()); if (j.errors || j.error_message) throw new Error('Monday: ' + JSON.stringify(j.errors || j.error_message).slice(0, 150));
  return 'posted ' + where + ' ' + item;
}
function surveyClientRow_(company) {   // same matching as orders_board.find_client: exact, then whole-word contains, shortest name
  var norm = function (x) { return String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); };
  var want = norm(company); if (!want) return '';
  var d = csMon_('{ boards(ids:[' + SURVEY_CLIENTS + ']){ items_page(limit:500){ items{ id name } } } }');
  var rows = ((((d.data || {}).boards || [{}])[0] || {}).items_page || {}).items || [];
  var ex = rows.filter(function (r) { return norm(r.name) === want; }); if (ex.length) return ex[0].id;
  var w = function (a, b) { return !!a && new RegExp('(^| )' + a + '( |$)').test(b); };   // norm() leaves only [a-z0-9 ], nothing to escape
  var part = rows.filter(function (r) { var n = norm(r.name); return w(want, n) || w(n, want); }).sort(function (a, b) { return a.name.length - b.name.length; });
  return part.length ? part[0].id : '';
}
// v77: PC-side monthly summary (survey_report.py) reads the rows back - PIN only
function surveyRows_(b) {
  if (!pinOk_(b.pin)) return { ok: false, error: 'denied' };
  if (!ss_().getSheetByName('Client Survey')) return { ok: true, rows: [] };
  var sh = surveySheet_(), v = sh.getDataRange().getValues().slice(1), dropped = 0;
  if (b.drop_tests === true) {   // v79: only our own test rows
    for (var i = v.length - 1; i >= 0; i--) if (/^(claude test|test from app session)/i.test(String(v[i][6] || ''))) { sh.deleteRow(i + 2); v.splice(i, 1); dropped++; }
  }
  if (b.contacts) v.forEach(function (r, i) { var c = b.contacts[String(r[1])]; if (c) { r[3] = String(c).slice(0, 80); sh.getRange(i + 2, 4).setValue(r[3]); } });   // PC sends the name on the invoice
  v.forEach(function (r, i) { if (r[1] && !r[3]) { r[3] = surveyContact_(String(r[1])); if (r[3]) sh.getRange(i + 2, 4).setValue(r[3]); } });
  v.forEach(function (r, i) { if (r[1] && !r[2]) { r[2] = surveyClient_(String(r[1])); if (r[2]) sh.getRange(i + 2, 3).setValue(r[2]); } });   // v78: fill any blank client
  return { ok: true, dropped: dropped, rows: v.map(function (r) { return { date: r[0] instanceof Date ? r[0].toISOString() : String(r[0]), invoice: String(r[1]), client: String(r[2] || ''), contact: String(r[3] || ''), happy: String(r[4]), stars: Number(r[5]) || 0, comment: String(r[6] || ''), monday: String(r[7] || '') }; }) };
}

// v44: 'How did we do?' - customer thumbs on a completed order. Down votes with a note email the shop so someone calls.
function orderRate_(b) {
  var sh = ordersSheet_(), f = findOrder_(sh, b.code); if (!f) return { ok: false, error: 'not_found' };
  var o = f.o; if (String(b.token || '') !== String(o.token)) return { ok: false, error: 'bad_token' };
  var r = String(b.rating || '').toLowerCase(); if (r !== 'up' && r !== 'down') return { ok: false, error: 'bad_rating' };
  var note = String(b.note || '').trim().slice(0, 400), now = new Date(), hist = []; try { hist = JSON.parse(o.history || '[]'); } catch (e) {}
  hist.push({ stage: o.stage, ts: now.getTime(), note: 'Rated ' + (r === 'up' ? 'thumbs up' : 'thumbs down') + (note ? ': ' + note : '') });
  sh.getRange(f.i, ORDER_COLS.indexOf('history') + 1).setValue(JSON.stringify(hist));
  var ci = ORDER_COLS.indexOf('rating'); if (ci >= 0) sh.getRange(f.i, ci + 1).setValue(r + (note ? ' - ' + note : ''));
  if (r === 'down') { try { GmailApp.sendEmail(notifyTo_(), 'THUMBS DOWN - ' + o.code + ' (' + (o.company || o.name) + ')', (o.company || o.name) + ' rated ' + o.code + ' thumbs down.' + (note ? '\n\n"' + note + '"' : '\n\n(no note)') + '\n\nCall them: ' + (o.phone || 'no phone') + ' / ' + (o.email || '') + '\nConsole: https://thestickytrap.app/console/?o=' + encodeURIComponent(o.code), { replyTo: o.email || SHOP_EMAIL }); } catch (e) { mailErr_(e); } }
  return { ok: true, rating: r, thanked: true };
}

// ---- Awards: server-recorded points for real actions (v44, 2026-09-15). Sheet 'awards': one row per award; 'acked' flips when the phone collected it. ----
var AWARD_PTS = { verify: 500, review: 200, order: 300, ref_order: 500 };
var AWARD_COLS = ['ts', 'id', 'uid', 'handle', 'kind', 'pts', 'why', 'ref', 'acked'];
function awardsSheet_() { var ss = ss_(), sh = ss.getSheetByName('awards'); if (!sh) { sh = ss.insertSheet('awards'); sh.appendRow(AWARD_COLS); } return sh; }
function awardRows_() { var v = awardsSheet_().getDataRange().getValues(), out = []; for (var i = 1; i < v.length; i++) { var o = {}; AWARD_COLS.forEach(function (c, k) { o[c] = v[i][k]; }); o._i = i + 1; out.push(o); } return out; }
function grantAward_(uid, handle, kind, why, ref) {   // returns the award, or null when this uid already has one of a once-only kind / this ref
  var rows = awardRows_();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].uid) !== uid) continue;
    if ((kind === 'verify' || kind === 'review') && rows[i].kind === kind) return null;
    if ((kind === 'order' || kind === 'ref_order') && rows[i].kind === kind && String(rows[i].ref) === String(ref)) return null;
  }
  var id = kind + '-' + Utilities.getUuid().slice(0, 8), a = { id: id, kind: kind, pts: AWARD_PTS[kind], why: why };
  awardsSheet_().appendRow([new Date(), id, uid, handle, kind, a.pts, why, ref || '', false]);
  return a;
}
function awardIn_(b) {
  var uid = String(b.uid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40), handle = String(b.handle || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 9), kind = String(b.kind || '');
  if (!uid || !AWARD_PTS[kind] || (kind !== 'verify' && kind !== 'review')) return { ok: false, error: 'bad_kind' };
  if (!throttle_('award:' + uid)) return { ok: false, error: 'rate_limited' };
  var why = kind === 'review' ? 'Google review' : 'Verified brand';
  if (kind === 'verify') {
    var code = String(b.code || '').trim().toUpperCase(), em = String(b.email || '').trim().toLowerCase();
    var f = findOrder_(ordersSheet_(), code); if (!f || !em || em !== String(f.o.email || '').trim().toLowerCase()) return { ok: false, error: 'not_found' };
    why = 'Verified brand - ' + (f.o.company || f.o.name || code);
    try { PROP.setProperty('uid_email:' + uid, em); } catch (e) {}   // remember uid -> customer email for the order / ref_order awards
  }
  var a = grantAward_(uid, handle, kind, why, '');
  return a ? { ok: true, award: a } : { ok: true, dup: true };
}
function awardsList_(p) {
  var uid = String(p.uid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40); if (!uid) return { ok: false, error: 'bad_uid' };
  var rows = awardRows_().filter(function (r) { return String(r.uid) === uid; });
  var pending = rows.filter(function (r) { return !(r.acked === true || String(r.acked) === 'true'); }).map(function (r) { return { id: r.id, kind: r.kind, pts: +r.pts, why: r.why }; });
  return { ok: true, awards: pending, done: { verify: rows.some(function (r) { return r.kind === 'verify'; }), review: rows.some(function (r) { return r.kind === 'review'; }) } };
}
function awardsAck_(b) {
  var uid = String(b.uid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40), ids = (Array.isArray(b.ids) ? b.ids : []).map(String), sh = awardsSheet_();
  awardRows_().forEach(function (r) { if (String(r.uid) === uid && ids.indexOf(String(r.id)) >= 0) sh.getRange(r._i, AWARD_COLS.indexOf('acked') + 1).setValue(true); });
  return { ok: true };
}
function awardOnShip_(o) {   // stage change to shipped/complete: +300 to the app player who placed it, +500 to their referrer the first time their brand ships
  try {
    var uid = String(o.uid || ''); if (!uid) { var em = String(o.email || '').trim().toLowerCase(); var all = PROP.getProperties(); for (var k in all) if (k.indexOf('uid_email:') === 0 && all[k] === em) { uid = k.slice(10); break; } }
    if (!uid) return;
    grantAward_(uid, '', 'order', 'Order ' + o.code + ' shipped', o.code);
    var refs = refsSheet_().getDataRange().getValues();   // [ts, referrerHandle, newUid, newHandle]
    for (var i = 1; i < refs.length; i++) if (String(refs[i][2]) === uid) {
      var refHandle = String(refs[i][1]), refUid = '';
      var sc = scoresSheet_().getDataRange().getValues(); for (var j = sc.length - 1; j >= 1; j--) if (String(sc[j][2]) === refHandle) { refUid = String(sc[j][1]); break; }
      if (refUid) grantAward_(refUid, refHandle, 'ref_order', 'Your referral ' + String(refs[i][3]) + ' shipped an order', uid);
      break;
    }
  } catch (e) {}
}

/* ---------- v46: proof images on the tracker page. Console posts the file; it lands in Drive folder 'Sticky Trap - Proofs' (anyone with the link can view) ---------- */
function proofsFolder_() {
  var name = PROP.getProperty('PROOFS_FOLDER') || 'Sticky Trap - Proofs', it = DriveApp.getFoldersByName(name);
  return it.hasNext() ? it.next() : DriveApp.createFolder(name);
}
function proofUpload_(b) {   // {pin, code, name, mime, b64, replace?} -> stores the image, appends its view URL to proof_urls (max 6), returns the list
  if (!pinOk_(b.pin)) return { ok: false, error: 'bad_pin' };
  var sh = ordersSheet_(), f = findOrder_(sh, b.code); if (!f) return { ok: false, error: 'not_found' };
  if (!b.b64) return { ok: false, error: 'no_file' };
  var mime = String(b.mime || 'image/png'), name = String(b.name || 'proof').replace(/[^\w .()-]/g, '').slice(0, 60) || 'proof';
  var blob = Utilities.newBlob(Utilities.base64Decode(String(b.b64)), mime, f.o.code + ' - ' + name);
  var file = proofsFolder_().createFile(blob);
  try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) {}
  var url = 'https://drive.google.com/uc?export=view&id=' + file.getId();
  var list = []; try { list = f.o.proof_urls ? JSON.parse(f.o.proof_urls) : []; } catch (e) { list = []; }
  if (b.replace) list = [];
  list.push(url); list = list.slice(-6);
  sh.getRange(f.i, ORDER_COLS.indexOf('proof_urls') + 1).setValue(JSON.stringify(list));
  return { ok: true, code: f.o.code, url: url, proof_urls: list };
}

function reportsFolder_() {
  var name = PROP.getProperty('REPORTS_FOLDER') || 'Sticky Trap - Reports', it = DriveApp.getFoldersByName(name);
  return it.hasNext() ? it.next() : DriveApp.createFolder(name);
}
function archiveReport_(kind, text, html) {
  var tz = Session.getScriptTimeZone(), stamp = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd'), title = stamp + ' ' + kind + (html ? '.html' : '.txt');
  var folder = reportsFolder_(), old = folder.getFilesByName(title);
  while (old.hasNext()) old.next().setTrashed(true);   // same-day re-run replaces, never duplicates
  var f = html ? folder.createFile(title, html, MimeType.HTML) : folder.createFile(title, text, MimeType.PLAIN_TEXT);
  var ss = ss_(), sh = ss.getSheetByName('reports');
  if (!sh) { sh = ss.insertSheet('reports'); sh.appendRow(['date', 'kind', 'file', 'text']); }
  sh.appendRow([new Date(), kind, f.getUrl(), String(text).slice(0, 45000)]);
  return f.getUrl();
}
function reportSend_(b) {   // v41: the Daily Pulse (and any other PC-side report) sends through here so every report is emailed AND filed
  if (!pinOk_(b.pin)) return { ok: false, error: 'bad_pin' };
  var kind = String(b.kind || 'Report').replace(/[^\w .&-]/g, '').slice(0, 40), subject = String(b.subject || kind).slice(0, 200);
  var html = b.html ? String(b.html) : '', text = b.text ? String(b.text) : html.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
  var to = String(b.to || '').trim() || alertTo_(), sent = false;
  if (!b.archive_only) { GmailApp.sendEmail(to, subject, text, html ? { htmlBody: html, name: 'The Sticky Trap' } : { name: 'The Sticky Trap' }); sent = true; }
  var url = archiveReport_(kind, text, html || '');
  return { ok: true, sent: sent, to: to, file: url };
}
function archiveTest() { Logger.log(archiveReport_('Archive test', 'Test report written ' + new Date())); }   // run once from the editor to prove the folder + scope

/* ---------- v48 (2026-09-16): timed jobs run from the PC instead of ScriptApp triggers. Triggers run as whoever installed them, and the only
   account that could install them could not open the store (hourly 'no permission' at :57). The web app itself runs as the store owner, so
   Downloads\chat_cron.py (Task Scheduler: hourly 'nudge', Monday 7:05 'week') POSTs {action:'cron', pin, job} here. Idempotent: nudgeStale_
   has its own 24 h per-order guard, rollWeek_ checks the winners sheet, the digest is keyed to the week. ---------- */
function cronRun_(b) {
  if (!pinOk_(b.pin)) return { ok: false, error: 'bad_pin' };
  var job = String(b.job || ''), t0 = Date.now(), did = [];
  if (job === 'nudge') { nudgeStale_(); did.push('nudgeStale_'); var nr = []; try { nr = nudgedReplies_(); did.push('nudgedReplies_ ' + nr.length); } catch (e) { mailErr_(e); did.push('nudgedReplies_ ERR ' + String(e).slice(0, 80)); }
    PROP.setProperty('CRON_LAST_' + job, new Date().toISOString()); return { ok: true, job: job, did: did, nudged: nr, ms: Date.now() - t0 }; }
  else if (job === 'week') {
    try { rollWeek_(); did.push('rollWeek_'); } catch (e) { mailErr_(e); did.push('rollWeek_ ERR ' + String(e).slice(0, 80)); }
    var wk = weekOfDay_(Math.floor(Date.now() / 864e5));   // keyed to the week the job RUNS in: one digest per week, whatever day it is asked
    if (PROP.getProperty('CRON_DIGEST_WEEK') === wk && !b.force) did.push('weeklyDigest_ already sent for ' + wk);
    else { weeklyDigest_(); PROP.setProperty('CRON_DIGEST_WEEK', wk); did.push('weeklyDigest_'); }
  }
  else return { ok: false, error: 'bad_job', hint: 'nudge | week' };
  PROP.setProperty('CRON_LAST_' + job, new Date().toISOString());
  return { ok: true, job: job, did: did, ms: Date.now() - t0 };
}

/* ---------- v52: 'NUDGED <customer>' replies. Erin answers the morning 'Jobs today' email with lines like 'NUDGED Uniq' (one per line, or
   comma-separated); the hourly PC job asks for them here, marks them in the reorder nudger, and they drop off the next list. Each processed
   message is starred so it is read once. Quoted text (lines starting with '>' or after 'On ... wrote:') is ignored. ---------- */
function nudgedReplies_() {
  var out = [], threads = GmailApp.search('subject:"Jobs today" newer_than:10d -is:starred', 0, 20);
  threads.forEach(function (t) { t.getMessages().forEach(function (m) {
    if (m.isStarred()) return;
    var body = String(m.getPlainBody() || ''), lines = body.split(/\r?\n/), keep = [];
    for (var i = 0; i < lines.length; i++) { var ln = lines[i]; if (/^\s*>/.test(ln) || /^On .* wrote:\s*$/.test(ln) || /^-{2,}\s*Forwarded/i.test(ln)) break; keep.push(ln); }
    var names = [];
    keep.forEach(function (ln) { var mm = ln.match(/^\s*(?:nudged|done|contacted|texted|called)\b\s*[:\-]?\s*(.+?)\s*$/i); if (mm) mm[1].split(/\s*[,;]\s*|\s+and\s+/i).forEach(function (x) { x = x.trim(); if (x) names.push(x); }); });
    if (names.length) { names.forEach(function (nm) { out.push({ name: nm.slice(0, 60), by: String(m.getFrom()).slice(0, 80), date: m.getDate().toISOString() }); }); }
    if (names.length || /^re:/i.test(m.getSubject())) { try { m.star(); } catch (e) {} }   // reports themselves are not starred: they are the originals, never 'Re:'
  }); });
  return out;
}

function installNudges() {
  ScriptApp.getProjectTriggers().forEach(function (t) { var f = t.getHandlerFunction(); if (f === 'nudgeStale_' || f === 'weeklyDigest_') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('nudgeStale_').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('weeklyDigest_').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(7).create();
  Logger.log('installed: hourly nudgeStale_ + Monday 7am weeklyDigest_');
}

/* ---------- editor helpers ---------- */
// Run this ONCE from the editor (pick it in the function dropdown, click Run) to grant the send-mail scope;
// the web app then inherits the grant and NDA copies / referral alerts start going out.
/* ---------- v27: recover from replaced stores. Run from the editor (needs the Drive scope once). ---------- */
function listChatStores() {
  // Every spreadsheet named like the store, oldest first, with row counts - so Shane can see what got split.
  var it = DriveApp.getFilesByName(STORE_NAME), out = [], cur = PROP.getProperty('CHAT_SHEET_ID');
  while (it.hasNext()) {
    var f = it.next(); if (f.isTrashed()) continue;
    var ss = SpreadsheetApp.openById(f.getId()), tabs = {};
    ss.getSheets().forEach(function (sh) { tabs[sh.getName()] = Math.max(0, sh.getLastRow() - 1); });
    out.push({ id: f.getId(), created: f.getDateCreated(), updated: f.getLastUpdated(), current: f.getId() === cur, rows: tabs, url: ss.getUrl() });
  }
  out.sort(function (a, b) { return a.created - b.created; });
  out.forEach(function (o) { Logger.log((o.current ? '* CURRENT ' : '  ') + o.id + '  created ' + o.created + '  ' + JSON.stringify(o.rows)); });
  return out;
}
function mergeChatStores() {
  // Folds every newer copy into the OLDEST store (the original), tab by tab; orders are deduped by code keeping the newest stage_ts;
  // then CHAT_SHEET_ID points at the original and the copies are renamed 'ZZ merged - ...' (never trashed). Safe to re-run.
  var stores = listChatStores();
  if (stores.length < 2) { Logger.log('nothing to merge: ' + stores.length + ' store(s)'); return 'nothing to merge'; }
  var canon = SpreadsheetApp.openById(stores[0].id), report = [];
  for (var k = 1; k < stores.length; k++) {
    var src = SpreadsheetApp.openById(stores[k].id);
    src.getSheets().forEach(function (sh) {
      var vals = sh.getDataRange().getValues(); if (vals.length < 2) return;
      var name = sh.getName(), dst = canon.getSheetByName(name);
      if (!dst) { dst = canon.insertSheet(name); dst.appendRow(vals[0]); }
      var rows = vals.slice(1).filter(function (r) { return String(r[0]) !== ''; });
      if (name === 'orders') {
        var have = dst.getDataRange().getValues(), idx = {}, ci = ORDER_COLS.indexOf('code'), ti = ORDER_COLS.indexOf('stage_ts');
        for (var i = 1; i < have.length; i++) idx[String(have[i][ci]).toUpperCase()] = i + 1;
        var add = [];
        rows.forEach(function (r) {
          var code = String(r[ci]).toUpperCase(), rowNo = idx[code];
          if (!rowNo) { add.push(r); return; }
          var oldTs = new Date(have[rowNo - 1][ti]).getTime() || 0, newTs = new Date(r[ti]).getTime() || 0;
          if (newTs > oldTs) dst.getRange(rowNo, 1, 1, r.length).setValues([r]);   // the copy moved further along - keep that
        });
        if (add.length) dst.getRange(dst.getLastRow() + 1, 1, add.length, add[0].length).setValues(add);
        report.push(name + ': +' + add.length + ' from ' + stores[k].id.slice(0, 8));
      } else {
        dst.getRange(dst.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
        report.push(name + ': +' + rows.length + ' from ' + stores[k].id.slice(0, 8));
      }
    });
    DriveApp.getFileById(stores[k].id).setName('ZZ merged - ' + STORE_NAME + ' (' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm') + ')');
  }
  PROP.setProperty('CHAT_SHEET_ID', stores[0].id);
  PROP.deleteProperty('SS_LAST_ERROR');
  var msg = 'merged ' + (stores.length - 1) + ' copies into ' + stores[0].id + ' (' + canon.getUrl() + '): ' + report.join('; ');
  Logger.log(msg); return msg;
}

function authorizeMail() {
  GmailApp.sendEmail(SHOP_EMAIL, 'Sticky Trap chat web app: mail authorized', 'The chat web app can now send signed NDA copies and referral alerts. Sent by authorizeMail() from the Apps Script editor.');
  Logger.log('mail sent to ' + SHOP_EMAIL + ' - the web app can send email now');
}
function getConfig() {
  var url = ''; try { url = ScriptApp.getService().getUrl(); } catch (e) {}
  Logger.log('KEY set: ' + !!PROP.getProperty('ANTHROPIC_API_KEY') + '\nMODEL: ' + cfg_('MODEL') + '\nKB_URL: ' + cfg_('KB_URL') +
    '\nCHATS SHEET: ' + (PROP.getProperty('CHAT_SHEET_ID') ? 'https://docs.google.com/spreadsheets/d/' + PROP.getProperty('CHAT_SHEET_ID') : '(created on first chat)') +
    '\nWEBAPP: ' + (url || '(deploy first)'));
}
function selfTest() {
  var ctx = { tab: 'menu', basket: [] };
  var r = ask_([{ role: 'user', content: 'Add 100 3" slaps, holographic, Pro finish to my basket please.' }], ctx);
  Logger.log(r.reply + '\n\nactions: ' + JSON.stringify(r.actions) + '\nusage: ' + JSON.stringify(r.usage) + '\nmodel: ' + r.model);
}

// ============================ CLOUD SYNC (10/15 Shane: 'i need a better option than to just depend on this pc') ============================
// Square (LIVE account) -> Monday Orders Tracking + the client tracker page, every 5 minutes, on Google's servers - so a Square
// invoice that is SENT or PAID moves its Monday line (and tags the team) even when the office PC is off. The PC still does
// everything else when it is on (PDFs, the production sheet, the spec); both sides are idempotent - a status only ever moves UP
// the ladder, a parked line is left alone, and a tag / 'Square: invoice ... PAID' note is never posted twice (the PC checks
// the line's notes before posting the same one).
// Switch: Script Property CLOUD_SYNC = on. Needs SQUARE_PROD_TOKEN (the live Square access token - Shane pastes it) and the
// existing MONDAY_TOKEN. Run installCloudSync() once from the editor to add the 5-minute trigger.
var CS_LOC = 'LPAMHTH1C744Q', CS_BOARD = '18432057432', CS_ACTIVE = 'topics';
var CS_COL = { status: 'color_mm7d8nsf', inv: 'text_mm7eagp2', odate: 'date_mm7ey3mb', due: 'date_mm7e6sx1', total: 'numeric_mm7db5dk', job: 'color_mm7daw9t', notes: 'text_mm7dpvta' };
var CS_LADDER = ['Order received', 'Invoice sent', 'Paid', 'Art in progress', 'Proof sent', 'Changes requested', 'Proof approved', 'In production', 'Ready for pickup', 'Shipped', 'Completed'];
var CS_PARKED = ['On hold', 'Need art', 'Waiting on client', 'Cancelled', 'Completed', 'Complete', 'Done', 'In Progress', 'Pending', 'Test printed'];   // 10/19 Shane: never overwrite the team's own labels
var CS_SENT = ['UNPAID', 'SCHEDULED', 'PARTIALLY_PAID', 'PAYMENT_PENDING', 'PAID'];
var CS_DESIGN = ['79088220', '98246598'], CS_PRINT = ['117396242'];   // Tanda + Kyle / Payton (tracker-config DESIGN/PRINT_TAG_USERS)

function installCloudSync() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'cloudSync') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('cloudSync').timeBased().everyMinutes(5).create();
  Logger.log('cloudSync trigger: every 5 minutes. Set Script Property CLOUD_SYNC=on to start it.');
}

function csSq_(path, method, body) {
  var r = UrlFetchApp.fetch('https://connect.squareup.com' + path, { method: method || 'get', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + PROP.getProperty('SQUARE_PROD_TOKEN'), 'Square-Version': '2024-10-17' }, payload: body ? JSON.stringify(body) : undefined });
  if (r.getResponseCode() >= 300) throw new Error('Square ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText());
}
function csMon_(q, v) {   // its own Monday call: not paused by MONDAY_HOLD (that switch is for the chat bot's leads)
  var r = UrlFetchApp.fetch('https://api.monday.com/v2', { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: PROP.getProperty('MONDAY_TOKEN'), 'API-Version': '2024-10' }, payload: JSON.stringify({ query: q, variables: v || {} }) });
  var j = JSON.parse(r.getContentText()); if (j.errors || j.error_message) throw new Error('Monday: ' + JSON.stringify(j.errors || j.error_message).slice(0, 200));
  return j;
}
function csCode_(iv) {
  var num = String(iv.invoice_number || iv.title || '').trim().toUpperCase(), m = num.match(/\b(\d{3}-[A-Z0-9]{2,4})\b/);
  return m ? m[1] : ('SQ-' + num.replace(/[^A-Z0-9]+/g, '').slice(0, 12));
}
function csRung_(l) { return CS_LADDER.indexOf(l); }
function csNotes_(id) {
  var d = csMon_('{ items(ids:[' + id + ']){ updates(limit:25){ text_body } } }');
  return ((((d.data || d).items || [])[0] || {}).updates || []).map(function (u) { return u.text_body || ''; }).join('\n');
}
function csPost_(id, html, already) {   // never the same note twice (the PC checks the same way)
  var plain = html.replace(/<[^>]+>/g, '');
  if (already.indexOf(plain.slice(0, 60)) >= 0) return false;
  csMon_('mutation ($i: ID!, $b: String!) { create_update(item_id:$i, body:$b){ id } }', { i: String(id), b: html }); return true;
}
function csTag_(id, users, text, already) {
  if (!/^on$/i.test(PROP.getProperty('AUTO_TAGS') || '')) return 'auto tags off';   // 10/16 Tanda: her Monday automations tag the team (Script Property AUTO_TAGS=on restores ours)
  var names = { '79088220': 'Tanda', '98246598': 'Kyle Scott', '117396242': 'Payton' };
  var head = text.replace(/<[^>]+>/g, '').split(' - ')[0];
  if (already.indexOf(head) >= 0) return 'already tagged';
  var tags = users.map(function (u) { return '<a class="user_mention_editor router" href="https://thestickytraps-team.monday.com/users/' + u + '" data-mention-type="User" data-mention-id="' + u + '">@' + (names[u] || u) + '</a>'; }).join(' ');
  csMon_('mutation ($i: ID!, $b: String!) { create_update(item_id:$i, body:$b){ id } }', { i: String(id), b: tags + ' ' + text });
  users.forEach(function (u) { try { csMon_('mutation ($u: ID!, $t: ID!, $x: String!) { create_notification(user_id:$u, target_id:$t, text:$x, target_type: Project){ text } }', { u: u, t: String(id), x: text.replace(/<[^>]+>/g, '').slice(0, 250) }); } catch (e) {} });
  return 'tagged ' + users.map(function (u) { return names[u] || u; }).join(', ');
}
function csJobType_(names) {   // square_spec.job_type_of: no pre-press + no design = Reprint
  var des = names.some(function (n) { return /design|art\b|artwork|illustrat|vector/i.test(n); });
  var pre = names.some(function (n) { return /pre.?press|set.?up/i.test(n); });
  return des ? 'Print and design' : (pre ? 'Print' : 'Reprint');
}

function cloudSync() {
  if (!/^on$/i.test(PROP.getProperty('CLOUD_SYNC') || '') || !PROP.getProperty('SQUARE_PROD_TOKEN') || !PROP.getProperty('MONDAY_TOKEN')) return;
  var lock = LockService.getScriptLock(); if (!lock.tryLock(5000)) return;
  try {
    var st = JSON.parse(PROP.getProperty('CS_STATE') || 'null'), first = !st; st = st || {};
    var invs = (csSq_('/v2/invoices/search', 'post', { query: { filter: { location_ids: [CS_LOC] }, sort: { field: 'INVOICE_SORT_DATE', order: 'DESC' } }, limit: 50 }).invoices) || [];
    var work = [];
    invs.forEach(function (iv) {
      if (CS_SENT.indexOf(iv.status) < 0) return;
      var want = iv.status === 'PAID' ? 'p' : 's', had = st[iv.id] || '';
      if (had.indexOf(want) >= 0) return;
      if (first) { st[iv.id] = 's' + (want === 'p' ? 'p' : ''); return; }   // first run: remember today's state, act on nothing old
      work.push(iv);
    });
    if (work.length) {
      var items = ((csMon_('{ boards(ids:[' + CS_BOARD + ']){ items_page(limit:500){ items{ id name group{ id title } column_values(ids:["' + CS_COL.status + '","' + CS_COL.inv + '","' + CS_COL.job + '"]){ id text } } } } }').data || {}).boards || [{}])[0].items_page.items;
      work.forEach(function (iv) {
        try { if (csOne_(iv, items) !== 'wait') st[iv.id] = 's' + (iv.status === 'PAID' ? 'p' : ''); }
        catch (e) { Logger.log('cloudSync ' + (iv.invoice_number || iv.id) + ': ' + e); }
      });
    }
    var keys = Object.keys(st); if (keys.length > 120) keys.slice(0, keys.length - 120).forEach(function (k) { delete st[k]; });
    PROP.setProperty('CS_STATE', JSON.stringify(st)); PROP.setProperty('CS_LAST', new Date().toISOString() + ' ' + work.length + ' change(s)');
  } finally { lock.releaseLock(); }
}

function csOne_(iv, items) {
  var code = csCode_(iv), num = iv.invoice_number || code, paid = iv.status === 'PAID', target = paid ? 'Paid' : 'Invoice sent';
  var line = null;
  items.forEach(function (it) {
    if ((it.group || {}).title === 'Bot proposals') return;
    var inv = ''; it.column_values.forEach(function (c) { if (c.id === CS_COL.inv) inv = c.text || ''; });
    var hay = (inv + ' ' + it.name).toUpperCase();
    if (new RegExp('(^|[^A-Z0-9])' + code.replace(/[-]/g, '\\-') + '([^A-Z0-9]|$)').test(hay) && (!line || (it.group || {}).id === CS_ACTIVE)) line = it;
  });
  var due = iv.sale_or_service_date || '';
  if (!line) {   // made in Square while the PC was off - a basic line now; the PC adds the files + production sheet later
    var age = Date.now() - new Date(iv.updated_at || iv.created_at || 0).getTime();   // 11/3: PC + cloud both made a line 1 s apart
    if (age < 10 * 60 * 1000) return 'wait';   // give the PC 10 min to make it; still no line next run = PC is off
    var o = iv.order_id ? (csSq_('/v2/orders/' + iv.order_id).order || {}) : {};
    var names = (o.line_items || []).map(function (l) { return l.name || ''; });
    var cid = (iv.primary_recipient || {}).customer_id, cu = cid ? (csSq_('/v2/customers/' + cid).customer || {}) : {};
    var company = (cu.company_name || ((cu.given_name || '') + ' ' + (cu.family_name || ''))).replace(/\s*\([^)]*\)\s*$/, '').trim();
    var amt = 0; (iv.payment_requests || []).forEach(function (p) { amt += Number(((p.computed_amount_money || {}).amount) || 0); });
    var cv = {}; cv[CS_COL.status] = { label: target }; cv[CS_COL.inv] = String(num).replace(/\s+R\d+$/, ''); cv[CS_COL.total] = String(amt / 100);
    cv[CS_COL.job] = { label: csJobType_(names) }; if (due) cv[CS_COL.due] = { date: due }; cv[CS_COL.odate] = { date: String(iv.created_at || '').slice(0, 10) };
    cv[CS_COL.notes] = 'Made by the cloud sync (office PC was off)';
    var nm = /^[A-Za-z]/.test(String(num)) ? String(num).replace(/\s+R\d+$/, '') : ((company || 'Square') + ' ' + code);
    var made = csMon_('mutation ($b: ID!, $g: String!, $n: String!, $c: JSON!) { create_item(board_id:$b, group_id:$g, item_name:$n, column_values:$c, create_labels_if_missing:true){ id } }',
                      { b: CS_BOARD, g: CS_ACTIVE, n: nm, c: JSON.stringify(cv) });
    var nid = (((made.data || made).create_item) || {}).id;
    csPost_(nid, '<b>Made in Square: ' + num + '</b> - the office PC was off, so this line came from the cloud sync. The production sheet and PDFs are added when the PC is back on.' +
            (names.length ? '<ul>' + names.map(function (n) { return '<li>' + n + '</li>'; }).join('') + '</ul>' : ''), '');
    line = { id: nid, name: nm, column_values: [{ id: CS_COL.status, text: '' }, { id: CS_COL.job, text: csJobType_(names) }, { id: CS_COL.inv, text: num }] };
  }
  var cur = '', job = '';
  line.column_values.forEach(function (c) { if (c.id === CS_COL.status) cur = c.text || ''; if (c.id === CS_COL.job) job = c.text || ''; });
  var notes = csNotes_(line.id);
  var lift = paid && cur === 'Waiting on client';   // 10/14: the payment IS what we were waiting on
  var moved = false;
  if ((CS_PARKED.indexOf(cur) < 0 || lift) && csRung_(cur) < csRung_(target)) {
    csMon_('mutation ($b: ID!, $i: ID!, $c: JSON!) { change_multiple_column_values(board_id:$b, item_id:$i, column_values:$c){ id } }',
           { b: CS_BOARD, i: String(line.id), c: JSON.stringify((function () { var x = {}; x[CS_COL.status] = { label: target }; return x; })()) });
    moved = true;
  }
  csPost_(line.id, 'Square: invoice ' + num + ' ' + (paid ? 'PAID' : 'sent') + (iv.public_url ? ' - ' + iv.public_url : ''), notes);
  if (moved && paid) {   // the stage tag (stage_tags.on_stage): reprint -> Payton only, else design
    var dd = due ? due.slice(5).replace('-', '/') : '?';
    if (job === 'Reprint') csTag_(line.id, CS_PRINT, '<b>Ready to print: ' + num + '</b> - due ' + dd + '. Reprint, no changes - the production sheet is in Files.', notes);
    else csTag_(line.id, CS_DESIGN, '<b>Paid: ' + num + '</b> - due ' + dd + '. Start the art' + (/design/i.test(job) ? '' : ' / file check') + '.', notes);
  }
  try {   // the client's tracker page - same backend, silent (client mail is off), only forward
    orderStage_({ pin: consolePin_(), code: code, stage: paid ? 'deposit' : 'quoted', silent: true, only_forward: true, note: 'cloud sync' });
  } catch (e) {}
}
