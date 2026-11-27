# AdsTube Site Assistant

A chat assistant for adstube.in that answers **only from this website's own pages**: plans and prices, how to buy, payment methods, policies, contact details and where things are in the menus. It works in English, Hindi and Hinglish, and handles common spelling mistakes.

## Why it is built this way

The site is static HTML on **GoDaddy Windows hosting (Plesk / IIS)**. That hosting can't reliably run Node and has no database. So:

| Decision | Reason |
|---|---|
| The knowledge base is built **on your PC** with Node and uploaded as one file, `ai/kb.json` | No server code, database or cron job needed on GoDaddy. |
| Search and answering run **in the visitor's browser** (`ai/engine.js`) | Works on any static host. Fast (under 3 ms per answer). Costs nothing per question. |
| Answers are **extracted from the site, not generated** by an LLM | The assistant cannot invent facts: every sentence, price and link comes from `kb.json`. No API key is needed or exposed. |
| Prices are **re-checked live** on each price answer | The widget fetches the plan page and confirms the price is still there. If it isn't, the answer says so. |

Trade-off: answers are less conversational than an LLM's. You can add an LLM later through a small server-side proxy (PHP works on your plan) that keeps the API key on the server. If you do, keep `validateResponse()` as the final check on its output.

## How a question is answered

```
question → validation (length, control chars, prompt-injection patterns)
 → session memory (resolves "it", "that plan", "direct link", "iska")
 → normalisation (Hindi/Hinglish synonyms, typo correction against the site's vocabulary)
 → intent detection (pricing, checkout, payment, navigation, refund, policy, contact, account, comparison, …; several at once)
 → structured lookups: plan catalogue (prices + Buy Now links), menu / link graph, contacts, payment logos
 → BM25 keyword search over page sections and FAQs + page-title ranking, merged with Reciprocal Rank Fusion
 → answer built from the matching evidence (prices, steps, extracted sentences)
 → validation: links must be real pages or recorded payment links, every ₹ amount must appear in the evidence,
   a wrong price stated by the user is corrected, payment methods the site doesn't show are not confirmed
 → live price check on the plan page → shown in the widget
```

**Cheapest / costliest / "which plan is best"** questions ("sabse sasta plan", "sabse mehenga plan", "kam budget ke liye best plan", "best plan for high paying") get the lowest and highest priced plan per category plus a budget-based suggestion. The suggestion uses only listed price and quantity. Replies come in Hindi for Devanagari questions, Hinglish for romanised Hindi, English otherwise.

If nothing matches well enough, it replies "I could not find verified information about this on our website." For unrelated questions it replies "I can help you with information, services, and features available on this website."

## Files

```
ai/                      ← UPLOAD this folder to the site root
  assistant.js           widget (launcher, chat panel, links, copy/retry/clear, 👍/👎)
  assistant.css          widget styles (scoped .ata-*, light/dark, mobile full-screen)
  engine.js              retrieval + answering engine (copied from assistant/src/engine.js by the build)
  kb.json                knowledge base (generated, about 1.2 MB; about 160 KB if the host compresses JSON)
  web.config             IIS: JSON MIME type, 1-hour cache, compression
  package.json           only tells Node this folder uses ES modules; harmless on the server

assistant/               ← build tooling, do NOT upload (has a deny-all web.config in case it is)
  src/html.js            dependency-free HTML reader
  src/extract.js         page → sections, FAQs, prices, Buy Now links, menu, forms, contacts
  src/build.js           builds ai/kb.json (incremental, with change detection)
  src/engine.js          source of ai/engine.js
  src/inject.js          adds/removes the widget <script> tag on every page
  src/serve.js           local preview server
  test/                  unit / integration tests (node:test)
  e2e/                   headless Chrome/Edge test of the real widget
  eval/                  evaluation dataset + metrics runner
```

Every public page has this line just before `</body>` (`../ai/…` for pages in `/blog/`):

```html
<script src="ai/assistant.js" defer data-adstube-assistant></script>
```

## Commands (run inside `assistant/`, Node 20+; no npm install needed, there are no dependencies)

