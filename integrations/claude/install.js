#!/usr/bin/env node
'use strict';
/* Встановлення hooks AI Office для Claude Code (див. README.md у цій папці).
 *   node install.js            — показати зміни (нічого не записує)
 *   node install.js --apply    — додати hooks у ~/.claude/settings.json (з резервною копією)
 *   node install.js --uninstall [--apply] — прибрати hooks AI Office
 */
const os = require('os');
const path = require('path');
const { run, hookCommand } = require('../common/settings_installer.js');

const cmd = hookCommand(path.join(__dirname, 'ai_office_hook.js'));
// async: true — hook виконується у фоні й не сповільнює Claude Code.
// SessionEnd — синхронний: асинхронний hook може не встигнути перед виходом процесу.
const bg = { type: 'command', command: cmd, async: true, timeout: 10 };
const plan = [
  { event: 'SessionStart', hook: bg },
  { event: 'UserPromptSubmit', hook: bg },
  { event: 'PreToolUse', matcher: '*', hook: bg },
  { event: 'PostToolUse', matcher: '*', hook: bg },
  { event: 'PostToolUseFailure', matcher: '*', hook: bg },
  { event: 'PermissionRequest', matcher: '*', hook: bg },
  { event: 'Notification', hook: bg },
  { event: 'Stop', hook: bg },
  { event: 'StopFailure', hook: bg },
  { event: 'SubagentStart', matcher: '*', hook: bg },
  { event: 'SubagentStop', matcher: '*', hook: bg },
  { event: 'SessionEnd', hook: { type: 'command', command: cmd, timeout: 5 } },
];

if (require.main === module) {
  run({
    title: 'AI OFFICE v2.1.1 — hooks для Claude Code',
    defaultSettings: path.join(os.homedir(), '.claude', 'settings.json'),
    plan,
  });
}
module.exports = { plan };
