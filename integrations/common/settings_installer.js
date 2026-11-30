'use strict';
/* AI OFFICE v2.1.1 — безпечне додавання hooks у settings.json (Claude Code / Gemini CLI).
 *
 *   node install.js             — ПОКАЗАТИ, що буде змінено (нічого не записує)
 *   node install.js --apply     — записати (з резервною копією settings.json)
 *   node install.js --uninstall — показати видалення; з --apply — видалити
 *   node install.js --settings <файл> — інший файл (напр. проєктний .claude/settings.local.json)
 *   node install.js --print     — лише вивести блок "hooks" для ручного копіювання
 *
 * Наявні налаштування й чужі hooks НЕ змінюються: додаються лише записи, команда
 * яких містить MARKER, і лише якщо їх ще немає (повторний запуск нічого не дублює).
 * Якщо папку AI Office перемістили, шлях у наявних записах AI Office оновлюється.
 */
const fs = require('fs');
const path = require('path');

const MARKER = 'ai_office_hook.js';

function nodeCommand() {
  // Якщо node є в PATH — використовуємо коротку назву (працює в bash, cmd і PowerShell).
  const dirs = (process.env.PATH || '').split(path.delimiter);
  const exe = process.platform === 'win32' ? 'node.exe' : 'node';
  if (dirs.some(d => d && fs.existsSync(path.join(d, exe)))) return 'node';
  return `"${process.execPath.replace(/\\/g, '/')}"`;
}

function hookCommand(script) {
  return `${nodeCommand()} "${path.resolve(script).replace(/\\/g, '/')}"`;
}

function isOurs(h) { return !!h && typeof h.command === 'string' && h.command.includes(MARKER); }

/** plan: [{event, matcher|undefined, hook:{...}}] -> новий об'єкт налаштувань + список змін */
function merge(settings, plan) {
  const out = JSON.parse(JSON.stringify(settings || {}));
  const changes = [];
  out.hooks = out.hooks && typeof out.hooks === 'object' && !Array.isArray(out.hooks) ? out.hooks : {};
  for (const item of plan) {
    const groups = Array.isArray(out.hooks[item.event]) ? out.hooks[item.event] : (out.hooks[item.event] = []);
    let found = false;
    for (const g of groups) {
      if (!g || !Array.isArray(g.hooks)) continue;
      for (let i = 0; i < g.hooks.length; i++) {
        if (!isOurs(g.hooks[i])) continue;
        if (found) continue;               // дублікат AI Office (ручне копіювання) — не чіпаємо, лише не додаємо ще
        found = true;
        if (JSON.stringify(g.hooks[i]) !== JSON.stringify(item.hook)) {
          g.hooks[i] = JSON.parse(JSON.stringify(item.hook));
          changes.push(`~ hooks.${item.event}: оновлено запис AI Office (шлях/параметри)`);
        }
      }
    }
    if (found) continue;
    const group = {};
    if (item.matcher !== undefined) group.matcher = item.matcher;
    group.hooks = [JSON.parse(JSON.stringify(item.hook))];   // копія: результат не ділить об'єкти з планом
    groups.push(group);
    changes.push(`+ hooks.${item.event}: ${JSON.stringify(group)}`);
  }
  return { settings: out, changes };
}

function unmerge(settings) {
  const out = JSON.parse(JSON.stringify(settings || {}));
  const changes = [];
  if (!out.hooks || typeof out.hooks !== 'object') return { settings: out, changes };
  for (const ev of Object.keys(out.hooks)) {
    const groups = out.hooks[ev];
    if (!Array.isArray(groups)) continue;
    const kept = [];
    for (const g of groups) {
      if (!g || !Array.isArray(g.hooks)) { kept.push(g); continue; }
      const rest = g.hooks.filter(h => !isOurs(h));
      if (rest.length !== g.hooks.length) changes.push(`- hooks.${ev}: ${g.hooks.length - rest.length} запис(и) AI Office`);
      if (rest.length) kept.push(Object.assign({}, g, { hooks: rest }));
    }
    if (kept.length) out.hooks[ev] = kept; else delete out.hooks[ev];
  }
  if (!Object.keys(out.hooks).length) delete out.hooks;
  return { settings: out, changes };
}

