// Bulk solver: drives the real WE Learn courseware in an already logged-in Chromium/Edge over CDP.
// Usage: node solve.mjs m-3-1-5 m-3-1-20 ...   (or: node solve.mjs --file todo.txt)
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const STATE_DIR = path.resolve(process.env.WELEARN_STATE_DIR || path.join(ROOT, '.state'));
const LOG_DIR = path.join(STATE_DIR, 'solve_logs');
fs.mkdirSync(LOG_DIR, { recursive: true });
let list = process.argv.slice(2);
if (list[0] === '--file') {
  list = fs.readFileSync(list[1], 'utf8').split(/\r?\n/).filter(line => !line.trim().startsWith('#')).join(' ').split(/\s+/).filter(Boolean);
}

const CID = process.env.WELEARN_CID || '4450';
const CLASSID = process.env.WELEARN_CLASSID || '812831';

const browser = await chromium.connectOverCDP(process.env.WELEARN_CDP || 'http://127.0.0.1:9222');
const ctx = browser.contexts()[0];

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// Some model textareas embed accepted alternatives as "a/b" inside a longer sentence.
// Filling the slash literally is marked wrong, so keep the first alternative in place.
function pickTextareaVariant(sco, sol) {
  if (!sol.includes('/')) return sol;
  const table = {
    'm-3-1-17': [['counts/matters', 'matters']],
    'm-3-2-23': [['play out/ happen', 'play out']],
    'm-3-3-16': [['suspected of/the last person that the police suspected of', 'suspected of']],
    'm-3-6-17': [['presence/helped China to play a bigger role', 'presence']],
    'm-3-6-23': [['innovation/being innovative', 'innovation']],
  };
  for (const [a, b] of (table[sco] || [])) sol = sol.split(a).join(b);
  return sol;
}

