#!/usr/bin/env node
// Adds (or with --remove, removes) the assistant <script> tag on every public page. Idempotent.
import fs from 'node:fs';
import path from 'node:path';
import { SITE_ROOT, listPages } from './build.js';

const MARK = 'data-adstube-assistant';
const remove = process.argv.includes('--remove');
let changed = 0;
for (const rel of listPages()) {
  const file = path.join(SITE_ROOT, rel);
  const html = fs.readFileSync(file, 'utf8');
  const prefix = '../'.repeat(rel.split('/').length - 1);
  const tag = `<script src="${prefix}ai/assistant.js" defer ${MARK}></script>`;
  const stripped = html.replace(new RegExp(`<script[^>]*${MARK}[^>]*></script>(?:\r?\n)*`, 'g'), '');
  let next = stripped;
  if (!remove) {
    const i = stripped.toLowerCase().lastIndexOf('</body>');
    if (i < 0) { console.warn(`skip (no </body>): ${rel}`); continue; }
    const eol = stripped.includes('\r\n') ? '\r\n' : '\n';
    next = stripped.slice(0, i) + tag + eol + stripped.slice(i);
  }
  if (next !== html) { fs.writeFileSync(file, next); changed++; }
}
console.log(`${remove ? 'Removed from' : 'Injected into'} ${changed} page(s).`);
