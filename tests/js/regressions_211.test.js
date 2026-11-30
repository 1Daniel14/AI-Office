'use strict';
/* Регресійні тести v2.1.1 (див. CHANGELOG.md, розділ «Знайдені й виправлені баги»). */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync, spawnSync } = require('child_process');
const { loadGame } = require('./game_harness.js');

const ROOT = path.join(__dirname, '..', '..');
const claudeHook = require(path.join(ROOT, 'integrations/claude/ai_office_hook.js'));
const inst = require(path.join(ROOT, 'integrations/common/settings_installer.js'));
const { plan: claudePlan } = require(path.join(ROOT, 'integrations/claude/install.js'));
const SETUP = path.join(ROOT, 'integrations/setup.js');

test('Claude hook: idle_prompt, Stop з фоновими задачами, субагенти', () => {
  const m = claudeHook.mapEvent;
  assert.equal(m({ hook_event_name: 'Notification', notification_type: 'idle_prompt' }).event, 'idle');
  assert.deepEqual(m({ hook_event_name: 'Stop', background_tasks: [] }), { event: 'task_end', detail: 'завершено', background: 0 });
  assert.equal(m({ hook_event_name: 'Stop' }).background, undefined);
  assert.deepEqual(m({ hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'Explore' }),
    { event: 'subagent_start', tool: 'Explore', tool_id: 'a1' });
  assert.equal(m({ hook_event_name: 'SubagentStop', agent_id: 'a1', last_assistant_message: 'SECRET' }).event, 'subagent_end');
  assert.ok(!JSON.stringify(m({ hook_event_name: 'SubagentStop', agent_id: 'a1', last_assistant_message: 'SECRET' })).includes('SECRET'));
  assert.ok(claudePlan.some(p => p.event === 'SubagentStart') && claudePlan.some(p => p.event === 'SubagentStop'));
});

test('клієнт hooks знаходить трекер на резервному порту через server.json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-srv-'));
  const run = env => execFileSync(process.execPath, ['-e',
    `console.log(require(${JSON.stringify(path.join(ROOT, 'integrations/common/ai_office_client.js'))}).BASE_URL)`],
  { env: Object.assign({}, process.env, { AI_OFFICE_URL: '', AI_OFFICE_DATA_DIR: dir }, env) }).toString().trim();
  assert.equal(run({}), 'http://127.0.0.1:8765');
  fs.writeFileSync(path.join(dir, 'server.json'), JSON.stringify({ port: 8771, pid: process.pid }));
  assert.equal(run({}), 'http://127.0.0.1:8771');
  fs.writeFileSync(path.join(dir, 'server.json'), JSON.stringify({ port: 8771, pid: 2147483000 }));   // процесу немає
  assert.equal(run({}), 'http://127.0.0.1:8765');
  assert.equal(run({ AI_OFFICE_URL: 'http://127.0.0.1:9999' }), 'http://127.0.0.1:9999');
});

test('інсталятор: застарілий шлях оновлюється, а не дублюється (B12)', () => {
  const old = inst.merge({}, claudePlan).settings;
  for (const groups of Object.values(old.hooks)) for (const g of groups) for (const h of g.hooks) h.command = 'node "C:/old/place/ai_office_hook.js"';
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aio-i-')), 's.json');
  fs.writeFileSync(tmp, JSON.stringify(old));
  const before = inst.inspect(tmp, claudePlan);
  assert.equal(before.installed, claudePlan.length);
  assert.equal(before.outdated, claudePlan.length);
  const r = inst.merge(old, claudePlan);
  assert.ok(r.changes.every(c => c.startsWith('~')));
  for (const groups of Object.values(r.settings.hooks)) assert.equal(groups.length, 1, 'без дублікатів');
  fs.writeFileSync(tmp, JSON.stringify(r.settings));
  assert.equal(inst.inspect(tmp, claudePlan).outdated, 0);
  assert.equal(inst.merge(r.settings, claudePlan).changes.length, 0);
});

