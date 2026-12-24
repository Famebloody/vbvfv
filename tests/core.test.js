// Запуск: node tests/core.test.js
var assert = require('assert');
var B = require('../docs/bandy/core.js');

var MIN = 60000;
var n = 0;
function test(name, fn) { fn(); n++; console.log('ok - ' + name); }

// Документ с идущими часами: стартовали в момент 1000 с базой base.
function doc(over) {
  var d = B.defaults({ homeName: 'Динамо', awayName: 'Енисей', homeColor: '#00f', awayColor: '#f00' });
  for (var k in over) d[k] = over[k];
  return d;
}
function running(base, extra) {
  var c = { running: true, base: base, at: 1000, carry: 0, added: false };
  for (var k in extra) c[k] = extra[k];
  return c;
}

test('fmt', function () {
  assert.strictEqual(B.fmt(0), '00:00');
  assert.strictEqual(B.fmt(999), '00:00');
  assert.strictEqual(B.fmt(61999), '01:01');
  assert.strictEqual(B.fmt(45 * MIN), '45:00');
  assert.strictEqual(B.fmt(100 * MIN), '100:00');
  assert.strictEqual(B.fmt(110 * MIN), '110:00');
  assert.strictEqual(B.fmt(90 * MIN + 59999), '90:59');
  assert.strictEqual(B.fmt(-5), '00:00');
  assert.strictEqual(B.fmt(Infinity), '');
});

test('fmtLeft: ceil, m:ss без ведущего нуля', function () {
  assert.strictEqual(B.fmtLeft(4 * MIN + 31001), '4:32');
  assert.strictEqual(B.fmtLeft(4 * MIN + 32000), '4:32');
  assert.strictEqual(B.fmtLeft(10 * MIN), '10:00');
  assert.strictEqual(B.fmtLeft(4001), '0:05');
  assert.strictEqual(B.fmtLeft(1), '0:01');
  assert.strictEqual(B.fmtLeft(0), '0:00');
  assert.strictEqual(B.fmtLeft(-300), '0:00');
  assert.strictEqual(B.fmtLeft(Infinity), '');
  assert.strictEqual(B.fmtLeft(NaN), '');
  assert.strictEqual(B.fmtLeft(undefined), '');
});

test('PERIODS и переходы', function () {
  assert.deepStrictEqual(B.PERIODS.map(function (p) { return p.id; }), ['h1', 'brk', 'h2', 'ot1', 'ot2', 'so', 'end']);
  assert.strictEqual(B.periodLabel('so'), 'Серия 12-м');
  assert.strictEqual(B.nextPeriod('h1'), 'brk');
  assert.strictEqual(B.nextPeriod('end'), 'end');
  assert.strictEqual(B.prevPeriod('h2'), 'brk');
  assert.strictEqual(B.prevPeriod('h1'), 'h1');
});

test('periodMs', function () {
  assert.strictEqual(B.periodMs(doc({ period: 'h2' })), 45 * MIN);
  assert.strictEqual(B.periodMs(doc({ period: 'ot1' })), 10 * MIN);
  assert.strictEqual(B.periodMs(doc({ period: 'brk' })), 0);
  var d = doc({ period: 'h1' }); d.cfg.half = 30;
  assert.strictEqual(B.periodMs(d), 30 * MIN);
});

test('elapsed: пауза, ход, Timestamp с toMillis', function () {
  assert.strictEqual(B.elapsed({ running: false, base: 5000, at: null }, 99999), 5000);
  assert.strictEqual(B.elapsed({ running: true, base: 5000, at: 1000 }, 4000), 8000);
  var ts = { toMillis: function () { return 1000; } };
  assert.strictEqual(B.elapsed({ running: true, base: 0, at: ts }, 61000), 60000);
  assert.strictEqual(B.elapsed({ running: true, base: 0, at: null }, 61000), 0); // at ещё не пришёл
});

test('view up: ход и кламп', function () {
  var d = doc({ clock: running(37 * MIN + 12000) });
  assert.deepStrictEqual(B.view(d, 1000), { main: '37:12', extra: '', ended: false });
  d = doc({ clock: running(44 * MIN + 50000) });
  assert.deepStrictEqual(B.view(d, 1000 + 20000), { main: '45:00', extra: '+0:10', ended: true });
});