| Command | What it does |
|---|---|
| `npm run build` | Rebuild `ai/kb.json`. Only changed pages are re-processed; deleted pages disappear. Report goes to `.cache/build-report.json`. |
| `node src/build.js --full` | Rebuild everything, ignoring the cache. |
| `npm run check` | Exits with an error if `kb.json` is out of date. Run before uploading. |
| `npm run inject` / `npm run inject:remove` | Add / remove the widget tag on all pages (safe to repeat). |
| `npm test` | 46 unit and integration tests. |
| `npm run eval` | Evaluation metrics (writes `eval/results.json`). |
| `npm run serve` | Preview at http://localhost:8080 (`PORT=…` to change). |
| `npm run e2e` | Headless browser test of the widget (needs `npm run serve` running; `E2E_URL` to change). |

## Updating the site (keeping the knowledge base in sync)

1. Edit or add pages as usual.
2. `cd assistant && npm run inject && npm run build` (inject only matters for new pages).
3. `npm test`
4. Upload the changed pages **and** the `ai/` folder through Plesk File Manager or FTP.

Prices are also checked live in the browser, so an outdated `kb.json` can't show a stale price as confirmed. The answer says the price was not found on the live page.

Settings (environment variables for the build): `SITE_ROOT` (default: the parent folder), `KB_EXCLUDE` (default `payment-links.html,thanks.html`), `KB_CHUNK_CHARS` (default 900).

## Security and privacy

- The knowledge base contains only visible public page text. Scripts, styles, HTML comments, hidden form fields, `payment-links.html` and `thanks.html` are excluded. Nothing secret exists in it.
- Everything is rendered with `textContent`, never as HTML (XSS test included). Link targets are built only from known page paths or recorded PayU/Razorpay links on an allowlist. External Buy Now links open with `rel="noopener noreferrer"`.
- Conversations stay in the visitor's own browser tab (`sessionStorage`). Different visitors never share state. History is capped at 10 turns for context and 30 messages for display.
- Analytics: if Google Analytics (`gtag`) is on the page, the widget sends `assistant_query`, `assistant_feedback` and `assistant_error` events with **intent and status only, never the question text**.
- The assistant never asks for passwords, OTPs or card details, and never performs a payment. It links to the site's existing payment pages.

## Measured results (`npm run eval`, `npm test`, `npm run e2e`)

| Metric | Result |
|---|---|
| Eval cases (38 EN, 6 Hinglish, 4 Hindi, 2 misspelt) | 50/50 |
| Pricing accuracy / price grounding | 100% / 100% |
| Retrieval hit rate / link validity | 100% / 100% |
| Navigation path accuracy | 100% |
| Out-of-scope rejection | 100% |
| Latency p50 / p95 (Node, after the index loads) | ~0.8 ms / ~3 ms |
| LLM tokens / cost per question | 0 |
| Unit + integration tests | 46/46 |
| Browser end-to-end checks | 14/14 |

**Caveat:** the eval set was written while building the assistant, so these scores are optimistic. Real visitors will phrase things differently. Watch the 👎 and `status=not_found` events in Google Analytics and add those questions to `eval/dataset.json`.

## Problems found on the website (the assistant reports them; it doesn't hide them)

- **Prices disagree between pages for 18 of 23 plans.** For example, Get Plan is ₹750 on its own page and on Buy YouTube Views, but ₹600 on the other plan pages. Subscriber plans on `youtube-subscribers-plan-*.html` show roughly half the listing price for the other plans. The assistant shows the plan's own page price first, adds "₹X is shown on N other pages", and asks the visitor to confirm before paying. Full list: `.cache/build-report.json` → `conflicts`. **Fixing the pages is the real fix.**
- **16 internal links point to pages that don't exist**, for example `Subs-Plan-A-2.html`, `Revenue-Test-Plan-2.html`, `search.html` and `page/refund-policy/23.html`. The assistant never offers these. See `deadLinkList`.
- The Monetize-Plan-A to F pages have no Buy Now payment link of their own, so for those plans the assistant points to YouTube Monetization Plans to buy.

## Limitations

- Search is keyword-based (BM25, synonyms, typo correction), not embedding-based. Questions phrased very differently from the site's wording may get "could not find". This keeps it free, works without a server, and cannot hallucinate.
- Answers are extracted sentences. For long policy text they can read slightly choppy.
- The visitor's browser downloads `kb.json` (about 1.2 MB) the first time they open the chat, not on page load.
- Admin dashboards, server-side rate limiting and server-side logging don't apply: there is no server component. Monitoring goes through Google Analytics events.