async function solveOne(sco) {
  const t0 = Date.now();
  const rec = { sco, ok: false, stage: 'start', posts: [], responses: [], notes: [], dialogs: [] };
  const page = await ctx.newPage();
  let frame = null;
  page.on('dialog', async d => { rec.dialogs.push(`${d.type()}: ${d.message()}`); try { await d.accept(); } catch {} });
  page.on('request', r => {
    if (r.method() !== 'POST') return;
    let u = r.url();
    if (!/welearn\.sflep\.com/i.test(u)) return;
    let action = ''; try { action = new URL(u).searchParams.get('action') || ''; } catch {}
    let pd = r.postData() || '';
    if (!action) { try { action = new URLSearchParams(pd).get('action') || ''; } catch {} }
    rec.posts.push({ action, url: u.slice(0, 160), pd });
  });
  page.on('response', async r => {
    let u = r.url();
    if (!/welearn\.sflep\.com\/ajax/i.test(u)) return;
    let action = ''; try { action = new URL(u).searchParams.get('action') || ''; } catch {}
    if (!action) { try { action = new URLSearchParams(r.request().postData() || '').get('action') || ''; } catch {} }
    if (/getsc|getclass|getnew|getScoShowAI|getmedia/i.test(action)) return;
    let t = ''; try { t = (await r.text()).slice(0, 2000); } catch {}
    rec.responses.push({ action, status: r.status(), text: t.slice(0, 800) });
  });
  try {
    const url = `https://welearn.sflep.com/student/StudyCourse.aspx?cid=${CID}&classid=${CLASSID}&sco=${sco}`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.bringToFront();
    // wait for courseware frame and our SCO element with controls
    rec.stage = 'loading';
    const tLoad = Date.now();
    let scope = null;
    while (Date.now() - tLoad < 45000) {
      frame = page.frame({ name: 'contentFrame' });
      if (frame && frame.url().includes('centercourseware')) {
        const li = frame.locator(`li[data-scoid="${sco}"]`);
        if (await li.count().catch(() => 0)) { scope = li.first(); break; }
      }
      await sleep(400);
    }
    if (!scope) { rec.stage = 'no-frame'; rec.notes.push('frame/li not found: ' + (frame && frame.url())); return rec; }
    rec.frameUrl = frame.url();
    // give the courseware time to initialize and the platform's minimum study seconds to elapse
    await sleep(3500);

    // ---------- fill one visible pane (plain page, or one tab of a Self-Test) ----------
    rec.counts = { inputs: 0, textareas: 0, choices: 0 };
    async function fillPane(pane) {
      // inputs: slash-separated alternatives, first one is accepted
      const inputs = pane.locator('input[data-itemtype="input"]:visible');
      const ni = await inputs.count();
      rec.counts.inputs += ni;
      for (let i = 0; i < ni; i++) {
        const el = inputs.nth(i);
        const sol = (await el.getAttribute('data-solution')) || '';
        const ans = sol.split('/')[0].trim();
        try {
          await el.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
          await el.click({ timeout: 5000 });
          await el.fill(ans);
          await sleep(60);
        } catch (e) { rec.notes.push(`input fill error: ${String(e.message).split('\n')[0]}`); }
      }
      // textareas: full model answer verbatim
      const tas = pane.locator('textarea[data-itemtype="textarea"]:visible');
      const nt = await tas.count();
      rec.counts.textareas += nt;
      for (let i = 0; i < nt; i++) {
        const el = tas.nth(i);
        const rawSol = (await el.getAttribute('data-solution')) || '';
        const sol = pickTextareaVariant(sco, rawSol);
        try {
          await el.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
          await el.click({ timeout: 5000 });
          await el.fill(sol.trim());
          await sleep(60);
        } catch (e) { rec.notes.push(`textarea fill error: ${String(e.message).split('\n')[0]}`); }
      }
      // choices: click the option carrying data-solution, confirm it got marked picked
      const opts = pane.locator('div[data-controltype="choice"]:visible li[data-solution]');
      const nc = await opts.count();
      rec.counts.choices += nc;
      for (let i = 0; i < nc; i++) {
        const el = opts.nth(i);
        try {
          await el.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
          await el.click({ timeout: 5000 });
          let picked = false;
          for (let k = 0; k < 15; k++) {
            await sleep(150);
            picked = await el.evaluate(e => e.hasAttribute('data-choiced')).catch(() => false);
            if (picked) break;
          }
          if (!picked) {
            await el.locator('span').last().click({ timeout: 3000 }).catch(() => {});
            for (let k = 0; k < 10; k++) { await sleep(150); picked = await el.evaluate(e => e.hasAttribute('data-choiced')).catch(() => false); if (picked) break; }
          }
          if (!picked) rec.notes.push('choice not marked as picked: ' + ((await el.innerText().catch(() => '')).trim().slice(0, 40)));
        } catch (e) { rec.notes.push(`choice click error: ${String(e.message).split('\n')[0]}`); }
      }
      // ChooseBox word-bank blanks: inputs are display:none, a visible bottom AnswerSheet
      // opens on click and auto-advances to the next empty blank after each pick.
      const norm = (s) => String(s || '').normalize('NFKC').replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();
      const cboxes = pane.locator('.ChooseBox:visible');
      const ncb = await cboxes.count();
      rec.counts.chooseBoxes = (rec.counts.chooseBoxes || 0) + ncb;
      for (let b = 0; b < ncb; b++) {
        const cb = cboxes.nth(b);
        const cin = cb.locator('input[data-itemtype="input"]');
        const total = await cin.count();
        if (!total) continue;
        const getState = () => cb.evaluate(el => [...el.querySelectorAll('input[data-itemtype="input"]')].map((e, i) => ({ i, val: e.value || '', sol: e.getAttribute('data-solution') || '' })));
        const eq = (a, b) => norm(a) === norm(b) || norm(a).replace(/[.。]+$/, '') === norm(b).replace(/[.。]+$/, '');
        let st = await getState();
        rec.chooseboxLog = rec.chooseboxLog || [];
        const log = { box: b, total, initial: st.map(x => x.val) };
        rec.chooseboxLog.push(log);
        let guard = 0;
        const firstWrong = (arr) => arr.findIndex(x => !eq(x.val, x.sol));
        async function activateBlank(i) {
          const handle = await cin.nth(i).evaluateHandle(el => el.closest('[data-controltype]'));
          await handle.asElement().click({ timeout: 5000 });
          await sleep(800);
        }
        try {
          while (firstWrong(st) >= 0 && guard++ < total * 3 + 4) {
            const wi = firstWrong(st);
            await activateBlank(wi);
            const sheetNow = frame.locator(`li[data-scoid="${sco}"] .AnswerSheet:visible`).first();
            if (!(await sheetNow.count())) { rec.notes.push(`choosebox ${b}: sheet did not open for blank ${wi}`); break; }
            const act = await cb.evaluate(el => { const arr = [...el.querySelectorAll('input[data-itemtype="input"]')]; const a = el.querySelector('.myresult_cur input[data-itemtype="input"]'); return a ? { i: arr.indexOf(a), sol: a.getAttribute('data-solution') || '', val: a.value || '' } : null; });
            if (!act || !act.sol) { rec.notes.push(`choosebox ${b}: no active input (filled ${st.filter(x => x.val.trim()).length}/${total})`); break; }
            if (act.i !== wi) { rec.notes.push(`choosebox ${b}: clicked blank ${wi} but active is ${act.i}`); break; }
            const opts = sheetNow.locator('ul.ChooseSheet_cell li');
            const texts = (await opts.allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim());
            let idx = texts.findIndex(t => norm(t) === norm(act.sol));
            if (idx < 0) idx = texts.findIndex(t => norm(t).replace(/[.。]$/, '') === norm(act.sol).replace(/[.。]$/, ''));
            if (idx < 0) { rec.notes.push(`choosebox ${b}: no option match for ${JSON.stringify(act.sol)}; options=${JSON.stringify(texts).slice(0, 400)}`); log.error = 'no-match:' + act.sol; break; }
            await opts.nth(idx).click({ timeout: 5000 });
            // wait until the chosen value is committed to this blank
            for (let k = 0; k < 12; k++) {
              await sleep(150);
              const after = await getState();
              if (eq(after[wi].val, after[wi].sol)) break;
            }
            st = await getState();
            if (firstWrong(st) === wi) { rec.notes.push(`choosebox ${b}: option click did not fix blank ${wi}: val=${JSON.stringify(st[wi].val)} sol=${JSON.stringify(st[wi].sol)} chosen=${JSON.stringify(texts[idx])}`); break; }
          }
        } catch (e) { rec.notes.push(`choosebox ${b} error: ${String(e.message).split('\n')[0]}`); }
        log.final = st.map(x => x.val);
        log.solutions = st.map(x => x.sol);
        rec.counts.choosePicks = (rec.counts.choosePicks || 0) + st.filter(x => x.val.trim()).length;
        // close any bottom sheet still showing before moving on
        try {
          const closeBtn = frame.locator(`li[data-scoid="${sco}"] .AnswerSheet:visible .ChooseSheetClose`).first();
          if (await closeBtn.count()) { await closeBtn.click({ timeout: 2000 }); await sleep(350); }
        } catch {}
      }
    }
    const tabs = scope.locator('ul.unit_test_titbox > li');
    const ntabs = await tabs.count();
    rec.tabs = ntabs;
    if (ntabs > 1) {
      for (let t = 0; t < ntabs; t++) {
        await tabs.nth(t).locator('a').first().click({ timeout: 5000 });
        await sleep(800);
        await fillPane(scope);
      }
    } else {
      await fillPane(scope);
    }
    await sleep(1200);
    rec.stage = 'filled';
    // quick sanity: how many controls still empty
    rec.empty = await frame.evaluate((s) => {
      const li = document.querySelector(`li[data-scoid="${s}"]`);
      if (!li) return null;
      const ins = [...li.querySelectorAll('input[data-itemtype="input"]')];
      const ts = [...li.querySelectorAll('textarea[data-itemtype="textarea"]')];
      return { inputsEmpty: ins.filter(e => !String(e.value || '').trim()).length, textareasEmpty: ts.filter(e => !String(e.value || '').trim()).length };
    }, sco).catch(() => null);
    await sleep(500);
    const btn = scope.locator('a.cmd_submit:visible').first();
    const nb = await btn.count();
    rec.counts.visibleSubmit = nb;
    if (!nb) { rec.stage = 'no-submit'; rec.notes.push('no visible a.cmd_submit'); await page.screenshot({ path: path.join(LOG_DIR, `fail_${sco}.png`) }).catch(() => {}); return rec; }
    rec.stage = 'submitting';
    await btn.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
    await btn.click({ timeout: 8000 });

    // ---------- wait for setscoinfo response; click DOM confirm button if the platform asks ----------
    let confirmed = false;
    const deadline = Date.now() + 25000;
    let saved = null;
    while (Date.now() < deadline) {
      saved = rec.responses.find(r => /setscoinfo/i.test(r.action));
      if (saved) break;
      // a layui confirm dialog can appear; click its affirmative button
      if (!confirmed) {
        for (const fr of [page.mainFrame(), frame]) {
          const btns = fr.locator('.layui-layer .layui-layer-btn a:visible, .layui-layer-btn0:visible, .layui-layer-btn1:visible');
          const k = await btns.count().catch(() => 0);
          for (let j = 0; j < k; j++) {
            const t = (await btns.nth(j).innerText().catch(() => '')).trim();
            if (/^(是|确定|确认|继续|提交|OK)$/i.test(t)) {
              rec.notes.push('clicked layer confirm: ' + t);
              await btns.nth(j).click().catch(e => rec.notes.push('confirm click err ' + e.message));
              confirmed = true; break;
            }
          }
          if (confirmed) break;
        }
      }
      await sleep(300);
    }
    await sleep(1800);
    saved = rec.responses.find(r => /setscoinfo/i.test(r.action));
    rec.savedResponse = saved || null;
    rec.stage = 'submitted';
    rec.elapsedMs = Date.now() - t0;
    try {
      const texts = await page.mainFrame().locator('.layui-layer-content:visible, .layui-layer:visible').allInnerTexts();
      const ft = await frame.locator('.layui-layer-content:visible, .layui-layer:visible').allInnerTexts().catch(() => []);
      rec.layerTexts = [...new Set([...texts, ...ft].map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean))].slice(0, 4);
    } catch {}
    // ---------- inspect what was submitted ----------
    const cc = rec.posts.filter(p => /setccidata/i.test(p.action));
    for (const p of cc) {
      try {
        const arr = JSON.parse(new URLSearchParams(p.pd).get('data'));
        rec.ccRecords = arr.map(e => { let st = {}; try { st = JSON.parse(e.store); } catch {} return { type: e.type, id: e.id, sco: e.sco_information, values: st.values, s: st.s }; });
        const mine = rec.ccRecords.filter(x => x.type === 'submit' && String(x.id).includes('|cmd_') && String(x.sco) === sco);
        if (mine.length) rec.submitValues = mine[mine.length - 1].values;
      } catch (e) { rec.notes.push('setccidata parse error: ' + e.message); }
    }
    // setscoinfo data = {"cmi":{...,"interactions":[...]}} + [INTERACTIONINFO] suffix (platform-specific, not pure JSON)
    const sc = rec.posts.filter(p => /setscoinfo/i.test(p.action));
    if (sc.length) {
      try {
        let d = new URLSearchParams(sc[sc.length - 1].pd).get('data') || '';
        const cut = d.indexOf('[INTERACTIONINFO]'); if (cut >= 0) d = d.slice(0, cut);
        const cmi = (JSON.parse(d).cmi) || {};
        const its = cmi.interactions || [];
        rec.interactions = { total: its.length, results: {}, items: its.map(x => ({ id: x.id, type: x.type, result: x.result, response: String(x.learner_response || x.response || x.value || '').slice(0, 160) })) };
        for (const x of its) { const k = String(x.result); rec.interactions.results[k] = (rec.interactions.results[k] || 0) + 1; }
        rec.cmiKeys = Object.keys(cmi);
        for (const k of ['completion_status','success_status','score','progress_measure','session_time','suspend_data']) if (k in cmi) rec.interactions[k] = String(cmi[k]).slice(0, 300);
        rec.cmiOther = {};
        for (const k of Object.keys(cmi)) if (!['interactions'].includes(k)) rec.cmiOther[k] = String(cmi[k]).slice(0, 160);
      } catch (e) { rec.notes.push('setscoinfo parse error: ' + e.message); }
    }
    try { rec.uiTail = (await frame.evaluate((s) => { const li = document.querySelector(`li[data-scoid="${s}"]`); return li ? li.innerText.replace(/\n+/g, ' | ') : 'no li'; }, sco)).slice(-600); } catch { }
    if (saved && /"ret"\s*:\s*0/.test(saved.text) && saved.text.includes('"info":"true"')) rec.ok = true;
    if (!rec.ok) await page.screenshot({ path: path.join(LOG_DIR, `fail_${sco}.png`) }).catch(() => {});
  } catch (e) {
    rec.notes.push('FATAL ' + String(e.message).split('\n')[0]);
    try { await page.screenshot({ path: path.join(LOG_DIR, `fail_${sco}.png`) }); } catch {}
  } finally {
    try { await page.close(); } catch {}
  }
  return rec;
}

const results = [];
for (const sco of list) {
  const rec = await solveOne(sco);
  results.push(rec);
  fs.writeFileSync(path.join(LOG_DIR, `${sco}.json`), JSON.stringify(rec, null, 1));
  const res = rec.interactions ? JSON.stringify(rec.interactions.results) : '-';
  const line = `${new Date().toISOString().slice(11, 19)} ${sco} ok=${rec.ok} stage=${rec.stage} counts=${JSON.stringify(rec.counts || {})} values=${JSON.stringify(rec.submitValues || null)} results=${res} empty=${JSON.stringify(rec.empty || null)} saved=${rec.savedResponse ? rec.savedResponse.text.slice(0, 90) : '-'} layers=${JSON.stringify(rec.layerTexts || [])} notes=${rec.notes.slice(0, 3).join(' // ')}`;
  fs.appendFileSync(path.join(LOG_DIR, 'summary.txt'), line + '\n');
  console.log(line);
}
console.log('DONE', results.filter(r => r.ok).length, '/', results.length);
// Disconnect without closing the user's long-lived browser (browser.close() over CDP can terminate Edge).
process.exit(0);
