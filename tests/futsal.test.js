// Запуск: node tests/futsal.test.js
var assert = require('assert');
var F = require('../docs/futsal/core.js');
var B = require('../docs/bandy/core.js');

var MIN = 60000;
var n = 0;
function test(name, fn) { fn(); n++; console.log('ok - ' + name); }

// Документ с идущими часами: стартовали в момент 1000 с базой base.
function doc(period, base, cfg) {
  var d = F.defaults();
  d.period = period;
  d.clock = { running: true, base: base || 0, at: 1000, carry: 0 };
  for (var k in cfg) d.cfg[k] = cfg[k];
  return d;
}
function pens() {
  return [].slice.call(arguments).map(function (start, i) { return { id: 'p' + i + start, no: '', start: start }; });
}

test('PERIODS, переходы, periodMs', function () {
  assert.deepStrictEqual(F.PERIODS.map(function (p) { return p.id; }), ['h1', 'brk', 'h2', 'so', 'end']);
  assert.strictEqual(F.periodLabel('so'), 'Пенальти');
  assert.strictEqual(F.periodLabel('ot1'), '');
  assert.strictEqual(F.nextPeriod('h2'), 'so');
  assert.strictEqual(F.nextPeriod('end'), 'end');
  assert.strictEqual(F.prevPeriod('h2'), 'brk');
  assert.strictEqual(F.prevPeriod('h1'), 'h1');
  assert.strictEqual(F.periodMs(doc('h2')), 20 * MIN);
  assert.strictEqual(F.periodMs(doc('h1', 0, { half: 25 })), 25 * MIN);
  assert.strictEqual(F.periodMs(doc('brk')), 0);
  assert.strictEqual(F.periodMs(doc('so')), 0);
});

test('defaults', function () {
  var d = F.defaults({ homeName: 'Восток-2', awayName: 'Барс', homeColor: '#000' });
  assert.strictEqual(d.sport, 'futsal');
  assert.strictEqual(d.home.short, 'ВОС');
  assert.strictEqual(d.home.color, '#000');
  assert.strictEqual(d.away.color, '#1d4ed8');
  assert.strictEqual(d.cfg.theme, 'arena');
  assert.strictEqual(d.cfg.splash_bg, 'pitch');
  assert.deepStrictEqual(d.show, { bug: true, title: null, splash: false });
});

test('три режима и граница чистой минуты', function () {
  var edge = 19 * MIN;
  assert.strictEqual(F.view(doc('h2', edge - 1), 1000).clean, false);
  assert.strictEqual(F.view(doc('h2', edge), 1000).clean, true);
  assert.strictEqual(F.view(doc('h1', edge), 1000).clean, false);
  assert.strictEqual(F.view(doc('h1', edge, { clean_in: 'both' }), 1000).clean, true);
  assert.strictEqual(F.view(doc('h2', edge, { clean_in: 'off' }), 1000).clean, false);
  assert.strictEqual(F.view(doc('h2', 18 * MIN, { clean_min: 2 }), 1000).clean, true);
  assert.strictEqual(F.view(doc('h2', edge, { mode: 'dirty' }), 1000).clean, false);
  assert.strictEqual(F.view(doc('h2', edge, { mode: 'clean' }), 1000).clean, false);
  assert.strictEqual(F.view(doc('h2', 20 * MIN, { clean_min: 0 }), 1000).clean, false);
});

test('отсчёт в обе стороны, стоп на нуле, live после конца тайма', function () {
  assert.strictEqual(F.view(doc('h1', 0), 1000).main, '20:00');
  assert.strictEqual(F.view(doc('h1', 0), 1500).main, '20:00');
  assert.strictEqual(F.view(doc('h2', 0, { dir: 'up' }), 1000).main, '20:00');
  assert.strictEqual(F.view(doc('h2', MIN, { dir: 'up' }), 1500).main, '21:00');
  var down = F.view(doc('h2', 19 * MIN), 1000 + 5 * MIN);
  assert.deepStrictEqual(down, { main: '00:00', ended: true, live: false, clean: true });
  assert.strictEqual(F.view(doc('h2', 19 * MIN, { dir: 'up' }), 1000 + 5 * MIN).main, '40:00');
  assert.strictEqual(F.view(doc('h1', 19 * MIN, { dir: 'up' }), 1000 + 5 * MIN).main, '20:00');
  assert.strictEqual(F.view(doc('h1', 0), 2000).live, true);
  var stopped = doc('h1', 0); stopped.clock.running = false;
  assert.strictEqual(F.view(stopped, 2000).live, false);
  assert.deepStrictEqual(F.view(doc('brk'), 2000), { main: '', ended: false, live: false, clean: false });
});

test('matchMs не растёт после конца тайма', function () {
  var d = doc('h2', 19 * MIN); d.clock.carry = 20 * MIN;
  assert.strictEqual(F.matchMs(d, 1000), 39 * MIN);
  assert.strictEqual(F.matchMs(d, 1000 + 10 * MIN), 40 * MIN);
  d.period = 'so';
  assert.strictEqual(F.matchMs(d, 1000 + 10 * MIN), 20 * MIN);
});

