'use strict';
/* v2.2: вікно статистики — підготовка карток, живе домальовування часу, експорт CSV. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadGame } = require('./game_harness.js');

function agent(name, label, work, extra = {}) {
  return Object.assign({ agent: name, label, work_seconds: work, work_hms: '', tasks_completed: 1, tasks_cancelled: 0,
    tasks_error: 0, tool_count: 3, avg_task_seconds: 60, avg_task_hms: '00:01:00', peak_hour: 14,
    peak_hour_label: '14:00–15:00', accuracy_pct: 100, active_now: false }, extra);
}
function period(label, agents) {
  const total = agents.reduce((s, a) => s + a.work_seconds, 0);
  return { label, agents: Object.fromEntries(agents.map(a => [a.agent, a])),
    office: { total_seconds: total, total_hms: '', tasks_completed: agents.length, tool_count: 3 * agents.length,
      most_active_agent: 'CLAUDE', most_active_label: 'Claude', peak_hour: 14, peak_hour_label: '14:00–15:00',
      active_agents: agents.filter(a => a.active_now).length, hourly: new Array(24).fill(0) } };
}
const DATA = {
  ok: true,
  periods: {
    today: period('Сьогодні', [agent('GPT', 'ChatGPT', 30), agent('CLAUDE', 'Claude', 120, { active_now: true }),
      agent('GEMINI', 'Gemini', 0, { accuracy_pct: null })]),
    week: period('За 7 днів', [agent('CLAUDE', 'Claude', 3600), agent('X, "Y"', 'X, "Y"', 60)]),
    all_time: period('За весь час', [agent('CLAUDE', 'Claude', 7200)]),
  },
};

test('statsView: сортування за часом, відносні прогрес-бари, формат HH:MM:SS', () => {
  const g = loadGame();
  const v = g.run(`statsView(${JSON.stringify(DATA)}, 'today')`);
  assert.deepEqual(v.agents.map(a => a.agent), ['CLAUDE', 'GPT', 'GEMINI']);
  assert.deepEqual(v.agents.map(a => a.pct), [100, 25, 0]);
  assert.equal(v.agents[0].work_hms, '00:02:00');
  assert.equal(v.office.total_hms, '00:02:30');
  assert.equal(v.label, 'Сьогодні');
  assert.equal(g.run(`statsView(${JSON.stringify(DATA)}, 'nope')`), null);
  assert.equal(g.run('statsView(null, "today")'), null);
});

test('statsView: живий час домальовується лише агентам, що працюють зараз', () => {
  const g = loadGame();
  const v = g.run(`statsView(${JSON.stringify(DATA)}, 'today', 5)`);
  const by = Object.fromEntries(v.agents.map(a => [a.agent, a.work_seconds]));
  assert.deepEqual(by, { CLAUDE: 125, GPT: 30, GEMINI: 0 });
  assert.equal(v.office.total_seconds, 155);
});

test('statsView: агенти з панелі без історії показуються з нулями', () => {
  const g = loadGame();
  const v = g.run(`statsView(${JSON.stringify(DATA)}, 'all_time', 0, ['CLAUDE', 'GEMINI', 'GPT', 'ROBO'])`);
  assert.deepEqual(v.agents.map(a => a.agent).sort(), ['CLAUDE', 'GEMINI', 'GPT', 'ROBO']);
  assert.equal(v.agents.find(a => a.agent === 'ROBO').work_hms, '00:00:00');
});

test('statsToCSV: усі періоди, рядок офісу, екранування', () => {
  const g = loadGame();
  const csv = g.run(`statsToCSV(${JSON.stringify(DATA)})`);
  const lines = csv.trim().split('\r\n');
  assert.equal(lines[0].split(',')[0], 'period');
  assert.ok(lines[0].includes('work_hms') && lines[0].includes('accuracy_pct'));
  assert.equal(lines.length, 1 + (3 + 1) + (2 + 1) + (1 + 1));
  assert.ok(lines.some(l => l.startsWith('today,CLAUDE,Claude,120,')));
  assert.ok(lines.some(l => l.startsWith('week,OFFICE,')));
  assert.ok(lines.some(l => l.startsWith('week,"X, ""Y""","X, ""Y""",60,')));
});

test('вікно статистики: відкриття/закриття та перемикач періодів не ламають гру', () => {
  const g = loadGame();
  g.run('openStats()');
  assert.equal(g.run('statsUI.open'), true);
  g.run(`statsUI.data = ${JSON.stringify(DATA)}; statsUI.period = 'week'; renderStats()`);
  g.run('closeStats()');
  assert.equal(g.run('statsUI.open'), false);
  g.run('update(0.05)');
});
