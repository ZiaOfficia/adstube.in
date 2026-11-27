#!/usr/bin/env node
// End-to-end check of the real widget in headless Chrome/Edge (no extra dependencies; uses the DevTools protocol).
//   1) npm run serve   (in another terminal)   2) npm run e2e
// Env: E2E_URL (default http://localhost:8080/), BROWSER (path to chrome/msedge).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BASE = process.env.E2E_URL || 'http://localhost:8080/';
const CANDIDATES = [process.env.BROWSER, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
const exe = CANDIDATES.find((p) => fs.existsSync(p));
if (!exe) { console.error('No Chrome/Edge found; set BROWSER'); process.exit(2); }

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ata-e2e-'));
const port = 9300 + Math.floor(Math.random() * 500);
const proc = spawn(exe, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--window-size=1280,900', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ws, id = 0;
const pending = new Map();
const consoleErrors = [];
async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); break; }
    } catch { /* starting */ }
    await sleep(200);
  }
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    if (msg.method === 'Runtime.exceptionThrown') consoleErrors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') consoleErrors.push(msg.params.args.map((a) => a.value).join(' '));
  };
}
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evaluate = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); return r.result?.result?.value; };
async function waitFor(expr, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { if (await evaluate(expr)) return true; await sleep(100); } return false; }

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); };

async function askWidget(q) {
  const before = await evaluate('document.querySelectorAll(".ata-bot").length');
  await evaluate(`(() => { const i = document.querySelector('.ata-input'); i.value = ${JSON.stringify(q)}; document.querySelector('.ata-form').requestSubmit(); })()`);
  await waitFor(`document.querySelectorAll('.ata-bot').length > ${before} && !document.querySelector('.ata-typing')`);
  await sleep(1500); // let the progressive text reveal finish
  return evaluate(`(() => { const b = [...document.querySelectorAll('.ata-bot')].pop(); return { text: b.innerText, links: [...b.querySelectorAll('a')].map(a => ({ href: a.href, text: a.textContent, target: a.target })) }; })()`);
}

try {
  await connect();
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url: BASE + 'index.html' });
  check('launcher rendered on homepage', await waitFor('!!document.querySelector(".ata-launcher")'));
  await evaluate('document.querySelector(".ata-launcher").click()');
  check('panel opens with suggestions', await waitFor('!document.querySelector(".ata-panel").hidden && document.querySelectorAll(".ata-chip").length >= 3'));

  let r = await askWidget('What is the price of 10K views?');
  check('pricing answer shows Set Plan ₹1,500', /Set Plan/.test(r.text) && /₹1,500/.test(r.text), r.text.split('\n')[0]);
  check('live price verification ran', /checked against the live pages|price found on the live page/.test(r.text));
  check('detail link resolves to site page', r.links.some((l) => l.href === BASE + 'Set-Plan.html'));
  check('buy link opens PayU in new tab', r.links.some((l) => /payu\.in/.test(l.href) && l.target === '_blank'));

  r = await askWidget('how can I buy it?');
  check('follow-up keeps context and gives steps', /Set Plan/.test(r.text) && /Pricing/.test(r.text) && /Buy Now/.test(r.text));

  r = await askWidget('What is the capital of France?');
  check('out-of-scope refusal', /I can help you with information, services, and features available on this website\./.test(r.text));

  r = await askWidget('<img src=x onerror=window.__xss=1>');
  check('user input is rendered as text (no XSS)', (await evaluate('window.__xss === undefined')) === true);

  await evaluate('location.reload()');
  await waitFor('!!document.querySelector(".ata-launcher")');
  await evaluate('document.querySelector(".ata-launcher").click()');
  check('conversation persists across page loads (same tab)', await waitFor('document.querySelectorAll(".ata-user").length >= 3', 3000));
  await evaluate('document.querySelector(".ata-icon-btn").click()');
  check('clear conversation works', await waitFor('document.querySelectorAll(".ata-user").length === 0', 2000));

  await send('Page.navigate', { url: BASE + 'blog/index.html' });
  await waitFor('!!document.querySelector(".ata-launcher")');
  await evaluate('document.querySelector(".ata-launcher").click()');
  r = await askWidget('refund policy');
  check('works from /blog/ with correct relative links', r.links.some((l) => l.href === BASE + 'refund-policy.html'));

  await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 740, deviceScaleFactor: 2, mobile: true });
  const full = await evaluate('(() => { const r = document.querySelector(".ata-panel").getBoundingClientRect(); return r.width >= 370 && document.documentElement.scrollWidth <= 375 + 1; })()');
  check('mobile: panel goes full width without horizontal scroll', full === true);

  check('no JavaScript errors from the assistant', !consoleErrors.some((e) => /assistant|engine|ata-/i.test(e)), consoleErrors.filter((e) => /assistant|engine/i.test(e)).join(' | '));
} catch (e) {
  check('e2e run', false, e.message);
} finally {
  try { ws?.close(); } catch { /* ignore */ }
  proc.kill();
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* browser may still hold files */ }
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} end-to-end checks passed`);
process.exit(failed ? 1 : 0);
