#!/usr/bin/env node
'use strict';
/* AI OFFICE v3.1 — hook для Antigravity (IDE / App / CLI). Документація: https://antigravity.google/docs/hooks/
 * Перетворює події на POST /api/event локального трекера (агент GEMINI, джерело antigravity-hooks):
 *
 *   SessionStart   -> session_start
 *   PreInvocation  -> task_start (invocationNum 0) / thinking   (lastUserInput НЕ читається)
 *   PostToolUse    -> tool_start + tool_end  (лише toolCall.name та id; args НЕ читаються)
 *   Stop           -> task_end; USER_CANCELED -> task_cancel; ERROR -> error;
 *                     fullyIdle=false -> лише ознака життя (фонова робота ще триває)
 *
 * Клієнт (IDE / App / CLI) визначається за назвою каталогу даних у transcriptPath (сам файл не читається й не надсилається).
 * Відкриття клієнта чи фокус вікна таймер не запускають. Hook завжди завершується з кодом 0 і друкує дозвіл на
 * продовження, тож Antigravity працює, навіть якщо AI Office вимкнено. Рішень щодо дозволів інструментів hook не приймає
 * (PreToolUse не підключається).
 */
const crypto = require('crypto');
const { readStdinJson, sendEvent, label, safeId, debug } = require('../common/ai_office_client.js');

function key(v) {
  if (typeof v !== 'string' || !v) return '';
  const id = safeId(v);
  return 'agy:' + (id && id.length <= 100 ? id : crypto.createHash('sha1').update(v).digest('hex').slice(0, 32));
}

/** antigravity-cli | antigravity-ide | antigravity-app — за каталогом даних, лише назва каталогу. */
function clientOf(transcriptPath) {
  const m = typeof transcriptPath === 'string' && /[\\/]\.gemini[\\/](antigravity(?:-cli|-ide)?)[\\/]/.exec(transcriptPath);
  if (!m) return 'antigravity';
  return m[1] === 'antigravity' ? 'antigravity-app' : m[1];
}

function mapEvents(inp) {
  switch (inp.hook_event_name) {
    case 'SessionStart': return [{ event: 'session_start' }];
    case 'PreInvocation':
      return inp.invocationNum === 0
        ? [{ event: 'task_start', detail: 'виконує запит' }]
        : [{ event: 'thinking' }];
    case 'PostToolUse': {
      const tc = inp.toolCall && typeof inp.toolCall === 'object' ? inp.toolCall : {};
      const id = safeId(tc.id), tool = label(tc.name);
      return [{ event: 'tool_start', tool, tool_id: id, eid: id && `s-${id}` },
              { event: 'tool_end', tool, tool_id: id, eid: id && `e-${id}` }];
    }
    case 'Stop': {
      const n = Number.isInteger(inp.executionNum) ? `-${inp.executionNum}` : '';
      const eid = `stop-${safeId(inp.conversationId).slice(0, 40)}${n}`;
      if (inp.fullyIdle === false) return [{ event: 'thinking', detail: 'фонова робота' }];
      if (inp.terminationReason === 'USER_CANCELED') return [{ event: 'task_cancel', detail: 'перервано', eid }];
      if (inp.terminationReason === 'ERROR') return [{ event: 'error', detail: 'помилка', eid }];
      return [{ event: 'task_end', detail: 'завершено', eid }];
    }
    default: return [];
  }
}

function buildPayloads(inp) {
  const sid = key(inp.conversationId);
  if (!sid) return [];
  const base = { agent: 'GEMINI', source: 'antigravity-hooks', session_id: sid, client: clientOf(inp.transcriptPath) };
  const model = label(inp.modelName);
  if (model) base.model = model;   // модель — лише з поля, яке надіслав сам Antigravity
  return mapEvents(inp).map(({ eid, ...ev }) => {
    for (const k of Object.keys(ev)) if (ev[k] === '' || ev[k] === undefined) delete ev[k];
    return Object.assign({}, base, ev, eid ? { event_id: eid } : {});
  });
}

async function main() {
  let name = '';
  try {
    const inp = await readStdinJson();
    name = inp.hook_event_name || '';
    const list = buildPayloads(inp);
    if (!list.length) debug(`antigravity пропуск: ${name}`);
    for (let i = 0; i < list.length; i++) {
      list[i].ts = Date.now() + i;      // порядок пари tool_start / tool_end
      await sendEvent(list[i]);
    }
  } catch (e) {
    debug(`antigravity помилка: ${e && e.message}`);
  } finally {
    process.stdout.write(name === 'Stop' ? '{"decision":"allow"}' : '{}');
    process.exitCode = 0;
    setImmediate(() => process.exit(0));
  }
}

if (require.main === module) main();
module.exports = { mapEvents, buildPayloads, clientOf };
