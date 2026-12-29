// Refresh the course info page using the logged-in browser context, then print progress.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const STATE_DIR = path.resolve(process.env.WELEARN_STATE_DIR || path.join(ROOT, '.state'));
fs.mkdirSync(STATE_DIR, { recursive: true });
const browser = await chromium.connectOverCDP(process.env.WELEARN_CDP || 'http://127.0.0.1:9222');
const ctx = browser.contexts()[0];
const CID = process.env.WELEARN_CID || '4450';
const r = await ctx.request.get(`https://welearn.sflep.com/student/course_info.aspx?cid=${CID}`, { timeout: 30000 });
const body = await r.text();
fs.writeFileSync(path.join(STATE_DIR, 'course_info_now.html'), body);
console.log('status', r.status(), 'len', body.length);
// Drop the CDP connection; do not call browser.close(), which can shut down Edge itself.
process.exit(0);
