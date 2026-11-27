// Minimal, dependency-free HTML reader tuned for this site's static pages.
// It produces a flat list of visible text blocks (with structural context),
// anchors, images, forms and meta tags. Scripts, styles and HTML comments are
// dropped, so commented-out menu items never become "knowledge".

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const BLOCK = new Set(['p', 'div', 'li', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article', 'header', 'footer',
  'nav', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'form', 'button', 'label', 'dt', 'dd', 'dl', 'blockquote', 'main',
  'aside', 'option', 'select', 'textarea', 'figure', 'figcaption', 'center', 'address', 'hr']);

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rarr: '→', larr: '←', middot: '·', rsquo: '’', lsquo: '‘',
  rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', copy: '©', reg: '®', trade: '™', raquo: '»', laquo: '«', bull: '•', times: '×', rupee: '₹' };

export function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(cp); } catch { return ''; }
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

export const clean = (s) => decode(s).replace(/\s+/g, ' ').trim();

function parseAttrs(src) {
  const attrs = {};
  const re = /([^\s=\/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m;
  while ((m = re.exec(src))) attrs[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? '');
  return attrs;
}

const hasClass = (el, c) => (' ' + (el.attrs.class || '') + ' ').includes(' ' + c + ' ');

export function parseHtml(html) {
  const out = { title: '', meta: {}, links: [], blocks: [], images: [], forms: [], canonical: '' };
  const titleM = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleM) out.title = clean(titleM[1]);
  html = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|title)\b[\s\S]*?<\/\1\s*>/gi, ' ');

  const stack = [];
  let buf = '';
  let curAnchor = null;
  let curForm = null;
  let curLabel = null;

  const ctx = () => {
    const c = { nav: false, footer: false, header: false, form: false, classes: [] };
    for (const el of stack) {
      if (el.tag === 'nav' || hasClass(el, 'navbar-nav') || hasClass(el, 'dropdown-menu')) c.nav = true;
      if (el.tag === 'footer') c.footer = true;
      if (el.tag === 'header') c.header = true;
      if (el.tag === 'form') c.form = true;
    }
    for (let i = stack.length - 1; i >= 0 && c.classes.length < 3; i--) if (stack[i].attrs.class) c.classes.push(stack[i].attrs.class);
    return c;
  };
  const innermostBlock = () => { for (let i = stack.length - 1; i >= 0; i--) if (BLOCK.has(stack[i].tag)) return stack[i]; return null; };
  const flush = () => {
    const text = clean(buf);
    buf = '';
    if (!text) return;
    const blk = innermostBlock();
    const tag = blk ? blk.tag : 'body';
    const c = ctx();
    out.blocks.push({ text, tag, heading: /^h[1-6]$/.test(tag) ? Number(tag[1]) : 0, cls: blk?.attrs.class || '', ...c });
  };

  const re = /<\/?([a-zA-Z][\w-]*)((?:\s+[^\s=>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>|([^<]+)|</g;
  let m;
  while ((m = re.exec(html))) {
    if (m[3] !== undefined || m[0] === '<') {
      const t = m[3] ?? '<';
      buf += t;
      if (curAnchor) curAnchor.text += t;
      if (curLabel) curLabel.text += t;
      continue;
    }
    const tag = m[1].toLowerCase();
    const closing = m[0][1] === '/';
    if (!closing) {
      const attrs = parseAttrs(m[2] || '');
      if (tag === 'meta') {
        const k = (attrs.name || attrs.property || '').toLowerCase();
        if (k) out.meta[k] = attrs.content || '';
        continue;
      }
      if (tag === 'link') { if ((attrs.rel || '').toLowerCase() === 'canonical') out.canonical = attrs.href || ''; continue; }
      if (BLOCK.has(tag)) flush();
      if (tag === 'img') {
        out.images.push({ src: attrs.src || '', alt: clean(attrs.alt || ''), title: clean(attrs.title || ''), blockIndex: out.blocks.length });
        if (curAnchor) curAnchor.imgAlt = clean(attrs.alt || attrs.title || '');
      }
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        if (curForm && (attrs.type || '').toLowerCase() !== 'hidden') {
          curForm.fields.push({ tag, type: (attrs.type || tag).toLowerCase(), name: attrs.name || '', placeholder: clean(attrs.placeholder || ''),
            required: 'required' in attrs, value: tag === 'input' && /submit|button/i.test(attrs.type || '') ? clean(attrs.value || '') : '' });
        }
      }
      if (VOID.has(tag) || m[0].endsWith('/>')) continue;
      const el = { tag, attrs };
      // Menu awareness: remember the label of an enclosing dropdown <li>.
      if (tag === 'a') {
        const c = ctx();
        let menuParent = '';
        for (let i = stack.length - 1; i >= 0; i--) {
          const s = stack[i];
          if (s.tag === 'li' && hasClass(s, 'dropdown')) { if (s.menuLabel !== undefined) menuParent = s.menuLabel; else s.pendingToggle = true; break; }
        }
        curAnchor = { href: attrs.href || '', text: '', imgAlt: '', title: clean(attrs.title || ''), cls: attrs.class || '', target: attrs.target || '',
          inNav: c.nav, inFooter: c.footer, inHeader: c.header, menuParent, blockIndex: out.blocks.length, owner: stack.findLast?.((s) => s.pendingToggle) };
      }
      if (tag === 'form') { curForm = { name: attrs.name || attrs.id || '', action: attrs.action || '', method: (attrs.method || 'get').toLowerCase(), fields: [], labels: [], buttons: [], blockIndex: out.blocks.length }; out.forms.push(curForm); }
      if (tag === 'label' && curForm) curLabel = { text: '' };
      stack.push(el);
    } else {
      let i = stack.length - 1;
      while (i >= 0 && stack[i].tag !== tag) i--;
      if (i < 0) continue;
      if (BLOCK.has(tag)) flush();
      if (tag === 'a' && curAnchor) {
        curAnchor.text = clean(curAnchor.text);
        const owner = curAnchor.owner;
        delete curAnchor.owner;
        if (owner && owner.menuLabel === undefined) { owner.menuLabel = curAnchor.text; curAnchor.isMenuToggle = true; owner.pendingToggle = false; }
        out.links.push(curAnchor);
        curAnchor = null;
      }
      if (tag === 'label' && curLabel && curForm) { const t = clean(curLabel.text); if (t) curForm.labels.push(t); curLabel = null; }
      if (tag === 'button' && curForm) { const last = out.blocks[out.blocks.length - 1]; if (last && last.tag === 'button') curForm.buttons.push(last.text); }
      if (tag === 'form') curForm = null;
      stack.length = i;
    }
  }
  flush();
  return out;
}
