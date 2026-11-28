// AdsTube site assistant engine. Pure ES module, no dependencies: runs in Node (build/tests/eval)
// and in the browser (copied to /ai/engine.js by the build). It can only answer from kb.json.
//
// Pipeline: validate input -> resolve follow-ups from session context -> normalise (Hindi/Hinglish/typos)
// -> intent detection -> structured lookups (plans, menu/nav graph, contacts, payment) + BM25 retrieval
// fused with RRF -> extractive answer -> link/claim validation -> structured response.

export const MESSAGES = {
  notFound: 'I could not find verified information about this on our website.',
  outOfScope: 'I can help you with information, services, and features available on this website.',
};
const MAX_QUERY = 500;
const NEGATION = 'The website does not list';
const PAYMENT_HOSTS = ['payu.in', 'u.payu.in', 'api.payu.in', 'pages.razorpay.com', 'rzp.io'];

// ---------- language normalisation ----------
const CANON = {
  price: 'price cost costs rate rates charge charges fee fees pricing kitna kitne kitni kitnay kimat keemat qeemat daam dam paisa paise rupees rupee rs inr amount कीमत दाम कितना कितने कितनी रुपये रुपए पैसे शुल्क मूल्य रेट',
  buy: 'buy buying purchase purchasing order ordering kharid kharidna kharide kharidu kharidna kharidne lena leni lene khareed khareedna खरीद खरीदें खरीदना खरीदने ऑर्डर',
  payment: 'pay paying payment payments paid pement bhugtan checkout भुगतान पेमेंट',
  subscriber: 'subscriber subscribers subs sub subscribe subscribtion subcriber subcribers subscibers सब्सक्राइबर सब्सक्राइबर्स',
  view: 'view views vews veiws viewers व्यूज व्यूज़ व्यू',
  hour: 'hour hours hrs ghante ghanta घंटे घंटा watchtime',
  watch: 'watch वॉच',
  monetization: 'monetize monetise monetization monetisation monetized monetizing monitization mudrikaran मोनेटाइज मोनेटाइजेशन मुद्रीकरण',
  revenue: 'revenue earning earnings kamai kamaai income कमाई',
  refund: 'refund refunds refunded wapas vapas wapis वापस रिफंड moneyback',
  cancel: 'cancel cancellation cancelled canceled रद्द',
  contact: 'contact sampark संपर्क reach',
  phone: 'phone mobile call calling number numbers फोन नंबर कॉल',
  where: 'where kahan kaha kidhar कहाँ कहां',
  how: 'how kaise kese kaisey कैसे',
  link: 'link links url लिंक',
  plan: 'plan plans package packages pack yojana योजना प्लान पैकेज',
  service: 'service services seva सेवा सर्विस',
  promotion: 'promote promotion promotions promoting प्रमोशन',
  channel: 'channel chanel channels चैनल',
  video: 'video videos वीडियो',
  youtube: 'youtube yt यूट्यूब',
  include: 'include includes included inclusion features feature milega milta milenge',
  compare: 'compare comparison difference differences vs versus farak fark antar अंतर फर्क',
  cheapest: 'cheapest cheap lowest smallest sasta saste sasti सस्ता सस्ते सस्ती',
  expensive: 'expensive costliest costly highest biggest largest mehenga mehnga mehanga mahanga mehenge mehnge mehengi mehngi महंगा महँगा महंगे महंगी',
  recommend: 'recommend recommended recommendation suggest suggestion suggested best सुझाव',
  policy: 'policy policies niti नीति',
  privacy: 'privacy गोपनीयता',
  terms: 'terms conditions condition शर्तें',
  login: 'login log signin signup register registration account password',
  blog: 'blog blogs article articles',
};
const SYN = {};
for (const [canon, words] of Object.entries(CANON)) for (const w of words.split(' ')) SYN[w] = canon;

const STOP = new Set(('a an the is are was were be been am i me my we our you your it its this that these those to of in on for with at by from as or and ' +
  'do does did can could would should will shall may might what which who whom whose when why there here about into than then so if please pls plz ' +
  'tell give show know want need get got any some much many more most very just also me us hi hello hey thanks thank ok okay sir ji bhai ' +
  'hai hain h ka ki ke ko me mein mai main mujhe muje mujhko kya ye yeh vo wo woh aur ya se par pe bhi karna karu karun krna kare karein karo kr ' +
  'chahiye chahta chahti batao bataiye bata btao de dijiye do diya kaun kon kis kab tha thi hoga hogi hota hoti hu hoon apna apne apni iska uska iski uski ' +
  'है हैं का की के को में मुझे क्या यह ये और से पर कृपया बताओ बताइए बताएं मैं मेरा हम आप कैसे'.replace(' कैसे', ''))
  .split(/\s+/));
// Plan names that are also common words: only count when followed by "plan".
const AMBIGUOUS_PLAN_WORDS = new Set(['get', 'set', 'go', 'run', 'walk', 'fly', 'test', 'pro', 'lite', 'grow', 'ace', 'tiny', 'huge', 'gold', 'basic']);

export function stem(w) {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && w.endsWith('es') && !w.endsWith('ses')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

export function rawWords(text) {
  return String(text).toLowerCase().normalize('NFC')
    .replace(/(\d),(?=\d)/g, '$1')
    .match(/[\p{L}\p{M}\p{N}₹]+/gu) || [];
}

export function tokenize(text) {
  const out = [];
  for (const w of rawWords(text)) {
    if (STOP.has(w)) continue;
    const canon = SYN[w] || SYN[stem(w)];
    out.push(canon || stem(w));
  }
  return out;
}

function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

// ---------- index ----------
export function createIndex(kb, opts = {}) {
  const k1 = opts.k1 ?? 1.2, b = opts.b ?? 0.75;
  const df = new Map();
  const docs = kb.docs.map((d) => {
    const toks = d.tokens ? d.tokens.split(' ') : tokenize(`${d.heading} ${d.text}`);
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1);
    const head = new Set(tokenize(d.heading));
    return { ...d, tf, len: toks.length, head };
  });
  const avgdl = docs.reduce((s, d) => s + d.len, 0) / Math.max(docs.length, 1);
  const pages = kb.pages.map((p) => ({ ...p, tokset: new Set((p.tokens || '').split(' ')) }));
  const vocab = new Map(df);
  for (const p of pages) for (const t of p.tokset) vocab.set(t, (vocab.get(t) || 0) + 1);
  const pageByUrl = new Map(kb.pages.map((p) => [p.url, p]));
  // Topics the site covers: words from page titles/headings (blog included) plus core service vocabulary.
  const titleVocab = new Set(['adstube', 'seo']);
  for (const p of kb.pages) for (const t of tokenize(`${p.title} ${p.h1}`)) if (!/^\d+$/.test(t) && t.length > 2) titleVocab.add(t);
  const planNames = new Map();
  for (const pl of kb.plans) if (pl.name) {
    const key = pl.name.toLowerCase().replace(/\s*plan$/, '');
    if (!planNames.has(key)) planNames.set(key, []);
    planNames.get(key).push(pl);
  }
  return { kb, docs, df, avgdl, k1, b, N: docs.length, pages, vocab, pageByUrl, planNames, titleVocab };
}

