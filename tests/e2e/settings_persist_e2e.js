'use strict';
/* Перевірка в справжньому Edge/Chrome: налаштування симулятора (localStorage у профілі вікна)
 * зберігаються після закриття та повторного відкриття, а сторінка без помилок у консолі
 * показує панель v2.1.1 із розділом «Інтеграції».
 *   node tests/e2e/settings_persist_e2e.js <trackerUrl> <browserExe> <tmpDir>
 */
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const [url, exe, tmp] = process.argv.slice(2);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const check = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) failures++; };

function launch(profile) {
  const br = spawn(exe, ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run',
    '--window-size=1400,800', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  let id = 0, buf = ''; const cb = new Map(); const events = [];
  br.stdio[4].on('data', d => {
    buf += d.toString('utf8'); let i;
    while ((i = buf.indexOf('\0')) >= 0) {
      const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      if (m.id && cb.has(m.id)) { cb.get(m.id)(m); cb.delete(m.id); } else if (m.method) events.push(m);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise(r => {
    const i = ++id; cb.set(i, r);
    br.stdio[3].write(JSON.stringify(Object.assign({ id: i, method, params }, sessionId ? { sessionId } : {})) + '\0');
  });
  return { br, send, events };
}
async function openPage(b) {
  const { result } = await b.send('Target.createTarget', { url });
  const { result: a } = await b.send('Target.attachToTarget', { targetId: result.targetId, flatten: true });
  await b.send('Runtime.enable', {}, a.sessionId);
  await sleep(3500);
  return a.sessionId;
}
const val = r => r.result && r.result.result && r.result.result.value;
const close = b => { try { execSync(`taskkill /F /T /PID ${b.br.pid}`, { stdio: 'ignore' }); } catch { b.br.kill(); } };

(async () => {
  const profile = path.join(tmp, 'persist-profile');
  fs.mkdirSync(profile, { recursive: true });
  let b = launch(profile);
  try {
    let s = await openPage(b);
    const v1 = val(await b.send('Runtime.evaluate', { expression: 'document.title + "|" + document.querySelectorAll("#integ .integ").length + "|" + document.querySelector("#conn").textContent' }, s));
    check(/AI OFFICE v2\.1\.1\|3\|● трекер/.test(v1), `сторінка v2.1.1, 3 рядки «Інтеграції», трекер підключено (${v1})`);
    // змінюємо налаштування так, як це робить користувач — кліками по кнопках панелі
    await b.send('Runtime.evaluate', { expression: `document.querySelector('#season [data-v="winter"]').click();
      document.querySelector('#weather [data-v="snow"]').click();
      document.querySelector('#agents .agent[data-name="GPT"] .mode [data-m="rest"]').click(); 1` }, s);
    await sleep(500);
    const errs = b.events.filter(e => e.method === 'Runtime.exceptionThrown' || (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error'));
    check(errs.length === 0, `немає помилок у консолі (${errs.length})`);
    // штатне закриття вікна (як користувач) — localStorage встигає записатися на диск
    await b.send('Browser.close');
    await new Promise(r => b.br.on('exit', r));
    await sleep(1000);

    b = launch(profile);
    s = await openPage(b);
    const v2 = val(await b.send('Runtime.evaluate', { expression: `[settings.season, settings.weather, settings.modes.GPT,
      document.querySelector('#season [data-v="winter"]').classList.contains('on')].join('|')` }, s));
    check(v2 === 'winter|snow|rest|true', `налаштування збереглися після перезапуску вікна (${v2})`);
  } catch (e) {
    console.log('ERROR ' + e.message); failures++;
  } finally {
    close(b);
    console.log(failures ? `ПРОВАЛЕНО: ${failures}` : 'УСІ ПЕРЕВІРКИ ПРОЙДЕНО');
    process.exit(failures ? 1 : 0);
  }
})();
