// Ядро волейбола: чистые функции без DOM и Firebase.
// Браузер: window.VOLLEY; Node: require('./volley.js').
// Выигранные партии лежат в home_fouls / away_fouls (имена старого пульта).
(function (root) {
  'use strict';

  var CFG = {
    layout: 'A', theme: 'vfv', best: 5,
    tournament: '', stage: '', when: '', place: '', splash_text: ''
  };

  // Не число и отрицательное → 0
  function num(v) {
    v = Math.floor(Number(v));
    return v > 0 && v < Infinity ? v : 0;
  }
  function str(v) { return typeof v === 'string' ? v : ''; }
  function side(v) { return v === 'home' || v === 'away' ? v : null; }
  function other(t) { return t === 'home' ? 'away' : t === 'away' ? 'home' : null; }
  function obj(v) { return v && typeof v === 'object' ? v : {}; }

  // Копия документа со всеми новыми полями
  function norm(doc) {
    var d = Object.assign({}, doc);
    ['show', 'home_score', 'away_score', 'home_fouls', 'away_fouls'].forEach(function (k) { d[k] = num(d[k]); });
    d.current_period = num(d.current_period) || 1;
    d.bug = d.bug !== false;
    d.splash = d.splash === true;
    d.sets = (Array.isArray(d.sets) ? d.sets : []).filter(function (s) {
      return s && typeof s.h === 'number' && typeof s.a === 'number' && s.h >= 0 && s.a >= 0;
    }).map(function (s) { return { h: num(s.h), a: num(s.a), f: side(s.f) }; });
    d.serve = side(d.serve);
    d.serve_prev = side(d.serve_prev);
    d.serve_first = side(d.serve_first);
    ['home_city', 'away_city', 'home_logo', 'away_logo'].forEach(function (k) { d[k] = str(d[k]); });
    var c = Object.assign({}, CFG, obj(d.cfg));
    // «Нижняя панель» — отдельный переключатель low; в первой версии это была раскладка C
    d.low = typeof d.low === 'boolean' ? d.low : c.layout === 'C';
    if (['A', 'B', 'D'].indexOf(c.layout) < 0) c.layout = CFG.layout;
    if (['vfv', 'arena', 'light'].indexOf(c.theme) < 0) c.theme = CFG.theme;
    c.logos = c.logos !== false;
    c.best = Number(c.best) === 3 ? 3 : 5;
    ['tournament', 'stage', 'when', 'place', 'splash_text'].forEach(function (k) { c[k] = str(c[k]); });
    d.cfg = c;
    return d;
  }

  // Полный документ нового матча (для set())
  function defaults(o) {
    o = o || {};
    return norm({
      show: 0,
      home_score: 0, away_score: 0,
      home_fouls: 0, away_fouls: 0,
      current_period: 1,
      custom_label: 'Предматчевая разминка',
      home_team: o.homeName || 'Хозяева', away_team: o.awayName || 'Гости',
      home_color: o.homeColor || '#1d6fd8', away_color: o.awayColor || '#d8241a',
      home_logo: o.homeLogo, away_logo: o.awayLogo,
      home_city: o.homeCity, away_city: o.awayCity,
      serve: o.serve, serve_first: o.serve,
      cfg: o.cfg
    });
  }

  function need(doc) { return norm(doc).cfg.best === 3 ? 2 : 3; }
  function isDeciding(doc) { var d = norm(doc); return d.current_period === d.cfg.best; }
  function target(doc) { return isDeciding(doc) ? 15 : 25; }

  function leader(doc) {
    var d = norm(doc);
    return d.home_score > d.away_score ? 'home' : d.away_score > d.home_score ? 'away' : null;
  }

  function setReady(doc) {
    var d = norm(doc);
    return Math.max(d.home_score, d.away_score) >= target(d) && Math.abs(d.home_score - d.away_score) >= 2;
  }

  function isOver(doc) {
    var d = norm(doc);
    return Math.max(d.home_fouls, d.away_fouls) >= need(d);
  }

  function point(doc, team) {
    var d = norm(doc);
    if (!side(team) || isOver(d)) return null;
    var p = { serve_prev: d.serve, serve: team };
    p[team + '_score'] = d[team + '_score'] + 1;
    return p;
  }

  function unpoint(doc, team) {
    var d = norm(doc);
    if (!side(team) || !d[team + '_score']) return null;
    var p = {};
    p[team + '_score'] = d[team + '_score'] - 1;
    if (d.serve === team && d.serve_prev) p.serve = d.serve_prev;
    return p;
  }

  // Ручная смена подачи; при 0:0 это и первая подача партии
  function setServe(doc, team) {
    var d = norm(doc);
    if (!side(team)) return null;
    var p = { serve: team };
    if (!d.home_score && !d.away_score) p.serve_first = team;
    return p;
  }

  function finishSet(doc) {
    var d = norm(doc), w = leader(d);
    if (!w || isOver(d)) return null;
    var p = { sets: d.sets.concat({ h: d.home_score, a: d.away_score, f: d.serve_first }) };
    p[w + '_fouls'] = d[w + '_fouls'] + 1;
    // матч решён: очки и номер партии остаются на табло
    if (d[w + '_fouls'] + 1 >= need(d)) return p;
    var next = Math.min(d.current_period + 1, d.cfg.best);
    var first = next === d.cfg.best ? null : other(d.serve_first); // перед решающей жребий
    p.current_period = next;
    p.home_score = 0;
    p.away_score = 0;
    p.serve = first;
    p.serve_first = first;
    p.serve_prev = null;
    return p;
  }

  // Последняя из sets ещё на табло (матч решён через «Завершить партию»).
  // При победах, набранных вручную, на табло другая партия: счёт и номер не совпадут.
  function lastOnBoard(d) {
    var s = d.sets[d.sets.length - 1];
    return !!s && isOver(d) &&
      (d.sets.length === d.current_period || (s.h === d.home_score && s.a === d.away_score));
  }

  function undoSet(doc) {
    var d = norm(doc), s = d.sets[d.sets.length - 1];
    if (!s) return null;
    var w = s.h > s.a ? 'home' : s.a > s.h ? 'away' : null;
    var p = {
      sets: d.sets.slice(0, -1),
      home_score: s.h,
      away_score: s.a,
      current_period: lastOnBoard(d) ? d.current_period : Math.max(1, d.current_period - 1),
      serve: w,
      serve_first: s.f,
      serve_prev: null
    };
    if (w) p[w + '_fouls'] = Math.max(0, d[w + '_fouls'] - 1);
    return p;
  }

  function pastSets(doc) {
    var d = norm(doc);
    return lastOnBoard(d) ? d.sets.slice(0, -1) : d.sets;
  }

  // Был ли матч начат (есть что показывать на заглушке)
  function splashStarted(doc) {
    var d = norm(doc);
    return !!(d.home_score || d.away_score || d.home_fouls || d.away_fouls || d.sets.length);
  }

  function splashWord(doc) {
    var d = norm(doc);
    if (d.cfg.splash_text.trim()) return d.cfg.splash_text.trim();
    if (isOver(d)) return 'Матч окончен';
    if (!splashStarted(d)) return 'Скоро начало';
    if (!d.home_score && !d.away_score) return 'Перерыв';
    return d.current_period + ' партия';
  }

  // Смена сторон в решающей партии
  function sideSwitch(doc) {
    var d = norm(doc), w = leader(d);
    return !!w && isDeciding(d) && d[w + '_score'] === 8;
  }

  var VOLLEY = {
    defaults: defaults,
    norm: norm,
    need: need,
    isDeciding: isDeciding,
    target: target,
    leader: leader,
    setReady: setReady,
    isOver: isOver,
    point: point,
    unpoint: unpoint,
    setServe: setServe,
    finishSet: finishSet,
    undoSet: undoSet,
    pastSets: pastSets,
    splashWord: splashWord,
    splashStarted: splashStarted,
    sideSwitch: sideSwitch
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = VOLLEY;
  else root.VOLLEY = VOLLEY;
})(this);