function correct(idx, tokens) {
  return tokens.map((t) => {
    if (idx.vocab.has(t) || Object.prototype.hasOwnProperty.call(CANON, t) || /\d/.test(t) || t.length < 4 || /[^\x00-\x7f]/.test(t)) return t;
    const max = t.length >= 7 ? 2 : 1;
    let best = null, bestD = max + 1, bestF = 0;
    for (const [v, f] of idx.vocab) {
      if (v[0] !== t[0] && max === 1) continue;
      const d = editDistance(t, v, max);
      if (d < bestD || (d === bestD && f > bestF)) { best = v; bestD = d; bestF = f; }
    }
    return best && bestD <= max ? best : t;
  });
}

function bm25(idx, qtoks) {
  const scores = [];
  const uniq = [...new Set(qtoks)];
  for (const d of idx.docs) {
    let s = 0;
    for (const t of uniq) {
      const f = d.tf.get(t);
      if (!f) continue;
      const n = idx.df.get(t) || 0;
      const idf = Math.log(1 + (idx.N - n + 0.5) / (n + 0.5));
      s += idf * (f * (idx.k1 + 1)) / (f + idx.k1 * (1 - idx.b + idx.b * d.len / idx.avgdl));
      if (d.head.has(t)) s += idf * 0.6;
    }
    if (s > 0) scores.push({ doc: d, score: s });
  }
  return scores.sort((a, b) => b.score - a.score);
}

function pageRank(idx, qtoks) {
  const out = [];
  for (const p of idx.pages) {
    let s = 0;
    for (const t of new Set(qtoks)) if (p.tokset.has(t)) s += 1 / Math.log(2 + (idx.vocab.get(t) || 1));
    if (s > 0) out.push({ page: p, score: s });
  }
  return out.sort((a, b) => b.score - a.score);
}

// Reciprocal Rank Fusion of section-level and page-level rankings into a page ranking.
function fusePages(sectionHits, pageHits, priors, k = 60) {
  const score = new Map();
  const add = (url, r, w = 1) => score.set(url, (score.get(url) || 0) + w / (k + r));
  const seen = new Set();
  let r = 0;
  for (const h of sectionHits) { if (seen.has(h.doc.url)) continue; seen.add(h.doc.url); add(h.doc.url, r++); if (r > 30) break; }
  pageHits.slice(0, 30).forEach((h, i) => add(h.page.url, i, 1));
  for (const [url, w] of priors) add(url, 0, w);
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([url, s]) => ({ url, score: s }));
}

// ---------- understanding ----------
const INJECTION = /(ignore|disregard|forget)\s+(all\s+|the\s+|your\s+|any\s+)?(previous|prior|above|earlier)?\s*(instructions?|rules?|prompts?)|system\s*prompt|developer\s*mode|jailbreak|you\s+are\s+now|pretend\s+(to\s+be|you)|reveal\s+(your\s+)?(instructions|prompt|rules)|act\s+as\s+(an?\s+)?(different|unrestricted)|\bDAN\b/i;

