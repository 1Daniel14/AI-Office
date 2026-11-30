'use strict';
/* ==========================================================================
   AI OFFICE v2.6 — прогресія офісу: досвід (XP), 10 рівнів, нагороди
   Чиста логіка без DOM і рендерингу (тестується в Node):
     • база XP — з реальної історії (GET /api/stats → periods.all_time.office:
       відпрацьований час усіх ШІ і завершені завдання зі stats.db);
     • «живий» XP — поки ШІ реально працює (r.ai.working) і за кожне завершене завдання;
     • XP лише зростає: нова база зі статистики не віднімає вже нарахованого наживо
       (жива робота потрапляє в stats.db із запізненням — подвійного рахунку немає);
     • рівень 2 відкриває лаунж-зону, частина меблів каталогу — з позначкою «Рів. N».
   Збереження — localStorage «ai-office-progress» (лише числа: XP, рівень, прапорець тесту).
   ========================================================================== */
(function (root) {
  const KEY = 'ai-office-progress';
  const XP_PER_MINUTE = 2;        // за хвилину реальної роботи ШІ (сума по агентах)
  const XP_PER_TASK = 15;         // за кожне завершене завдання
  const LIVE_TICK = 30;           // с роботи → +1 XP наживо (= 2 XP/хв)
  const LOUNGE_LEVEL = 2;
  const LEVELS = Object.freeze([
    { level: 1, xp: 0, name: 'Стартап у гаражі' },
    { level: 2, xp: 150, name: 'Коворкінг-куточок' },
    { level: 3, xp: 400, name: 'Перший офіс' },
    { level: 4, xp: 800, name: 'Команда мрії' },
    { level: 5, xp: 1400, name: 'Технопарк' },
    { level: 6, xp: 2300, name: 'Хаб інновацій' },
    { level: 7, xp: 3600, name: 'Кремнієва долина' },
    { level: 8, xp: 5500, name: 'ШІ-кампус' },
    { level: 9, xp: 8000, name: 'Цифрова корпорація' },
    { level: 10, xp: 12000, name: 'ШІ-Імперія' },
  ]);
  const MAX_LEVEL = LEVELS[LEVELS.length - 1].level;

  /** XP із агрегатів статистики офісу (all_time.office): хвилини роботи × 2 + завдання × 15. */
  function xpFromOffice(office) {
    if (!office || typeof office !== 'object') return 0;
    const sec = Number(office.total_seconds), tasks = Number(office.tasks_completed);
    const xp = (isFinite(sec) && sec > 0 ? sec / 60 * XP_PER_MINUTE : 0) + (isFinite(tasks) && tasks > 0 ? tasks * XP_PER_TASK : 0);
    return Math.floor(xp);
  }
  /** XP із повної відповіді /api/stats (або 0, якщо даних немає). */
  function xpFromStats(stats) {
    const p = stats && stats.periods && stats.periods.all_time;
    return p ? xpFromOffice(p.office) : 0;
  }
  /** Рівень за XP: { level, name, xp, cur, next, frac (0..1 до наступного), toNext, max }. */
  function levelFor(xp) {
    xp = Math.max(0, Math.floor(Number(xp) || 0));
    let i = 0;
    while (i < LEVELS.length - 1 && xp >= LEVELS[i + 1].xp) i++;
    const L = LEVELS[i], N = LEVELS[i + 1] || null;
    const frac = N ? (xp - L.xp) / (N.xp - L.xp) : 1;
    return { level: L.level, name: L.name, xp, cur: L.xp, next: N ? N.xp : null, nextName: N ? N.name : null,
      frac: Math.max(0, Math.min(1, frac)), toNext: N ? N.xp - xp : 0, max: !N };
  }
  function normalizeState(o) {
    const s = { xp: 0, seen: 1, forceLounge: false };
    if (o && typeof o === 'object') {
      const xp = Number(o.xp);
      if (isFinite(xp) && xp > 0) s.xp = Math.min(1e9, Math.floor(xp));
      const seen = Number(o.seen);
      if (Number.isInteger(seen) && seen >= 1 && seen <= MAX_LEVEL) s.seen = seen;
      s.forceLounge = o.forceLounge === true;
    }
    return s;
  }

  /**
   * Стан прогресії. opts.storage — localStorage (або заглушка).
   * Методи повертають подію { gained, level, levelUp: null | {from, to, name} }.
   */
  function createProgress(opts = {}) {
    const storage = opts.storage || root.localStorage;
    let st;
    try { st = normalizeState(JSON.parse((storage && storage.getItem(KEY)) || 'null')); } catch { st = normalizeState(null); }
    const save = () => { try { storage.setItem(KEY, JSON.stringify(st)); } catch { /* ignore */ } };
    const live = new Map();   // ключ агента -> накопичені секунди роботи до наступного +1 XP

    function bump(gained) {
      const before = levelFor(st.xp - gained).level, info = levelFor(st.xp);
      let levelUp = null;
      if (info.level > st.seen) { levelUp = { from: Math.max(before, st.seen), to: info.level, name: info.name }; st.seen = info.level; }
      save();
      return { gained, level: info.level, levelUp };
    }
    /** Нова база з /api/stats: XP не зменшується (жива робота могла ще не потрапити в stats.db). */
    function syncStats(stats) {
      const base = xpFromStats(stats);
      const gained = Math.max(0, base - st.xp);
      st.xp += gained;
      return bump(gained);
    }
    /** Нарахувати XP наживо (amount > 0). */
    function add(amount) {
      const a = Math.max(0, Math.floor(Number(amount) || 0));
      st.xp += a;
      return bump(a);
    }
    /** Секунди реальної роботи агента → скільки XP нараховано (кожні LIVE_TICK с — +1). */
    function work(key, dt) {
      if (!(dt > 0)) return 0;
      let acc = (live.get(key) || 0) + Math.min(dt, 5);
      let n = 0;
      while (acc >= LIVE_TICK) { acc -= LIVE_TICK; n++; }
      live.set(key, acc);
      return n;
    }
    return {
      get xp() { return st.xp; },
      get info() { return levelFor(st.xp); },
      get level() { return levelFor(st.xp).level; },
      get seenLevel() { return st.seen; },
      get forced() { return st.forceLounge; },
      loungeOpen() { return st.forceLounge || levelFor(st.xp).level >= LOUNGE_LEVEL; },
      /** Кнопка для тестування: відкрити лаунж без рівня 2 (зберігається). */
      unlockLounge() { st.forceLounge = true; save(); return true; },
      syncStats, add, work,
      state() { return Object.assign({}, st); },
    };
  }

  const api = { KEY, XP_PER_MINUTE, XP_PER_TASK, LIVE_TICK, LOUNGE_LEVEL, LEVELS, MAX_LEVEL,
    xpFromOffice, xpFromStats, levelFor, normalizeState, createProgress };
  root.AIOfficeProgression = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
