#!/usr/bin/env node
'use strict';
/* Встановлення hooks AI Office для Codex (див. README.md). Файл: $CODEX_HOME/hooks.json (типово ~/.codex/hooks.json).
 *   node install.js            — показати зміни (нічого не записує)
 *   node install.js --apply    — додати hooks (з резервною копією)
 *   node install.js --uninstall [--apply] — прибрати hooks AI Office
 * Після встановлення Codex попросить переглянути й ДОВІРИТИ hook: виконайте /hooks у Codex.
 */
const os = require('os');
const path = require('path');
const { run, hookCommand } = require('../common/settings_installer.js');

const cmd = hookCommand(path.join(__dirname, 'ai_office_hook.js'));
const mk = t => ({ type: 'command', command: cmd, timeout: t, statusMessage: 'AI Office' });
const hook = mk(5);
const quick = mk(2);     // Interrupt / SessionEnd: у Codex їх ліміт — до 3 с
const plan = [
  { event: 'SessionStart', matcher: '*', hook },
  { event: 'UserPromptSubmit', hook },
  { event: 'PreToolUse', matcher: '*', hook },
  { event: 'PermissionRequest', matcher: '*', hook },
  { event: 'PostToolUse', matcher: '*', hook },
  { event: 'Stop', hook },
  { event: 'Interrupt', hook: quick },
  { event: 'SubagentStart', matcher: '*', hook },
  { event: 'SubagentStop', matcher: '*', hook },
  { event: 'SessionEnd', hook: quick },
];

if (require.main === module) {
  run({
    title: 'AI OFFICE v3.1 — hooks для Codex',
    defaultSettings: path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'hooks.json'),
    plan,
  });
}
module.exports = { plan };