test('displayBase и сквозное время при прямом отсчёте', function () {
  var d = doc({ period: 'h1' });
  assert.strictEqual(B.displayBase(d), 0);
  d.period = 'h2'; assert.strictEqual(B.displayBase(d), 45 * MIN);
  d.period = 'ot1'; assert.strictEqual(B.displayBase(d), 90 * MIN);
  d.period = 'ot2'; assert.strictEqual(B.displayBase(d), 100 * MIN);
  d.period = 'brk'; assert.strictEqual(B.displayBase(d), 0);
  d.period = 'h2'; d.cfg.dir = 'down'; assert.strictEqual(B.displayBase(d), 0);
  d = doc({ period: 'h2' }); d.cfg.half = 30; d.cfg.ot = 15;
  d.period = 'ot2'; assert.strictEqual(B.displayBase(d), 75 * MIN);

  // 2 тайм: 45:00 → 90:00, дальше кламп
  d = doc({ period: 'h2', clock: running(0, { carry: 45 * MIN }) });
  assert.deepStrictEqual(B.view(d, 1000), { main: '45:00', extra: '', ended: false });
  assert.strictEqual(B.view(d, 1000 + 61500).main, '46:01');
  assert.deepStrictEqual(B.view(d, 1000 + 45 * MIN), { main: '90:00', extra: '+0:00', ended: true });
  assert.strictEqual(B.view(d, 1000 + 50 * MIN).main, '90:00');
  // добавленное время во 2 тайме: '90:00 +1:23'
  d = doc({ period: 'h2', clock: running(45 * MIN + 83000, { carry: 45 * MIN, added: true }) });
  assert.deepStrictEqual(B.view(d, 1000), { main: '90:00', extra: '+1:23', ended: true });
  // доп. время 1: 90:00 → 100:00; доп. время 2: 100:00 → 110:00
  d = doc({ period: 'ot1', clock: running(0, { carry: 90 * MIN }) });
  assert.strictEqual(B.view(d, 1000).main, '90:00');
  assert.strictEqual(B.view(d, 1000 + 10 * MIN).main, '100:00');
  d = doc({ period: 'ot2', clock: running(0, { carry: 100 * MIN }) });
  assert.strictEqual(B.view(d, 1000).main, '100:00');
  assert.strictEqual(B.view(d, 1000 + 9 * MIN + 59999).main, '109:59');
  assert.strictEqual(B.view(d, 1000 + 20 * MIN).main, '110:00');
  // matchMs не зависит от отображения
  assert.strictEqual(B.matchMs(d, 1000 + 5 * MIN), 105 * MIN);
});

test('view down во 2 тайме и доп. времени — отсчёт от длины периода', function () {
  var d = doc({ period: 'h2', clock: running(0, { carry: 45 * MIN }) }); d.cfg.dir = 'down';
  assert.strictEqual(B.view(d, 1000).main, '45:00');
  assert.strictEqual(B.view(d, 1000 + 45 * MIN).main, '00:00');
  d = doc({ period: 'ot2', clock: running(0, { carry: 100 * MIN }) }); d.cfg.dir = 'down';
  assert.strictEqual(B.view(d, 1000 + 500).main, '10:00');
});

test('view down: обратный отсчёт и кламп в 0', function () {
  var d = doc({ clock: running(0) }); d.cfg.dir = 'down';
  assert.strictEqual(B.view(d, 1000).main, '45:00');
  assert.strictEqual(B.view(d, 1000 + 500).main, '45:00');   // ceil: сразу после старта 45:00
  assert.strictEqual(B.view(d, 1000 + 61000).main, '43:59');
  assert.strictEqual(B.view(d, 1000 + 61001).main, '43:59');
  assert.strictEqual(B.view(d, 1000 + 45 * MIN - 500).main, '00:01'); // 00:00 только при ровно 0
  assert.strictEqual(B.view(d, 1000 + 45 * MIN).main, '00:00');
  var v = B.view(d, 1000 + 50 * MIN);
  assert.strictEqual(v.main, '00:00');
  assert.strictEqual(v.ended, true);
});

test('авто-добавленное время без clock.added', function () {
  var d = doc({ clock: running(45 * MIN - 1000) });
  assert.strictEqual(B.view(d, 1000 + 1000).extra, '+0:00');
  assert.strictEqual(B.view(d, 1000 + 66000).extra, '+1:05');
  d.cfg.dir = 'down';
  assert.deepStrictEqual(B.view(d, 1000 + 66000), { main: '00:00', extra: '+1:05', ended: true });
  assert.strictEqual(B.view(doc({ clock: { running: false, base: 30 * MIN, at: null, carry: 0 } }), 5).extra, '');
});

