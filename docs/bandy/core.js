// Ядро хоккея с мячом: чистые функции без DOM и Firebase.
// Браузер: window.BANDY; Node: require('./core.js').
// Все времена — миллисекунды. serverNow = Date.now() + offset (см. PLAN.md).
(function (root) {
  'use strict';

  var MIN = 60 * 1000;

  var PERIODS = [
    { id: 'h1', label: '1 тайм', timed: true },
    { id: 'brk', label: 'Перерыв', timed: false },
    { id: 'h2', label: '2 тайм', timed: true },
    { id: 'ot1', label: 'Доп. время 1', timed: true },
    { id: 'ot2', label: 'Доп. время 2', timed: true },
    { id: 'so', label: 'Серия 12-м', timed: false },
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

  // Длина текущего периода: h1/h2 — cfg.half мин, ot1/ot2 — cfg.ot мин, остальные 0.
  function periodMs(doc) {
    var p = doc.period, cfg = doc.cfg || {};
    if (p === 'h1' || p === 'h2') return (cfg.half || 0) * MIN;
    if (p === 'ot1' || p === 'ot2') return (cfg.ot || 0) * MIN;
    return 0;
  }

  // clock.at — число мс или Firestore Timestamp (объект с toMillis()).
  function toMs(at) {
    if (at == null) return null;
    if (typeof at === 'number') return at;
    if (typeof at.toMillis === 'function') return at.toMillis();
    return null;
  }

  // Мс в текущем периоде без клампа длиной периода.
  // Отрицательная дельта (погрешность offset) отбрасывается до 0.
  function elapsed(clock, serverNow) {
    var at = toMs(clock.at);
    var run = clock.running && at != null ? Math.max(0, serverNow - at) : 0;
    return (clock.base || 0) + run;
  }

  // Целые секунды → 'm:ss' (pad=true → 'mm:ss').
  function mss(s, pad) {
    var m = Math.floor(s / 60);
    s = s % 60;
    return (pad && m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }

  function bad(ms) { return typeof ms !== 'number' || !isFinite(ms); }

  // Прямой счёт: 'mm:ss', секунды вниз. Отрицательное → '00:00', не число/Infinity → ''.
  function fmt(ms) {
    return bad(ms) ? '' : mss(Math.floor(Math.max(0, ms) / 1000), true);
  }

  // Обратный отсчёт (остаток удаления и т.п.): 'm:ss', секунды вверх —
  // '0:00' только когда осталось ровно 0. ms <= 0 → '0:00', не число/Infinity → ''.
  function fmtLeft(ms) {
    return bad(ms) ? '' : mss(Math.ceil(Math.max(0, ms) / 1000), false);
  }

  // Сквозное время при прямом отсчёте: с какого значения часы стартуют в периоде (мс).
  // 'up': h1 0, h2 half, ot1 2·half, ot2 2·half + ot. 'down' и неигровые периоды — 0.
  function displayBase(doc) {
    var cfg = doc.cfg || {};
    if (cfg.dir === 'down') return 0;
    var half = (cfg.half || 0) * MIN, ot = (cfg.ot || 0) * MIN;
    return { h1: 0, h2: half, ot1: 2 * half, ot2: 2 * half + ot }[doc.period] || 0;
  }

  // Что показать на часах: { main, extra, ended }.
  // main: 'up' — сквозное 'mm:ss' (displayBase + время периода), секунды вниз (floor); 'down' — 'mm:ss' вверх (ceil): сразу после старта 45:00.
  // extra: '+m:ss' (floor) — добавленное время идёт автоматически после конца периода (main замирает); считается из clock, без записи в БД.
  // Неигровой период (brk/so/end): main = '' — оверлей показывает только подпись периода.
  function view(doc, serverNow) {
    var P = periodMs(doc);
    if (!P) return { main: '', extra: '', ended: false };
    var clock = doc.clock || {};
    var el = elapsed(clock, serverNow);
    var ended = el >= P;
    var main = (doc.cfg && doc.cfg.dir === 'down')
      ? mss(Math.ceil(Math.max(P - el, 0) / 1000), true)
      : fmt(displayBase(doc) + Math.min(el, P));
    var extra = ended && (el > P || clock.running || clock.added) ? '+' + mss(Math.floor((el - P) / 1000), false) : '';
    return { main: main, extra: extra, ended: ended };
  }

  // Игровое время матча: carry + время текущего периода (добавленное время включается автоматически).
  function matchMs(doc, serverNow) {
    var clock = doc.clock || {};
    var carry = clock.carry || 0;
    var P = periodMs(doc);
    if (!P) return carry;
    var el = elapsed(clock, serverNow);
    return carry + Math.min(el, P) + Math.max(el - P, 0);
  }

  var PEN_MS = { '5': 5 * MIN, '10': 10 * MIN, 'match': Infinity };

  // Мс до конца удаления; Infinity для 'match'; <= 0 — истекло.
  // Сверху ограничено длительностью удаления (ошибка offset не даст «10:01»).
  function penLeft(pen, doc, serverNow) {
    var dur = PEN_MS[pen.kind] || 0;
    if (dur === Infinity) return Infinity;
    return Math.min(dur, pen.start + dur - matchMs(doc, serverNow));
  }

  // Активные удаления команды (team = doc.home | doc.away): копии pen с полем left,
  // по возрастанию остатка, 'match' (Infinity) в конце, истёкшие исключены.
  function activePens(team, doc, serverNow) {
    return (team.pens || [])
      .map(function (p) {
        var c = {};
        for (var k in p) c[k] = p[k];
        c.left = penLeft(p, doc, serverNow);
        return c;
      })
      .filter(function (p) { return p.left > 0; })
      .sort(function (a, b) {
        if (a.left === b.left) return 0;
        return a.left < b.left ? -1 : 1; // Infinity сравнивается корректно и уходит в конец
      });
  }

  // Кандидат на досрочное возвращение после гола соперника: активное удаление kind '5'|'10'
  // с наименьшим остатком (копия pen с left) или null.
  function goalReturnCandidate(team, doc, serverNow) {
    var list = activePens(team, doc, serverNow).filter(function (p) {
      return p.kind === '5' || p.kind === '10';
    });
    return list.length ? list[0] : null;
  }

  // Забитые в серии 12-метровых.
  function soScore(team) {
    return (team.so || []).reduce(function (s, v) { return s + (v === 1 ? 1 : 0); }, 0);
  }

  // Кружки серии: 1 забил, 0 мимо, null не бил; длина max(5, число ударов у любой команды).
  function soDots(home, away) {
    var h = home.so || [], a = away.so || [];
    var n = Math.max(5, h.length, a.length);
    function pad(arr) {
      var out = [];
      for (var i = 0; i < n; i++) out.push(i < arr.length ? arr[i] : null);
      return out;
    }
    return { home: pad(h), away: pad(a) };
  }

  function team(name, color) {
    return {
      name: name,
      short: name.replace(/\s+/g, '').slice(0, 3).toUpperCase(),
      city: '',
      color: color,
      score: 0,
      pens: [],
      so: [],
      logo: '' // id из BANDY_LOGOS.teams или ''
    };
  }

  // Полный документ игры (для set() при создании/сбросе).
  // Пустые имена/цвета заменяются на 'Хозяева'/'Гости' и '#c8102e'/'#1d4ed8'.
  function defaults(o) {
    o = o || {};
    return {
      sport: 'bandy',
      home: team(o.homeName || 'Хозяева', o.homeColor || '#c8102e'),
      away: team(o.awayName || 'Гости', o.awayColor || '#1d4ed8'),
      period: 'h1',
      clock: { running: false, base: 0, at: null, carry: 0, added: false },
      goal: { team: null, n: 0, author: '' },
      show: { bug: true, title: null, splash: false, partners: true },
      title_custom: { h: '', s: '' },
      cfg: { theme: 'fhmr', pos: 'tl', dir: 'up', half: 45, ot: 10, tournament: '', when: '', place: '', stage: '', splash_text: '', partners_pos: 'center' }
    };
  }

  // Дата матча «20 декабря, 14:00» раньше сегодняшней? Года в тексте нет — берём ближайший (±полгода).
  // Не распозналась — false.
  var MON = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  function isPast(when, now) {
    var m = /^\s*(\d{1,2})\s+([а-я]+)/i.exec(when || ''), i = m ? MON.indexOf(m[2].toLowerCase()) : -1;
    if (i < 0) return false;
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var days = Math.round((new Date(now.getFullYear(), i, +m[1]) - today) / 864e5);
    return days > 183 || (days < 0 && days >= -183);
  }

  var BANDY = {
    PERIODS: PERIODS,
    periodLabel: periodLabel,
    nextPeriod: nextPeriod,
    prevPeriod: prevPeriod,
    periodMs: periodMs,
    elapsed: elapsed,
    fmt: fmt,
    fmtLeft: fmtLeft,
    displayBase: displayBase,
    view: view,
    matchMs: matchMs,
    penLeft: penLeft,
    activePens: activePens,
    goalReturnCandidate: goalReturnCandidate,
    soScore: soScore,
    soDots: soDots,
    isPast: isPast,
    defaults: defaults
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = BANDY;
  else root.BANDY = BANDY;
})(this);
