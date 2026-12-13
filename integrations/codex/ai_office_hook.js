#!/usr/bin/env node
'use strict';
/* AI OFFICE v3.1 — hook для Codex (CLI / застосунок / розширення VS Code, де hooks підтримуються).
 * Документація: https://developers.openai.com/codex/hooks  (hooks.json, JSON у stdin).
 * Перетворює події на POST /api/event локального трекера (агент GPT, джерело codex-hooks):
 *
 *   SessionStart      -> session_start
 *   UserPromptSubmit  -> task_start      (task_id = turn_id; текст промпту НЕ читається)
 *   PreToolUse        -> tool_start      (лише tool_name і tool_use_id; tool_input НЕ читається)
 *   PermissionRequest -> waiting
 *   PostToolUse       -> tool_end        (tool_response НЕ читається)
 *   Stop              -> task_end        (last_assistant_message НЕ читається)
 *   Interrupt         -> task_cancel     (користувач перервав активний хід)
 *   SubagentStart/Stop-> subagent_start / subagent_end
 *   SessionEnd        -> session_end
 *
 * Відкриття клієнта, фокус вікна чи відкрита сесія таймер НЕ запускають — лише UserPromptSubmit (початок ходу).
 * Hook завжди завершується з кодом 0 і друкує "{}", тож Codex продовжує роботу, навіть якщо AI Office вимкнено.
 * Інтерактивні рішення (дозволи, блокування) hook не приймає.
 */
const crypto = require('crypto');
const { readStdinJson, sendEvent, label, safeId, debug } = require('../common/ai_office_client.js');

const SHORT = new Set(['Interrupt', 'SessionEnd']);   // у Codex тайм-аут цих hooks — 1 с (макс. 3 с)

function key(prefix, v) {
  if (typeof v !== 'string' || !v) return '';
  const id = safeId(v);
  return prefix + (id && (prefix.length + id.length) <= 128 ? id : crypto.createHash('sha1').update(v).digest('hex').slice(0, 32));
}

function mapEvent(inp) {
  const turn = safeId(inp.turn_id);
  switch (inp.hook_event_name) {
    case 'SessionStart': return { event: 'session_start', detail: label(inp.source) };
    case 'UserPromptSubmit': return { event: 'task_start', detail: 'виконує запит', task_id: turn, eid: turn && `ups-${turn}` };
    case 'PreToolUse': {
      const id = safeId(inp.tool_use_id);
      return { event: 'tool_start', tool: label(inp.tool_name), tool_id: id, eid: id && `pre-${id}` };
    }
    case 'PermissionRequest': return { event: 'waiting', detail: 'чекає дозволу' };
    case 'PostToolUse': {
      const id = safeId(inp.tool_use_id);
      return { event: 'tool_end', tool: label(inp.tool_name), tool_id: id, eid: id && `post-${id}` };
    }
    case 'Stop': return { event: 'task_end', detail: 'завершено', task_id: turn, eid: turn && `stop-${turn}` };
    case 'Interrupt': return { event: 'task_cancel', detail: 'перервано', task_id: turn, eid: turn && `int-${turn}` };
    case 'SubagentStart': {
      const id = safeId(inp.agent_id);
      return { event: 'subagent_start', tool: label(inp.agent_type), tool_id: id, eid: id && `sas-${id}` };
    }
    case 'SubagentStop': {
      const id = safeId(inp.agent_id);
      return { event: 'subagent_end', tool: label(inp.agent_type), tool_id: id, eid: id && `sae-${id}` };
    }
    case 'SessionEnd': return { event: 'session_end', detail: label(inp.reason) };
    default: return null;
  }
}

function buildPayload(inp) {
  const ev = mapEvent(inp);
  const sid = key('codex:', inp.session_id);
  if (!ev || !sid) return null;
  const { eid, ...rest } = ev;
  for (const k of Object.keys(rest)) if (rest[k] === '' || rest[k] === undefined) delete rest[k];
  const p = Object.assign({ agent: 'GPT', source: 'codex-hooks', session_id: sid, client: 'codex' }, rest);
  if (eid) p.event_id = eid;
  const model = label(inp.model);
  if (model) p.model = model;      // модель — лише з поля, яке надіслав сам Codex
  return p;
}

async function main() {
  let name = '';
  try {
    const inp = await readStdinJson();
    name = inp.hook_event_name || '';
    const payload = buildPayload(inp);
    if (!payload) { debug(`codex пропуск: ${name}`); return; }
    await sendEvent(payload, SHORT.has(name) ? { timeoutMs: 700 } : {});
  } catch (e) {
    debug(`codex помилка: ${e && e.message}`);
  } finally {
    process.stdout.write('{}');
    process.exitCode = 0;
    setImmediate(() => process.exit(0));
  }
}

if (require.main === module) main();
module.exports = { mapEvent, buildPayload };