test('view added: добавленное время', function () {
  var d = doc({ clock: running(45 * MIN, { added: true }) });
  assert.deepStrictEqual(B.view(d, 1000 + 83000), { main: '45:00', extra: '+1:23', ended: true });
  assert.strictEqual(B.view(d, 1000 + 83999).extra, '+1:23'); // floor
  d.cfg.dir = 'down';
  assert.deepStrictEqual(B.view(d, 1000 + 5000), { main: '00:00', extra: '+0:05', ended: true });
  d = doc({ clock: running(45 * MIN, { added: true }) });
  assert.strictEqual(B.view(d, 1000 + 10 * MIN).extra, '+10:00');
});

test('view в неигровом периоде', function () {
  assert.deepStrictEqual(B.view(doc({ period: 'brk' }), 0), { main: '', extra: '', ended: false });
});

test('matchMs: кламп, added, carry, неигровой период', function () {
  var d = doc({ clock: running(10 * MIN) });
  assert.strictEqual(B.matchMs(d, 1000), 10 * MIN);
  d = doc({ clock: running(50 * MIN) });
  assert.strictEqual(B.matchMs(d, 1000), 50 * MIN);
  d = doc({ clock: running(50 * MIN, { added: true }) });
  assert.strictEqual(B.matchMs(d, 1000), 50 * MIN);
  d = doc({ period: 'h2', clock: running(MIN, { carry: 45 * MIN }) });
  assert.strictEqual(B.matchMs(d, 1000), 46 * MIN);
  d = doc({ period: 'brk', clock: { running: false, base: 0, at: null, carry: 45 * MIN, added: false } });
  assert.strictEqual(B.matchMs(d, 0), 45 * MIN);
});

test('удаление идёт по игровым часам и переходит через перерыв', function () {
  var pen = { id: 'a', no: '12', kind: '5', start: 43 * MIN };
  // 1 тайм, 44:00 — осталось 4 мин
  var d = doc({ clock: running(44 * MIN) });
  assert.strictEqual(B.penLeft(pen, d, 1000), 4 * MIN);
  // часы стоят — остаток не меняется
  d = doc({ clock: { running: false, base: 44 * MIN, at: null, carry: 0, added: false } });
  assert.strictEqual(B.penLeft(pen, d, 1e9), 4 * MIN);
  // перерыв: carry = 45 мин — осталось 3 мин
  d = doc({ period: 'brk', clock: { running: false, base: 0, at: null, carry: 45 * MIN, added: false } });
  assert.strictEqual(B.penLeft(pen, d, 1e9), 3 * MIN);
  // 2 тайм, 2:00 — осталась 1 мин; 3:00 — истекло
  d = doc({ period: 'h2', clock: running(2 * MIN, { carry: 45 * MIN }) });
  assert.strictEqual(B.penLeft(pen, d, 1000), MIN);
  assert.strictEqual(B.penLeft(pen, d, 1000 + MIN), 0);
  assert.strictEqual(B.penLeft({ kind: '10', start: 43 * MIN }, d, 1000), 6 * MIN);
});

test('left не больше длительности удаления (ошибка offset)', function () {
  // удаление записано при matchMs чуть большем, чем видит этот клиент
  var d = doc({ clock: running(20 * MIN) });
  d.home.pens = [
    { id: 'a', no: '12', kind: '10', start: 20 * MIN + 800 },
    { id: 'b', no: '5', kind: '5', start: 20 * MIN + 300 }
  ];
  assert.strictEqual(B.penLeft(d.home.pens[0], d, 1000), 10 * MIN);
  var list = B.activePens(d.home, d, 1000);
  assert.deepStrictEqual(list.map(function (p) { return p.left; }), [5 * MIN, 10 * MIN]);
  assert.strictEqual(B.fmtLeft(list[1].left), '10:00');
  assert.strictEqual(B.goalReturnCandidate(d.home, d, 1000).left, 5 * MIN);
});

test("'match' = Infinity", function () {
  var d = doc({ clock: running(30 * MIN) });
  assert.strictEqual(B.penLeft({ kind: 'match', start: 0 }, d, 1e12), Infinity);
});

