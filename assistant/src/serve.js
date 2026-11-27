#!/usr/bin/env node
// Local static preview of the site (like GoDaddy/IIS serves it): npm run serve -> http://localhost:8080
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { SITE_ROOT } from './build.js';

const PORT = Number(process.env.PORT || 8080);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.pdf': 'application/pdf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
http.createServer((req, res) => {
  let rel;
  try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
  const file = path.join(SITE_ROOT, path.normalize(rel).replace(/^[\\/]+/, ''));
  // Never serve outside the site or the build tooling folder.
  if (!file.startsWith(SITE_ROOT) || /[\\/](assistant|\.git)([\\/]|$)/.test(file.slice(SITE_ROOT.length))) { res.writeHead(403).end('Forbidden'); return; }
  const target = fs.existsSync(file) && fs.statSync(file).isDirectory() ? path.join(file, 'index.html') : file;
  fs.readFile(target, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' }).end(buf);
  });
}).listen(PORT, () => console.log(`AdsTube preview on http://localhost:${PORT}/`));
