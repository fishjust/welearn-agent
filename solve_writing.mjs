// Submit an original essay through the real WE Learn writing widget (CDP into the logged-in Edge).
// The courseware's own qwen_cet6 AI marking callback decides completion; this script only types,
// clicks the native Submit/confirm buttons and waits for the native setscoinfo completion save.
// Usage: node solve_writing.mjs m-3-1-25 m-3-2-25 ...   (or --file list.txt)
// Essays are selected from essays/accounts/<account-key>/<sco>.txt, where account-key is derived
// from the live platform UID observed in the native requests. Missing/duplicate work is refused.
import { chromium } from 'playwright-core';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const STATE_DIR = path.resolve(process.env.WELEARN_STATE_DIR || path.join(ROOT, '.state'));
const LOG_DIR = path.join(STATE_DIR, 'write_logs');
fs.mkdirSync(LOG_DIR, { recursive: true });
let list = process.argv.slice(2);
if (list[0] === '--file') {
  list = fs.readFileSync(list[1], 'utf8').split(/\r?\n/).filter(line => !line.trim().startsWith('#')).join(' ').split(/\s+/).filter(Boolean);
}
const CID = process.env.WELEARN_CID || '4450';
const CLASSID = process.env.WELEARN_CLASSID || '812831';
const CYCLE_MS = Number(process.env.WRITE_CYCLE_MS || 35000);
const MAX_CYCLES = Number(process.env.WRITE_MAX_CYCLES || 12);
const ACCOUNTS_DIR = path.resolve(process.env.WELEARN_ESSAYS_DIR || path.join(ROOT, 'essays', 'accounts'));
const MAX_SIMILARITY = Number(process.env.WELEARN_MAX_ESSAY_SIMILARITY || 0.55);

// Do not put a raw platform UID inside a directory name that may be synced or committed.
function accountKey(uid) {
  return crypto.createHash('sha256').update('welearn-account:' + uid).digest('hex').slice(0, 12);
}
function normalizeEssay(text) {
  return text.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().toLowerCase();
}
function shingles(text, n = 5) {
  const words = normalizeEssay(text).match(/[a-z0-9']+/g) || [];
  const set = new Set();
  for (let i = 0; i + n <= words.length; i++) set.add(words.slice(i, i + n).join(' '));
  return set;
}
function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const x of a) if (b.has(x)) intersection++;
  return intersection / (a.size + b.size - intersection);
}

const browser = await chromium.connectOverCDP(process.env.WELEARN_CDP || 'http://127.0.0.1:9222');
const ctx = browser.contexts()[0];
const sleep = ms => new Promise(r => setTimeout(r, ms));

function parseCmi(data) {
  try {
    let d = data || '';
    const cut = d.indexOf('[INTERACTIONINFO]');
    if (cut >= 0) d = d.slice(0, cut);
    const cmi = JSON.parse(d).cmi || {};
    return {
      completion_status: cmi.completion_status,
      success_status: cmi.success_status,
      score: cmi.score,
      progress_measure: cmi.progress_measure,
      interactions: Array.isArray(cmi.interactions) ? cmi.interactions.length : cmi.interactions,
      keys: Object.keys(cmi),
    };
  } catch (e) { return { parseError: e.message }; }
}

