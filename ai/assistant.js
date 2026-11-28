/* AdsTube site assistant widget. Loads lazily on first open; answers only from ai/kb.json.
   Include on any page with: <script src="ai/assistant.js" defer></script> (use ../ai/... from /blog/). */
(function () {
  'use strict';
  if (window.__adstubeAssistant) return;
  window.__adstubeAssistant = true;

  var script = document.currentScript || document.querySelector('script[src*="ai/assistant.js"]');
  var AI_BASE = new URL('.', script.src).href;          // .../ai/
  var SITE_BASE = new URL('..', AI_BASE).href;          // site root, works on any domain/staging/local
  var STORE_KEY = 'adstube-assistant-v1';
  var SUGGESTED = ['YouTube views plans and prices', 'How do I buy a plan?', 'Which payment methods are accepted?', 'What is the refund policy?', 'How can I contact AdsTube?'];

  var engine = null, idx = null, kb = null, loading = null;
  var state = load() || { messages: [], session: null };

  function load() { try { return JSON.parse(sessionStorage.getItem(STORE_KEY)); } catch (e) { return null; } }
  function save() { try { sessionStorage.setItem(STORE_KEY, JSON.stringify({ messages: state.messages.slice(-30), session: state.session })); } catch (e) { /* private mode */ } }
  function track(name, params) { try { if (typeof window.gtag === 'function') window.gtag('event', name, params); } catch (e) { /* analytics optional */ } }

  function siteUrl(rel) { return new URL(rel, SITE_BASE).href; }
  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    if (attrs) for (var k in attrs) { if (k === 'text') n.textContent = attrs[k]; else if (k === 'class') n.className = attrs[k]; else n.setAttribute(k, attrs[k]); }
    (children || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }

  // ---------- UI ----------
  var css = document.createElement('link');
  css.rel = 'stylesheet'; css.href = AI_BASE + 'assistant.css';
  document.head.appendChild(css);

  var launcher = el('button', { class: 'ata-launcher', type: 'button', 'aria-label': 'Open AdsTube assistant', 'aria-expanded': 'false', 'aria-controls': 'ata-panel' }, [
    el('span', { class: 'ata-launcher-icon', 'aria-hidden': 'true', text: '💬' }), el('span', { class: 'ata-launcher-text', text: 'Ask AdsTube' })]);
  var log = el('div', { class: 'ata-log', role: 'log', 'aria-live': 'polite', 'aria-relevant': 'additions' });
  var input = el('textarea', { class: 'ata-input', rows: '1', maxlength: '500', placeholder: 'Ask in English, हिंदी or Hinglish…', 'aria-label': 'Your question' });
  var send = el('button', { class: 'ata-send', type: 'submit', 'aria-label': 'Send', text: '➤' });
  var form = el('form', { class: 'ata-form', novalidate: '' }, [input, send]);
  var clearBtn = el('button', { class: 'ata-icon-btn', type: 'button', 'aria-label': 'Clear conversation', title: 'Clear conversation', text: '🗑' });
  var closeBtn = el('button', { class: 'ata-icon-btn', type: 'button', 'aria-label': 'Close assistant', title: 'Close', text: '✕' });
  var panel = el('div', { class: 'ata-panel', id: 'ata-panel', role: 'dialog', 'aria-label': 'AdsTube assistant', hidden: '' }, [
    el('div', { class: 'ata-head' }, [
      el('div', {}, [el('strong', { text: 'AdsTube Assistant' }), el('small', { text: 'Answers only from this website' })]),
      el('div', { class: 'ata-head-actions' }, [clearBtn, closeBtn])]),
    log, form]);
  var root = el('div', { class: 'ata-root' }, [panel, launcher]);

  function mount() { document.body.appendChild(root); }
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);

  function open() {
    panel.hidden = false; launcher.setAttribute('aria-expanded', 'true'); root.classList.add('ata-open');
    if (!log.childNodes.length) renderAll();
    input.focus();
    ensureLoaded().catch(function () { /* surfaced on send */ });
  }
  function close() { panel.hidden = true; launcher.setAttribute('aria-expanded', 'false'); root.classList.remove('ata-open'); launcher.focus(); }
  launcher.addEventListener('click', function () { panel.hidden ? open() : close(); });
  closeBtn.addEventListener('click', close);
  panel.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
  clearBtn.addEventListener('click', function () { state = { messages: [], session: null }; save(); log.textContent = ''; renderAll(); input.focus(); });
  input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit ? form.requestSubmit() : submit(); } });
  form.addEventListener('submit', function (e) { e.preventDefault(); submit(); });

  function ensureLoaded() {
    if (idx) return Promise.resolve();
    if (!loading) {
      loading = Promise.all([
        import(AI_BASE + 'engine.js'),
        fetch(AI_BASE + 'kb.json', { credentials: 'same-origin' }).then(function (r) { if (!r.ok) throw new Error('kb ' + r.status); return r.json(); }),
      ]).then(function (res) {
        engine = res[0]; kb = res[1]; idx = engine.createIndex(kb);
        if (!state.session) state.session = engine.createSession();
      }).catch(function (e) { loading = null; throw e; });
    }
    return loading;
  }

  function renderAll() {
    log.textContent = '';
    if (!state.messages.length) {
      log.appendChild(bubble('bot', [el('p', { text: 'Hi! I can help you find AdsTube plans, prices, payment steps, policies and pages on this website.' }), chips(SUGGESTED)]));
      return;
    }
    state.messages.forEach(function (m) { log.appendChild(m.role === 'user' ? userBubble(m.text) : botBubble(m.res, m.q, false)); });
    log.scrollTop = log.scrollHeight;
  }

  function bubble(role, children) { return el('div', { class: 'ata-msg ata-' + role }, children); }
  function userBubble(text) { return bubble('user', [el('p', { text: text })]); }
  function chips(list) {
    return el('div', { class: 'ata-chips' }, list.map(function (q) {
      var b = el('button', { type: 'button', class: 'ata-chip', text: q });
      b.addEventListener('click', function () { input.value = q; submit(); });
      return b;
    }));
  }

  function link(url, label, external) {
    var a = el('a', { href: external ? url : siteUrl(url), text: label });
    if (external) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    return a;
  }

  function botBubble(res, q, animate) {
    var body = el('div', { class: 'ata-answer' });
    var paras = String(res.answer || '').split(/\n+/);
    paras.forEach(function (p) { body.appendChild(el('p', { text: animate ? '' : p, 'data-full': p })); });
    var parts = [body];

    if (res.pricing && res.pricing.length) {
      var tbl = el('ul', { class: 'ata-prices' });
      res.pricing.forEach(function (p) {
        var li = el('li', {}, [el('span', { class: 'ata-plan', text: p.plan }), el('span', { class: 'ata-amt', text: p.display })]);
        var acts = el('span', { class: 'ata-price-links' });
        if (p.detail_url) acts.appendChild(link(p.detail_url, 'Details'));
        (p.buy_links || []).forEach(function (b) { var a = link(b.url, 'Buy Now (' + b.gateway + ')', true); a.className = 'ata-buy'; acts.appendChild(a); });
        (p.variant_links || []).forEach(function (b) { var a = link(b.url, 'Buy: ' + b.label, true); a.className = 'ata-buy'; acts.appendChild(a); });
        li.appendChild(acts);
        if (p.live === 'verified') li.appendChild(el('small', { class: 'ata-ok', text: '✓ price found on the live page just now' }));
        if (p.live === 'changed') li.appendChild(el('small', { class: 'ata-warn', text: '⚠ price not found on the live page — please check the plan page' }));
        tbl.appendChild(li);
      });
      parts.push(tbl);
    }
    if (res.steps && res.steps.length) {
      parts.push(el('div', { class: 'ata-sec' }, [el('strong', { text: 'How to reach it' }),
        res.navigation_path && res.navigation_path.length ? el('div', { class: 'ata-path', text: res.navigation_path.join(' › ') }) : null,
        el('ol', {}, res.steps.map(function (s) { return el('li', { text: s }); }))]));
    }
    if (res.links && res.links.length) {
      parts.push(el('div', { class: 'ata-sec' }, [el('strong', { text: 'Direct links' }),
        el('ul', { class: 'ata-links' }, res.links.slice(0, 6).map(function (l) { return el('li', {}, [link(l.url, l.label)]); }))]));
    }
    if (res.citations && res.citations.length) {
      var src = el('details', { class: 'ata-sources' }, [el('summary', { text: 'Sources (' + res.citations.length + ')' }),
        el('ul', {}, res.citations.slice(0, 6).map(function (c) { return el('li', {}, [link(c.url, c.title)]); }))]);
      parts.push(src);
    }
    (res.notes || []).forEach(function (n) { parts.push(el('p', { class: 'ata-note', text: n })); });
    if (res.pricing && res.pricing.length && res.last_verified_at) {
      parts.push(el('p', { class: 'ata-meta', text: (res.verification_status === 'verified_live' ? 'Prices checked against the live pages: ' : 'Prices from the site index built: ') + new Date(res.last_verified_at).toLocaleString() }));
    }

    var tools = el('div', { class: 'ata-tools' });
    var copy = el('button', { type: 'button', class: 'ata-tool', text: 'Copy', 'aria-label': 'Copy answer' });
    copy.addEventListener('click', function () {
      var t = [res.answer].concat((res.pricing || []).map(function (p) { return p.plan + ': ' + p.display; }), (res.links || []).map(function (l) { return siteUrl(l.url); })).join('\n');
      (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { copy.textContent = 'Copied'; }, function () { copy.textContent = 'Copy failed'; });
    });
    tools.appendChild(copy);
    if (q) {
      var retry = el('button', { type: 'button', class: 'ata-tool', text: 'Retry', 'aria-label': 'Ask again' });
      retry.addEventListener('click', function () { input.value = q; submit(); });
      tools.appendChild(retry);
    }
    ['👍', '👎'].forEach(function (f, i) {
      var b = el('button', { type: 'button', class: 'ata-tool', text: f, 'aria-label': i ? 'Not helpful' : 'Helpful' });
      b.addEventListener('click', function () { track('assistant_feedback', { helpful: i ? 'no' : 'yes', intent: (res.intent || []).join(','), status: res.status }); tools.querySelectorAll('.ata-fb').forEach(function (x) { x.disabled = true; }); b.textContent += ' ✓'; });
      b.classList.add('ata-fb');
      tools.appendChild(b);
    });
    parts.push(tools);
    if (res.suggested_follow_ups && res.suggested_follow_ups.length) parts.push(chips(res.suggested_follow_ups));
    var node = bubble('bot', parts);
    if (animate) typeOut(body);
    return node;
  }

  // Progressive reveal of the (already validated) answer text.
  function typeOut(body) {
    var ps = Array.prototype.slice.call(body.querySelectorAll('p'));
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) { ps.forEach(function (p) { p.textContent = p.getAttribute('data-full'); }); return; }
    var i = 0, w = 0, words = ps.map(function (p) { return p.getAttribute('data-full').split(' '); });
    (function step() {
      if (i >= ps.length) return;
      w = Math.min(w + 3, words[i].length);
      ps[i].textContent = words[i].slice(0, w).join(' ');
      if (w >= words[i].length) { i++; w = 0; }
      log.scrollTop = log.scrollHeight;
      setTimeout(step, 18);
    })();
  }

  var busy = false;
  function submit() {
    var q = input.value.trim();
    if (!q || busy) return;
    if (q.length > 500) q = q.slice(0, 500);
    busy = true; send.disabled = true; input.value = '';
    if (!state.messages.length) log.textContent = '';
    state.messages.push({ role: 'user', text: q });
    log.appendChild(userBubble(q));
    var typing = bubble('bot', [el('span', { class: 'ata-typing', 'aria-label': 'Assistant is typing' }, [el('i'), el('i'), el('i')])]);
    log.appendChild(typing); log.scrollTop = log.scrollHeight;

    ensureLoaded().then(function () {
      var res = engine.answer(idx, q, state.session);
      return engine.verifyPricesLive(res, function (u) {
        return fetch(siteUrl(u), { credentials: 'same-origin', cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.text(); });
      }).catch(function () { return res; });
    }).then(function (res) {
      typing.remove();
      state.messages.push({ role: 'bot', res: res, q: q });
      log.appendChild(botBubble(res, q, true));
      track('assistant_query', { intent: (res.intent || []).join(','), status: res.status });
      save();
    }).catch(function () {
      typing.remove();
      log.appendChild(bubble('bot', [el('p', { text: 'Sorry, the assistant could not load right now. Please try again, or use the Contact Us page.' }), link('contact.html', 'Contact Us')]));
      track('assistant_error', {});
    }).then(function () { busy = false; send.disabled = false; log.scrollTop = log.scrollHeight; input.focus(); });
  }
})();