/** Читає settings.json. {exists, raw, settings} або кидає Error з українським повідомленням. */
function readSettings(file) {
  if (!fs.existsSync(file)) return { exists: false, raw: '', settings: {} };
  const raw = fs.readFileSync(file, 'utf8');
  try {
    const settings = raw.trim() ? JSON.parse(raw) : {};
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('очікується JSON-об\'єкт');
    return { exists: true, raw, settings };
  } catch (e) {
    throw new Error(`Не вдалося розібрати ${file} як JSON (${e.message}). Нічого не змінено.`);
  }
}

/** Стан встановлення: скільки подій плану вже мають hook AI Office і чи актуальні шляхи. */
function inspect(file, plan) {
  let r;
  try { r = readSettings(file); } catch (e) { return { file, exists: true, error: e.message, installed: 0, total: plan.length }; }
  const hooks = (r.settings.hooks && typeof r.settings.hooks === 'object') ? r.settings.hooks : {};
  let installed = 0, outdated = 0;
  for (const item of plan) {
    const ours = (Array.isArray(hooks[item.event]) ? hooks[item.event] : [])
      .flatMap(g => (g && Array.isArray(g.hooks) ? g.hooks : [])).filter(isOurs);
    if (ours.length) {
      installed++;
      if (!ours.some(h => JSON.stringify(h) === JSON.stringify(item.hook))) outdated++;
    }
  }
  return { file, exists: r.exists, installed, outdated, total: plan.length };
}

/** Записує нові налаштування атомарно з резервною копією. Повертає шлях копії (або null). */
function writeSettings(file, raw, settings) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let bak = null;
  if (raw) {
    bak = `${file}.bak-ai-office-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.writeFileSync(bak, raw);
  }
  const tmp = file + '.tmp-ai-office';
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return bak;
}

/** Готує зміни: {file, raw, settings, changes}. mode: 'install' | 'uninstall'. */
function prepare(file, plan, mode) {
  const r = readSettings(file);
  const { settings, changes } = mode === 'uninstall' ? unmerge(r.settings) : merge(r.settings, plan);
  return { file, exists: r.exists, raw: r.raw, settings, changes };
}

function run({ title, defaultSettings, plan }) {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const uninstall = argv.includes('--uninstall');
  const si = argv.indexOf('--settings');
  const file = si >= 0 && argv[si + 1] ? path.resolve(argv[si + 1]) : defaultSettings;

  if (argv.includes('--print')) {
    console.log(JSON.stringify(merge({}, plan).settings, null, 2));
    return;
  }
  let prep;
  try { prep = prepare(file, plan, uninstall ? 'uninstall' : 'install'); }
  catch (e) {
    console.error(e.message);
    console.error('Додайте hooks вручну (див. README.md або --print).');
    process.exit(1);
  }
  console.log(`${title}\nФайл налаштувань: ${file}${prep.exists ? '' : ' (буде створено)'}`);
  if (!prep.changes.length) {
    console.log(uninstall ? 'Записів AI Office не знайдено — змінювати нічого.' : 'Hooks AI Office уже встановлено — змінювати нічого.');
    return;
  }
  console.log(uninstall ? '\nБуде видалено:' : '\nБуде змінено (наявні налаштування й чужі hooks не змінюються):');
  for (const c of prep.changes) console.log('  ' + c);
  if (!apply) {
    console.log('\nЦе попередній перегляд. Щоб записати зміни, запустіть ще раз із --apply');
    return;
  }
  const bak = writeSettings(file, prep.raw, prep.settings);
  if (bak) console.log(`\nРезервна копія: ${bak}`);
  console.log(`Записано: ${file}`);
  console.log('Перезапустіть сесію CLI, щоб hooks підхопилися.');
}

module.exports = { run, merge, unmerge, inspect, prepare, writeSettings, readSettings, hookCommand, isOurs, MARKER };
