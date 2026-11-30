#!/usr/bin/env node
'use strict';
/* Встановлення hooks AI Office для Gemini CLI (див. README.md у цій папці).
 *   node install.js            — показати зміни (нічого не записує)
 *   node install.js --apply    — додати hooks у ~/.gemini/settings.json (з резервною копією)
 *   node install.js --uninstall [--apply] — прибрати hooks AI Office
 */
const os = require('os');
const path = require('path');
const { run, hookCommand } = require('../common/settings_installer.js');

const cmd = hookCommand(path.join(__dirname, 'ai_office_hook.js'));
// timeout у Gemini CLI — у мілісекундах. Скрипт сам обмежує запит до трекера 1.5 с.
const hook = { name: 'ai-office', type: 'command', command: cmd, timeout: 5000,
  description: 'AI Office: трекінг активності (лише метадані)' };
const plan = [
  { event: 'SessionStart', matcher: '*', hook },
  { event: 'BeforeAgent', matcher: '*', hook },
  { event: 'BeforeTool', matcher: '*', hook },
  { event: 'AfterTool', matcher: '*', hook },
  { event: 'Notification', matcher: '*', hook },
  { event: 'AfterAgent', matcher: '*', hook },
  { event: 'SessionEnd', matcher: '*', hook },
];

if (require.main === module) {
  run({
    title: 'AI OFFICE v2.1.1 — hooks для Gemini CLI',
    defaultSettings: path.join(os.homedir(), '.gemini', 'settings.json'),
    plan,
  });
}
module.exports = { plan };