test('удаление 2 минуты переходит через перерыв', function () {
  var start = 19 * MIN; // за минуту до конца 1-го тайма
  var d = doc('h1', 20 * MIN); d.home.pens = pens(start);
  assert.strictEqual(F.activePens(d.home, d, 1000 + 5 * MIN)[0].left, MIN);
  d.period = 'brk'; d.clock = { running: false, base: 0, at: null, carry: 20 * MIN };
  assert.strictEqual(F.activePens(d.home, d, 1e9)[0].left, MIN);
  d.period = 'h2'; d.clock.base = 30000;
  assert.strictEqual(F.activePens(d.home, d, 1e9)[0].left, 30000);
  d.clock.base = MIN;
  assert.deepStrictEqual(F.activePens(d.home, d, 1e9), []);
  d.clock.base = 0; d.home.pens = pens(20 * MIN, 19 * MIN);
  assert.deepStrictEqual(F.activePens(d.home, d, 1e9).map(function (p) { return p.left; }), [MIN, 2 * MIN]);
  assert.strictEqual(d.home.pens[0].left, undefined);
});

test('goalRelease: 5×4, 4×4, 5×3, 4×3, 3×3', function () {
  function rel(conceding, scoring) {
    var d = doc('h1', MIN);
    d.home.pens = conceding; d.away.pens = scoring;
    var p = F.goalRelease(d.home, d.away, d, 1000);
    return p && p.left;
  }
  assert.strictEqual(rel(pens(0), []), MIN);                          // 5×4
  assert.strictEqual(rel(pens(0), pens(0)), null);                    // 4×4
  assert.strictEqual(rel(pens(MIN, 30000), []), 90000);               // 5×3: меньший остаток
  assert.strictEqual(rel(pens(0, 30000), pens(0)), MIN);              // 4×3
  assert.strictEqual(rel(pens(0, 30000), pens(0, 30000)), null);      // 3×3
  assert.strictEqual(rel(pens(0, 0, 0), pens(0, 0)), null);           // не больше двух
  assert.strictEqual(rel([], pens(0)), null);                         // забило меньшинство
});

test('лимит фолов', function () {
  var d = doc('h1');
  function st(f) { d.home.fouls = f; return F.foulState(d.home, d); }
  assert.deepStrictEqual(st(4), { n: 4, limit: 5, hot: false, kick: false });
  assert.deepStrictEqual(st(5), { n: 5, limit: 5, hot: true, kick: false });
  assert.deepStrictEqual(st(6), { n: 6, limit: 5, hot: true, kick: true });
  d.cfg.foul_limit = 0;
  assert.deepStrictEqual(st(9), { n: 9, limit: 0, hot: false, kick: false });
});

test('тайм-аут: остаток и лимит', function () {
  var d = doc('h1');
  assert.strictEqual(F.toLeft(d, 5000), 0);
  d.timeout = { team: 'home', at: 1000 };
  assert.strictEqual(F.toLeft(d, 11000), 50000);
  assert.strictEqual(F.toLeft(d, 100000), 0);
  d.timeout.at = { toMillis: function () { return 1000; } };
  assert.strictEqual(F.toLeft(d, 11000), 50000);
  d.timeout.at = null; d.cfg.to_len = 30;
  assert.strictEqual(F.toLeft(d, 11000), 30000);

  assert.strictEqual(F.toUsed(d.home, d), false);
  d.home.tos = ['h1'];
  assert.strictEqual(F.toUsed(d.home, d), true);
  d.period = 'h2';
  assert.strictEqual(F.toUsed(d.home, d), false);
  d.cfg.to_per = 'match';
  assert.strictEqual(F.toUsed(d.home, d), true);
});

test('серия по 5: BANDY.soScore/soDots', function () {
  var h = { so: [1, 1, 1] }, a = { so: [0, 0, 0] }; // досрочный конец: 3:0
  assert.strictEqual(B.soScore(h), 3);
  assert.deepStrictEqual(B.soDots(h, a).home, [1, 1, 1, null, null]);
  var d = B.soDots({ so: [1, 1, 1, 1, 1, 1] }, { so: [1, 1, 1, 1, 1] }); // после 5 — до преимущества
  assert.strictEqual(d.home.length, 6);
  assert.deepStrictEqual(d.away, [1, 1, 1, 1, 1, null]);
});

test('браузер: window.FUTSAL поверх window.BANDY', function () {
  var fs = require('fs'), vm = require('vm'), win = vm.createContext({});
  ['bandy', 'futsal'].forEach(function (s) {
    vm.runInContext(fs.readFileSync(__dirname + '/../docs/' + s + '/core.js', 'utf8'), win);
  });
  assert.strictEqual(win.FUTSAL.view(doc('h1'), 1000).main, '20:00');
});

console.log('\n' + n + ' tests passed');
