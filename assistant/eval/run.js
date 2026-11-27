#!/usr/bin/env node
// Website-specific evaluation. Prints per-case failures and aggregate metrics; writes eval/results.json.
import fs from 'node:fs';
import { build } from '../src/build.js';
import { createIndex, answer, createSession } from '../src/engine.js';

const cases = JSON.parse(fs.readFileSync(new URL('./dataset.json', import.meta.url), 'utf8'));
const { kb } = build({ write: false });
const idx = createIndex(kb);
const known = new Set(kb.pages.map((p) => p.url));

const m = { total: 0, passed: 0, statusOk: 0, retrievalCases: 0, retrievalHit: 0, priceCases: 0, priceOk: 0, navCases: 0, navOk: 0,
  rejectCases: 0, rejectOk: 0, payCases: 0, payOk: 0, links: 0, validLinks: 0, groundedPrices: 0, priceClaims: 0, latencies: [], byLang: {} };
const failures = [];

for (const c of cases) {
  const s = createSession();
  const qs = c.conversation || [c.q];
  let r, ms = 0;
  for (const q of qs) { const t = performance.now(); r = answer(idx, q, s); ms = performance.now() - t; }
  m.latencies.push(ms);
  const errs = [];
  const wantStatus = c.status ? [].concat(c.status) : null;
  if (wantStatus) { if (wantStatus.includes(r.status)) m.statusOk++; else errs.push(`status ${r.status} ∉ ${wantStatus}`); }
  const urls = new Set([...r.links.map((l) => l.url), ...r.citations.map((x) => x.url), ...r.pricing.flatMap((p) => [p.detail_url, p.source_url])]);
  if (c.url) { m.retrievalCases++; if (urls.has(c.url)) m.retrievalHit++; else errs.push(`url ${c.url} missing (got ${[...urls].slice(0, 4)})`); }
  if (c.amount) {
    m.priceCases++;
    const p = r.pricing.find((x) => !c.plan || x.plan.startsWith(c.plan));
    if (p && p.amount === c.amount) m.priceOk++; else errs.push(`price ${c.plan} ${c.amount} ≠ ${p ? p.plan + ' ' + p.amount : 'none'}`);
  }
  if (c.path) { m.navCases++; if (JSON.stringify(r.navigation_path) === JSON.stringify(c.path)) m.navOk++; else errs.push(`path ${r.navigation_path}`); }
  if (c.steps && !r.steps.length) errs.push('no steps');
  if (c.buy && !r.pricing.some((p) => p.buy_links.length)) errs.push('no buy link');
  if (c.methods) { m.payCases++; if (c.methods.every((x) => r.payment_methods.includes(x))) m.payOk++; else errs.push(`methods ${r.payment_methods}`); }
  if (c.contains && !r.answer.includes(c.contains)) errs.push(`answer lacks "${c.contains}"`);
  if (c.noPlan && r.pricing.some((p) => p.plan.toLowerCase().includes(c.noPlan))) errs.push('invented plan');
  if (wantStatus && wantStatus.every((x) => x !== 'answered')) { m.rejectCases++; if (!r.citations.length && !r.pricing.length && wantStatus.includes(r.status)) m.rejectOk++; }
  // Every link must be a real page; every quoted price must exist in the knowledge base.
  for (const u of [...r.links.map((l) => l.url), ...r.citations.map((x) => x.url)]) { m.links++; if (known.has(u)) m.validLinks++; }
  const kbAmounts = new Set(kb.plans.flatMap((p) => p.offers.map((o) => o.amount)));
  for (const p of r.pricing) { m.priceClaims++; if (kbAmounts.has(p.amount)) m.groundedPrices++; }

  m.total++;
  const lang = (m.byLang[c.lang] ||= { total: 0, passed: 0 });
  lang.total++;
  if (!errs.length) { m.passed++; lang.passed++; } else failures.push({ q: qs.join(' → '), errs });
}

const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : 'n/a');
const sorted = [...m.latencies].sort((a, b) => a - b);
const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))].toFixed(2) + ' ms';
const summary = {
  cases: m.total, passed: m.passed, pass_rate: pct(m.passed, m.total), status_accuracy: pct(m.statusOk, cases.filter((c) => c.status).length),
  retrieval_hit_rate: pct(m.retrievalHit, m.retrievalCases), pricing_accuracy: pct(m.priceOk, m.priceCases), navigation_path_accuracy: pct(m.navOk, m.navCases),
  payment_method_accuracy: pct(m.payOk, m.payCases), out_of_scope_rejection: pct(m.rejectOk, m.rejectCases), link_validity: pct(m.validLinks, m.links),
  price_grounding: pct(m.groundedPrices, m.priceClaims), latency_p50: q(0.5), latency_p95: q(0.95),
  by_language: Object.fromEntries(Object.entries(m.byLang).map(([k, v]) => [k, `${v.passed}/${v.total}`])),
  kb: { pages: kb.pages.length, chunks: kb.docs.length, plans: kb.plans.length, bytes: JSON.stringify(kb).length }, llm_tokens: 0,
};
console.log(JSON.stringify(summary, null, 2));
if (failures.length) { console.log('\nFailures:'); for (const f of failures) console.log(`- ${f.q}\n    ${f.errs.join('\n    ')}`); }
fs.writeFileSync(new URL('./results.json', import.meta.url), JSON.stringify({ at: new Date().toISOString(), summary, failures }, null, 2));