async function doOne(sco) {
  const t0 = Date.now();
  let runLogDir = LOG_DIR;
  const rec = { sco, ok: false, stage: 'start', words: 0, notes: [], saves: [], responses: [], actions: [] };
  const page = await ctx.newPage();
  let frame = null;
  page.on('dialog', async d => { rec.notes.push(`dialog ${d.type()}: ${d.message()}`); try { await d.accept(); } catch {} });
  page.on('request', r => {
    if (r.method() !== 'POST') return;
    let u = r.url();
    if (!/welearn\.sflep\.com/i.test(u)) return;
    const pd = r.postData() || '';
    try {
      const uid = new URLSearchParams(pd).get('uid');
      if (/^\d+$/.test(uid || '')) rec.accountId = uid;
    } catch {}
    let action = ''; try { action = new URL(u).searchParams.get('action') || ''; } catch {}
    if (!action) { try { action = new URLSearchParams(pd).get('action') || ''; } catch {} }
    rec.actions.push(action || u.slice(0, 100));
    if (/setscoinfo|setccidata|setprogress|setsco$|finish/i.test(action)) {
      const item = { t: ((Date.now() - t0) / 1000).toFixed(1), action, pd: pd.slice(0, 60000) };
      if (/setscoinfo/i.test(action)) { try { item.cmi = parseCmi(new URLSearchParams(pd).get('data')); } catch {} }
      rec.posts = rec.posts || []; rec.posts.push(item);
    }
  });
  let respIdx = 0;
  page.on('response', async r => {
    let u = r.url();
    if (!/welearn\.sflep\.com\/ajax/i.test(u)) return;
    let action = ''; try { action = new URL(u).searchParams.get('action') || ''; } catch {}
    if (!action) { try { action = new URLSearchParams(r.request().postData() || '').get('action') || ''; } catch {} }
    if (!/setscoinfo|setccidata|keepsco|writing|marking|result|setsco$|getSubmit/i.test(action) && rec.responses.length > 40) return;
    let t = ''; try { t = await r.text(); } catch {}
    if (action === 'getscoinfo_v7') {
      try { const uid = String(JSON.parse(t).userid || ''); if (/^\d+$/.test(uid)) rec.accountId = uid; } catch {}
    }
    respIdx++;
    rec.responses.push({ n: respIdx, t: ((Date.now() - t0) / 1000).toFixed(1), action, status: r.status(), len: t.length, text: t.slice(0, 1800) });
  });
  try {
    await page.goto(`https://welearn.sflep.com/student/StudyCourse.aspx?cid=${CID}&classid=${CLASSID}&sco=${sco}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.bringToFront();
    rec.stage = 'loading';
    let scope = null;
    const tLoad = Date.now();
    while (Date.now() - tLoad < 45000) {
      frame = page.frame({ name: 'contentFrame' });
      if (frame && frame.url().includes('centercourseware')) {
        const li = frame.locator(`li[data-scoid="${sco}"]`);
        if (await li.count().catch(() => 0)) {
          const txt = await li.first().innerText().catch(() => '');
          if (txt && txt.length > 200) { scope = li.first(); break; }
        }
      }
      await sleep(400);
    }
    if (!scope) { rec.stage = 'no-frame'; rec.notes.push('frame/li not found: ' + (frame && frame.url())); return rec; }
    rec.frameUrl = frame.url();
    await sleep(3500);
    // Identity comes from the live native requests, not from a user-supplied label.
    const tUid = Date.now();
    while (!rec.accountId && Date.now() - tUid < 5000) await sleep(250);
    if (!rec.accountId) {
      rec.stage = 'no-account-id';
      rec.notes.push('could not observe the logged-in UID; refusing to choose an essay without account identity');
      return rec;
    }
    rec.accountKey = accountKey(rec.accountId);
    runLogDir = path.join(LOG_DIR, rec.accountKey);
    fs.mkdirSync(runLogDir, { recursive: true });
    rec.logDir = runLogDir;
    const essayPath = path.join(ACCOUNTS_DIR, rec.accountKey, `${sco}.txt`);
    rec.essayFile = essayPath;
    if (!fs.existsSync(essayPath)) {
      rec.stage = 'missing-essay';
      rec.notes.push(`no essay for account ${rec.accountKey} at ${essayPath}; write a new account-specific essay first (no cross-account fallback)`);
      return rec;
    }
    const essay = fs.readFileSync(essayPath, 'utf8').trim();
    rec.words = essay.split(/\s+/).filter(Boolean).length;
    // Refuse to send an article already assigned to another account (or another prompt):
    // identical text and close paraphrases (word 5-gram Jaccard >= MAX_SIMILARITY) are blocked.
    if (fs.existsSync(ACCOUNTS_DIR)) {
      const mine = crypto.createHash('sha256').update(normalizeEssay(essay)).digest('hex');
      const myShingles = shingles(essay);
      for (const entry of fs.readdirSync(ACCOUNTS_DIR, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        for (const file of fs.readdirSync(path.join(ACCOUNTS_DIR, entry.name)).filter(f => f.endsWith('.txt'))) {
          const other = path.join(ACCOUNTS_DIR, entry.name, file);
          if (path.resolve(other) === path.resolve(essayPath)) continue;
          const otherText = fs.readFileSync(other, 'utf8');
          const theirs = crypto.createHash('sha256').update(normalizeEssay(otherText)).digest('hex');
          const similarity = theirs === mine ? 1 : jaccard(myShingles, shingles(otherText));
          if (similarity >= MAX_SIMILARITY) {
            rec.stage = 'duplicate-essay';
            rec.notes.push(`refusing: ${sco} for ${rec.accountKey} is too similar (${similarity.toFixed(2)}) to ${entry.name}/${file}; write a genuinely distinct essay`);
            return rec;
          }
        }
      }
    }
    if (process.env.WELEARN_WRITE_DRY_RUN === '1') {
      rec.stage = 'ready-dry-run';
      rec.notes.push(`account ${rec.accountKey} matched to its own essay; dry run did not open the editor or submit`);
      return rec;
    }
    rec.stage = 'opening-editor';
    const editBtn = scope.locator('.writing_edit:visible, .writing_create:visible').first();
    rec.editButtons = await scope.locator('.writing_edit:visible, .writing_create:visible').count().catch(() => -1);
    if (!rec.editButtons) {
      await scope.locator('[data-controltype="writing"]').scrollIntoViewIfNeeded().catch(() => {});
      await sleep(700);
    }
    rec.editButtons2 = await scope.locator('.writing_edit:visible, .writing_create:visible').count().catch(() => -1);
    if (!rec.editButtons2) { rec.stage = 'no-editor-button'; rec.notes.push('no visible writing_edit/writing_create'); await page.screenshot({ path: path.join(runLogDir, `fail_${sco}.png`) }).catch(() => {}); return rec; }
    await editBtn.click({ timeout: 6000 });
    await sleep(700);
    const ta = scope.locator('[data-controltype="writing"] textarea[data-itemtype="textarea"]').first();
    rec.textarea = { count: await ta.count(), visible: await ta.isVisible().catch(() => false), readonly: await ta.getAttribute('readonly') };
    rec.stage = 'typing';
    await ta.fill(essay);
    await ta.press('End').catch(() => {});
    await ta.dispatchEvent('change');
    await ta.evaluate(el => { el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'End' })); el.dispatchEvent(new Event('change', { bubbles: true })); });
    await sleep(1500);
    rec.typed = await ta.inputValue();
    rec.typedLen = rec.typed.length;
    rec.textCount = await scope.locator('[data-controltype="writing"] [data-itemtype="textcount"]').innerText().catch(() => null);
    rec.local = await frame.evaluate((s) => {
      try {
        const li = document.querySelector(`li[data-scoid="${s}"]`);
        const t = li.querySelector('[data-controltype="writing"] textarea');
        return { domLen: (t.value || '').length, readonly: t.readOnly, valLen: String($(t).val() || '').length, itemsLen: String((li ? $('[data-controltype="writing"]', li).data('items') : null).val() || '').length };
      } catch (e) { return { error: e.message }; }
    }, sco).catch(e => ({ error: e.message }));
    if (rec.typedLen !== essay.length) { rec.stage = 'typing-mismatch'; rec.notes.push(`typed ${rec.typedLen} != essay ${essay.length}`); return rec; }
    await page.screenshot({ path: path.join(runLogDir, `typed_${sco}.png`) }).catch(() => {});

    rec.stage = 'clicking-submit';
    const btn = scope.locator('a.cmd_submit:visible').first();
    rec.submitVisible = await btn.count().catch(() => 0);
    if (!rec.submitVisible) { rec.stage = 'no-submit'; rec.notes.push('no visible submit after typing'); await page.screenshot({ path: path.join(runLogDir, `fail_${sco}.png`) }).catch(() => {}); return rec; }
    await btn.click({ timeout: 8000 });
    rec.stage = 'waiting-marking';
    let confirmed = false;
    // The courseware polls getessayresultdetail only 10 times (~10 s) and then stops.
    // If the backend is slower, expose the native "长时间无法获取评分" state; reloading the
    // page or clicking that native retry link makes the courseware resume polling the same
    // submission. Never resubmit the essay again; only reload to resume marking.
    rec.cycles = 0;
    for (let cycle = 1; cycle <= MAX_CYCLES && !rec.ok; cycle++) {
      rec.cycles = cycle;
      const deadline = Date.now() + CYCLE_MS;
      let lastBeat = 0;
      while (Date.now() < deadline) {
        // affirmative button in the native layui confirm dialog (text: 是)
        if (!confirmed) {
          for (const fr of [page.mainFrame(), frame]) {
            const btns = fr.locator('.layui-layer .layui-layer-btn a:visible, .layui-layer-btn0:visible, .layui-layer-btn1:visible');
            const k = await btns.count().catch(() => 0);
            for (let j = 0; j < k; j++) {
              const t = (await btns.nth(j).innerText().catch(() => '')).trim();
              if (/^(是|确定|确认|继续|提交|OK)$/i.test(t)) {
                await btns.nth(j).click({ timeout: 3000 }).catch(e => rec.notes.push('confirm click err ' + String(e.message).split('\n')[0]));
                rec.notes.push('clicked layer confirm: ' + t);
                confirmed = true; break;
              }
            }
            if (confirmed) break;
          }
        }
        const saves = (rec.posts || []).filter(p => /setscoinfo/i.test(p.action));
        rec.savedCount = saves.length;
        const completedSaves = saves.filter(p => p.cmi && p.cmi.completion_status === 'completed');
        // a completed save only counts once the platform has acknowledged it
        if (completedSaves.some(p => rec.responses.some(r => /setscoinfo/i.test(r.action) && r.status === 200 && /"ret"\s*:\s*0/.test(r.text) && Number(r.t) >= Number(p.t)))) { rec.ok = true; break; }
        if (Date.now() - lastBeat > 8000) {
          lastBeat = Date.now();
          const last = saves[saves.length - 1];
          console.log(`  [${((Date.now() - t0) / 1000).toFixed(0)}s] ${sco} cycle=${cycle}/${MAX_CYCLES} confirmed=${confirmed} saves=${saves.length} last=${last ? JSON.stringify(last.cmi) : '-'} responses=${rec.responses.length}`);
        }
        await sleep(350);
      }
      if (rec.ok || cycle === MAX_CYCLES) break;
      rec.notes.push(`cycle ${cycle} pending -> native page reload to resume marking`);
      await page.goto(`https://welearn.sflep.com/student/StudyCourse.aspx?cid=${CID}&classid=${CLASSID}&sco=${sco}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.bringToFront();
      // wait for the freshly loaded courseware frame and let its native recovery path run
      const tReload = Date.now();
      while (Date.now() - tReload < 30000) {
        frame = page.frame({ name: 'contentFrame' });
        if (frame && frame.url().includes('centercourseware')) {
          const li = frame.locator(`li[data-scoid="${sco}"]`);
          if (await li.count().catch(() => 0)) break;
        }
        await sleep(400);
      }
      await sleep(2500);
    }
    rec.elapsedMs = Date.now() - t0;
    rec.stage = rec.ok ? 'marked' : 'timeout';
    // UI feedback text and current cmi read back through the same public bridge
    rec.ui = await frame.evaluate((s) => {
      const li = document.querySelector(`li[data-scoid="${s}"]`);
      return { text: li ? li.innerText.replace(/\s+/g, ' ').replace(/\|/g, ' | ').slice(-1400) : 'no li' };
    }, sco).catch(e => ({ error: e.message }));
    rec.layers = await page.mainFrame().locator('.layui-layer:visible').allInnerTexts().catch(() => []);
    rec.framesLayers = await frame.locator('.layui-layer:visible').allInnerTexts().catch(() => []);
    await page.screenshot({ path: path.join(runLogDir, `${rec.ok ? 'done' : 'fail'}_${sco}.png`) }).catch(() => {});
  } catch (e) {
    rec.notes.push('FATAL ' + String(e.message).split('\n')[0]);
    try { await page.screenshot({ path: path.join(runLogDir, `fail_${sco}.png`) }); } catch {}
  } finally { try { await page.close(); } catch {} }
  return rec;
}

