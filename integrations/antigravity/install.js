#!/usr/bin/env node
'use strict';
/* Встановлення hooks AI Office для Antigravity (IDE / App / CLI). Файл: ~/.gemini/config/hooks.json (глобальний).
 *   node install.js                      — показати зміни (нічого не записує)
 *   node install.js --apply              — додати hooks (з резервною копією)
 *   node install.js --uninstall [--apply]— прибрати hooks AI Office
 *   node install.js --workspace <папка>  — натомість <папка>/.agents/hooks.json
 * Формат: верхній ключ — довільне ім'я hook («ai-office»), далі події; SessionStart / PreInvocation / Stop — плаский
 * список обробників, PostToolUse — групи {matcher, hooks}. Чужі hooks не змінюються.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { hookCommand, readSettings, writeSettings } = require('../common/settings_installer.js');

const NAME = 'ai-office';
const cmd = hookCommand(path.join(__dirname, 'ai_office_hook.js'));
const handler = { type: 'command', command: cmd, timeout: 5 };   // секунди
const entry = () => ({
  SessionStart: [Object.assign({}, handler)],
  PreInvocation: [Object.assign({}, handler)],
  PostToolUse: [{ matcher: '*', hooks: [Object.assign({}, handler)] }],
  Stop: [Object.assign({}, handler)],
});

function merge(cfg) {
  const out = JSON.parse(JSON.stringify(cfg || {}));
  const want = entry(), cur = out[NAME];
  if (cur && JSON.stringify(cur) === JSON.stringify(want)) return { cfg: out, changes: [] };
  out[NAME] = want;
  return { cfg: out, changes: [`${cur ? '~ оновлено' : '+ додано'} "${NAME}": ${Object.keys(want).join(', ')}`] };
}
function unmerge(cfg) {
  const out = JSON.parse(JSON.stringify(cfg || {}));
  if (!(NAME in out)) return { cfg: out, changes: [] };
  delete out[NAME];
  return { cfg: out, changes: [`- видалено "${NAME}"`] };
}

function main() {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply'), uninstall = argv.includes('--uninstall');
  const wi = argv.indexOf('--workspace');
  const file = wi >= 0 && argv[wi + 1] ? path.join(path.resolve(argv[wi + 1]), '.agents', 'hooks.json')
    : path.join(os.homedir(), '.gemini', 'config', 'hooks.json');
  if (argv.includes('--print')) { console.log(JSON.stringify(merge({}).cfg, null, 2)); return; }
  let r;
  try { r = readSettings(file); } catch (e) { console.error(e.message); process.exit(1); }
  const { cfg, changes } = uninstall ? unmerge(r.settings) : merge(r.settings);
  console.log(`AI OFFICE v3.1 — hooks для Antigravity\nФайл: ${file}${r.exists ? '' : ' (буде створено)'}`);
  if (!changes.length) { console.log(uninstall ? 'Записів AI Office не знайдено.' : 'Hooks AI Office уже встановлено.'); return; }
  for (const c of changes) console.log('  ' + c);
  if (!apply) { console.log('\nПопередній перегляд. Щоб записати, запустіть із --apply'); return; }
  const bak = writeSettings(file, r.raw, cfg);
  if (bak) console.log(`Резервна копія: ${bak}`);
  console.log(`Записано: ${file}\nПерезапустіть Antigravity (IDE / App / CLI /hooks — перевірка).`);
}
if (require.main === module) main();
module.exports = { merge, unmerge, entry };