test('інсталятор: частково встановлені hooks доповнюються', () => {
  const partial = inst.merge({}, claudePlan.slice(0, 3)).settings;
  const r = inst.merge(partial, claudePlan);
  assert.equal(r.changes.length, claudePlan.length - 3);
});

function setup(args, input) {
  return spawnSync(process.execPath, [SETUP, ...args], {
    input: input || '', encoding: 'utf8', timeout: 30000,
    env: Object.assign({}, process.env, { AI_OFFICE_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'aio-d-')) }),
  });
}

test('майстер: показує зміни, без підтвердження нічого не записує', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aio-w-')), 'settings.json');
  const original = { model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'my-own-hook.sh' }] }] } };
  fs.writeFileSync(file, JSON.stringify(original));
  const r = setup(['install', 'claude', '--settings', file], 'ні\n');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Заплановані зміни/);
  assert.match(r.stdout, /Скасовано/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), original);
});

test('майстер: підключення з підтвердженням, без дублікатів, відключення прибирає лише AI Office', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-w-'));
  const file = path.join(dir, 'settings.json');
  const original = { theme: 'dark', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'my-own-hook.sh' }] }] } };
  fs.writeFileSync(file, JSON.stringify(original));
  let r = setup(['install', 'claude', '--settings', file], 'так\n');
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /Резервна копія/);
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(after.theme, 'dark');
  assert.equal(after.hooks.Stop[0].hooks[0].command, 'my-own-hook.sh');
  assert.ok(fs.readdirSync(dir).some(f => f.includes('.bak-ai-office-')));
  r = setup(['install', 'claude', '--settings', file, '--yes']);
  assert.match(r.stdout, /уже встановлено/);
  r = setup(['status', '--settings', file]);
  assert.match(r.stdout, /Claude Code: hooks встановлено \(\d+\/\d+ подій\)/);
  r = setup(['uninstall', 'claude', '--settings', file, '--yes']);
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), original);
});

test('майстер: зламаний settings.json не перезаписується', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aio-w-')), 'settings.json');
  fs.writeFileSync(file, '{ broken');
  const r = setup(['install', 'gemini', '--settings', file, '--yes']);
  assert.equal(r.status, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ broken');
});

test('панель: розділ «Інтеграції» відрізняє встановлення від подій', () => {
  const g = loadGame();
  const NOW = 1_800_000_000;
  const st = {
    server_time: NOW, agents: {},
    integrations: {
      claude: { state: 'connected', label: 'Claude Code', last_event: NOW - 120, hint: 'h', note: 'n' },
      gemini: { state: 'configured', label: 'Gemini CLI', last_event: null, hint: 'перезапустіть', note: 'очікування' },
      browser: { state: 'error', label: 'Розширення браузера', last_event: NOW - 5, hint: 'h2', note: 'невірний токен' },
    },
  };
  g.run(`applyStatus(${JSON.stringify(st)}, ${NOW})`);
  const v = g.run(`integView(${NOW})`);
  assert.equal(v.length, 3);
  assert.equal(v[0].label, 'Підключено');
  assert.equal(v[0].hint, '');
  assert.equal(v[1].label, 'Очікує першої події');
  assert.equal(v[1].ago, 'подій ще не було');
  assert.equal(v[1].hint, 'перезапустіть');
  assert.equal(v[2].label, 'Помилка');
  g.run(`connectionFailed(${NOW + 60})`);
  assert.equal(g.run(`integView(${NOW + 60})`).length, 0, 'трекер офлайн — стан невідомий, а не «Підключено»');
});

test('панель: джерело «розширення браузера» показується як «Приблизний»', () => {
  const g = loadGame();
  const NOW = 1_800_000_000;
  g.run(`applyStatus(${JSON.stringify({ server_time: NOW, agents: { GPT: { working: true, state: 'WORKING', confidence: 'estimated', source: 'browser', task_started: NOW - 3, active_sessions: 1, sessions: 1 } } })}, ${NOW})`);
  const v = g.run(`aiView(robots.find(o => o.key === "GPT"), ${NOW})`);
  assert.equal(v.exact, false);
  assert.equal(v.source, 'розширення браузера');
});
