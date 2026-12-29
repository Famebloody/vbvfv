// Запуск: node tests/volley.test.js
var assert = require('assert');
var V = require('../docs/js/volley.js');

var n = 0;
function test(name, fn) { fn(); n++; console.log('ok - ' + name); }
var eq = assert.strictEqual, deep = assert.deepStrictEqual;

function doc(o, cfg) { return Object.assign(V.defaults({ serve: 'home', cfg: cfg }), o); }
// Применить patch, как update()
function up(d, p) { assert.ok(p, 'patch == null'); return Object.assign({}, d, p); }
function score(d, h, a) { return up(d, { home_score: h, away_score: a }); }
// Сыграть партию: победитель берёт target, соперник lose
function play(d, w, lose) {
  var t = V.target(d);
  return up(score(d, w === 'home' ? t : lose, w === 'away' ? t : lose), {});
}
function finish(d, w, lose) { d = play(d, w, lose === undefined ? 20 : lose); return up(d, V.finishSet(d)); }
function match(winners, cfg) { return winners.split('').reduce(function (d, c) { return finish(d, c === 'h' ? 'home' : 'away', 10); }, doc({}, cfg)); }

test('defaults', function () {
  var d = V.defaults();
  eq(d.sport, undefined);
  eq(d.show, 0); eq(d.bug, true); eq(d.splash, false); eq(d.current_period, 1);
  eq(d.custom_label, 'Предматчевая разминка');
  eq(d.home_team, 'Хозяева'); eq(d.away_team, 'Гости');
  eq(d.home_color, '#1d6fd8'); eq(d.away_color, '#d8241a');
  eq(d.serve, null); eq(d.serve_first, null); eq(d.serve_prev, null);
  deep(d.sets, []);
  deep(d.cfg, { layout: 'A', theme: 'vfv', best: 5, tournament: '', stage: '', when: '', place: '', splash_text: '', logos: true });
  eq(V.norm({ cfg: { logos: false } }).cfg.logos, false);
  d = V.defaults({ serve: 'away', cfg: { best: 3, theme: 'light' }, homeName: 'Барс', homeCity: 'Уфа', awayLogo: 'x1' });
  eq(d.serve, 'away'); eq(d.serve_first, 'away'); eq(d.cfg.best, 3); eq(d.cfg.theme, 'light'); eq(d.cfg.layout, 'A');
  eq(d.home_team, 'Барс'); eq(d.home_city, 'Уфа'); eq(d.away_logo, 'x1');
  assert.ok(Object.keys(d).length < 40);
  assert.ok(Object.keys(d).every(function (k) { return d[k] !== undefined; }));
});

test('norm: старый документ и мусор', function () {
  var old = { show: 0, home_score: 3, away_score: 0, home_fouls: 1, away_fouls: 0, current_period: 2, home_team: 'А', away_team: 'Б' };
  var d = V.norm(old);
  eq(d.bug, true); eq(d.splash, false); eq(d.cfg.layout, 'A'); eq(d.cfg.theme, 'vfv'); eq(d.cfg.best, 5);
  deep(d.sets, []); eq(d.serve, null); eq(old.cfg, undefined);
  d = V.norm({ home_score: 'x', away_score: -3, home_fouls: '2', current_period: null, serve: 'left',
    sets: [null, 5, { h: '1', a: 2 }, { h: 25, a: 20, f: 'zz' }], cfg: { layout: 'Z', theme: 1, best: 7, stage: 5 } });
  eq(d.home_score, 0); eq(d.away_score, 0); eq(d.home_fouls, 2); eq(d.current_period, 1); eq(d.serve, null);
  deep(d.sets, [{ h: 25, a: 20, f: null }]);
  eq(d.cfg.layout, 'A'); eq(d.cfg.theme, 'vfv'); eq(d.cfg.best, 5); eq(d.cfg.stage, '');
  // «Нижняя панель»: прежняя раскладка C читается как low, выключение сильнее
  eq(d.low, false); eq(V.norm({ cfg: { layout: 'C' } }).low, true); eq(V.norm({ cfg: { layout: 'C' } }).cfg.layout, 'A');
  eq(V.norm({ low: false, cfg: { layout: 'C' } }).low, false);
  eq(V.norm({ show: true }).show, 1);
  eq(V.norm(undefined).home_score, 0);
  eq(V.norm({ sets: 'x', cfg: 'x' }).cfg.best, 5);
  // функции не падают на пустом документе
  eq(V.splashWord({}), 'Скоро начало'); eq(V.finishSet({}), null); eq(V.undoSet({}), null);
  eq(V.unpoint({}, 'home'), null); eq(V.point({}, 'home').home_score, 1); deep(V.pastSets({}), []);
});

test('24:24 → 26:24', function () {
  var d = score(doc(), 24, 24);
  eq(V.setReady(d), false); eq(V.leader(d), null);
  d = up(d, V.point(d, 'home'));
  eq(V.setReady(d), false); eq(V.leader(d), 'home');
  d = up(d, V.point(d, 'home'));
  eq(d.home_score, 26); eq(V.setReady(d), true);
  eq(V.setReady(score(doc(), 25, 23)), true);
});

test('решающая партия: 15, смена сторон на 8', function () {
  var d = doc({ current_period: 5 });
  eq(V.isDeciding(d), true); eq(V.target(d), 15);
  eq(V.setReady(score(d, 15, 13)), true); eq(V.setReady(score(d, 15, 14)), false);
  eq(V.sideSwitch(score(d, 8, 5)), true); eq(V.sideSwitch(score(d, 3, 8)), true);
  eq(V.sideSwitch(score(d, 8, 8)), false); eq(V.sideSwitch(score(d, 9, 8)), false);
  eq(V.sideSwitch(score(doc(), 8, 5)), false);
  eq(V.target(doc({ current_period: 3 }, { best: 3 })), 15);
  eq(V.target(doc({ current_period: 3 })), 25);
  eq(V.need(doc()), 3); eq(V.need(doc({}, { best: 3 })), 2);
});

