'use strict';
/* AI OFFICE v2.3 — адаптери сайтів.
 *
 * Кожен адаптер лише відповідає на питання «зараз генерується відповідь?»
 * за ТЕХНІЧНИМИ ознаками інтерфейсу: наявність кнопки «Зупинити», атрибут
 * стрімінгу тощо. Текст повідомлень, промпти та відповіді НЕ читаються:
 * використовуються лише querySelector і атрибути aria-label кнопок (мітки UI).
 *
 * УВАГА: розмітка сайтів часто змінюється, а селектори нижче НЕ перевірені
 * автоматично на живих сайтах (потрібен вхід в обліковий запис). Їх треба
 * перевірити вручну — див. README.md, розділ «Ручне тестування».
 * Порядок: спершу стабільні data-атрибути, потім aria-label, потім запасна
 * евристика за локалізованою міткою кнопки зупинки в межах поля вводу.
 *
 * v2.3: друга, незалежна ознака — «дописування» останньої відповіді. Content script
 * спостерігає (MutationObserver) за контейнером ОСТАННЬОЇ відповіді (селектори `responses`)
 * і рахує лише ФАКТ змін DOM — текст вузлів не читається й нікуди не передається.
 * Генерація триває, доки контейнер змінюється, і завершується ~2.5 с після зупинки змін
 * (STREAM_QUIET_MS тут + END_DELAY дебаунсера в content.js).
 */
(function () {
  const STREAM_QUIET_MS = 700;     // тиша в контейнері → «сира» ознака зникає (+1.8 с дебаунсу = ~2.5 с)
  const STREAM_MIN_SPAN_MS = 800;  // серія змін має тривати хоч стільки (перемальовування історії — коротше)
  const STREAM_MIN_MUTATIONS = 3;  // і містити хоч стільки окремих пачок змін

  const STOP_LABEL = /^(stop|зупин|остан|стоп|detener|arrêter|anhalten)/i;

  /** Запасна евристика: кнопка з міткою «Stop…/Зупинити…» всередині форми вводу. */
  function stopButtonIn(doc, scopes) {
    for (const scope of scopes) {
      for (const root of doc.querySelectorAll(scope)) {
        for (const b of root.querySelectorAll('button[aria-label]')) {
          const l = (b.getAttribute('aria-label') || '').trim();
          if (STOP_LABEL.test(l) && !/record|запис|dictat|диктув|voice|голос|shar|трансл/i.test(l)) return `${scope} button[aria-label^=stop]`;
        }
      }
    }
    return null;
  }

  function firstMatch(doc, selectors) {
    for (const s of selectors) if (doc.querySelector(s)) return s;
    return null;
  }

  const ADAPTERS = [
    {
      id: 'chatgpt',
      agent: 'GPT',
      hosts: ['chatgpt.com', 'chat.openai.com'],
      selectors: [
        'button[data-testid="stop-button"]',
        'button[aria-label="Stop streaming"]',
        'button[aria-label="Stop generating"]',
      ],
      scopes: ['form', '#composer-background', '[data-testid="composer"]'],
      responses: ['[data-message-author-role="assistant"]', 'article[data-testid^="conversation-turn"]'],
    },
    {
      id: 'claude',
      agent: 'CLAUDE',
      hosts: ['claude.ai'],
      selectors: [
        '[data-is-streaming="true"]',
        'button[aria-label="Stop response"]',
        'button[aria-label="Stop Response"]',
      ],
      scopes: ['fieldset', 'form', '[data-testid="chat-input"]'],
      responses: ['[data-is-streaming]', '.font-claude-response', '.font-claude-message'],
    },
    {
      id: 'gemini',
      agent: 'GEMINI',
      hosts: ['gemini.google.com'],
      selectors: [
        'button.send-button.stop',
        'button[aria-label="Stop response"]',
        'mat-icon[fonticon="stop"]',
        'mat-icon[data-mat-icon-name="stop"]',
      ],
      scopes: ['input-area-v2', '.input-area', 'rich-textarea', 'form'],
      responses: ['model-response', 'message-content', '.model-response-text'],
    },
  ];

  /** Контейнер ОСТАННЬОЇ відповіді: {el, selector} або null. Вміст не читається. */
  function lastResponse(adapter, doc) {
    for (const sel of adapter.responses || []) {
      const all = doc.querySelectorAll(sel);
      if (all && all.length) return { el: all[all.length - 1], selector: sel };
    }
    return null;
  }

  /** Чиста логіка «дописування»: серії змін DOM (час у мс інжектується → тестується в Node). */
  function createStreamWatch(quietMs = STREAM_QUIET_MS, minSpanMs = STREAM_MIN_SPAN_MS,
                             minMutations = STREAM_MIN_MUTATIONS) {
    let first = 0, last = 0, count = 0;
    return {
      quietMs,
      /** Пачка змін у контейнері відповіді. */
      mutate(now) {
        if (!last || now - last > quietMs) { first = now; count = 0; }   // нова серія після тиші
        last = now; count++;
      },
      /** Новий контейнер (інший чат / перезавантаження): попередня серія не рахується. */
      reset() { first = last = count = 0; },
      /** Чи «дописується» відповідь прямо зараз. */
      active(now) {
        return !!last && now - last <= quietMs && last - first >= minSpanMs && count >= minMutations;
      },
    };
  }

  /** Повертає {busy, rule} — rule лише для діагностики (яка ознака спрацювала).
   *  opts.stream — createStreamWatch() контейнера останньої відповіді, opts.now — мс. */
  function detect(adapter, doc, opts) {
    const s = firstMatch(doc, adapter.selectors);
    if (s) return { busy: true, rule: s };
    const f = stopButtonIn(doc, adapter.scopes);
    if (f) return { busy: true, rule: f };
    if (opts && opts.stream && opts.stream.active(opts.now != null ? opts.now : Date.now())) {
      return { busy: true, rule: `stream:${opts.selector || 'response'}` };
    }
    return { busy: false, rule: null };
  }

  function forHost(host) {
    return ADAPTERS.find(a => a.hosts.some(h => host === h || host.endsWith('.' + h))) || null;
  }

  const api = { ADAPTERS, detect, forHost, lastResponse, createStreamWatch, STREAM_QUIET_MS };
  if (typeof globalThis !== 'undefined') globalThis.AIO_ADAPTERS = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
