#!/usr/bin/env node
// Builds ai/kb.json — the assistant's only source of knowledge — from the site's own HTML.
//   node src/build.js           incremental build (unchanged pages are reused from cache)
//   node src/build.js --full    ignore cache
//   node src/build.js --check   exit 1 if ai/kb.json is stale (use before uploading)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractPage, sha, quantityOf } from './extract.js';
import { tokenize } from './engine.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SITE_ROOT = path.resolve(process.env.SITE_ROOT || path.join(HERE, '..', '..'));
const OUT_DIR = path.join(SITE_ROOT, 'ai');
const CACHE = path.join(HERE, '..', '.cache', 'pages.json');
const EXTRACTOR_VERSION = sha(fs.readFileSync(path.join(HERE, 'extract.js'), 'utf8') + fs.readFileSync(path.join(HERE, 'html.js'), 'utf8'));

// Pages that are not public knowledge: an internal link dump and the post-form thank-you page.
const EXCLUDE = new Set((process.env.KB_EXCLUDE || 'payment-links.html,thanks.html').split(',').map((s) => s.trim()).filter(Boolean));
const SCAN_DIRS = ['', 'blog'];

export function listPages(root = SITE_ROOT) {
  const files = [];
  for (const d of SCAN_DIRS) {
    const dir = path.join(root, d);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) if (f.toLowerCase().endsWith('.html')) files.push(d ? `${d}/${f}` : f);
  }
  return files.filter((f) => !EXCLUDE.has(f)).sort();
}

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function familyFor(url, unit, text) {
  const u = url.toLowerCase();
  if (/revenue/.test(u) || /$d/.test(text)) return 'revenue';
  if (/monet/.test(u)) return 'watchtime';
  if (/subscriber|subs-plan/.test(u)) return 'subscribers';
  if (/views|-plan.html$/.test(u)) return unit === 'watchtime' ? 'watchtime' : unit || 'views';
  return unit || 'views';
}

const PAY_OVERRIDES = JSON.parse(fs.readFileSync(new URL('./payment-links.json', import.meta.url), 'utf8'));

function buildPlans(pages) {
  // A plan is identified by category + name (or quantity when the site shows no name).
  const plans = new Map();
  const pageByUrl = new Map(pages.map((p) => [p.url, p]));
  for (const p of pages) {
    for (const f of p.prices) {
      const family = familyFor(p.url, f.unitCategory, f.text);
      const key = f.plan ? `${family}:${norm(f.plan)}` : `${family}:q${f.quantity}`;
      if (!plans.has(key)) plans.set(key, { id: key.replace(/[^a-z0-9]+/g, '-'), name: f.plan || '', family, quantity: f.quantity, qtyLabel: f.qtyLabel, offers: [], buyLinks: [], detailUrl: '' });
      const pl = plans.get(key);
      if (!pl.quantity && f.quantity) { pl.quantity = f.quantity; pl.qtyLabel = f.qtyLabel; }
      if (!pl.offers.some((o) => o.url === f.url && o.amount === f.amount)) {
        pl.offers.push({ amount: f.amount, currency: 'INR', url: f.url, text: f.text, headline: f.headline, gst: /gst/i.test(f.text) });
      }
      if (f.headline && f.plan && !pl.detailUrl) pl.detailUrl = f.url;
    }
    for (const b of p.buyLinks) {
      const family = familyFor(p.url, b.unitCategory, '');
      const key = b.plan ? `${family}:${norm(b.plan)}` : `${family}:q${b.quantity}`;
      const pl = plans.get(key);
      if (pl && !pl.buyLinks.some((x) => x.href === b.href && x.page === p.url)) pl.buyLinks.push({ href: b.href, gateway: b.gateway, page: p.url, amount: b.amount });
    }
  }
  // Plan detail pages that only exist as "Info" links: match by plan name in the page headline.
  for (const pl of plans.values()) {
    if (pl.detailUrl || !pl.name) continue;
    const hit = pages.find((p) => p.h1 && norm(p.h1).startsWith(norm(pl.name)) && p.category === 'pricing');
    if (hit) pl.detailUrl = hit.url;
    if (pl.detailUrl && !pageByUrl.has(pl.detailUrl)) pl.detailUrl = '';
  }
  for (const [k, pl] of plans) {
    if (pl.name) continue;
    const twin = [...plans.values()].find((x) => x.name && x.family === pl.family && x.quantity === pl.quantity);
    if (!twin) continue;
    for (const o of pl.offers) if (!twin.offers.some((t) => t.url === o.url && t.amount === o.amount)) twin.offers.push(o);
    for (const l of pl.buyLinks) if (!twin.buyLinks.some((t) => t.href === l.href)) twin.buyLinks.push(l);
    plans.delete(k);
  }
  for (const pl of plans.values()) {
    if (pl.detailUrl || !pl.quantity) continue;
    const hit = pages.find((p) => p.category === 'pricing' && familyFor(p.url, '', '') === pl.family && /plan/i.test(p.url) && quantityOf(p.title)?.qty === pl.quantity);
    if (hit) pl.detailUrl = hit.url;
  }
  for (const pl of plans.values()) {
    if (pl.detailUrl || !pl.name) continue;
    const word = norm(pl.name).replace(/ plan$/, '');
    const hit = pages.find((p) => new RegExp(`(^|-)${word}-plan.html$`, 'i').test(p.url));
    if (hit) pl.detailUrl = hit.url;
  }
  for (const pl of plans.values()) {
    const amounts = [...new Set(pl.offers.map((o) => o.amount))];
    const detail = pl.offers.find((o) => o.url === pl.detailUrl && o.headline);
    pl.primary = detail ? detail.amount : pl.offers[0].amount;
    pl.conflict = amounts.length > 1;
    // Owner-verified payment links replace whatever the extractor guessed (see payment-links.json).
    const href = PAY_OVERRIDES[pl.id];
    if (href) pl.buyLinks = [{ href, gateway: 'PayU', page: pl.detailUrl || '', amount: null, verified: true }];
    const v = PAY_OVERRIDES.variants?.[pl.id];
    if (v) pl.variants = [{ label: v.label, href: v.href, gateway: 'PayU' }];
  }
  return [...plans.values()].filter((p) => p.offers.length);
}

