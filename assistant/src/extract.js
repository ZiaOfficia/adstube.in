// Turns one parsed page into knowledge: sections (chunks), plan price facts,
// payment ("Buy Now") links, FAQs, contacts, forms and internal link edges.
import path from 'node:path';
import crypto from 'node:crypto';
import { parseHtml } from './html.js';

// Payment gateways the site actually links to. Anything else is never offered as a payment link.
export const PAYMENT_HOSTS = { 'payu.in': 'PayU', 'u.payu.in': 'PayU', 'api.payu.in': 'PayU', 'pages.razorpay.com': 'Razorpay', 'rzp.io': 'Razorpay' };
const CHUNK_CHARS = Number(process.env.KB_CHUNK_CHARS || 900);

export const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);

const parseAmount = (s) => Number(String(s).replace(/[,\s]/g, ''));

// "5K+" -> 5000, "1Lac+" -> 100000, "10L+" -> 1000000, "1,000" -> 1000
export function parseQuantity(num, unit = '') {
  let n = parseFloat(String(num).replace(/,/g, ''));
  const u = unit.toLowerCase();
  if (u === 'k') n *= 1e3;
  else if (/^(l|lac|lakh|lacs|lakhs)$/.test(u)) n *= 1e5;
  else if (/^(m|million)$/.test(u)) n *= 1e6;
  return Math.round(n);
}

const QTY_RE = /(\d[\d,.]*)\s*(k|l|lac|lakh|m)?\s*\+?\s*(?:to\s*\d[\d,.]*\s*(?:k|l|lac)?\s*\+?\s*)?(?:hours?\s+of\s+)?(?:real\s+|genuine\s+)?(?:youtube\s+)?(?:video\s+)?(views?|subscribers?|subs\b|hours?|hrs|watch\s*time)/i;
export function quantityOf(text) {
  const m = text.match(QTY_RE);
  if (!m) return null;
  const unit = m[3].toLowerCase();
  const category = unit.startsWith('view') ? 'views' : unit.startsWith('sub') ? 'subscribers' : 'watchtime';
  return { qty: parseQuantity(m[1], m[2] || ''), category, label: m[0].trim() };
}

