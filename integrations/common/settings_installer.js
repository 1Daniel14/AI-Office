'use strict';
/* AI OFFICE v2.1 — безпечне додавання hooks у settings.json (Claude Code / Gemini CLI).
 *
 *   node install.js             — ПОКАЗАТИ, що буде змінено (нічого не записує)
 *   node install.js --apply     — записати (з резервною копією settings.json)
 *   node install.js --uninstall — показати видалення; з --apply — видалити
 *   node install.js --settings <файл> — інший файл (напр. проєктний .claude/settings.local.json)
 *   node install.js --print     — лише вивести блок "hooks" для ручного копіювання
 *
 * Наявні налаштування й чужі hooks НЕ змінюються: додаються лише записи, команда
 * яких містить MARKER, і лише якщо їх ще немає (повторний запуск нічого не дублює).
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

function isOurs(h) { return h && typeof h.command === 'string' && h.command.includes(MARKER); }

/** plan: [{event, matcher|undefined, hook:{...}}] -> новий об'єкт налаштувань + список змін */
function merge(settings, plan) {
  const out = JSON.parse(JSON.stringify(settings || {}));
  const changes = [];
  out.hooks = out.hooks && typeof out.hooks === 'object' ? out.hooks : {};
  for (const item of plan) {
    const groups = Array.isArray(out.hooks[item.event]) ? out.hooks[item.event] : (out.hooks[item.event] = []);
    const exists = groups.some(g => Array.isArray(g.hooks) && g.hooks.some(isOurs));
    if (exists) continue;
    const group = {};
    if (item.matcher !== undefined) group.matcher = item.matcher;
    group.hooks = [item.hook];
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
      if (!Array.isArray(g.hooks)) { kept.push(g); continue; }
      const rest = g.hooks.filter(h => !isOurs(h));
      if (rest.length !== g.hooks.length) changes.push(`- hooks.${ev}: ${g.hooks.length - rest.length} запис(и) AI Office`);
      if (rest.length) kept.push(Object.assign({}, g, { hooks: rest }));
    }
    if (kept.length) out.hooks[ev] = kept; else delete out.hooks[ev];
  }
  if (!Object.keys(out.hooks).length) delete out.hooks;
  return { settings: out, changes };
}

function run({ title, defaultSettings, plan, extra }) {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const uninstall = argv.includes('--uninstall');
  const si = argv.indexOf('--settings');
  const file = si >= 0 && argv[si + 1] ? path.resolve(argv[si + 1]) : defaultSettings;

  if (argv.includes('--print')) {
    const { settings } = merge({}, plan);
    console.log(JSON.stringify(settings, null, 2));
    return;
  }

  let current = {};
  let raw = '';
  if (fs.existsSync(file)) {
    raw = fs.readFileSync(file, 'utf8');
    try { current = raw.trim() ? JSON.parse(raw) : {}; }
    catch (e) {
      console.error(`Не вдалося розібрати ${file} як JSON (${e.message}).`);
      console.error('Нічого не змінено. Додайте hooks вручну (див. README.md або --print).');
      process.exit(1);
    }
  }
  let { settings, changes } = uninstall ? unmerge(current) : merge(current, plan);
  if (!uninstall && extra) {
    const r = extra(settings); settings = r.settings; changes = changes.concat(r.changes);
  }

  console.log(`${title}\nФайл налаштувань: ${file}${fs.existsSync(file) ? '' : ' (буде створено)'}`);
  if (!changes.length) {
    console.log(uninstall ? 'Записів AI Office не знайдено — змінювати нічого.' : 'Hooks AI Office уже встановлено — змінювати нічого.');
    return;
  }
  console.log(uninstall ? '\nБуде видалено:' : '\nБуде додано (наявні налаштування не змінюються):');
  for (const c of changes) console.log('  ' + c);
  if (!apply) {
    console.log('\nЦе попередній перегляд. Щоб записати зміни, запустіть ще раз із --apply');
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (raw) {
    const bak = `${file}.bak-ai-office-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.writeFileSync(bak, raw);
    console.log(`\nРезервна копія: ${bak}`);
  }
  const tmp = file + '.tmp-ai-office';
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n');
  fs.renameSync(tmp, file);
  console.log(`Записано: ${file}`);
  console.log('Перезапустіть сесію CLI, щоб hooks підхопилися.');
}

module.exports = { run, merge, unmerge, hookCommand, MARKER };