function buildMenu(home) {
  const tops = [];
  for (const m of home.menu) {
    if (m.parent) continue;
    if (/^\+?\d/.test(m.label) || /^https?:/.test(m.to)) continue;
    tops.push({ label: m.label, url: m.to || '', children: [] });
  }
  for (const m of home.menu) {
    if (!m.parent) continue;
    const t = tops.find((x) => x.label === m.parent);
    if (t) t.children.push({ label: m.label, url: m.to });
  }
  return tops;
}

export function build({ full = false, check = false, root = SITE_ROOT, write = true } = {}) {
  const started = Date.now();
  let cache = {};
  if (!full && fs.existsSync(CACHE)) {
    try { const c = JSON.parse(fs.readFileSync(CACHE, 'utf8')); if (c.v === EXTRACTOR_VERSION) cache = c.pages; } catch { /* rebuild */ }
  }
  const files = listPages(root);
  const pages = [];
  const stats = { added: 0, changed: 0, unchanged: 0, removed: 0, skippedNoindex: 0, failed: [] };
  for (const f of files) {
    let html;
    try { html = fs.readFileSync(path.join(root, f), 'utf8'); } catch (e) { stats.failed.push(f); continue; }
    const h = sha(html);
    let page = cache[f]?.hash === h ? cache[f] : null;
    if (page) stats.unchanged++;
    else {
      try { page = extractPage(f, html); } catch (e) { stats.failed.push(`${f}: ${e.message}`); continue; }
      stats[cache[f] ? 'changed' : 'added']++;
    }
    if (page.noindex) { stats.skippedNoindex++; continue; }
    pages.push(page);
  }
  stats.removed = Object.keys(cache).filter((k) => !files.includes(k)).length;

  const known = new Set(pages.map((p) => p.url));
  const home = pages.find((p) => p.url === 'index.html');
  const menu = home ? buildMenu(home) : [];

  // Navigation graph: only edges to pages that actually exist (dead links are reported, never served).
  const deadLinks = [];
  const graph = {};
  for (const p of pages) {
    const out = [];
    for (const e of p.edges) {
      if (!known.has(e.to)) { if (/\.html$/.test(e.to)) deadLinks.push({ from: p.url, to: e.to }); continue; }
      if (e.to === p.url || out.some((o) => o.to === e.to)) continue;
      if (e.text) out.push({ to: e.to, text: e.text.slice(0, 80), nav: e.inNav, footer: e.inFooter });
    }
    graph[p.url] = out;
  }

  // Site-wide facts aggregated with their evidence pages.
  const contacts = new Map();
  const marks = new Map();
  for (const p of pages) {
    for (const c of p.contacts) { const k = c.type + c.value; if (!contacts.has(k)) contacts.set(k, { ...c, pages: [] }); const x = contacts.get(k); if (x.pages.length < 3) x.pages.push(p.url); x.count = (x.count || 0) + 1; }
    for (const m of p.paymentMarks) { if (!marks.has(m)) marks.set(m, []); marks.get(m).push(p.url); }
  }

  const docs = [];
  for (const p of pages) {
    for (const s of p.sections) docs.push({ id: s.id, url: p.url, heading: s.heading, text: s.text, kind: 'section' });
    p.faqs.forEach((f, i) => docs.push({ id: `${p.url}#faq${i}`, url: p.url, heading: f.q, text: f.a, kind: 'faq' }));
  }

  const plans = buildPlans(pages);
  const kb = {
    version: 1,
    builtAt: new Date().toISOString(),
    site: { name: 'AdsTube', homeUrl: 'index.html' },
    pages: pages.map((p) => ({ url: p.url, title: p.title, h1: p.h1, description: p.description, category: p.category, hash: p.hash,
      tokens: tokenize(`${p.title} ${p.h1} ${p.url.replace(/[-_/.]/g, ' ')} ${p.description}`).join(' '),
      forms: p.forms, buyLinks: p.buyLinks.length })),
    menu, graph, plans, docs,
    contacts: [...contacts.values()].sort((a, b) => b.count - a.count),
    paymentMethods: [...marks.entries()].map(([name, pages]) => ({ name, pages })),
    paymentGateways: [...new Set(plans.flatMap((p) => p.buyLinks.map((b) => b.gateway)))],
  };
  const body = JSON.stringify(kb);
  const contentHash = sha(JSON.stringify({ ...kb, builtAt: '' }));
  kb.contentHash = contentHash;

  const report = { files: files.length, pages: pages.length, docs: docs.length, plans: plans.length, priceConflicts: plans.filter((p) => p.conflict).length,
    deadLinks: deadLinks.length, ms: Date.now() - started, ...stats };

  const outFile = path.join(root, 'ai', 'kb.json');
  if (check) {
    let old = null;
    try { old = JSON.parse(fs.readFileSync(outFile, 'utf8')); } catch { /* missing */ }
    return { stale: !old || old.contentHash !== contentHash, report };
  }
  if (write) {
    fs.mkdirSync(path.join(root, 'ai'), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify({ ...kb }));
    fs.mkdirSync(path.dirname(CACHE), { recursive: true });
    fs.writeFileSync(CACHE, JSON.stringify({ v: EXTRACTOR_VERSION, pages: Object.fromEntries(pages.map((p) => [p.url, p])) }));
    fs.writeFileSync(path.join(HERE, '..', '.cache', 'build-report.json'), JSON.stringify({ ...report, deadLinkList: deadLinks, conflicts: plans.filter((p) => p.conflict).map((p) => ({ plan: p.name || p.qtyLabel, family: p.family, offers: p.offers.map((o) => `${o.amount} @ ${o.url}`) })) }, null, 2));
    // Keep the browser engine in sync with the tested source.
    fs.copyFileSync(path.join(HERE, 'engine.js'), path.join(root, 'ai', 'engine.js'));
  }
  void body;
  return { kb, report };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = new Set(process.argv.slice(2));
  const r = build({ full: args.has('--full'), check: args.has('--check') });
  if (args.has('--check')) {
    console.log(r.stale ? 'ai/kb.json is STALE — run `npm run build`' : 'ai/kb.json is up to date');
    process.exit(r.stale ? 1 : 0);
  }
  console.log(JSON.stringify(r.report, null, 2));
  console.log(`Wrote ${path.relative(process.cwd(), OUT_DIR)}/kb.json and engine.js; details in .cache/build-report.json`);
}
