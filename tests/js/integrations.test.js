'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const claudeHook = require(path.join(ROOT, 'integrations/claude/ai_office_hook.js'));
const geminiHook = require(path.join(ROOT, 'integrations/gemini/ai_office_hook.js'));
const installer = require(path.join(ROOT, 'integrations/common/settings_installer.js'));
const { plan: claudePlan } = require(path.join(ROOT, 'integrations/claude/install.js'));
const { plan: geminiPlan } = require(path.join(ROOT, 'integrations/gemini/install.js'));
const adapters = require(path.join(ROOT, 'integrations/browser-extension/adapters.js'));
const { createDebouncer } = require(path.join(ROOT, 'integrations/browser-extension/content.js'));

test('Claude hook: відображення подій і відсутність приватних даних', () => {
  const m = claudeHook.mapEvent;
  assert.equal(m({ hook_event_name: 'UserPromptSubmit', prompt: 'SECRET PROMPT' }).event, 'task_start');
  assert.ok(!JSON.stringify(m({ hook_event_name: 'UserPromptSubmit', prompt: 'SECRET PROMPT' })).includes('SECRET'));
  const pre = m({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'toolu_1', tool_input: { command: 'rm -rf secret' } });
  assert.deepEqual(pre, { event: 'tool_start', tool: 'Bash', tool_id: 'toolu_1' });
  assert.equal(m({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'toolu_1' }).event, 'tool_end');
  assert.equal(m({ hook_event_name: 'PostToolUseFailure', is_interrupt: true }).event, 'task_cancel');
  assert.equal(m({ hook_event_name: 'PostToolUseFailure', is_interrupt: false, tool_name: 'X' }).event, 'tool_end');
  assert.equal(m({ hook_event_name: 'Stop', last_assistant_message: 'SECRET' }).event, 'task_end');
  assert.ok(!JSON.stringify(m({ hook_event_name: 'Stop', last_assistant_message: 'SECRET' })).includes('SECRET'));
  assert.deepEqual(m({ hook_event_name: 'StopFailure', error: 'rate_limit' }), { event: 'error', detail: 'rate_limit' });
  assert.equal(m({ hook_event_name: 'Notification', notification_type: 'permission_prompt' }).event, 'waiting');
  assert.equal(m({ hook_event_name: 'Notification', notification_type: 'idle_prompt' }).event, 'idle');   // v2.1.1
  assert.equal(m({ hook_event_name: 'Notification', notification_type: 'auth_success' }), null);
  assert.equal(m({ hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' }).event, 'session_end');
  assert.equal(m({ hook_event_name: 'PermissionRequest', tool_name: 'Bash' }).event, 'waiting');
});

test('Gemini hook: відображення подій', () => {
  const m = geminiHook.mapEvent;
  assert.equal(m({ hook_event_name: 'BeforeAgent', prompt: 'x' }).event, 'task_start');
  assert.equal(m({ hook_event_name: 'AfterAgent', prompt_response: 'x' }).event, 'task_end');
  assert.deepEqual(m({ hook_event_name: 'BeforeTool', tool_name: 'run_shell_command' }), { event: 'tool_start', tool: 'run_shell_command' });
  assert.equal(m({ hook_event_name: 'AfterTool', tool_name: 'run_shell_command' }).event, 'tool_end');
  assert.equal(m({ hook_event_name: 'SessionEnd', reason: 'exit' }).event, 'session_end');
  assert.equal(m({ hook_event_name: 'Notification', notification_type: 'ToolPermission' }).event, 'waiting');
  assert.equal(m({ hook_event_name: 'BeforeModel' }), null);
});

test('hook-скрипти завжди завершуються з кодом 0 і не засмічують stdout, навіть без трекера', () => {
  const env = Object.assign({}, process.env, { AI_OFFICE_URL: 'http://127.0.0.1:9', AI_OFFICE_DATA_DIR: os.tmpdir() });
  const input = JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'abc', prompt: 'hi' });
  const outC = execFileSync(process.execPath, [path.join(ROOT, 'integrations/claude/ai_office_hook.js')], { input, env, timeout: 10000 });
  assert.equal(outC.toString(), '');
  const outG = execFileSync(process.execPath, [path.join(ROOT, 'integrations/gemini/ai_office_hook.js')], { input, env, timeout: 10000 });
  assert.equal(outG.toString(), '{}');           // Gemini CLI очікує JSON
  const bad = execFileSync(process.execPath, [path.join(ROOT, 'integrations/claude/ai_office_hook.js')], { input: 'not json', env, timeout: 10000 });
  assert.equal(bad.toString(), '');
});

test('інсталятор: не чіпає наявні налаштування, не дублює, коректно видаляє', () => {
  const existing = {
    model: 'opus', permissions: { allow: ['Bash(ls:*)'] },
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-guard.sh' }] }] },
  };
  const a = installer.merge(existing, claudePlan);
  assert.equal(a.changes.length, claudePlan.length);
  assert.equal(a.settings.model, 'opus');
  assert.deepEqual(a.settings.permissions, existing.permissions);
  assert.equal(a.settings.hooks.PreToolUse.length, 2);
  assert.equal(a.settings.hooks.PreToolUse[0].hooks[0].command, 'my-guard.sh');
  assert.equal(existing.hooks.PreToolUse.length, 1, 'вхідний об\'єкт не змінено');
  const b = installer.merge(a.settings, claudePlan);
  assert.equal(b.changes.length, 0, 'повторне встановлення нічого не дублює');
  const c = installer.unmerge(b.settings);
  assert.deepEqual(c.settings, existing);
  const sessEnd = a.settings.hooks.SessionEnd[0].hooks[0];
  assert.equal(sessEnd.async, undefined, 'SessionEnd синхронний');
  assert.equal(a.settings.hooks.Stop[0].hooks[0].async, true);
  const gm = installer.merge({}, geminiPlan);
  assert.ok(gm.settings.hooks.BeforeAgent && gm.settings.hooks.AfterAgent && gm.settings.hooks.SessionEnd);
  assert.equal(gm.settings.hooks.BeforeTool[0].hooks[0].timeout, 5000);
});

test('інсталятор: попередній перегляд не записує файл; --apply робить резервну копію', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-inst-'));
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ theme: 'dark' }));
  const script = path.join(ROOT, 'integrations/claude/install.js');
  const out = execFileSync(process.execPath, [script, '--settings', file]).toString();
  assert.match(out, /попередній перегляд/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { theme: 'dark' });
  execFileSync(process.execPath, [script, '--settings', file, '--apply']);
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(after.theme, 'dark');
  assert.ok(after.hooks.UserPromptSubmit);
  assert.ok(fs.readdirSync(dir).some(f => f.includes('.bak-ai-office-')));
  // зламаний JSON — нічого не записуємо
  fs.writeFileSync(file, '{ broken');
  assert.throws(() => execFileSync(process.execPath, [script, '--settings', file, '--apply'], { stdio: 'pipe' }));
  assert.equal(fs.readFileSync(file, 'utf8'), '{ broken');
});

