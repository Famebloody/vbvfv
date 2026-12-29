// Ядро футзала: чистые функции без DOM и Firebase.
// Браузер: window.FUTSAL (после ../bandy/core.js); Node: require('./core.js').
// Все времена — миллисекунды. serverNow = Date.now() + offset.
(function (root) {
  'use strict';

  var B = typeof module !== 'undefined' && module.exports ? require('../bandy/core.js') : root.BANDY;

  var MIN = 60 * 1000;
  var PEN_MS = 2 * MIN;

  var PERIODS = [
    { id: 'h1', label: '1 тайм', timed: true },
    { id: 'brk', label: 'Перерыв', timed: false },
    { id: 'h2', label: '2 тайм', timed: true },
    { id: 'so', label: 'Пенальти', timed: false },
    { id: 'end', label: 'Конец', timed: false }
  ];

  function periodIndex(id) {
    for (var i = 0; i < PERIODS.length; i++) if (PERIODS[i].id === id) return i;
    return -1;
  }

  // Подпись периода по id ('' для неизвестного).
  function periodLabel(id) {
    var i = periodIndex(id);
    return i < 0 ? '' : PERIODS[i].label;
  }

  function nextPeriod(id) {
    var i = periodIndex(id);
    return i < 0 ? id : PERIODS[Math.min(i + 1, PERIODS.length - 1)].id;
  }

  function prevPeriod(id) {
    var i = periodIndex(id);
    return i < 0 ? id : PERIODS[Math.max(i - 1, 0)].id;
  }

  // Длина тайма; у неигровых периодов 0.
  function periodMs(doc) {
    return doc.period === 'h1' || doc.period === 'h2' ? ((doc.cfg || {}).half || 0) * MIN : 0;
  }

  // Время тайма, не дальше его конца.
  function periodElapsed(doc, serverNow) {
    return Math.min(B.elapsed(doc.clock || {}, serverNow), periodMs(doc));
  }

  // { main, ended, live, clean }; в неигровом периоде main ''.
  function view(doc, serverNow) {
    var P = periodMs(doc);
    if (!P) return { main: '', ended: false, live: false, clean: false };
    var cfg = doc.cfg || {};
    var el = periodElapsed(doc, serverNow);
    var ended = el >= P;
    // обратный отсчёт — секунды вверх, прямой — сквозной и секунды вниз
    var main = cfg.dir === 'down'
      ? B.fmt(Math.ceil((P - el) / 1000) * 1000)
      : B.fmt((doc.period === 'h2' ? P : 0) + el);
    var clean = cfg.mode === 'mixed' && cfg.clean_min > 0 &&
      (cfg.clean_in === 'both' || (cfg.clean_in !== 'off' && doc.period === 'h2')) &&
      P - el <= cfg.clean_min * MIN;
    return { main: main, ended: ended, live: !!(doc.clock || {}).running && !ended, clean: clean };
  }

  // Игровое время матча: carry + время текущего тайма.
  function matchMs(doc, serverNow) {
    return ((doc.clock || {}).carry || 0) + periodElapsed(doc, serverNow);
  }

  // Активные удаления команды: копии pen с полем left, по возрастанию остатка.
  function activePens(team, doc, serverNow) {
    var t = matchMs(doc, serverNow);
    return (team.pens || [])
      .map(function (p) {
        var c = {};
        for (var k in p) c[k] = p[k];
        c.left = Math.min(PEN_MS, p.start + PEN_MS - t);
        return c;
      })
      .filter(function (p) { return p.left > 0; })
      .sort(function (a, b) { return a.left - b.left; });
  }

  // Какое удаление снимает гол (копия pen с left) или null. Больше двух игроков с поля не уходит.
  function goalRelease(conceding, scoring, doc, serverNow) {
    var c = activePens(conceding, doc, serverNow);
    var s = activePens(scoring, doc, serverNow);
    return Math.min(c.length, 2) > Math.min(s.length, 2) ? c[0] : null;
  }

  // Фолы команды: hot — лимит набран, kick — превышен (10 м). limit 0 — выключено.
  function foulState(team, doc) {
    var n = team.fouls || 0;
    var limit = (doc.cfg || {}).foul_limit || 0;
    return { n: n, limit: limit, hot: limit > 0 && n >= limit, kick: limit > 0 && n > limit };
  }

  // Мс до конца тайм-аута. at — число или Timestamp; null (ещё не записан) — полная длина.
  function toLeft(doc, serverNow) {
    var to = doc.timeout;
    if (!to) return 0;
    var len = ((doc.cfg || {}).to_len || 0) * 1000;
    return Math.max(0, len - B.elapsed({ running: true, at: to.at }, serverNow));
  }

  // Израсходован ли тайм-аут команды (на тайм или на матч).
  function toUsed(team, doc) {
    var tos = team.tos || [];
    return (doc.cfg || {}).to_per === 'match' ? tos.length > 0 : tos.indexOf(doc.period) >= 0;
  }

  function team(name, color) {
    return {
      name: name,
      short: name.replace(/\s+/g, '').slice(0, 3).toUpperCase(),
      city: '',
      color: color,
      logo: '',
      score: 0,
      fouls: 0,
      tos: [],
      pens: [],
      so: []
    };
  }

  // Полный документ игры (для set() при создании/сбросе).
  function defaults(o) {
    o = o || {};
    return {
      sport: 'futsal',
      home: team(o.homeName || 'Хозяева', o.homeColor || '#c8102e'),
      away: team(o.awayName || 'Гости', o.awayColor || '#1d4ed8'),
      period: 'h1',
      clock: { running: false, base: 0, at: null, carry: 0, sync: null, undo: null },
      timeout: null,
      goal: { team: null, n: 0, at: null, ts: null, ret: null },
      show: { bug: true, title: null, splash: false },
      title_custom: { h: '', s: '' },
      cfg: {
        mode: 'mixed', half: 20, clean_min: 1, clean_in: 'h2', dir: 'down',
        foul_limit: 5, to_len: 60, to_per: 'half',
        layout: 'A', theme: 'arena', names: 'short', splash_bg: 'pitch',
        tournament: '', stage: '', when: '', place: '', splash_text: ''
      }
    };
  }

  var FUTSAL = {
    PERIODS: PERIODS,
    periodLabel: periodLabel,
    nextPeriod: nextPeriod,
    prevPeriod: prevPeriod,
    periodMs: periodMs,
    view: view,
    matchMs: matchMs,
    activePens: activePens,
    goalRelease: goalRelease,
    foulState: foulState,
    toLeft: toLeft,
    toUsed: toUsed,
    defaults: defaults
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = FUTSAL;
  else root.FUTSAL = FUTSAL;
})(this);
