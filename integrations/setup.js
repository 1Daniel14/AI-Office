#!/usr/bin/env node
'use strict';
/* AI OFFICE v2.1.1 — майстер налаштування інтеграцій (викликається з setup_integrations.bat).
 *
 *   node setup.js status
 *   node setup.js install   claude|gemini  [--yes] [--settings <файл>]
 *   node setup.js uninstall claude|gemini  [--yes] [--settings <файл>]
 *   node setup.js browser
 *
 * Глобальні налаштування змінюються ЛИШЕ після показу змін і явного підтвердження
 * (або прапорця --yes). Перед записом робиться резервна копія settings.json.
 * Видаляються тільки записи AI Office; сторонні hooks і налаштування не чіпаються.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const readline = require('readline');
const { spawnSync } = require('child_process');
const inst = require('./common/settings_installer.js');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = process.env.AI_OFFICE_DATA_DIR ||
  (process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'AI-Office')
    : path.join(os.homedir(), '.local', 'share', 'AI-Office'));

const TARGETS = {
  claude: {
    title: 'Claude Code', cli: 'claude',
    settings: path.join(os.homedir(), '.claude', 'settings.json'),
    plan: () => require('./claude/install.js').plan,
    restart: 'Перезапустіть Claude Code (термінал і/або вікно VS Code), щоб hooks підхопилися.',
  },
  gemini: {
    title: 'Gemini CLI', cli: 'gemini',
    settings: path.join(os.homedir(), '.gemini', 'settings.json'),
    plan: () => require('./gemini/install.js').plan,
    restart: 'Перезапустіть Gemini CLI, щоб hooks підхопилися.',
  },
  codex: {   // v3.1: Codex -> агент GPT (hooks.json того самого формату); Antigravity — integrations/antigravity/install.js
    title: 'Codex', cli: 'codex',
    settings: path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'hooks.json'),
    plan: () => require('./codex/install.js').plan,
    restart: 'Перезапустіть Codex і виконайте /hooks, щоб переглянути й довіритися hook AI Office.',
  },
};

const argv = process.argv.slice(2);
const flag = n => argv.includes(n);
const opt = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const OK = '[OK]', NO = '[--]', WARN = '[!!]';

function which(cmd) {
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.split(/\r?\n/).find(Boolean) : null;
}
function version(cmd) {
  // cmd — лише константи 'claude' / 'gemini' (не дані користувача)
  const r = spawnSync(`${cmd} --version`, { encoding: 'utf8', shell: true, timeout: 15000, windowsHide: true });
  return r.status === 0 ? (r.stdout || '').trim().split(/\r?\n/)[0] : null;
}
function browsers() {
  const c = [];
  for (const env of ['PROGRAMFILES(X86)', 'PROGRAMFILES', 'LOCALAPPDATA']) {
    const b = process.env[env]; if (!b) continue;
    c.push(['Edge', path.join(b, 'Microsoft/Edge/Application/msedge.exe')]);
    c.push(['Chrome', path.join(b, 'Google/Chrome/Application/chrome.exe')]);
    c.push(['Firefox', path.join(b, 'Mozilla Firefox/firefox.exe')]);
  }
  const found = {};
  for (const [n, p] of c) if (!found[n] && fs.existsSync(p)) found[n] = p;
  return found;
}
function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } }
function trackerUrl() {
  const s = readJson(path.join(DATA_DIR, 'server.json'));
  return s && Number.isInteger(s.port) ? `http://127.0.0.1:${s.port}` : 'http://127.0.0.1:8765';
}
function getJson(url, timeout = 1500) {
  return new Promise(res => {
    const req = http.get(url, { timeout }, r => {
      let s = ''; r.on('data', d => (s += d)); r.on('end', () => { try { res(JSON.parse(s)); } catch { res(null); } });
    });
    req.on('timeout', () => req.destroy()); req.on('error', () => res(null));
  });
}
function ago(sec) {
  if (sec == null) return 'ніколи';
  if (sec < 60) return `${Math.round(sec)} с тому`;
  if (sec < 3600) return `${Math.round(sec / 60)} хв тому`;
  if (sec < 86400) return `${Math.round(sec / 3600)} год тому`;
  return `${Math.round(sec / 86400)} д тому`;
}
async function confirm(q) {
  if (flag('--yes')) return true;
  if (!process.stdin.isTTY && flag('--no-input')) return false;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = await new Promise(r => rl.question(q, r));
  rl.close();
  return /^(т|так|y|yes|д|да)$/i.test(String(a).trim());
}

const STATE_UA = {
  not_connected: 'Не підключено', configured: 'Налаштовано, очікування першої події',
  connected: 'Підключено', no_link: 'Немає зв\'язку', error: 'Помилка',
};

async function status() {
  console.log('\n=== AI OFFICE — стан інтеграцій ===\n');
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  console.log(`${nodeMajor >= 18 ? OK : WARN} Node.js ${process.version}${nodeMajor >= 18 ? '' : ' — потрібна версія 18+'}`);
  for (const [key, t] of Object.entries(TARGETS)) {
    const p = which(t.cli);
    console.log(`${p ? OK : NO} ${t.title}: ${p ? (version(t.cli) || p) : 'не знайдено в PATH'}`);
  }
  const br = browsers();
  console.log(`${Object.keys(br).length ? OK : NO} Браузер для розширення: ${Object.keys(br).join(', ') || 'Edge/Chrome/Firefox не знайдено'}`);
  const tokenOk = fs.existsSync(path.join(DATA_DIR, 'api_token'));
  console.log(`${tokenOk ? OK : WARN} Токен API: ${tokenOk ? 'є' : 'ще немає — запустіть AI Office хоча б раз (start.bat)'}`);
  const url = trackerUrl();
  const health = await getJson(url + '/api/health');
  console.log(`${health && health.ok ? OK : NO} AI Office: ${health && health.ok ? `працює (${url}, v${health.version})` : 'не запущено'}`);

  console.log('\n--- Налаштування ---');
  for (const [key, t] of Object.entries(TARGETS)) {
    const r = inst.inspect(opt('--settings') || t.settings, t.plan());
    let line;
    if (r.error) line = `${WARN} ${t.title}: ${r.error}`;
    else if (!r.installed) line = `${NO} ${t.title}: hooks не встановлено (${t.settings})`;
    else if (r.installed < r.total) line = `${WARN} ${t.title}: встановлено частково (${r.installed}/${r.total} подій) — запустіть підключення ще раз`;
    else if (r.outdated) line = `${WARN} ${t.title}: встановлено, але шлях застарів (${r.outdated}) — запустіть підключення ще раз`;
    else line = `${OK} ${t.title}: hooks встановлено (${r.installed}/${r.total} подій)`;
    console.log(line);
  }
  const integ = readJson(path.join(DATA_DIR, 'integrations.json')) || {};
  const paired = integ.browser && integ.browser.paired_at;
  console.log(`${paired ? OK : NO} Розширення браузера: ${paired ? 'було підключено до AI Office' : 'ще не підключалося'}`);

  if (health && health.ok) {
    const st = await getJson(url + '/api/status');
    if (st && st.integrations) {
      console.log('\n--- Фактичні події (дані трекера) ---');
      for (const v of Object.values(st.integrations)) {
        console.log(`  ${v.label.padEnd(20)} ${STATE_UA[v.state] || v.state}; остання подія: ${ago(v.last_event_ago)}`);
      }
    }
  } else {
    console.log('\n(Запустіть AI Office, щоб побачити, чи реально надходять події.)');
  }
  console.log('');
}

async function change(mode, key) {
  const t = TARGETS[key];
  if (!t) { console.log('Невідома інтеграція: ' + key); return 2; }
  const file = opt('--settings') || t.settings;
  console.log(`\n=== ${mode === 'install' ? 'Підключення' : 'Відключення'}: ${t.title} ===`);
  if (mode === 'install' && !which(t.cli) && !flag('--settings')) {
    console.log(`${WARN} ${t.cli} не знайдено в PATH. Hooks можна встановити заздалегідь — вони запрацюють після встановлення ${t.title}.`);
  }
  if (mode === 'install' && !fs.existsSync(path.join(DATA_DIR, 'api_token'))) {
    console.log(`${WARN} Токен AI Office ще не створено: після встановлення запустіть AI Office (start.bat) хоча б раз.`);
  }
  let prep;
  try { prep = inst.prepare(file, t.plan(), mode); }
  catch (e) { console.log(`${WARN} ${e.message}`); return 1; }
  console.log(`Файл: ${file}${prep.exists ? '' : ' (буде створено)'}`);
  if (!prep.changes.length) {
    console.log(mode === 'install' ? `${OK} Hooks AI Office уже встановлено й актуальні — нічого не змінюю.`
      : `${OK} Записів AI Office немає — нічого не змінюю.`);
    return 0;
  }
  console.log(mode === 'install' ? '\nЗаплановані зміни (наявні налаштування й чужі hooks НЕ змінюються):'
    : '\nБуде видалено ЛИШЕ записи AI Office:');
  for (const c of prep.changes) console.log('  ' + c);
  if (!(await confirm('\nЗастосувати ці зміни? Буде створено резервну копію. [т/Н]: '))) {
    console.log('Скасовано — нічого не змінено.');
    return 0;
  }
  const bak = inst.writeSettings(file, prep.raw, prep.settings);
  if (bak) console.log(`Резервна копія: ${bak}`);
  console.log(`${OK} Записано: ${file}`);
  if (mode === 'install') console.log(t.restart + '\nПотім надішліть будь-який запит — у панелі AI Office з\'явиться «Підключено».');
  return 0;
}

async function browser() {
  const dir = path.join(ROOT, 'integrations', 'browser-extension');
  console.log(`
=== Браузерне розширення (ChatGPT / Gemini / Claude у браузері) ===

1. Запустіть AI Office (start.bat).
2. Відкрийте у браузері сторінку розширень:
     Edge:   edge://extensions        Chrome: chrome://extensions
3. Увімкніть «Режим розробника» (перемикач на сторінці).
4. Натисніть «Завантажити розпаковане» та оберіть папку:
     ${dir}
5. Клацніть іконку розширення «AI Office» → «Підключитися автоматично».
6. Перезавантажте вкладки ChatGPT / Gemini / Claude.

   Firefox (121+): відкрийте about:debugging#/runtime/this-firefox →
   «Завантажити тимчасовий додаток» → оберіть файл
     ${path.join(dir, 'manifest.json')}
   Далі кроки 5–6. Тимчасовий додаток зникає після перезапуску Firefox.

7. Перевірка: увімкніть «діагностику» в налаштуваннях розширення — там видно
   виявлений стан генерації і результат надсилання (без тексту розмов).

Увага: ознаки генерації на сайтах не перевірені гарантовано, тому в панелі
це джерело позначено «Приблизний». Як перевірити — ${path.join(dir, 'README.md')}
`);
  if (process.platform === 'win32' && !flag('--no-input') && await confirm('Відкрити папку розширення в Провіднику? [т/Н]: ')) {
    spawnSync('explorer', [dir], { windowsHide: false });
  }
  return 0;
}

(async () => {
  const [cmd, key] = argv.filter(a => !a.startsWith('--') && a !== opt('--settings'));
  let code = 0;
  try {
    if (cmd === 'status') await status();
    else if (cmd === 'install' || cmd === 'uninstall') code = await change(cmd, key);
    else if (cmd === 'browser') code = await browser();
    else { console.log('Використання: node setup.js status | install <claude|gemini> | uninstall <claude|gemini> | browser'); code = 2; }
  } catch (e) {
    console.log(`${WARN} Помилка: ${e.message}`);
    code = 1;
  }
  process.exit(code);
})();
