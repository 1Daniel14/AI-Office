'use strict';
/* v3.1: редактор меблів — розміщення як транзакція (відкат при винятку), діагностика етапів, конфлікт двох line(). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadGame } = require('./game_harness.js');

const src = fs.readFileSync(path.join(__dirname, '..', '..', 'game.js'), 'utf8');
const FIND_SPOT = 'var f=0; for (var yy=100; yy<260&&!f; yy+=8) for (var xx=20; xx<460&&!f; xx+=8) { editMove({x:xx,y:yy}); if (edit.place.ok) f=1; }';

test('регресія: у game.js немає двох функцій line() з різним змістом (малювання ≠ репліки)', () => {
  const decl = [...src.matchAll(/^function (\w+)\(/gm)].map(m => m[1]);
  const dup = decl.filter((n, i) => decl.indexOf(n) !== i);
  assert.deepEqual([...new Set(dup)], [], 'дублікати функцій: ' + dup);
  const g = loadGame();
  assert.equal(g.run('typeof pxLine'), 'function');
  assert.equal(g.run('typeof line("done", { key: "CLAUDE" }) === "string"'), true);   // репліки
});

test('регресія: виняток у buildStatic() відкочує планування, залежний стан і сховище; сцена продовжує жити', () => {
  const g = loadGame();
  g.run('setEditor(true)');
  g.run('commitItem(layoutItem(layout.items[0].id))');   // планування записане в сховище
  const n0 = g.run('layout.items.length'), desks0 = g.run('DESKS.length'), stored0 = g.store['ai-office-layout'];
  g.run('var realBS = buildStatic; buildStatic = function () { throw new Error("FORCED"); }');
  g.run(`editStartPlace("desk"); ${FIND_SPOT.replace(/edit\.place\.ok/, 'edit.place.ok')}`);
  const ok = g.run('editPlaceCommit()');
  assert.equal(ok, false);
  assert.equal(g.run('layout.items.length'), n0, 'новий предмет не залишився в пам\'яті');
  assert.equal(g.run('DESKS.length'), desks0, 'столи відкочені');
  assert.equal(g.store['ai-office-layout'], stored0, 'у сховище нічого не потрапило');
  assert.equal(g.run('!!edit.place'), true, 'предмет лишається в руці — можна повторити або Esc');
  assert.match(g.run('DIAG.err.text'), /FORCED/);
  assert.equal(g.run('DIAG.stage'), 'rollback');
  g.run('buildStatic = realBS');
  assert.equal(g.run('editPlaceCommit()'), true, 'після усунення збою розміщення проходить');
  assert.equal(g.run('layout.items.length'), n0 + 1);
  assert.doesNotThrow(() => g.run('update(0.05); render()'));
});

test('регресія: збій при видаленні та переміщенні теж відкочується', () => {
  const g = loadGame();
  const plant = g.run('layout.items.find(i => i.type === "plant").id');
  g.run('setEditor(true); var realBS = buildStatic; buildStatic = function () { throw new Error("FORCED"); }');
  g.run(`edit.sel = ${JSON.stringify(plant)}`);
  const n0 = g.run('layout.items.length');
  assert.equal(g.run('editDelete()'), false);
  assert.equal(g.run('layout.items.length'), n0);
  assert.equal(g.run(`!!layoutItem(${JSON.stringify(plant)})`), true);
  assert.equal(g.run(`edit.sel`), plant, 'виділення збережене');
  g.run('buildStatic = realBS');
  assert.equal(g.run('editDelete()'), true);
  assert.equal(g.run('layout.items.length'), n0 - 1);
});

test('діагностика: етапи розміщення пишуться в ai-office-diag, останній — frame:ok після першого кадру', () => {
  const g = loadGame();
  g.run('editStartPlace("plant")'); g.run(FIND_SPOT);
  assert.equal(g.run('editPlaceCommit()'), true);
  assert.equal(JSON.parse(g.store['ai-office-diag']).stage, 'sound');
  g.run('frame(1000)');
  assert.equal(JSON.parse(g.store['ai-office-diag']).stage, 'frame:ok');
});

test('після перезапуску збережене планування завантажується (з новим предметом)', () => {
  const g = loadGame();
  g.run('editStartPlace("plant")'); g.run(FIND_SPOT); g.run('editPlaceCommit()');
  const n = g.run('layout.items.length');
  const saved = g.store['ai-office-layout'];
  assert.ok(saved && saved.length > 10);
  const lay = JSON.parse(saved);
  assert.equal(lay.items.length, n);
});

test('збій Web Audio не переривав розміщення', () => {
  const g = loadGame();
  g.run('Sound.play = function () { throw new Error("audio"); }');
  g.run('editStartPlace("plant")'); g.run(FIND_SPOT);
  assert.equal(g.run('editPlaceCommit()'), true);
  assert.equal(g.run('edit.place'), null);
});

// ------------------------------------------------------------ hooks Codex / Antigravity (v3.1) --
const http = require('http');
const os = require('os');
const { spawn, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..', '..');

function runHook(script, input, env) {
  return new Promise(resolve => {
    const t0 = Date.now();
    const p = spawn(process.execPath, [path.join(ROOT, script)], { env: Object.assign({}, process.env, env) });
    let out = '';
    p.stdout.on('data', d => { out += d; });
    p.on('close', code => resolve({ code, out, ms: Date.now() - t0 }));
    p.stdin.end(JSON.stringify(input));
  });
}
function tmpData() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'aio_hook_'));
  fs.writeFileSync(path.join(d, 'api_token'), 'x'.repeat(24));
  return d;
}

test('hooks: трекер вимкнено — швидко, код 0, дозвіл продовжити (Codex і Antigravity)', async () => {
  const d = tmpData();
  const env = { AI_OFFICE_DATA_DIR: d, AI_OFFICE_URL: 'http://127.0.0.1:9', AI_OFFICE_TIMEOUT_MS: '500' };
  const a = await runHook('integrations/codex/ai_office_hook.js', { hook_event_name: 'Stop', session_id: 's1', turn_id: 't1' }, env);
  assert.equal(a.code, 0); assert.equal(a.out, '{}'); assert.ok(a.ms < 3000, `повільно: ${a.ms} мс`);
  const b = await runHook('integrations/antigravity/ai_office_hook.js', { hook_event_name: 'Stop', conversationId: 'c1' }, env);
  assert.equal(b.code, 0); assert.equal(JSON.parse(b.out).decision, 'allow');
  const c = await runHook('integrations/antigravity/ai_office_hook.js', { hook_event_name: 'SessionStart', conversationId: 'c1' }, env);
  assert.equal(c.out, '{}');
  fs.rmSync(d, { recursive: true, force: true });
});

test('hooks: на трекер іде лише технічна метадана, з токеном; текст запиту/інструментів не надсилається', async () => {
  const got = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', c => { b += c; });
    req.on('end', () => { got.push({ token: req.headers['x-ai-office-token'], body: JSON.parse(b) }); res.end('{}'); });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const d = tmpData();
  const env = { AI_OFFICE_DATA_DIR: d, AI_OFFICE_URL: `http://127.0.0.1:${srv.address().port}` };
  await runHook('integrations/codex/ai_office_hook.js', { hook_event_name: 'UserPromptSubmit', session_id: 's1', turn_id: 't1',
    prompt: 'SECRET-PROMPT', model: 'gpt-5', transcript_path: 'C:/x/secret.jsonl' }, env);
  await runHook('integrations/codex/ai_office_hook.js', { hook_event_name: 'PreToolUse', session_id: 's1', turn_id: 't1',
    tool_use_id: 'u1', tool_name: 'Bash', tool_input: { command: 'SECRET-CMD' } }, env);
  await runHook('integrations/antigravity/ai_office_hook.js', { hook_event_name: 'PostToolUse', conversationId: 'c1',
    modelName: 'gemini-x', lastUserInput: 'SECRET-PROMPT', transcriptPath: 'C:\\Users\\u\\.gemini\\antigravity-ide\\brain\\c1\\t.jsonl',
    toolCall: { id: 'k1', name: 'run_command', args: { command: 'SECRET-CMD' } } }, env);
  srv.close(); fs.rmSync(d, { recursive: true, force: true });
  assert.equal(got.length, 4);                       // 1 + 1 + (tool_start + tool_end)
  assert.ok(got.every(g => g.token === 'x'.repeat(24)));
  assert.ok(!JSON.stringify(got).includes('SECRET'));
  assert.deepEqual(got.map(g => [g.body.agent, g.body.source, g.body.event]),
    [['GPT', 'codex-hooks', 'task_start'], ['GPT', 'codex-hooks', 'tool_start'],
      ['GEMINI', 'antigravity-hooks', 'tool_start'], ['GEMINI', 'antigravity-hooks', 'tool_end']]);
  assert.equal(got[0].body.task_id, 't1');
  assert.equal(got[0].body.model, 'gpt-5');
  assert.equal(got[2].body.client, 'antigravity-ide');
  assert.equal(got[0].body.event_id, 'ups-t1');
});

test('Antigravity: Stop → task_end / task_cancel / error; fullyIdle=false — лише ознака життя; PreToolUse не підключається', () => {
  const A = require('../../integrations/antigravity/ai_office_hook.js');
  const ev = o => A.mapEvents(Object.assign({ hook_event_name: 'Stop', conversationId: 'c', fullyIdle: true }, o))[0].event;
  assert.equal(ev({ terminationReason: 'NO_TOOL_CALL' }), 'task_end');
  assert.equal(ev({ terminationReason: 'USER_CANCELED' }), 'task_cancel');
  assert.equal(ev({ terminationReason: 'ERROR' }), 'error');
  assert.equal(ev({ terminationReason: 'NO_TOOL_CALL', fullyIdle: false }), 'thinking');
  assert.equal(A.mapEvents({ hook_event_name: 'SessionStart' })[0].event, 'session_start');
  assert.deepEqual(A.mapEvents({ hook_event_name: 'PreToolUse' }), []);
  assert.equal(A.mapEvents({ hook_event_name: 'PreInvocation', invocationNum: 0 })[0].event, 'task_start');
  assert.equal(A.mapEvents({ hook_event_name: 'PreInvocation', invocationNum: 2 })[0].event, 'thinking');
  assert.equal(A.clientOf('C:\\Users\\u\\.gemini\\antigravity-cli\\brain\\x'), 'antigravity-cli');
  assert.equal(A.clientOf('/home/u/.gemini/antigravity/brain/x'), 'antigravity-app');
  const events = Object.keys(require('../../integrations/antigravity/install.js').entry());
  assert.ok(!events.includes('PreToolUse'));
});

test('Codex: відкриття сесії не запускає таймер; початок — UserPromptSubmit; Interrupt → task_cancel', () => {
  const C = require('../../integrations/codex/ai_office_hook.js');
  assert.equal(C.mapEvent({ hook_event_name: 'SessionStart', source: 'startup' }).event, 'session_start');
  assert.equal(C.mapEvent({ hook_event_name: 'UserPromptSubmit', turn_id: 't' }).event, 'task_start');
  assert.equal(C.mapEvent({ hook_event_name: 'Interrupt', turn_id: 't' }).event, 'task_cancel');
  assert.equal(C.mapEvent({ hook_event_name: 'Stop', turn_id: 't' }).event, 'task_end');
  assert.equal(C.mapEvent({ hook_event_name: 'PostModelRequest' }), null);
});

test('інсталятори: попередній перегляд нічого не пише; --apply зберігає чужі hooks і робить резервну копію', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'aio_inst_'));
  const f = path.join(d, 'hooks.json');
  const foreign = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'my-own.exe' }] }] } };
  fs.writeFileSync(f, JSON.stringify(foreign));
  const run = (script, args) => spawnSync(process.execPath, [path.join(ROOT, script), ...args], { encoding: 'utf8' });
  assert.equal(run('integrations/codex/install.js', ['--settings', f]).status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), foreign, 'без --apply файл не змінений');
  run('integrations/codex/install.js', ['--settings', f, '--apply']);
  const after = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.ok(after.hooks.Stop.some(g => g.hooks.some(h => h.command === 'my-own.exe')), 'чужий hook лишився');
  assert.ok(after.hooks.Interrupt && after.hooks.UserPromptSubmit && after.hooks.PreToolUse);
  assert.ok(fs.readdirSync(d).some(n => n.includes('.bak-ai-office-')), 'резервна копія');
  run('integrations/codex/install.js', ['--settings', f, '--uninstall', '--apply']);
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), foreign, 'видалення повертає початковий вміст');

  const ws = path.join(d, 'ws');
  const af = path.join(ws, '.agents', 'hooks.json');
  fs.mkdirSync(path.dirname(af), { recursive: true });
  fs.writeFileSync(af, JSON.stringify({ mine: { Stop: [{ command: 'x' }] } }));
  run('integrations/antigravity/install.js', ['--workspace', ws, '--apply']);
  const a1 = JSON.parse(fs.readFileSync(af, 'utf8'));
  assert.ok(a1.mine && a1['ai-office'].Stop && a1['ai-office'].PostToolUse[0].matcher === '*');
  run('integrations/antigravity/install.js', ['--workspace', ws, '--apply']);     // повторно — без дублювання
  assert.deepEqual(JSON.parse(fs.readFileSync(af, 'utf8')), a1);
  run('integrations/antigravity/install.js', ['--workspace', ws, '--uninstall', '--apply']);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(af, 'utf8'))), ['mine']);
  fs.rmSync(d, { recursive: true, force: true });
});

test('UI: джерело (клієнт) і модель — у деталях; нові інтеграції в діагностиці; розбивка «За клієнтом»', () => {
  const g = loadGame();
  g.run('backend.online = true');
  const v = g.run(`aiView({ ai: { state: 'IDLE', confidence: 'exact', source: 'codex-hooks', client: 'codex', model: 'gpt-5', sessions: 1, active_sessions: 0 } })`);
  assert.equal(v.source, 'Codex · codex · gpt-5');
  assert.equal(g.run(`aiView({ ai: { state: 'IDLE', confidence: 'exact', source: 'gemini-hooks', client: 'gemini-cli' } }).source`), 'Gemini CLI hooks');
  assert.match(g.run(`sourceRow({ by_source: { 'codex-hooks': { label: 'Codex', work_seconds: 600, active_now: false } } })`), /Codex 00:10:00/);
  assert.equal(g.run(`sourceRow({})`), '');
});

// ------------------------------------------------------------ камера: шпалери vs звичайне вікно (v3.1) --
test('камера: у шпалерах неявні жести (порожнє місце, ПКМ/СКМ, Пробіл, коліщатко) не рухають камеру; у вікні — як раніше', () => {
  const wp = loadGame({ location: { protocol: 'file:', search: '?wallpaper=1' } });
  assert.equal(wp.run('wallpaperOn()'), true);
  for (const open of [false, true]) {                       // панель схована / відкрита
    wp.run(`settings.collapsed = ${open ? 'false' : 'true'}`);
    assert.equal(wp.run('camPanStarts(0, false)'), false, 'рамка виділення / перетягування іконок');
    assert.equal(wp.run('camPanStarts(1, false)'), false);
    assert.equal(wp.run('camPanStarts(2, false)'), false);
    wp.run('setEditor(true); spaceHeld = true');
    assert.equal(wp.run('camPanStarts(0, true)'), false, 'Пробіл + ЛКМ у шпалерах вимкнено');
    wp.run('spaceHeld = false; setEditor(false)');
  }
  const win = loadGame();
  assert.equal(win.run('wallpaperOn()'), false);
  assert.equal(win.run('camPanStarts(0, false)'), true, 'вікно: перетягування по порожньому — панорама');
  assert.equal(win.run('camPanStarts(0, true)'), false, 'клік по персонажу — не панорама');
  assert.equal(win.run('camPanStarts(2, true)'), true);
  win.run('setEditor(true)');
  assert.equal(win.run('camPanStarts(0, true)'), false, 'у редакторі ЛКМ — меблі');
  win.run('spaceHeld = true');
  assert.equal(win.run('camPanStarts(0, true)'), true);
});

test('камера: інструмент «Камера» в редакторі й кнопки ←/→/«До офісу» працюють і в шпалерах', () => {
  const g = loadGame({ location: { protocol: 'file:', search: '?wallpaper=1' } });
  g.run('setEditor(true); setCamTool(true)');
  assert.equal(g.run('edit.tool'), 'cam');
  assert.equal(g.run('camPanStarts(0, false)'), true);
  assert.equal(g.run('camPanStarts(0, true)'), true, 'інструмент камери перетягує й над предметами');
  g.run('setCamTool(false)');
  assert.equal(g.run('camPanStarts(0, false)'), false);
  const x0 = g.run('cam.x');
  g.run('panCamera(CAM_STEP)');
  assert.ok(g.run('cam.x') >= x0 && g.run('cam.mode') === 'user');
  g.run('camShow("home")');
  assert.equal(g.run('cam.mode'), 'home');
  const src = fs.readFileSync(path.join(ROOT, 'game.js'), 'utf8');
  assert.match(src, /wheel', e => \{[^\n]*\n\s*if \(!implicitCamOk\(\)\) return;/);
  for (const id of ['camLeft', 'camRight', 'camHome', 'edCam']) assert.ok(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').includes(`id="${id}"`), id);
});