test('activePens: сортировка, Infinity в конце, истёкшие исключены', function () {
  var d = doc({ clock: running(20 * MIN) });
  d.home.pens = [
    { id: 'm', no: '7', kind: 'match', start: 5 * MIN },
    { id: 'x', no: '3', kind: '5', start: 10 * MIN },   // истекло
    { id: 'b', no: '9', kind: '10', start: 18 * MIN },  // 8 мин
    { id: 'a', no: '12', kind: '5', start: 19 * MIN }   // 4 мин
  ];
  var list = B.activePens(d.home, d, 1000);
  assert.deepStrictEqual(list.map(function (p) { return p.id; }), ['a', 'b', 'm']);
  assert.strictEqual(list[0].left, 4 * MIN);
  assert.strictEqual(list[2].left, Infinity);
  assert.strictEqual(d.home.pens[0].left, undefined); // исходные объекты не мутируются
  assert.deepStrictEqual(B.activePens(d.away, d, 1000), []);
});

test('goalReturnCandidate', function () {
  var d = doc({ clock: running(20 * MIN) });
  d.home.pens = [
    { id: 'm', no: '7', kind: 'match', start: 19 * MIN },
    { id: 'b', no: '9', kind: '10', start: 18 * MIN },
    { id: 'a', no: '12', kind: '5', start: 19 * MIN }
  ];
  assert.strictEqual(B.goalReturnCandidate(d.home, d, 1000).no, '12');
  d.home.pens = [{ id: 'm', no: '7', kind: 'match', start: 0 }];
  assert.strictEqual(B.goalReturnCandidate(d.home, d, 1000), null);
});

test('серия: soScore и soDots', function () {
  var home = { so: [1, 0, 1] }, away = { so: [1, 1] };
  assert.strictEqual(B.soScore(home), 2);
  assert.strictEqual(B.soScore({ so: [] }), 0);
  assert.deepStrictEqual(B.soDots(home, away), {
    home: [1, 0, 1, null, null],
    away: [1, 1, null, null, null]
  });
  var dots = B.soDots({ so: [1, 1, 1, 0, 1, 1] }, { so: [1, 1, 1, 1, 0] });
  assert.strictEqual(dots.home.length, 6);
  assert.deepStrictEqual(dots.away, [1, 1, 1, 1, 0, null]);
});

test('defaults', function () {
  var d = B.defaults({ homeName: 'Динамо Москва', awayName: 'СКА-Нефтяник', homeColor: '#1e40af', awayColor: '#dc2626' });
  assert.strictEqual(d.sport, 'bandy');
  assert.deepStrictEqual(d.home, { name: 'Динамо Москва', short: 'ДИН', city: '', color: '#1e40af', score: 0, pens: [], so: [], logo: '' });
  assert.strictEqual(d.away.short, 'СКА');
  assert.strictEqual(d.away.logo, '');
  assert.strictEqual(d.period, 'h1');
  assert.deepStrictEqual(d.clock, { running: false, base: 0, at: null, carry: 0, added: false });
  assert.deepStrictEqual(d.goal, { team: null, n: 0, author: '' });
  assert.deepStrictEqual(d.show, { bug: true, title: null, splash: false, partners: true });
  assert.deepStrictEqual(d.title_custom, { h: '', s: '' });
  assert.deepStrictEqual(d.cfg, { theme: 'fhmr', pos: 'tl', dir: 'up', half: 45, ot: 10, tournament: '', when: '', place: '', stage: '', splash_text: '', partners_pos: 'center' });
  assert.strictEqual(d.show.splash, false);
  ['when', 'place', 'stage', 'tournament'].forEach(function (k) { assert.strictEqual(d.cfg[k], ''); });
  assert.notStrictEqual(B.defaults({}).home.pens, B.defaults({}).home.pens); // новые массивы
  assert.strictEqual(B.defaults().home.name, 'Хозяева');
});

test('isPast', function () {
  var d = new Date(2026, 11, 24, 15, 0), j = new Date(2027, 0, 3);
  assert.strictEqual(B.isPast('20 декабря, 14:00', d), true);
  assert.strictEqual(B.isPast('24 декабря 13:00', d), false); // сегодня, хоть время и прошло
  assert.strictEqual(B.isPast('25 декабря, 14:00', d), false);
  assert.strictEqual(B.isPast('3 января, 14:00', d), false);  // через Новый год вперёд
  assert.strictEqual(B.isPast('30 декабря, 14:00', j), true); // через Новый год назад
  assert.strictEqual(B.isPast('', d), false);
  assert.strictEqual(B.isPast('скоро', d), false);
});

console.log('\n' + n + ' тестов пройдено');
