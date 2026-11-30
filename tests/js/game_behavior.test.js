'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadGame } = require('./game_harness.js');

const NOW = 1_800_000_000;
function status(agents) {
  const base = { working: false, state: 'IDLE', confidence: 'exact', source: 'claude-hooks', active_sessions: 0, sessions: 1 };
  const out = {};
  for (const [k, v] of Object.entries(agents)) out[k] = Object.assign({}, base, v);
  return { agents: out, server_time: NOW };
}
const WORK = { working: true, state: 'WORKING', task_started: NOW - 65, active_sessions: 1 };

function setup() {
  const g = loadGame();
  const r = g.run('robots.find(o => o.key === "CLAUDE")');
  const step = (sec, dt = 0.05) => { for (let t = 0; t < sec; t += dt) g.run(`update(${dt})`); };
  return { g, r, step };
}

test('fmtHMS форматує таймер завдання', () => {
  const { g } = setup();
  assert.equal(g.run('fmtHMS(0)'), '00:00:00');
  assert.equal(g.run('fmtHMS(3725.9)'), '01:02:05');
  assert.equal(g.run('fmtHMS(null)'), '--:--:--');
});

test('початок завдання: персонаж перериває відпочинок і йде до свого комп\'ютера', () => {
  const { g, r, step } = setup();
  r.manual = 'auto';
  step(6);                                   // відпочиває, має якісь задачі
  assert.equal(r.atDesk, false);
  const spot = r.tasks.find(t => t.spot);
  g.run(`applyStatus(${JSON.stringify(status({ CLAUDE: WORK }))}, ${NOW})`);
  assert.equal(r.mode(), 'WORKING');
  step(0.1);
  assert.ok(r.goingDesk || r.atDesk, 'має прямувати до столу');
  if (spot) assert.notEqual(spot.occ, r, 'меблі звільнено');
  step(40);
  assert.equal(r.atDesk, true);
  assert.equal(r.pose, 'sit');
});

test('використання інструментів і тривала робота не змушують залишити комп\'ютер', () => {
  const { g, r, step } = setup();
  r.manual = 'auto';
  g.run(`applyStatus(${JSON.stringify(status({ CLAUDE: WORK }))}, ${NOW})`);
  step(40);
  assert.equal(r.atDesk, true);
  for (const st of ['TOOL_USE', 'WAITING', 'THINKING', 'WORKING']) {
    g.run(`applyStatus(${JSON.stringify(status({ CLAUDE: Object.assign({}, WORK, { state: st }) }))}, ${NOW})`);
    step(10);
    assert.equal(r.atDesk, true, `стан ${st}`);
  }
});

test('після завершення всіх сесій персонаж повертається до звичайного відпочинку', () => {
  const { g, r, step } = setup();
  r.manual = 'auto';
  g.run(`applyStatus(${JSON.stringify(status({ CLAUDE: WORK }))}, ${NOW})`);
  step(40);
  assert.equal(r.atDesk, true);
  g.run(`applyStatus(${JSON.stringify(status({ CLAUDE: { working: false, state: 'IDLE' } }))}, ${NOW})`);
  step(3);
  assert.equal(r.atDesk, false);
  assert.equal(r.mode(), 'IDLE');
  assert.ok(r.tasks.length > 0, 'запланована звичайна діяльність');
});

