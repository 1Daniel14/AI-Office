#!/usr/bin/env node
'use strict';
/* AI OFFICE v2.1 — hook для Claude Code.
 * Claude Code викликає цей скрипт на події життєвого циклу й передає JSON у stdin
 * (https://code.claude.com/docs/en/hooks). Скрипт перетворює їх на події
 * POST /api/event локального трекера AI Office.
 *
 *   SessionStart        -> session_start
 *   UserPromptSubmit    -> task_start          (сам текст промпту НЕ надсилається)
 *   PreToolUse          -> tool_start          (лише назва інструмента)
 *   PostToolUse         -> tool_end
 *   PostToolUseFailure  -> tool_end; при is_interrupt -> task_cancel (Esc)
 *   PermissionRequest   -> waiting             (чекає дозволу користувача)
 *   Notification        -> permission_prompt: waiting; idle_prompt: task_end
 *   Stop                -> task_end
 *   StopFailure         -> error               (лише код помилки, напр. rate_limit)
 *   SessionEnd          -> session_end
 *
 * Скрипт нічого не пише в stdout і завжди завершується з кодом 0,
 * тож ніяк не впливає на роботу Claude Code.
 */
const crypto = require('crypto');
const { readStdinJson, sendEvent, label, safeId, debug } = require('../common/ai_office_client.js');

function sessionKey(v) {
  if (typeof v !== 'string' || !v) return '';
  return safeId(v) || crypto.createHash('sha1').update(v).digest('hex').slice(0, 32);
}

function mapEvent(inp) {
  const name = inp.hook_event_name;
  const tool = label(inp.tool_name);
  const toolId = safeId(inp.tool_use_id);
  switch (name) {
    case 'SessionStart': return { event: 'session_start', detail: label(inp.source) };
    case 'UserPromptSubmit': return { event: 'task_start', detail: 'виконує запит' };
    case 'PreToolUse': return { event: 'tool_start', tool, tool_id: toolId };
    case 'PostToolUse': return { event: 'tool_end', tool, tool_id: toolId };
    case 'PostToolUseFailure':
      if (inp.is_interrupt === true) return { event: 'task_cancel', detail: 'перервано користувачем' };
      return { event: 'tool_end', tool, tool_id: toolId };
    case 'PermissionRequest': return { event: 'waiting', detail: tool ? `дозвіл: ${tool}` : 'чекає дозволу' };
    case 'Notification':
      if (inp.notification_type === 'permission_prompt') return { event: 'waiting', detail: 'чекає дозволу' };
      if (inp.notification_type === 'idle_prompt') return { event: 'task_end', detail: 'чекає на користувача' };
      if (inp.notification_type === 'elicitation_dialog') return { event: 'waiting', detail: 'чекає відповіді' };
      return null;
    case 'Stop': return { event: 'task_end', detail: 'завершено' };
    case 'StopFailure': return { event: 'error', detail: label(inp.error) || 'помилка API' };
    case 'SessionEnd': return { event: 'session_end', detail: label(inp.reason) };
    default: return null;
  }
}

async function main() {
  try {
    const inp = await readStdinJson();
    const ev = mapEvent(inp);
    const sid = sessionKey(inp.session_id);
    if (!ev || !sid) { debug(`пропуск: ${inp.hook_event_name}`); return; }
    const payload = Object.assign({ agent: 'CLAUDE', source: 'claude-hooks', session_id: sid, client: 'claude-code' }, ev);
    // шлях до транскрипту потрібен лише для перевірки mtime (живучість сесії); вміст не читається
    if (typeof inp.transcript_path === 'string') payload.transcript = inp.transcript_path;
    await sendEvent(payload);
  } catch (e) {
    debug(`помилка: ${e && e.message}`);
  } finally {
    process.exit(0);
  }
}

if (require.main === module) main();

module.exports = { mapEvent };