const results = [];
for (const sco of list) {
  const rec = await doOne(sco);
  const outDir = rec.logDir || path.join(LOG_DIR, '_unidentified');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, `${sco}.json`), JSON.stringify(rec, null, 1));
  const saves = (rec.posts || []).filter(p => /setscoinfo/i.test(p.action)).map(p => `${p.t}s ${JSON.stringify(p.cmi)}`);
  const line = `${new Date().toISOString().slice(11, 19)} ${sco} account=${rec.accountKey || '-'} ok=${rec.ok} stage=${rec.stage} elapsed=${((rec.elapsedMs || 0) / 1000).toFixed(0)}s words=${rec.words} typedLen=${rec.typedLen || '-'} textCount=${rec.textCount || '-'} confirms=${rec.notes.filter(n => /confirm|dialog/.test(n)).join('/')} saves=${saves.join(' ;; ') || '-'} layers=${JSON.stringify((rec.layers || []).concat(rec.framesLayers || [])).slice(0, 300)} notes=${rec.notes.slice(0, 4).join(' // ')}`;
  fs.appendFileSync(path.join(outDir, 'summary.txt'), line + '\n');
  console.log('RESULT ' + line);
  results.push(rec);
}
console.log('DONE', results.filter(r => r.ok).length, '/', results.length);
// Disconnect without closing the user's long-lived browser (browser.close() over CDP can terminate Edge).
process.exit(0);