const PLAN_RE = /\b([A-Z][A-Za-z]{1,15}(?:\s+[A-Z][A-Za-z]{1,15})?)\s+plan\b/i;
const GENERIC_PLAN = /^(the|our|this|your|a|best|all|youtube|views|subscribers|monetization|revenue|pricing|price|footer|choose|select|which|any|every|plan)$/i;
function planNameIn(text) {
  const m = text.replace(/[“”"]/g, ' ').match(PLAN_RE);
  if (!m) return '';
  const words = m[1].split(/\s+/).filter((w) => !GENERIC_PLAN.test(w));
  if (!words.length) return '';
  const name = words.slice(-1)[0]; // "Super Giant" -> keep last word as the key, full name kept separately
  return name[0].toUpperCase() + name.slice(1).toLowerCase() + ' Plan';
}
const PRICE_RE = /(?:₹|\brs\.?|\binr\b)\s*([\d][\d,]*)(?:\s*\/-)?/gi;

export function resolveHref(fromUrl, href) {
  if (!href || /^(#|javascript:|data:)/i.test(href)) return null;
  if (/^(mailto:|tel:)/i.test(href)) return { kind: href.slice(0, href.indexOf(':')).toLowerCase(), value: href.slice(href.indexOf(':') + 1).trim() };
  if (/^(https?:)?\/\//i.test(href)) {
    try {
      const u = new URL(href, 'https://adstube.in/');
      const host = u.hostname.replace(/^www\./, '');
      if (host === 'adstube.in') return { kind: 'internal', value: u.pathname.replace(/^\//, '') || 'index.html', external: true };
      return { kind: 'external', value: u.href, host };
    } catch { return null; }
  }
  const clean = href.split('#')[0].split('?')[0];
  if (!clean) return null;
  const joined = path.posix.normalize(path.posix.join(path.posix.dirname(fromUrl), clean));
  if (joined.startsWith('..')) return null;
  return { kind: 'internal', value: joined.endsWith('/') ? joined + 'index.html' : joined };
}

function category(url, title) {
  const s = (url + ' ' + title).toLowerCase();
  if (url.startsWith('blog/')) return 'blog';
  if (/refund|privacy|terms|disclaimer/.test(s)) return 'policy';
  if (/faq/.test(s)) return 'faq';
  if (/contact/.test(s)) return 'contact';
  if (/plan|buy-youtube|pricing/.test(url.toLowerCase())) return 'pricing';
  if (/services|production|revenue-service/.test(s)) return 'service';
  return 'info';
}

export function extractPage(url, html) {
  const p = parseHtml(html);
  const robots = (p.meta.robots || '').toLowerCase();
  const title = p.title || url;
  const page = {
    url, title, hash: sha(html), description: p.meta.description || '', category: category(url, title),
    noindex: robots.includes('noindex'), sections: [], prices: [], buyLinks: [], faqs: [], forms: [], edges: [], contacts: [], menu: [], paymentMarks: [],
  };

  // ---- sections: heading-aware chunks of the main content (site-wide header/nav/footer excluded) ----
  const main = p.blocks.filter((b) => !b.nav && !b.footer);
  let heading = page.title, h1 = '';
  let acc = [];
  const push = () => {
    const text = acc.join('\n').trim();
    acc = [];
    if (text.length < 25) return;
    page.sections.push({ id: `${url}#${page.sections.length}`, heading, text });
  };
  const seen = new Set();
  for (const b of main) {
    if (b.heading && b.heading <= 4 && b.text.length < 160) {
      push();
      heading = b.text;
      if (!h1 && b.heading <= 2) h1 = b.text;
      continue;
    }
    if (seen.has(b.text) && b.text.length < 200) continue; // repeated widgets on the same page
    seen.add(b.text);
    if (acc.join('\n').length + b.text.length > CHUNK_CHARS) push();
    acc.push(b.text);
  }
  push();
  page.h1 = h1;

  // ---- FAQ pairs (bootstrap accordion: panel-title followed by panel-body) ----
  for (let i = 0; i < p.blocks.length; i++) {
    const b = p.blocks[i];
    if (/panel-title|panel-heading/.test(b.cls) && b.text.endsWith('?')) {
      const ans = [];
      for (let j = i + 1; j < p.blocks.length && ans.length < 6; j++) {
        if (/panel-title|panel-heading/.test(p.blocks[j].cls)) break;
        if (p.blocks[j].text !== 'Read More') ans.push(p.blocks[j].text);
      }
      if (ans.length) page.faqs.push({ q: b.text, a: ans.join(' ') });
    }
  }

  // ---- plan price facts (visible text only; image titles only supply plan-name hints) ----
  const hintAt = new Map();
  for (const img of p.images) { const n = planNameIn(img.title || img.alt); if (n) hintAt.set(img.blockIndex, n); }
  let lastPlan = '', lastPlanAt = -99, lastQty = null;
  p.blocks.forEach((b, i) => {
    if (b.nav || b.footer) return;
    if (hintAt.has(i)) { lastPlan = hintAt.get(i); lastPlanAt = i; }
    const named = planNameIn(b.text);
    if (named) { lastPlan = named; lastPlanAt = i; }
    const q = quantityOf(b.text);
    if (q) lastQty = { ...q, at: i };
    if (b.text.length > 160 && !b.heading) return; // prices inside prose stay searchable as text, not as plan facts
    for (const m of b.text.matchAll(PRICE_RE)) {
      const amount = parseAmount(m[1]);
      if (!amount || amount < 50) continue;
      const plan = named || (i - lastPlanAt <= 4 ? lastPlan : '');
      const qty = q || (lastQty && i - lastQty.at <= 4 ? lastQty : null);
      if (!plan && !qty) continue;
      page.prices.push({ plan, amount, currency: 'INR', quantity: qty?.qty ?? null, unitCategory: qty?.category ?? null,
        qtyLabel: qty?.label ?? '', text: b.text.slice(0, 220), url, headline: b.heading > 0 && b.heading <= 2, block: i });
    }
  });

  // ---- links: buy links, internal edges, contacts ----
  for (const l of p.links) {
    const r = resolveHref(url, l.href);
    if (!r) { if (l.inNav && l.isMenuToggle && l.text) page.menu.push({ label: l.text, to: '', parent: '', toggle: true }); continue; }
    const text = l.text || l.imgAlt || l.title;
    if (r.kind === 'tel' || r.kind === 'mailto') { page.contacts.push({ type: r.kind === 'tel' ? 'phone' : 'email', value: r.kind === 'tel' ? '+' + r.value.replace(/\D/g, '').replace(/^0+/, '') : r.value.toLowerCase(), label: text }); continue; }
    if (r.kind === 'external') {
      if (/whatsapp\.com|wa\.me/.test(r.host)) {
        const num = (r.value.match(/phone=(\d+)/) || r.value.match(/wa\.me\/(\d+)/) || [])[1];
        if (num) page.contacts.push({ type: 'whatsapp', value: '+' + num, label: text, href: r.value });
        continue;
      }
      const gateway = PAYMENT_HOSTS[r.host];
      if (gateway) {
        // Associate with the closest preceding price fact on this page.
        const before = page.prices.filter((x) => x.block < l.blockIndex).pop();
        page.buyLinks.push({ href: r.value, gateway, label: text || 'Buy Now', plan: before?.plan || '', amount: before?.amount ?? null, quantity: before?.quantity ?? null, unitCategory: before?.unitCategory ?? null });
      }
      continue;
    }
    page.edges.push({ to: r.value, text, inNav: l.inNav, inFooter: l.inFooter, menuParent: l.menuParent, isMenuToggle: !!l.isMenuToggle });
    if (l.inNav) page.menu.push({ label: text, to: r.value, parent: l.menuParent || '', toggle: !!l.isMenuToggle });
  }

  // ---- forms (structure only, never values) ----
  for (const f of p.forms) {
    const fields = f.fields.filter((x) => x.type !== 'submit' && x.type !== 'button').map((x) => ({ name: x.name, type: x.type, label: x.placeholder || x.name, required: x.required }));
    const submit = f.fields.find((x) => x.type === 'submit')?.value || f.buttons[0] || 'Submit';
    if (fields.length) page.forms.push({ name: f.name, fields, submit });
  }

  // ---- accepted payment marks shown on the page (logos) ----
  const MARKS = { upi: 'UPI', visa: 'Visa', mastercard: 'Mastercard', rupay: 'RuPay', 'net-banking': 'Net Banking', paytm: 'Paytm' };
  for (const img of p.images) {
    const f = img.src.toLowerCase().split('/').pop();
    for (const [k, v] of Object.entries(MARKS)) if (f.startsWith(k)) page.paymentMarks.push(v);
  }
  page.paymentMarks = [...new Set(page.paymentMarks)];
  return page;
}