// --- розширення ---
function fakeDoc(present, buttons = []) {
  // present: набір селекторів, які «існують»; buttons: [{scope, label}]
  return {
    querySelector: s => (present.includes(s) ? {} : null),
    querySelectorAll: scope => {
      const inScope = buttons.filter(b => b.scope === scope);
      if (!inScope.length) return [];
      return [{ querySelectorAll: () => inScope.map(b => ({ getAttribute: () => b.label })) }];
    },
  };
}

test('адаптери: визначення генерації за ознаками UI', () => {
  const gpt = adapters.forHost('chatgpt.com');
  assert.equal(gpt.agent, 'GPT');
  assert.equal(adapters.forHost('gemini.google.com').agent, 'GEMINI');
  assert.equal(adapters.forHost('claude.ai').agent, 'CLAUDE');
  assert.equal(adapters.forHost('evil.com'), null);
  assert.equal(adapters.forHost('notclaude.ai'), null);
  assert.equal(adapters.detect(gpt, fakeDoc(['button[data-testid="stop-button"]'])).busy, true);
  assert.equal(adapters.detect(gpt, fakeDoc([])).busy, false);
  // локалізована запасна евристика
  assert.equal(adapters.detect(gpt, fakeDoc([], [{ scope: 'form', label: 'Зупинити потокову передачу' }])).busy, true);
  // кнопка зупинки диктування — не генерація
  assert.equal(adapters.detect(gpt, fakeDoc([], [{ scope: 'form', label: 'Stop recording' }])).busy, false);
  const claude = adapters.forHost('claude.ai');
  assert.equal(adapters.detect(claude, fakeDoc(['[data-is-streaming="true"]'])).busy, true);
});

test('дебаунс розширення: короткі мерехтіння кнопки не дають хибних подій', () => {
  const d = createDebouncer(300, 1800);
  assert.equal(d.feed(true, 0), null);
  assert.equal(d.feed(true, 350), 'start');
  assert.equal(d.feed(false, 1000), null);           // кнопка зникла між кроками
  assert.equal(d.feed(true, 1500), null);            // і повернулася — подій нема
  assert.equal(d.feed(false, 2000), null);
  assert.equal(d.feed(false, 3900), 'end');
  assert.equal(d.busy, false);
  assert.equal(d.feed(true, 4000), null);
  assert.equal(d.feed(false, 4100), null);           // спалах 100 мс — не старт
  assert.equal(d.feed(false, 9000), null);
});

test('manifest розширення: MV3, лише потрібні дозволи', () => {
  const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'integrations/browser-extension/manifest.json'), 'utf8'));
  assert.equal(m.manifest_version, 3);
  assert.deepEqual(m.permissions, ['storage', 'alarms']);   // v2.1.1: alarms — опитування фонових вкладок
  assert.ok(!m.permissions.includes('cookies') && !m.permissions.includes('tabs'));
  assert.ok(m.host_permissions.every(h => h.startsWith('http://127.0.0.1') || h.startsWith('http://localhost')));
});

test('manifest розширення: сумісність із Firefox MV3', () => {
  const dir = path.join(ROOT, 'integrations/browser-extension');
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  assert.equal(m.browser_specific_settings.gecko.id, 'ai-office-tracker@local');
  assert.equal(m.browser_specific_settings.gecko.strict_min_version, '121.0');
  // Chrome/Edge — service worker, Firefox — background.scripts (той самий файл)
  assert.equal(m.background.service_worker, 'background.js');
  assert.deepEqual(m.background.scripts, ['background.js']);
  assert.ok(Number(m.minimum_chrome_version) >= 121, 'Chrome < 121 не приймає background.scripts у MV3');
  for (const file of ['background.js', 'content.js', 'options.js']) {
    const src = fs.readFileSync(path.join(dir, file), 'utf8');
    assert.ok(src.includes('const ext = globalThis.browser || globalThis.chrome;'), file);
    assert.doesNotMatch(src, /\bchrome\.(storage|runtime|alarms|tabs|action|permissions)\b/, file);
  }
});
