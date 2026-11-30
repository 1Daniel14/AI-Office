#!/usr/bin/env node
'use strict';
/* AI OFFICE v2.1 — hook для Gemini CLI.
 * Gemini CLI викликає цей скрипт на події життєвого циклу й передає JSON у stdin
 * (https://geminicli.com/docs/hooks/reference/). Скрипт перетворює їх на події
 * POST /api/event локального трекера AI Office.
 *
 *   SessionStart  -> session_start
 *   BeforeAgent   -> task_start      (сам текст промпту НЕ надсилається)
 *   BeforeTool    -> tool_start      (лише назва інструмента)
 *   AfterTool     -> tool_end
 *   Notification  -> waiting         (ToolPermission — чекає дозволу)
 *   AfterAgent    -> task_end
 *   SessionEnd    -> session_end
 *
 * Gemini CLI вимагає, щоб stdout містив лише JSON: скрипт друкує "{}"
 * (жодних рішень — дію не блокує) і завершується з кодом 0.
 */
const crypto = require('crypto');
const { readStdinJson, sendEvent, label, safeId, debug } = require('../common/ai_office_client.js');

function sessionKey(v) {
  if (typeof v !== 'string' || !v) return '';
  return safeId(v) || crypto.createHash('sha1').update(v).digest('hex').slice(0, 32);
}

function mapEvent(inp) {
  const tool = label(inp.tool_name);
  switch (inp.hook_event_name) {
    case 'SessionStart': return { event: 'session_start', detail: label(inp.source) };
    case 'BeforeAgent': return { event: 'task_start', detail: 'виконує запит' };
    case 'BeforeTool': return { event: 'tool_start', tool };
    case 'AfterTool': return { event: 'tool_end', tool };
    case 'Notification':
      if (inp.notification_type === 'ToolPermission') return { event: 'waiting', detail: 'чекає дозволу' };
      return null;
    case 'AfterAgent': return { event: 'task_end', detail: 'завершено' };
    case 'SessionEnd': return { event: 'session_end', detail: label(inp.reason) };
    default: return null;
  }
}

async function main() {
  try {
    const inp = await readStdinJson();
    const ev = mapEvent(inp);
    const sid = sessionKey(inp.session_id || process.env.GEMINI_SESSION_ID);
    if (!ev || !sid) { debug(`gemini пропуск: ${inp.hook_event_name}`); return; }
    const payload = Object.assign({ agent: 'GEMINI', source: 'gemini-hooks', session_id: sid, client: 'gemini-cli' }, ev);
    if (typeof inp.transcript_path === 'string') payload.transcript = inp.transcript_path;
    await sendEvent(payload);
  } catch (e) {
    debug(`gemini помилка: ${e && e.message}`);
  } finally {
    process.stdout.write('{}');
    process.exitCode = 0;
    setImmediate(() => process.exit(0));
  }
}

if (require.main === module) main();

module.exports = { mapEvent };