test('короткий обрив зв\'язку не змінює поведінку, тривалий — показує втрату зв\'язку', () => {
  const { g, r, step } = setup();
  r.manual = 'auto';
  g.run(`applyStatus(${JSON.stringify(status({ CLAUDE: WORK }))}, ${NOW})`);
  step(40);
  for (const dt of [1, 2, 3, 5, 8]) g.run(`connectionFailed(${NOW + dt})`);
  assert.equal(r.autoActive, true);
  assert.equal(g.run('backend.online'), true);
  step(2);
  assert.equal(r.atDesk, true, 'не схопився з місця через короткий обрив');
  assert.match(g.run('aiView(robots.find(o => o.key === "CLAUDE"))').note, /перепідключення/);
  g.run(`connectionFailed(${NOW + 15})`);
  assert.equal(g.run('backend.online'), false);
  assert.equal(g.run('backend.lost'), true);
  assert.equal(r.autoActive, false, 'не показує неправдиву активність');
  const v = g.run(`aiView(robots.find(o => o.key === "CLAUDE"), ${NOW + 15})`);
  assert.equal(v.label, 'Немає зв\'язку');
  g.run(`applyStatus(${JSON.stringify(status({ CLAUDE: WORK }))}, ${NOW + 20})`);   // відновлення
  assert.equal(g.run('backend.online'), true);
  assert.equal(r.autoActive, true);
});

test('ручні режими «Працює» / «Відпочиває» / «Авто» мають пріоритет над трекером', () => {
  const { g, r, step } = setup();
  g.run(`applyStatus(${JSON.stringify(status({ CLAUDE: { working: false } }))}, ${NOW})`);
  r.manual = 'work';
  assert.equal(r.mode(), 'WORKING');
  step(40);
  assert.equal(r.atDesk, true);
  r.manual = 'rest';
  g.run(`applyStatus(${JSON.stringify(status({ CLAUDE: WORK }))}, ${NOW})`);
  assert.equal(r.mode(), 'IDLE');
  step(3);
  assert.equal(r.atDesk, false);
  r.manual = 'auto';
  assert.equal(r.mode(), 'WORKING');
  // реальний стан ШІ видно незалежно від ручного режиму
  const v = g.run('aiView(robots.find(o => o.key === "CLAUDE"))');
  assert.equal(v.label, 'Працює');
  assert.equal(v.exact, true);
});

test('панель: таймер, сесії, джерело, «Точний/Приблизний»', () => {
  const { g } = setup();
  g.run(`applyStatus(${JSON.stringify(status({
    CLAUDE: Object.assign({}, WORK, { active_sessions: 2, sessions: 3 }),
    GPT: { working: true, state: 'WORKING', confidence: 'estimated', source: 'window', task_started: NOW - 5, seconds_left: 12 },
  }))}, ${NOW})`);
  const c = g.run(`aiView(robots.find(o => o.key === "CLAUDE"), ${NOW})`);
  assert.equal(c.timer, '00:01:05');
  assert.equal(c.sessions, '2/3');
  assert.equal(c.source, 'Claude Code hooks');
  assert.equal(c.exact, true);
  const p = g.run(`aiView(robots.find(o => o.key === "GPT"), ${NOW})`);
  assert.equal(p.exact, false);
  assert.match(p.note, /ще 12с/);
});

test('розмова двох роботів переривається, коли один отримує завдання', () => {
  const { g, step } = setup();
  g.run('for (const o of robots) { o.manual = "auto"; o.chatCooldown = 0; o.clearTasks(); }');
  const ok = g.run('startChat(robots[0], robots[1])');
  if (!ok) return;                                // немає вільного місця — сценарій не застосовний
  step(1);
  const key = g.run('robots[0].key');
  g.run(`applyStatus(${JSON.stringify(status({ [key]: WORK }))}, ${NOW})`);
  step(1);
  assert.equal(g.run('chats.length'), 0, 'розмову завершено');
  step(40);
  assert.equal(g.run('robots[0].atDesk'), true);
  assert.equal(g.run('robots[1].atDesk'), false);
});

test('сценка «Звільнити» не ламається від стану трекера', () => {
  const { g, r, step } = setup();
  r.manual = 'auto';
  g.run(`applyStatus(${JSON.stringify(status({ CLAUDE: WORK }))}, ${NOW})`);
  step(40);
  g.run('requestRaid(robots.find(o => o.key === "CLAUDE"))');
  step(5);
  assert.equal(r.busy, true, 'під час сценки керує сценка');
  assert.equal(r.atDesk, false);
});
