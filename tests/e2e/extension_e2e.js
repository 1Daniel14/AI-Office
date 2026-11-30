'use strict';
/* AI OFFICE v2.1.1 — e2e-перевірка МЕХАНІКИ браузерного розширення в справжньому Edge/Chrome.
 *
 * Що перевіряється: завантаження MV3-розширення, content script на «chatgpt.com»/«claude.ai»
 * (насправді — локальна HTTPS-заглушка), MutationObserver + дебаунс, пейринг із трекером,
 * POST /api/event, кілька вкладок одночасно, закриття та оновлення вкладки, падіння і
 * перезапуск трекера, діагностика.
 * Що НЕ перевіряється: розмітка справжніх сайтів (потрібен вхід в акаунт) — див. README розширення.
 *
 * Запускається з run_extension_e2e.js:  node extension_e2e.js <mockPort> <browserExe> <tmpDir>
 */
const { spawn, execSync } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');

const [mockPort, browserExe, tmpDir] = process.argv.slice(2);
const EXT = path.resolve(__dirname, '..', '..', 'integrations', 'browser-extension');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const t0 = Date.now();
const log = m => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}] ${m}`);
let failures = 0;
const check = (cond, msg) => { log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) failures++; };

function getJson(url) {
  return new Promise(res => {
    http.get(url, r => { let s = ''; r.on('data', d => (s += d)); r.on('end', () => { try { res(JSON.parse(s)); } catch { res(null); } }); })
      .on('error', () => res(null));
  });
}
const status = () => getJson('http://127.0.0.1:8765/api/status');
async function waitFor(fn, ms, every = 500) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(every); }
  return null;
}

// CDP через --remote-debugging-pipe (fd 3 — команди, fd 4 — відповіді, роздільник \0).
// Лише так доступний Extensions.loadUnpacked: сучасні Edge/Chrome ігнорують --load-extension.
class Cdp {
  constructor(proc) {
    this.w = proc.stdio[3]; this.id = 0; this.cb = new Map(); let buf = '';
    proc.stdio[4].on('data', d => {
      buf += d.toString('utf8'); let i;
      while ((i = buf.indexOf('\0')) >= 0) {
        const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
        if (m.id && this.cb.has(m.id)) { this.cb.get(m.id)(m); this.cb.delete(m.id); }
      }
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise(res => {
      this.cb.set(id, res);
      this.w.write(JSON.stringify(Object.assign({ id, method, params }, sessionId ? { sessionId } : {})) + '\0');
    });
  }
}

(async () => {
  const profile = path.join(tmpDir, 'profile');
  fs.mkdirSync(profile, { recursive: true });
  const br = spawn(browserExe, [
    '--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', `--user-data-dir=${profile}`,
    `--host-resolver-rules=MAP chatgpt.com 127.0.0.1:${mockPort}, MAP claude.ai 127.0.0.1:${mockPort}`,
    '--ignore-certificate-errors', '--no-first-run', '--no-default-browser-check', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  try {
    const cdp = new Cdp(br);
    const ld = await cdp.send('Extensions.loadUnpacked', { path: EXT });
    const extId = ld.result && ld.result.id;
    check(!!extId, `Extensions.loadUnpacked: ${extId || JSON.stringify(ld.error)}`);
    if (!extId) throw new Error('розширення не завантажилося');
    const findSw = async () => {
      const { result } = await cdp.send('Target.getTargets');
      const t = result.targetInfos.find(x => x.type === 'service_worker' && x.url.startsWith(`chrome-extension://${extId}/`));
      return t && { id: t.targetId, url: t.url };
    };
    const sw = await waitFor(findSw, 15000);
    check(!!sw, `MV3 service worker розширення запущено (${sw ? sw.url : 'немає'})`);
    if (!sw) throw new Error('service worker не запустився');

    const openTab = async url => {
      const { result } = await cdp.send('Target.createTarget', { url });
      const { result: a } = await cdp.send('Target.attachToTarget', { targetId: result.targetId, flatten: true });
      return { targetId: result.targetId, sessionId: a.sessionId };
    };
    const evalIn = (tab, expr) => cdp.send('Runtime.evaluate', { expression: expr }, tab.sessionId);

    const gpt = await openTab('https://chatgpt.com/c/test');
    const paired = await waitFor(async () => { const s = await status(); return s && s.agents.GPT.sessions === 1 && s; }, 20000);
    check(!!paired, `автопейринг і перша подія (інтеграція: ${paired && paired.integrations.browser.state})`);
    let s = await status();
    check(s.agents.GPT.state === 'IDLE' && s.agents.GPT.sessions === 1, `вкладка відкрита, генерації немає → GPT IDLE, сесій 1 (${s.agents.GPT.state}, ${s.agents.GPT.sessions})`);

    await evalIn(gpt, 'startGen()');
    s = await waitFor(async () => { const x = await status(); return x.agents.GPT.working && x; }, 8000, 250);
    check(!!s, 'з\'явилась кнопка «Стоп» → GPT працює');
    check(s && s.agents.GPT.confidence === 'estimated' && s.agents.GPT.source === 'browser', 'джерело «розширення браузера», позначка «Приблизний»');

    const cl = await openTab('https://claude.ai/chat/x');
    await sleep(1500);
    await evalIn(cl, 'startGen()');
    s = await waitFor(async () => { const x = await status(); return x.agents.CLAUDE.working && x; }, 8000, 250);
    check(!!s && s.agents.GPT.working, 'дві вкладки генерують одночасно (GPT і CLAUDE)');

    await evalIn(gpt, 'stopGen()');
    s = await waitFor(async () => { const x = await status(); return !x.agents.GPT.working && x; }, 8000, 250);
    check(!!s && s.agents.CLAUDE.working, 'GPT завершив (дебаунс ~1.8 с), CLAUDE ще працює');
    s = await status();
    check(!s.agents.GPT.working, 'після завершення генерації немає хибної активності');

    // мерехтіння кнопки між кроками не дає хибного завершення
    await evalIn(gpt, 'startGen()');
    await waitFor(async () => (await status()).agents.GPT.working, 8000, 250);
    await evalIn(gpt, 'stopGen(); setTimeout(startGen, 500)');
    await sleep(2500);
    s = await status();
    check(s.agents.GPT.working, 'кнопка зникла на 0.5 с → генерація не вважається завершеною');

    // оновлення вкладки під час генерації: стара сесія закривається, нова — без генерації
    await cdp.send('Page.reload', {}, gpt.sessionId);
    s = await waitFor(async () => { const x = await status(); return !x.agents.GPT.working && x.agents.GPT.sessions === 1 && x; }, 10000, 300);
    check(!!s, 'оновлення сторінки: генерація скинута, рівно одна (нова) сесія GPT');

    // закриття вкладки під час генерації → session_end
    await cdp.send('Target.closeTarget', { targetId: cl.targetId });
    s = await waitFor(async () => { const x = await status(); return !x.agents.CLAUDE.working && x.agents.CLAUDE.sessions === 0 && x; }, 10000, 300);
    check(!!s, 'закриття вкладки під час генерації → CLAUDE IDLE, сесій 0');

    // діагностика без тексту розмов
    const swNow = (await findSw()) || sw;
    const swSess = (await cdp.send('Target.attachToTarget', { targetId: swNow.id, flatten: true })).result.sessionId;
    const diag = await cdp.send('Runtime.evaluate', { expression: 'chrome.storage.session.get("diag").then(v => JSON.stringify(v))', awaitPromise: true }, swSess);
    const dtext = (diag.result && diag.result.result && diag.result.result.value) || '';
    check(/chatgpt/.test(dtext) && /lastResult/.test(dtext) && !/textarea|send/.test(dtext), `діагностика вкладок: ${dtext.slice(0, 200)}`);

    // перезапуск service worker (як після простою): сесії й опитування відновлюються
    await cdp.send('Runtime.evaluate', { expression: 'chrome.runtime.reload ? 0 : 0' }, swSess);
    await cdp.send('Target.closeTarget', { targetId: swNow.id });
    await evalIn(gpt, 'startGen()');
    s = await waitFor(async () => { const x = await status(); return x.agents.GPT.working && x; }, 10000, 300);
    check(!!s, 'після зупинки service worker події знову доходять (SW перезапускається повідомленням)');

    // падіння трекера під час генерації: стан відновлюється з heartbeat/опитування
    log('… аварійна зупинка й перезапуск трекера (оркестратор)');
    fs.writeFileSync(path.join(tmpDir, 'restart-tracker.flag'), '1');
    await waitFor(async () => !fs.existsSync(path.join(tmpDir, 'restart-tracker.flag')), 40000);
    s = await waitFor(async () => { const x = await status(); return x && x.agents.GPT.working && x; }, 45000, 1000);
    check(!!s, `після перезапуску трекера стан «генерує» відновився (heartbeat / опитування) за ${s ? '≤45' : '>45'} с`);
  } catch (e) {
    log('ERROR ' + (e && e.stack || e)); failures++;
  } finally {
    try { execSync(`taskkill /F /T /PID ${br.pid}`, { stdio: 'ignore' }); } catch { br.kill(); }
    log(failures ? `ПРОВАЛЕНО перевірок: ${failures}` : 'УСІ E2E-ПЕРЕВІРКИ ПРОЙДЕНО');
    process.exit(failures ? 1 : 0);
  }
})();