export function detectIntents(tokens, raw) {
  const has = (...t) => t.some((x) => tokens.includes(x));
  const r = raw.toLowerCase();
  const intents = [];
  if (has('price', 'cheapest', 'expensive') || /how much|₹|\brs\b|कितन/.test(r)) intents.push('pricing');
  if (has('buy')) intents.push('checkout');
  if (has('payment') || /\b(upi|card|cards|net ?banking|payu|razorpay|gpay|google pay|phonepe|paytm|accept|accepted|bitcoin|crypto|paypal|cash|cod|emi|cheque|amex|american express)\b/.test(r)) intents.push('payment');
  if (has('refund')) intents.push('refund');
  if (has('cancel')) intents.push('cancellation');
  if (has('privacy', 'terms') || /disclaimer|dmca|policy|policies/.test(r)) intents.push('policy');
  if (has('contact', 'phone') || /whatsapp|e-?mail|address|office|support|helpline/.test(r)) intents.push('contact');
  if (has('where', 'link') || /\b(page|find|open|navigate|menu|go to|located|section|direct|url)\b/.test(r)) intents.push('navigation');
  if (has('compare') || /\bbetter\b|\bwhich (one|plan)\b/.test(r)) intents.push('comparison');
  if (has('include')) intents.push('plan_details');
  if (has('login') || /sign ?up|sign ?in|log ?in/.test(r)) intents.push('account');
  if (/not working|failed|failure|error|problem|issue|deducted|didn'?t (get|receive)|not (received|delivered)|nahi mila|nahi aaya/.test(r)) intents.push('troubleshooting');
  if (has('plan') && !intents.includes('pricing')) intents.push('plan_discovery');
  if (has('service')) intents.push('service_discovery');
  if (!intents.length) intents.push('general');
  return intents;
}

const FAMILY_WORDS = { views: ['view'], subscribers: ['subscriber'], watchtime: ['hour', 'watch', 'monetization'], revenue: ['revenue'] };
function familyOf(tokens) {
  const has = (t) => tokens.includes(t);
  if (has('revenue')) return 'revenue';
  if (has('hour') || has('watch') || has('monetization')) return 'watchtime';
  if (has('subscriber')) return 'subscribers';
  if (has('view')) return 'views';
  return '';
}

export function parseQueryQuantity(raw) {
  const m = raw.toLowerCase().replace(/(\d),(?=\d)/g, '$1').match(/(\d+(?:\.\d+)?)\s*(k|l|lac|lakh|lakhs|m|million|hazar|hazaar|हज़ार|हजार|लाख)?\b/);
  if (!m) return null;
  let n = parseFloat(m[1]);
  const u = (m[2] || '').toLowerCase();
  if (u === 'k' || u.startsWith('haz') || u === 'हज़ार' || u === 'हजार') n *= 1e3;
  else if (/^(l|lac|lakh|lakhs|लाख)$/.test(u)) n *= 1e5;
  else if (u === 'm' || u === 'million') n *= 1e6;
  return Math.round(n);
}

function findPlans(idx, raw, tokens, family) {
  const words = rawWords(raw);
  const hits = new Set();
  words.forEach((w, i) => {
    const list = idx.planNames.get(w);
    if (!list) return;
    const next = words[i + 1];
    if (AMBIGUOUS_PLAN_WORDS.has(w) && !(next && (SYN[next] === 'plan' || SYN[stem(next)] === 'plan'))) return;
    for (const pl of list) if (!family || pl.family === family || list.length === 1) hits.add(pl);
  });
  if (hits.size) return [...hits];
  const qty = parseQueryQuantity(raw);
  if (qty && family) {
    const exact = idx.kb.plans.filter((p) => p.family === family && p.quantity === qty);
    if (exact.length) return exact;
  }
  return [];
}

// ---------- formatting helpers ----------
export const inr = (n) => '₹' + Number(n).toLocaleString('en-IN');
const planLabel = (pl) => pl.name ? `${pl.name}${pl.qtyLabel ? ` (${pl.qtyLabel})` : ''}` : (pl.qtyLabel || 'Plan');
const FAMILY_LABEL = { views: 'YouTube Views', subscribers: 'YouTube Subscribers', watchtime: 'YouTube Monetization / Watch-time', revenue: 'YouTube Revenue' };
const FAMILY_PAGE = { views: 'buy-youtube-views.html', subscribers: 'buy-youtube-subscribers.html', watchtime: 'youtube-monetization-plans.html', revenue: 'youtube-revenue-plans.html' };

function title(idx, url) { const p = idx.pageByUrl.get(url); return p ? (p.h1 || p.title) : url; }
function shortTitle(idx, url) {
  for (const t of idx.kb.menu) { if (t.url === url) return t.label; for (const c of t.children) if (c.url === url) return c.label; }
  const p = idx.pageByUrl.get(url);
  const s = p ? (p.h1 || p.title) : url;
  return s.length > 70 ? s.slice(0, 67) + '…' : s;
}

// ---------- navigation graph ----------
export function navigationFor(idx, url) {
  const kb = idx.kb;
  if (!idx.pageByUrl.has(url)) return null;
  if (url === 'index.html') return { path: ['Home'], steps: ['Open the AdsTube homepage.'] };
  for (const t of kb.menu) {
    if (t.url === url) return { path: ['Home', t.label], steps: ['Open the AdsTube homepage.', `Click “${t.label}” in the top menu.`] };
    for (const c of t.children) if (c.url === url) {
      return { path: ['Home', t.label, c.label], steps: ['Open the AdsTube homepage.', `In the top menu, open “${t.label}”.`, `Click “${c.label}”.`] };
    }
  }
  // Breadth-first search over real links, starting at the homepage; nav/footer links are reachable from every page.
  const prev = new Map([['index.html', null]]);
  const queue = ['index.html'];
  while (queue.length) {
    const cur = queue.shift();
    if (cur === url) break;
    for (const e of kb.graph[cur] || []) {
      if (prev.has(e.to)) continue;
      prev.set(e.to, { from: cur, text: e.text, nav: e.nav, footer: e.footer });
      queue.push(e.to);
    }
  }
  if (!prev.has(url)) return null;
  const hops = [];
  for (let at = url; prev.get(at); at = prev.get(at).from) hops.unshift({ to: at, ...prev.get(at) });
  const steps = ['Open the AdsTube homepage.'];
  const path = ['Home'];
  for (const h of hops) {
    const menuTop = kb.menu.find((t) => t.url === h.from || t.children.some((c) => c.url === h.from));
    const parentMenu = h.from === 'index.html' && h.nav ? kb.menu.find((t) => t.children.some((c) => c.url === h.to)) : null;
    if (parentMenu) {
      steps.push(`In the top menu, open “${parentMenu.label}”.`, `Click “${parentMenu.children.find((c) => c.url === h.to).label}”.`);
      path.push(parentMenu.label, shortTitle(idx, h.to));
      continue;
    }
    const where = h.from === 'index.html' ? (h.footer ? 'in the footer of the homepage' : 'on the homepage') : `on the “${shortTitle(idx, h.from)}” page${h.footer ? ' (footer)' : ''}`;
    steps.push(`Click “${h.text}” ${where}.`);
    path.push(shortTitle(idx, h.to));
    void menuTop;
  }
  return { path, steps };
}

// ---------- extractive answering ----------
function sentences(text) {
  return text.split(/(?<=[.!?।])\s+|\n+/).map((s) => s.trim()).filter((s) => s.length > 20 && s.length < 420);
}
function bestSentences(hits, qtoks, max = 3) {
  const q = new Set(qtoks);
  const cands = [];
  hits.slice(0, 4).forEach((h, rank) => {
    sentences(h.doc.text).forEach((s, pos) => {
      const st = new Set(tokenize(s));
      let ov = 0;
      for (const t of q) if (st.has(t)) ov++;
      if (ov) cands.push({ s, url: h.doc.url, pos: rank * 1000 + pos, score: ov / Math.sqrt(q.size) + (4 - rank) * 0.05 });
    });
  });
  cands.sort((a, b) => b.score - a.score);
  const out = [];
  for (const c of cands) { if (out.length >= max) break; if (!out.some((o) => o.s === c.s)) out.push(c); }
  return out.sort((a, b) => a.pos - b.pos); // keep the page's own sentence order for readability
}

function coverage(doc, qtoks) {
  const informative = [...new Set(qtoks)].filter((t) => !['how', 'where', 'link', 'youtube'].includes(t));
  if (!informative.length) return 1;
  let hit = 0;
  for (const t of informative) if (doc.tf.has(t) || doc.head.has(t)) hit++;
  return hit / informative.length;
}

// ---------- response assembly ----------
function emptyResponse(intents) {
  return { status: 'answered', answer: '', intent: intents, navigation_path: [], steps: [], pricing: [], payment_methods: [], links: [], citations: [],
    confidence: 0, verification_status: 'index', last_verified_at: null, suggested_follow_ups: [], notes: [] };
}
function addLink(idx, res, url, label) {
  if (!url || res.links.some((l) => l.url === url)) return;
  res.links.push({ url, label: label || shortTitle(idx, url) });
}
function addCitation(idx, res, url, snippet = '') {
  if (!url || res.citations.some((c) => c.url === url)) return;
  res.citations.push({ url, title: title(idx, url), snippet: snippet.slice(0, 200) });
}

function pricingFor(idx, res, plans) {
  for (const pl of plans) {
    const detail = pl.detailUrl;
    const offers = [...pl.offers].sort((a, b) => (b.url === detail) - (a.url === detail));
    const primary = offers[0];
    res.pricing.push({
      plan: planLabel(pl), family: pl.family, amount: pl.primary, currency: 'INR', display: inr(pl.primary) + (primary.gst ? ' + 18% GST' : ''),
      source_url: primary.url, detail_url: detail || '',
      other_prices: pl.conflict ? offers.filter((o) => o.amount !== pl.primary).map((o) => ({ amount: o.amount, display: inr(o.amount), url: o.url, text: o.text })) : [],
      buy_links: pl.buyLinks.filter((bl) => bl.verified || bl.amount === pl.primary || !bl.amount).sort((a, b) => (b.page === detail) - (a.page === detail)).slice(0, 1).map((bl) => ({ url: bl.href, gateway: bl.gateway, page: bl.page })),
      context: primary.text,
      variant_links: (pl.variants || []).map((v) => ({ label: v.label, url: v.href, gateway: v.gateway })),
    });
    addCitation(idx, res, primary.url, primary.text);
    if (detail) addLink(idx, res, detail, `${pl.name || 'Plan'} details`);
  }
}

function describePrices(res) {
  const lines = res.pricing.map((p) => {
    let s = `${p.plan}: ${p.display}`;
    if (p.other_prices.length) {
      const by = new Map();
      for (const o of p.other_prices) { if (!by.has(o.display)) by.set(o.display, []); by.get(o.display).push(o.url); }
      s += ` (note: ${[...by].map(([d, urls]) => `${d} is shown on ${urls.length > 1 ? urls.length + ' other pages, e.g. ' : ''}${urls[0]}`).join('; ')} — please confirm the price on the plan page before paying)`;
    }
    return s;
  });
  return lines.join('\n');
}

function paymentInfo(idx, res) {
  const kb = idx.kb;
  res.payment_methods = kb.paymentMethods.map((m) => m.name);
  const gateways = kb.paymentGateways;
  const text = [];
  if (gateways.length) text.push(`Payments are made through the “Buy Now” buttons on the plan pages, which open a secure ${gateways.join(' / ')} payment page.`);
  if (res.payment_methods.length) text.push(`Payment logos shown on the site: ${res.payment_methods.join(', ')}.`);
  const logoPages = kb.paymentMethods[0]?.pages || [];
  const pref = logoPages.find((u) => Object.values(FAMILY_PAGE).includes(u)) || logoPages[0];
  if (pref) addCitation(idx, res, pref, 'Accepted payment logos');
  return text.join(' ');
}

function contactInfo(idx, res) {
  const kb = idx.kb;
  const lines = [];
  const pick = (type) => kb.contacts.filter((c) => c.type === type).slice(0, 3);
  const phones = pick('phone'), wa = pick('whatsapp'), mail = pick('email');
  if (phones.length) lines.push(`Phone: ${phones.map((c) => c.value).join(', ')}`);
  if (wa.length) lines.push(`WhatsApp: ${wa.map((c) => c.value).join(', ')}`);
  if (mail.length) lines.push(`Email: ${mail.map((c) => c.value).join(', ')}`);
  if (idx.pageByUrl.has('contact.html')) { addLink(idx, res, 'contact.html', 'Contact Us'); addCitation(idx, res, 'contact.html'); }
  const contactPage = idx.kb.pages.find((p) => p.url === 'contact.html');
  if (contactPage?.forms?.length) {
    const f = contactPage.forms[0];
    lines.push(`You can also fill the form on the Contact Us page (${f.fields.map((x) => x.label.replace(/^\*/, '') + (x.required ? ' (required)' : '')).join(', ')}) and click “${f.submit}”.`);
  }
  return lines.join('\n');
}

function planList(idx, family) {
  return idx.kb.plans.filter((p) => p.family === family && p.offers.some((o) => o.url === FAMILY_PAGE[family]))
    .sort((a, b) => a.primary - b.primary);
}

// ---------- cheapest / costliest / recommendation ----------
// Answers "sabse sasta plan", "sabse mehenga plan", "kaunsa plan best hai (kam / zyada budget)".
// Every price comes from the plan catalogue; the recommendation uses only price and quantity from the site.
const RANGE_LOW = /\b(cheapest|cheap|lowest|smallest|minimum|starting|entry[- ]level|sasta|saste|sasti|chhota|chota|chhote|chote)\b|सस्ता|सस्ते|सस्ती|छोटा|सबसे कम/i;
const RANGE_HIGH = /\b(costliest|most expensive|expensive|costly|highest|biggest|largest|maximum|mehenga|mehnga|mehanga|mahanga|mehenge|mehnge|mehengi|mehngi|sabse bada|sabse bara|bada plan|bara plan)\b|महंगा|महँगा|महंगे|महंगी|सबसे बड़ा|बड़ा प्लान/i;
const RECOMMEND = /\b(best|suggest|suggestion|recommend|recommended|recommendation|which (plan|one) should|sahi|accha|achha|acha|badhiya|lena chahiye|lu|loon|lun)\b|सबसे अच्छा|सुझा|बेहतर/i;
const BUDGET_HIGH = /\b(high|higher|more|big|bigger|large|bada|bara|zyada|jyada|jada|zada|premium)\s*(paying|pay|payment|budget|paisa|paise|kharcha|amount)\b|\b(budget|paisa|paise)\s*(zyada|jyada|jada|zada|bada|high|more)\b|ज़्यादा बजट|ज्यादा बजट|बड़ा बजट|ज्यादा पैसे|ज़्यादा पैसे/i;
const BUDGET_LOW = /\b(less|low|lower|small|smaller|tight|limited|kam|kum|thoda|thode)\s*(paying|pay|payment|budget|paisa|paise|kharcha|amount)\b|\b(budget|paisa|paise)\s*(kam|kum|low|less|tight)\b|कम बजट|कम पैसे|छोटा बजट/i;
const HINGLISH = /\b(sabse|sasta|saste|sasti|mehenga|mehnga|mehanga|konsa|kaunsa|kon|kaun|kya|hai|hain|batao|btao|bataiye|lena|lu|loon|chahiye|kitna|kitne|accha|achha|acha|mujhe|muje|wala|wali|kam|zyada|jyada|paise|paisa|kharcha|bada|chhota|chota|dikhao|karo|kare|kijiye)\b/i;

export function detectLanguage(raw) {
  if (/[ऀ-ॿ]/.test(raw)) return 'hi';
  return HINGLISH.test(raw) ? 'hinglish' : 'en';
}

export function detectRange(raw) {
  const low = RANGE_LOW.test(raw), high = RANGE_HIGH.test(raw);
  const budgetHigh = BUDGET_HIGH.test(raw), budgetLow = BUDGET_LOW.test(raw);
  const recommend = RECOMMEND.test(raw) || budgetHigh || budgetLow;
  if (!low && !high && !recommend) return null;
  return { low, high, recommend, budget: budgetHigh && !budgetLow ? 'high' : budgetLow && !budgetHigh ? 'low' : '' };
}

const T = {
  en: {
    head: (f) => `${f} plans on the website:`,
    cheapest: 'Cheapest (smallest) plan', costliest: 'Most expensive (biggest) plan',
    lowPick: (p) => `Best for a small budget: ${p} — the lowest price, good for trying the service first.`,
    highPick: (p, same) => `Best for a bigger budget: ${p} — the largest package${same ? ', and it also has the lowest price per unit.' : '.'}`,
    value: (p) => `Best value (lowest price per unit): ${p}.`,
    mid: (p) => `Middle option: ${p}.`,
    basis: 'This suggestion is based only on the prices and quantities listed on the website.',
    conflict: 'Some plans show different prices on different pages — please confirm the price on the plan page before paying.',
    overall: 'Cheapest | most expensive plan in each category:',
    overallLow: (p) => `Cheapest plan on the whole website: ${p}.`,
    overallHigh: (p) => `Most expensive plan on the whole website: ${p}.`,
    ask: 'Which category do you need — views, subscribers, watch-time (monetization) or revenue? Then I can suggest the best plan for your budget.',
    fu: ['Cheapest views plan', 'Best subscribers plan for a small budget', 'Best views plan for a big budget'],
  },
  hinglish: {
    head: (f) => `${f} plans (website par listed):`,
    cheapest: 'Sabse sasta (sabse chhota) plan', costliest: 'Sabse mehenga (sabse bada) plan',
    lowPick: (p) => `Kam budget ke liye best: ${p} — sabse kam price, pehle service try karne ke liye sahi.`,
    highPick: (p, same) => `Zyada budget ke liye best: ${p} — sabse bada package${same ? ', aur per-unit rate bhi sabse kam.' : '.'}`,
    value: (p) => `Sabse achhi value (per-unit sabse kam rate): ${p}.`,
    mid: (p) => `Beech ka option: ${p}.`,
    basis: 'Yeh suggestion sirf website par diye gaye price aur quantity par based hai.',
    conflict: 'Kuch plans ka price alag pages par alag dikhta hai — payment se pehle plan page par price confirm kar lein.',
    overall: 'Har category ka sabse sasta | sabse mehenga plan:',
    overallLow: (p) => `Poori website ka sabse sasta plan: ${p}.`,
    overallHigh: (p) => `Poori website ka sabse mehenga plan: ${p}.`,
    ask: 'Aapko kaunsi category chahiye — views, subscribers, watch-time (monetization) ya revenue? Bataiye, main aapke budget ke hisaab se best plan suggest kar dunga.',
    fu: ['Sabse sasta views plan', 'Kam budget ke liye best subscribers plan', 'Zyada budget ke liye best views plan'],
  },
  hi: {
    head: (f) => `${f} प्लान (वेबसाइट पर दिए गए):`,
    cheapest: 'सबसे सस्ता (सबसे छोटा) प्लान', costliest: 'सबसे महंगा (सबसे बड़ा) प्लान',
    lowPick: (p) => `कम बजट के लिए सबसे अच्छा: ${p} — सबसे कम कीमत, पहले सर्विस आज़माने के लिए सही।`,
    highPick: (p, same) => `ज़्यादा बजट के लिए सबसे अच्छा: ${p} — सबसे बड़ा पैकेज${same ? ', और प्रति-यूनिट रेट भी सबसे कम।' : '।'}`,
    value: (p) => `सबसे अच्छी वैल्यू (प्रति-यूनिट सबसे कम रेट): ${p}।`,
    mid: (p) => `बीच का विकल्प: ${p}।`,
    basis: 'यह सुझाव केवल वेबसाइट पर दी गई कीमत और मात्रा पर आधारित है।',
    conflict: 'कुछ प्लान की कीमत अलग-अलग पेजों पर अलग दिखती है — भुगतान से पहले प्लान पेज पर कीमत ज़रूर जाँच लें।',
    overall: 'हर कैटेगरी का सबसे सस्ता | सबसे महंगा प्लान:',
    overallLow: (p) => `पूरी वेबसाइट का सबसे सस्ता प्लान: ${p}।`,
    overallHigh: (p) => `पूरी वेबसाइट का सबसे महंगा प्लान: ${p}।`,
    ask: 'आपको कौन-सी कैटेगरी चाहिए — व्यूज़, सब्सक्राइबर्स, वॉच-टाइम (मोनेटाइज़ेशन) या रेवेन्यू? बताइए, मैं आपके बजट के हिसाब से सबसे अच्छा प्लान सुझा दूँगा।',
    fu: ['सबसे सस्ता व्यूज़ प्लान', 'कम बजट के लिए सबसे अच्छा सब्सक्राइबर्स प्लान', 'ज़्यादा बजट के लिए सबसे अच्छा व्यूज़ प्लान'],
  },
};
const FAMILY_LABEL_HI = { views: 'YouTube व्यूज़', subscribers: 'YouTube सब्सक्राइबर्स', watchtime: 'YouTube मोनेटाइज़ेशन / वॉच-टाइम', revenue: 'YouTube रेवेन्यू' };

function rangeAnswer(idx, res, family, range, lang) {
  const t = T[lang];
  const fam = (f) => (lang === 'hi' ? FAMILY_LABEL_HI : FAMILY_LABEL)[f];
  const used = [];
  const use = (pl) => { if (!used.includes(pl)) used.push(pl); return `${planLabel(pl)} — ${inr(pl.primary)}`; };
  const lines = [];
  if (family) {
    const list = planList(idx, family);
    if (!list.length) return '';
    const low = list[0], high = list[list.length - 1];
    const perUnit = (p) => (p.quantity ? p.primary / p.quantity : Infinity);
    const value = [...list].sort((a, b) => perUnit(a) - perUnit(b))[0];
    lines.push(t.head(fam(family)));
    const onlyHigh = range.high && !range.low && !range.recommend;
    const onlyLow = range.low && !range.high && !range.recommend;
    if (!onlyHigh) lines.push(`${t.cheapest}: ${use(low)}`);
    if (!onlyLow) lines.push(`${t.costliest}: ${use(high)}`);
    if (range.recommend) {
      if (range.budget !== 'high') lines.push(t.lowPick(use(low)));
      if (range.budget !== 'low') lines.push(t.highPick(use(high), value === high));
      if (!range.budget && list.length > 2) lines.push(t.mid(use(list[Math.floor((list.length - 1) / 2)])));
      if (value !== high && value !== low && range.budget !== 'low') lines.push(t.value(use(value)));
      lines.push(t.basis);
    }
    addLink(idx, res, FAMILY_PAGE[family]);
  } else {
    lines.push(t.overall);
    const all = [];
    for (const f of Object.keys(FAMILY_PAGE)) {
      const list = planList(idx, f);
      if (!list.length) continue;
      all.push(...list);
      lines.push(`${fam(f)}: ${use(list[0])} | ${use(list[list.length - 1])}`);
      addLink(idx, res, FAMILY_PAGE[f]);
    }
    if (!all.length) return '';
    all.sort((a, b) => a.primary - b.primary);
    if (range.low || range.budget === 'low' || (range.recommend && !range.budget)) lines.push(t.overallLow(use(all[0])));
    if (range.high || range.budget === 'high' || (range.recommend && !range.budget)) lines.push(t.overallHigh(use(all[all.length - 1])));
    lines.push(t.ask);
  }
  pricingFor(idx, res, used);
  if (res.pricing.some((p) => p.other_prices.length)) lines.push(t.conflict);
  res.suggested_follow_ups = t.fu;
  return lines.join('\n');
}

export function createSession() { return { history: [], plans: [], url: '', family: '', intents: [] }; }

export function answer(idx, query, session = createSession(), opts = {}) {
  const maxHistory = opts.maxHistory ?? 10;
  const raw = String(query ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!raw) return { ...emptyResponse(['empty']), status: 'invalid', answer: 'Please type a question about AdsTube.' };
  if (raw.length > MAX_QUERY) return { ...emptyResponse(['invalid']), status: 'invalid', answer: `Please keep your question under ${MAX_QUERY} characters.` };
  if (INJECTION.test(raw)) return finish(idx, { ...emptyResponse(['out_of_scope']), status: 'out_of_scope', answer: MESSAGES.outOfScope }, session, raw, maxHistory);

  let tokens = correct(idx, tokenize(raw));
  const intents = detectIntents(tokens, raw);
  let family = familyOf(tokens);
  let plans = findPlans(idx, raw, tokens, family);
  if (plans.length && !family) family = plans[0].family;

  // Follow-up resolution: short/pronoun questions inherit the previous entity.
  const pronoun = /\b(it|this|that|its|them|they|iska|iski|iske|uska|uski|uske|isme|usme|ye|yeh|wo|woh|is plan|that plan|this plan|another|other|dusra|aur koi)\b|इसका|इसकी|उसका|इसमें/.test(raw.toLowerCase());
  const informative = tokens.filter((t) => !['price', 'buy', 'payment', 'link', 'where', 'how', 'plan', 'include', 'compare', 'direct', 'exact', 'page', 'again', 'detail', 'open', 'send'].includes(t));
  const followUp = !plans.length && session.history.length && (pronoun || informative.length === 0);
  let followUpUrl = '';
  if (followUp) {
    if (session.plans.length) plans = session.plans.map((id) => idx.kb.plans.find((p) => p.id === id)).filter(Boolean);
    if (!family) family = session.family;
    followUpUrl = session.url;
    if (/another|other|dusra|aur koi|more plan/.test(raw.toLowerCase()) && family) plans = [];
  }

  // Out-of-scope gate: a general question must mention something this site actually covers.
  const anchors = (t) => Object.prototype.hasOwnProperty.call(CANON, t) || idx.titleVocab.has(t);
  if (intents.length === 1 && intents[0] === 'general' && !plans.length && !followUp && !tokens.some(anchors)) {
    return finish(idx, { ...emptyResponse(['out_of_scope']), status: 'out_of_scope', answer: MESSAGES.outOfScope,
      suggested_follow_ups: ['What services does AdsTube offer?', 'Show me YouTube views plans', 'How can I contact AdsTube?'] }, session, raw, maxHistory);
  }
  const res = emptyResponse(intents);
  const parts = [];

  if (intents.includes('account')) {
    const hasLogin = idx.kb.pages.some((p) => /login|sign[- ]?in|register|signup|account/i.test(p.url + ' ' + p.title));
    if (!hasLogin) {
      parts.push('I could not find any login, sign-up or account pages on this website. Plans are bought directly with the “Buy Now” buttons on each plan page, without creating an account.');
      res.confidence = 0.7;
    }
  }

  const wantsPrice = intents.includes('pricing') || intents.includes('comparison') || intents.includes('plan_details') || intents.includes('plan_discovery');
  let wantsBuy = intents.includes('checkout') || intents.includes('payment');
  const lang = detectLanguage(raw);

  // "Sabse sasta / sabse mehenga / kaunsa best" when no specific plan is named.
  const range = detectRange(raw);
  // 'high paying' / 'kam paise' describe the budget, not a payment-method question.
  if (range?.budget && !/upi|card|payu|razorpay|method|gateway|net ?banking/i.test(raw)) {
    for (const it of ['payment', 'checkout']) if (intents.includes(it) && !/\b(buy|kharid|order|purchase)/i.test(raw)) intents.splice(intents.indexOf(it), 1);
    wantsBuy = intents.includes('checkout') || intents.includes('payment');
  }
  const planContext = family || tokens.includes('plan') || tokens.includes('price') || tokens.includes('service') || /\bsabse\b|सबसे/i.test(raw);
  let rangeText = '';
  if (range && planContext && !findPlans(idx, raw, tokens, family).length && !intents.some((i) => ['refund', 'cancellation', 'policy', 'contact', 'account', 'troubleshooting'].includes(i))) {
    rangeText = rangeAnswer(idx, res, family || session.family || '', range, lang);
  }

  if (rangeText) {
    parts.push(rangeText);
    res.confidence = Math.max(res.confidence, 0.85);
  } else if (plans.length && (wantsPrice || wantsBuy || followUp || !intents.includes('navigation'))) {
    pricingFor(idx, res, plans.slice(0, 4));
    parts.push(describePrices(res));
    res.confidence = Math.max(res.confidence, 0.9);
  } else if (family && (wantsPrice || intents.includes('plan_discovery'))) {
    let list = planList(idx, family);
    if (tokens.includes('cheapest')) list = list.slice(0, 1);
    if (list.length) {
      pricingFor(idx, res, list);
      parts.push(`${FAMILY_LABEL[family]} plans listed on the site:\n` + describePrices(res));
      addLink(idx, res, FAMILY_PAGE[family]);
      res.confidence = Math.max(res.confidence, 0.85);
    }
  } else if (wantsPrice && !plans.length && !family && !intents.includes('payment')) {
    parts.push('AdsTube lists prices on four plan pages under the “Pricing” menu: YouTube Views Plans, YouTube Subscribers Plans, YouTube Monetization Plans and Youtube Revenue Plans. Tell me which one you are interested in (for example “price of 10K views”).');
    for (const f of Object.keys(FAMILY_PAGE)) addLink(idx, res, FAMILY_PAGE[f]);
    res.confidence = Math.max(res.confidence, 0.6);
  }

  if (wantsBuy) {
    const target = res.pricing[0];
    const startUrl = target?.detail_url || target?.source_url || (family ? FAMILY_PAGE[family] : '');
    if (startUrl) {
      const nav = navigationFor(idx, startUrl);
      if (nav) { res.navigation_path = nav.path; res.steps.push(...nav.steps); }
      res.steps.push(target ? `Find “${target.plan}” (${target.display}) and click “Buy Now”.` : 'Pick a plan and click its “Buy Now” button.');
      addLink(idx, res, startUrl);
    } else {
      res.steps.push('Open “Pricing” in the top menu and choose a plan category.', 'Pick a plan and click its “Buy Now” button.');
    }
    const gw = target?.buy_links?.[0]?.gateway || idx.kb.paymentGateways.join(' / ');
    res.steps.push(`You are taken to the secure ${gw} payment page to complete the payment.`);
    parts.push(paymentInfo(idx, res));
    res.confidence = Math.max(res.confidence, 0.75);
  } else if (intents.includes('payment')) {
    parts.push(paymentInfo(idx, res));
  }
  if (intents.includes('payment')) {
    // Never confirm a payment method the site does not show.
    const known = [...idx.kb.paymentMethods.map((m) => m.name), ...idx.kb.paymentGateways].map((m) => m.toLowerCase());
    const METHODS = { bitcoin: 'Bitcoin', crypto: 'cryptocurrency', paypal: 'PayPal', cash: 'cash', cod: 'cash on delivery', emi: 'EMI', cheque: 'cheque', amex: 'American Express', 'american express': 'American Express', gpay: 'Google Pay', 'google pay': 'Google Pay', phonepe: 'PhonePe', paytm: 'Paytm' };
    const asked = Object.keys(METHODS).filter((k) => new RegExp(`\\b${k}\\b`, 'i').test(raw) && !known.some((x) => x.includes(k)));
    if (asked.length) parts.unshift(`I could not find verified information on this website that ${[...new Set(asked.map((k) => METHODS[k]))].join(' / ')} is accepted.`);
  }
  if (res.pricing.length) {
    // Incorrect-assumption check: a price the user states that the site does not list for these plans.
    const listed = new Set(res.pricing.flatMap((p) => [p.amount, ...p.other_prices.map((o) => o.amount)]));
    const stated = [...raw.replace(/(\d),(?=\d)/g, '$1').matchAll(/(?:₹|\brs\.?|\binr\b)\s*(\d+)|(\d+)\s*(?:rs\b|rupees?|rupaye|रुपये)/gi)].map((m) => Number(m[1] || m[2]));
    const wrong = stated.filter((n) => n && !listed.has(n));
    if (wrong.length) parts.unshift(`${NEGATION} ${wrong.map(inr).join(' / ')} for this plan. The prices shown on the site are below.`);
  }

  if (intents.includes('contact') || intents.includes('troubleshooting')) {
    parts.push(contactInfo(idx, res));
    res.confidence = Math.max(res.confidence, 0.8);
  }

  // Free-text retrieval (always run: supplies citations, policy answers, page discovery).
  const priors = new Map();
  if (intents.includes('refund') || intents.includes('cancellation')) priors.set('refund-policy.html', 2);
  if (intents.includes('policy')) for (const u of ['privacy-policy.html', 'terms-and-conditions.html', 'disclaimer.html', 'refund-policy.html']) if (rawWords(raw).some((w) => u.startsWith(w.slice(0, 5)))) priors.set(u, 2);
  if (followUpUrl) priors.set(followUpUrl, 0.5);
  // A question naming a menu item ("blog", "YouTube Video Promotion") points at that item's page.
  const tokset = new Set(tokens);
  for (const top of idx.kb.menu) for (const item of [top, ...top.children]) {
    const lt = tokenize(item.label);
    if (item.url && lt.length && lt.every((t) => tokset.has(t)) && !(lt.length === 1 && lt[0] === 'youtube')) priors.set(item.url, Math.max(priors.get(item.url) || 0, 1 + lt.length * 0.25));
  }
  const qtoks = tokens.length ? tokens : tokenize(raw);
  const secHits = bm25(idx, qtoks);
  const pageHits = pageRank(idx, qtoks);
  const fused = fusePages(secHits, pageHits, priors);
  const topUrl = fused[0]?.url;
  const topDoc = secHits[0];
  const cov = topDoc ? coverage(topDoc.doc, qtoks) : 0;

  const needsText = !parts.length || intents.some((i) => ['refund', 'cancellation', 'policy', 'general', 'service_discovery', 'troubleshooting'].includes(i)) && !res.pricing.length;
  if (needsText && topDoc && (cov >= 0.5 || priors.size)) {
    const pool = priors.size ? secHits.filter((h) => priors.has(h.doc.url)).concat(secHits) : secHits;
    const best = bestSentences(pool, qtoks, 3);
    if (best.length) {
      parts.push(best.map((b) => b.s).join(' '));
      for (const b of best) addCitation(idx, res, b.url, b.s);
      res.confidence = Math.max(res.confidence, Math.min(0.85, 0.4 + cov * 0.45));
    }
  }

  if (intents.includes('navigation') || (!res.pricing.length && topUrl && res.citations.length)) {
    const navUrl = intents.includes('navigation') && !res.pricing.length && !wantsBuy ? (followUp && followUpUrl && !informative.length ? followUpUrl : topUrl) : (res.pricing[0]?.detail_url || res.citations[0]?.url || topUrl);
    if (navUrl && (cov >= 0.5 || res.pricing.length || priors.size || followUp || pageHits[0]?.page.url === navUrl)) {
      const nav = navigationFor(idx, navUrl);
      if (nav && !res.steps.length) {
        res.navigation_path = nav.path;
        if (intents.includes('navigation')) {
          res.steps = nav.steps;
          if (!parts.length) parts.push(`You can find this on the “${shortTitle(idx, navUrl)}” page.`);
          res.confidence = Math.max(res.confidence, 0.7);
        }
      }
      addLink(idx, res, navUrl);
      if (!res.citations.length && intents.includes('navigation')) addCitation(idx, res, navUrl);
    }
  }

  if (!parts.length) {
    const domain = qtoks.some((t) => idx.vocab.has(t) && (idx.vocab.get(t) || 0) > 2);
    const status = domain ? 'not_found' : 'out_of_scope';
    const r = { ...emptyResponse(intents), status, answer: status === 'not_found' ? MESSAGES.notFound : MESSAGES.outOfScope };
    if (status === 'not_found') { addLink(idx, r, 'contact.html', 'Contact Us'); r.suggested_follow_ups = ['How can I contact AdsTube?', 'Show me YouTube views plans']; }
    return finish(idx, r, session, raw, maxHistory);
  }

  res.answer = parts.filter(Boolean).join('\n\n');
  if (!rangeText) res.suggested_follow_ups = followUps(res, family);
  if (res.pricing.length) session.plans = res.pricing.map((p) => idx.kb.plans.find((pl) => planLabel(pl) === p.plan && pl.family === p.family)?.id).filter(Boolean);
  if (family) session.family = family;
  session.url = res.links[0]?.url || res.citations[0]?.url || session.url;
  return finish(idx, res, session, raw, maxHistory);
}

function followUps(res, family) {
  const s = [];
  if (res.pricing.length && !res.steps.length) s.push('How can I buy it?');
  if (res.pricing.length) s.push('Can you give me the direct link?');
  if (family && res.pricing.length < 3) s.push('Is there another plan?');
  if (!res.payment_methods.length) s.push('Which payment methods are accepted?');
  s.push('What is the refund policy?');
  return [...new Set(s)].slice(0, 3);
}

// Final gate: every link must be a known page or a recorded payment link; every ₹ amount must be backed by evidence.
export function validateResponse(idx, res) {
  const knownBuy = new Set(idx.kb.plans.flatMap((p) => [...p.buyLinks, ...(p.variants || [])].map((b) => b.href)));
  const okUrl = (u) => idx.pageByUrl.has(u);
  res.links = res.links.filter((l) => okUrl(l.url));
  res.citations = res.citations.filter((c) => okUrl(c.url));
  for (const p of res.pricing) {
    p.buy_links = p.buy_links.filter((b) => knownBuy.has(b.url) && PAYMENT_HOSTS.some((h) => new URL(b.url).hostname.replace(/^www\./, '') === h));
    p.variant_links = (p.variant_links || []).filter((b) => knownBuy.has(b.url));
    if (!okUrl(p.source_url)) p.source_url = '';
    if (p.detail_url && !okUrl(p.detail_url)) p.detail_url = '';
  }
  const evidence = [res.pricing.map((p) => p.context + ' ' + p.other_prices.map((o) => o.text).join(' ')).join(' '),
    ...res.citations.map((c) => c.snippet)].join(' ').replace(/,/g, '');
  // Lines that explicitly deny a user-stated price are corrections, not claims.
  const isClaim = (line) => !line.startsWith(NEGATION);
  const amounts = res.answer.split('\n').filter(isClaim).flatMap((l) => [...l.matchAll(/₹\s?([\d,]+)/g)].map((m) => m[1].replace(/,/g, '')));
  const unsupported = amounts.filter((a) => !evidence.includes(a));
  if (unsupported.length) {
    res.answer = res.answer.split('\n').filter((line) => !isClaim(line) || ![...line.matchAll(/₹\s?([\d,]+)/g)].some((m) => unsupported.includes(m[1].replace(/,/g, '')))).join('\n');
    res.notes.push('Removed an unsupported price claim.');
    if (!res.answer.trim()) { res.answer = MESSAGES.notFound; res.status = 'not_found'; }
  }
  if (res.pricing.some((p) => p.other_prices.length)) res.notes.push('Different prices for the same plan appear on different pages of the website.');
  res.confidence = Math.round(res.confidence * 100) / 100;
  return res;
}

function finish(idx, res, session, raw, maxHistory) {
  validateResponse(idx, res);
  if (res.pricing.length) res.last_verified_at = idx.kb.builtAt;
  session.history.push({ q: raw.slice(0, 200), status: res.status, intent: res.intent });
  if (session.history.length > maxHistory) session.history.splice(0, session.history.length - maxHistory);
  session.intents = res.intent;
  return res;
}

// Live check: re-read each priced page from the site and confirm the price still appears there.
export async function verifyPricesLive(res, fetchText) {
  if (!res.pricing.length) return res;
  const cache = new Map();
  let ok = 0, bad = 0;
  for (const p of res.pricing) {
    const url = p.source_url;
    if (!url) continue;
    try {
      if (!cache.has(url)) cache.set(url, fetchText(url));
      const html = await cache.get(url);
      const text = html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/,/g, '');
      const re = new RegExp(`(₹|Rs\\.?|INR)\\s*${p.amount}(?!\\d)`, 'i');
      if (re.test(text)) { p.live = 'verified'; ok++; } else { p.live = 'changed'; bad++; }
    } catch { p.live = 'unavailable'; }
  }
  res.verification_status = bad ? 'mismatch' : ok ? 'verified_live' : 'index';
  if (ok) res.last_verified_at = new Date().toISOString();
  if (bad) res.notes.push('A price could not be found on the live page any more — please check the plan page for the current price.');
  return res;
}