test('ничья не завершается', function () {
  eq(V.finishSet(doc()), null);
  eq(V.finishSet(score(doc(), 25, 25)), null);
});

test('очки и подача', function () {
  var d = doc();
  d = up(d, V.point(d, 'away'));
  eq(d.serve, 'away'); eq(d.serve_prev, 'home'); eq(d.away_score, 1);
  d = up(d, V.unpoint(d, 'away'));
  eq(d.serve, 'home'); eq(d.away_score, 0);
  d = up(d, V.point(d, 'away'));
  d = up(d, V.point(d, 'home'));
  d = up(d, V.unpoint(d, 'away')); // не подающая: подача не меняется
  eq(d.serve, 'home'); eq(d.away_score, 0);
  eq(V.unpoint(d, 'away'), null);
  eq(V.point(d, 'x'), null);
  deep(V.setServe(doc(), 'away'), { serve: 'away', serve_first: 'away' });
  deep(V.setServe(score(doc(), 1, 0), 'away'), { serve: 'away' });
  eq(V.setServe(doc(), null), null);
});

test('подача после смены партии, перед решающей жребий', function () {
  var d = finish(doc(), 'away');
  eq(d.current_period, 2); eq(d.serve_first, 'away'); eq(d.serve, 'away'); eq(d.serve_prev, null);
  eq(d.home_score, 0); eq(d.away_score, 0); eq(d.away_fouls, 1);
  deep(d.sets, [{ h: 20, a: 25, f: 'home' }]);
  d = finish(d, 'home');
  eq(d.serve_first, 'home');
  d = finish(finish(d, 'away'), 'home');
  eq(d.current_period, 5); eq(d.serve, null); eq(d.serve_first, null);
});

test('3:0, 3:2, 2:1', function () {
  [['hhh', {}, 3, 3, 0], ['hahah', {}, 5, 3, 2], ['aha', { best: 3 }, 3, 1, 2]].forEach(function (c) {
    var d = match(c[0], c[1]);
    eq(V.isOver(d), true); eq(d.current_period, c[2]); eq(d.home_fouls, c[3]); eq(d.away_fouls, c[4]);
    eq(d.sets.length, c[0].length);
    eq(V.pastSets(d).length, c[0].length - 1); // последняя на табло
    assert.ok(d.home_score + d.away_score > 0);
    eq(V.point(d, 'home'), null); eq(V.finishSet(d), null);
    eq(V.splashWord(d), 'Матч окончен');
    // исправление счёта после конца не дублирует партию
    eq(V.pastSets(up(d, V.unpoint(d, c[0].slice(-1) === 'h' ? 'home' : 'away'))).length, c[0].length - 1);
  });
});

test('возврат каждой партии', function () {
  ['hahah', 'aaa', 'hh'].forEach(function (w) {
    var cfg = w === 'hh' ? { best: 3 } : {};
    var states = [doc({}, cfg)];
    w.split('').forEach(function (c) {
      var d = play(states[states.length - 1], c === 'h' ? 'home' : 'away', 10);
      states[states.length - 1] = d;
      states.push(up(d, V.finishSet(d)));
    });
    var d = states[states.length - 1];
    for (var i = w.length - 1; i >= 0; i--) {
      d = up(d, V.undoSet(d));
      var s = states[i];
      ['home_score', 'away_score', 'home_fouls', 'away_fouls', 'current_period', 'serve_first'].forEach(function (k) { eq(d[k], s[k], w + ' ' + i + ' ' + k); });
      deep(d.sets, s.sets);
      eq(d.serve, w[i] === 'h' ? 'home' : 'away');
    }
    eq(V.undoSet(d), null);
  });
});

test('победы и партия вручную', function () {
  // матч «решён» вручную посреди партии: законченные партии видны все
  var d = score(finish(doc(), 'home'), 5, 3);
  d = up(d, { home_fouls: 3 });
  eq(V.isOver(d), true); eq(V.pastSets(d).length, 1);
  var u = up(d, V.undoSet(d));
  eq(u.current_period, 1); eq(u.home_fouls, 2);
  // старый пульт: победы и номер без sets, undo не уходит в минус
  d = doc({ current_period: 1, sets: [{ h: 25, a: 1, f: null }] });
  u = up(d, V.undoSet(d));
  eq(u.current_period, 1); eq(u.home_fouls, 0);
  // номер больше формата не растёт
  d = score(doc({ current_period: 3 }, { best: 3 }), 15, 1);
  eq(up(d, V.finishSet(d)).current_period, 3);
});

test('заглушка', function () {
  var d = doc();
  eq(V.splashWord(d), 'Скоро начало'); eq(V.splashStarted(d), false);
  eq(V.splashWord(score(d, 1, 0)), '1 партия'); eq(V.splashStarted(score(d, 1, 0)), true);
  var b = finish(d, 'home');
  eq(V.splashWord(b), 'Перерыв'); eq(V.splashStarted(b), true); eq(V.pastSets(b).length, 1);
  eq(V.splashWord(score(b, 2, 2)), '2 партия');
  eq(V.splashWord(doc({ away_fouls: 1, current_period: 2 })), 'Перерыв');
  eq(V.splashWord(doc({}, { splash_text: 'Тайм-аут' })), 'Тайм-аут');
  eq(V.splashWord(doc({}, { splash_text: '  ' })), 'Скоро начало');
});

console.log(n + ' tests passed');
