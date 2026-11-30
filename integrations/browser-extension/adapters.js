'use strict';
/* AI OFFICE v2.1 — адаптери сайтів.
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
 */
(function () {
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
    },
  ];

  /** Повертає {busy, rule} — rule лише для діагностики (яка ознака спрацювала). */
  function detect(adapter, doc) {
    const s = firstMatch(doc, adapter.selectors);
    if (s) return { busy: true, rule: s };
    const f = stopButtonIn(doc, adapter.scopes);
    if (f) return { busy: true, rule: f };
    return { busy: false, rule: null };
  }

  function forHost(host) {
    return ADAPTERS.find(a => a.hosts.some(h => host === h || host.endsWith('.' + h))) || null;
  }

  const api = { ADAPTERS, detect, forHost };
  if (typeof globalThis !== 'undefined') globalThis.AIO_ADAPTERS = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
