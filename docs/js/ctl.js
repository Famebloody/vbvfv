// Пульт волейбола. Документ scoreboard_query (common.js), правила — VOLLEY (volley.js). Без jQuery.
(function () {
  'use strict';

  var V = window.VOLLEY;
  var TEAMS = ['home', 'away'];
  var DEF_NAME = { home: 'Хозяева', away: 'Гости' };

  var doc = null;        // нормализованный документ волейбола
  var meta = { fromCache: true, hasPendingWrites: false };
  var ngOpen = false;    // форма «Новый матч» открыта кнопкой поверх матча

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var get = function (o, path) { return path.split('.').reduce(function (v, k) { return v == null ? v : v[k]; }, o); };

  // ---------- Тост и запись ----------
  var toastTimer;
  function toast(msg, err) {
    var t = $('#toast');
    t.textContent = msg;
    t.className = 'toast on' + (err ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = 'toast' + (err ? ' err' : ''); }, err ? 4000 : 1800);
  }
  function fail(e) { toast('Ошибка записи: ' + (e.message || e), true); return false; }
  function online() {
    if (!meta.fromCache && navigator.onLine !== false) return true;
    toast('Нет связи: не записано', true);
    return false;
  }
  function upd(data, okMsg) {
    if (!online()) return Promise.resolve(false);
    return scoreboard_query.update(data).then(function () { if (okMsg) toast(okMsg); return true; }, fail);
  }
  // Очередь записей строго по порядку: быстрые нажатия не теряются
  var txChain = Promise.resolve();
  var txPending = 0;
  function queue(job) {
    txPending++;
    renderNet();
    txChain = txChain.then(job).then(function () { return true; }, fail).then(function (ok) {
      txPending--;
      renderNet();
      return ok;
    });
    return txChain;
  }
  // fn(свежие данные) → объект для update, null (менять нечего) или строка (отказ с сообщением).
  // Нажатия, накопившиеся пока идёт прошлая транзакция, уходят одной следующей.
  var jobs = [], batch = null;
  var sent = Promise.resolve(); // отправленные очки: транзакция ждёт, чтобы увидеть их на сервере
  function tx(fn, whole) {
    if (!online()) return Promise.resolve(false);
    jobs.push({ fn: fn, whole: whole });
    return batch || (batch = queue(function () { return sent.then(function () {
      var list = jobs.splice(0), why, set;
      batch = null;
      return scoreboard_query.firestore.runTransaction(function (t) {
        return t.get(scoreboard_query).then(function (s) {
          if (!s.exists) throw new Error('документ не найден');
          var base = s.data(), acc = {};
          why = ''; set = false;
          list.forEach(function (j) {
            var d = j.fn(Object.assign({}, base, acc));
            if (typeof d === 'string') why = d;
            else if (d) { Object.assign(acc, d); set = set || !!j.whole; }
          });
          if (!Object.keys(acc).length) throw new Error('skip'); // отмена без записи
          if (set) t.set(scoreboard_query, Object.assign({}, acc)); else t.update(scoreboard_query, acc);
        });
      }).then(function () { if (why) toast(why, true); }, function (e) {
        if (e.message !== 'skip') throw e;
        if (why) toast(why, true);
      });
    }); }));
  }

  // ---------- Подписка ----------
  function renderNet() {
    var net = $('#net'), pending = meta.hasPendingWrites || txPending > 0;
    net.hidden = !meta.fromCache && !pending;
    net.textContent = meta.fromCache ? '⚠ нет связи' : '⏳ отправка';
    net.className = 'net' + (meta.fromCache ? ' off' : '');
  }
  function subscribe() {
    scoreboard_query.onSnapshot({ includeMetadataChanges: true }, onSnap, function (e) {
      toast('Нет связи с базой: ' + (e.message || e) + '. Повтор через 5 с', true);
      setTimeout(subscribe, 5000);
    });
  }
  function onSnap(snap) {
    meta = snap.metadata;
    renderNet();
    var raw = snap.exists ? snap.data() : null;
    if (!raw || (raw.sport && raw.sport !== 'volleyball')) { doc = null; ngOpen = false; showNew(raw); return; }
    doc = V.norm(raw);   // только в памяти, в базу при загрузке не пишем
    if (ngOpen) return showNew(null);
    $('#newgame').hidden = true;
    $('#app').hidden = false;
    render();
  }

  // ---------- Турнир: сезон, история, дата ----------
  var MON = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  function withSeason(t) {
    if (!t || t === 'Товарищеский матч' || /\d{4}/.test(t)) return t;
    var n = new Date(), y = n.getFullYear();
    return t + ' ' + (n.getMonth() >= 6 ? y + '/' + (y + 1) : (y - 1) + '/' + y);
  }
  function fmtWhen(v) {
    var m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d:\d\d)/.exec(v || '');
    return m ? +m[3] + ' ' + MON[+m[2] - 1] + ', ' + m[4] : '';
  }
  function load(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function save(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* нет storage */ } }
  function loadHist() { try { return JSON.parse(load('volley_last')) || {}; } catch (e) { return {}; } }
  function hist(cfg) {
    var h = loadHist();
    [['tour', cfg.tournament], ['stage', cfg.stage], ['place', cfg.place]].forEach(function (p) {
      if (!p[1]) return;
      h[p[0]] = [p[1]].concat((h[p[0]] || []).filter(function (x) { return x !== p[1]; })).slice(0, 10);
    });
    save('volley_last', JSON.stringify(h));
    fillHist();
  }
  function fillHist() {
    var h = loadHist();
    ['tour', 'stage', 'place'].forEach(function (k) {
      var dl = $('#dl-' + k); dl.textContent = '';
      (h[k] || []).forEach(function (v) { var o = document.createElement('option'); o.value = v; dl.appendChild(o); });
    });
  }

  // ---------- Экран «Новый матч» ----------
  var ngBest = '5', ngServe = '', ngReady = false;
  function ngSeg() {
    $$('#ng-best button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === ngBest); });
    $$('#ng-serve button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === ngServe); });
  }
  $('#ng-best').onclick = function (e) { var b = e.target.closest('button'); if (b) { ngBest = b.dataset.v; ngSeg(); } };
  $('#ng-serve').onclick = function (e) { var b = e.target.closest('button'); if (b) { ngServe = b.dataset.v; ngSeg(); } };
  function ngInit() {
    if (ngReady) return;
    ngReady = true;
    fillHist();
    var h = loadHist(), n = new Date(); n.setSeconds(0, 0);
    if (n.getMinutes()) n.setHours(n.getHours() + 1, 0); // вверх до целого часа
    var p = function (x) { return (x < 10 ? '0' : '') + x; };
    $('#ng-when').value = n.getFullYear() + '-' + p(n.getMonth() + 1) + '-' + p(n.getDate()) + 'T' + p(n.getHours()) + ':' + p(n.getMinutes());
    $('#ng-tour').value = withSeason((h.tour && h.tour[0]) || '');
    $('#ng-stage').value = ''; $('#ng-place').value = '';
    ngBest = String(doc ? doc.cfg.best : 5); ngServe = '';
    ngSeg();
  }
  // existing: чужой документ. Пока нет ответа сервера, «документа нет» может быть ложным
  function showNew(existing) {
    $('#app').hidden = true;
    $('#newgame').hidden = false;
    $('.gid').textContent = game_id;
    $('#ng-cancel').hidden = !ngOpen;
    ngInit();
    var w = $('#ng-warn');
    w.hidden = !existing;
    if (existing) w.textContent = 'С этим ID уже есть матч другого вида спорта (' + existing.sport + '). Новый матч его перезапишет.';
    var btn = $('#ng-create');
    btn.dataset.overwrite = existing ? '1' : '';
    btn.disabled = !!meta.fromCache;
    setText(btn, meta.fromCache ? 'Подключение к базе…' : existing ? 'Перезаписать и начать матч' : 'Начать матч');
  }
  $('#ng-create').onclick = function () {
    var create = function () {
      if (!online()) return;
      var cfg = Object.assign({}, doc && doc.cfg, {
        best: +ngBest, splash_text: '', tournament: withSeason($('#ng-tour').value.trim()),
        stage: $('#ng-stage').value.trim(), when: fmtWhen($('#ng-when').value), place: $('#ng-place').value.trim()
      });
      var o = { cfg: cfg, serve: ngServe };
      TEAMS.forEach(function (t) {
        o[t + 'Name'] = $('#ng-' + t).value.trim();
        o[t + 'Color'] = $('#ng-' + t + '-c').value;
        o[t + 'City'] = $('#ng-' + t + '-city').value.trim();
        o[t + 'Logo'] = $('#ng-' + t + '-l').value;
      });
      var d = V.defaults(o);
      hist(cfg);
      ngOpen = false;
      $$('[data-sync]').forEach(function (i) { delete i.dataset.dirty; });
      setTab('match');
      queue(function () { return scoreboard_query.set(d); });
    };
    if (this.dataset.overwrite) twice(this, create); else create();
  };
  $('#ng-cancel').onclick = function () {
    ngOpen = false;
    $('#newgame').hidden = true;
    $('#app').hidden = false;
    render();
  };
  function openNew() {
    ngReady = false;   // дата заново: вкладка могла быть открыта давно
    ngOpen = true;
    showNew(null);
    TEAMS.forEach(function (t) {
      $('#ng-' + t).value = doc[t + '_team'] || '';
      $('#ng-' + t + '-c').value = doc[t + '_color'] || '#888888';
      $('#ng-' + t + '-city').value = doc[t + '_city'];
      $('#ng-' + t + '-l').value = doc[t + '_logo'];
    });
    window.scrollTo(0, 0);
  }

  // ---------- Подтверждение повторным нажатием ----------
  function vib() { if (navigator.vibrate) navigator.vibrate(30); }
  function twice(btn, fn) {
    if (btn.dataset.armed) { vib(); disarm(btn); return fn(); }
    btn.dataset.armed = '1';
    btn.dataset.txt = btn.textContent;
    btn.textContent = 'Нажмите ещё раз…';
    btn.classList.add('armed');
    btn._armT = setTimeout(function () { disarm(btn); }, 3000);
  }
  function disarm(btn) {
    if (!btn.dataset.armed) return;
    clearTimeout(btn._armT);
    delete btn.dataset.armed;
    btn.textContent = btn.dataset.txt;
    btn.classList.remove('armed');
  }
  function setText(el, txt) { if (!el.dataset.armed) el.textContent = txt; }

  function hex(c) { return /^#[0-9a-f]{6}$/i.test(c) ? c : '#888888'; } // цвет из базы
  // Цвет текста на фоне цвета команды
  function ink(color) {
    var m = /^#?([0-9a-f]{6})$/i.exec(color || '');
    if (!m) return '#fff';
    var n = parseInt(m[1], 16);
    return (0.299 * (n >> 16) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255)) / 255 > 0.65 ? '#0e0e0e' : '#fff';
  }

  // Полоска «Матч был …»: старая ссылка с прошедшей датой
  var pastSeen = load('volley_past');
  function pastKey() { return game_id + '|' + doc.cfg.when; }

  // ---------- Отрисовка ----------
  function render() {
    var over = V.isOver(doc), sw = document.body.classList.contains('sw');
    TEAMS.forEach(function (t) {
      var name = String(doc[t + '_team'] || DEF_NAME[t]), color = hex(doc[t + '_color']);
      $$('[data-name="' + t + '"]').forEach(function (e) { e.textContent = name; });
      $$('[data-score="' + t + '"]').forEach(function (e) { e.textContent = doc[t + '_score']; });
      $$('[data-won="' + t + '"]').forEach(function (e) { e.textContent = doc[t + '_fouls']; });
      $$('[data-color="' + t + '"]').forEach(function (e) { e.style.background = color; });
      var b = $('[data-act="point"][data-team="' + t + '"]');
      b.style.background = color; b.style.color = ink(color);
      b.style.borderColor = ink(color) === '#fff' ? '#fff' : 'rgba(0,0,0,.35)';
      b.disabled = over;
      $('.ball[data-team="' + t + '"]').classList.toggle('on', doc.serve === t);
    });
    $$('[data-period]').forEach(function (e) { e.textContent = doc.current_period + ' партия'; });

    var hint = over ? 'Матч окончен' : V.sideSwitch(doc) ? 'Смена сторон' :
      !doc.serve && !doc.home_score && !doc.away_score ? 'Кто подаёт?' : '';
    $('#hint').hidden = !hint;
    $('#hint').textContent = hint;

    var fin = $('#b-finish');
    fin.hidden = over;
    fin.classList.toggle('ok', !over && V.setReady(doc));
    $('#b-undo').disabled = !doc.sets.length;
    $('#past-sets').textContent = V.pastSets(doc).map(function (s, i) {
      return (i + 1) + ': ' + (sw ? s.a + ':' + s.h : s.h + ':' + s.a);
    }).join(' · ');

    var label = !!(doc.show & 4);
    $('#sw-bug').checked = doc.bug;
    $('#sw-splash').checked = doc.splash;
    $('#sw-low').checked = doc.low;
    $('#sw-logos').checked = doc.cfg.logos;
    $('#sw-label').checked = label;
    var air = doc.splash ? 'Заглушка' : !doc.bug ? 'Ничего' : doc.low ? 'Нижняя панель' : 'Табло';
    $('#tb-air-t').textContent = air;
    $('#tb-air').classList.toggle('on', air !== 'Ничего');

    $$('.seg[data-cfg]').forEach(function (seg) {
      $$('button', seg).forEach(function (b) { b.classList.toggle('on', b.dataset.v === String(doc.cfg[seg.dataset.cfg])); });
    });
    // поля ввода — только если оператор их не правит
    $$('[data-sync]').forEach(function (inp) {
      if (inp.dataset.dirty || inp === document.activeElement) return;
      var v = get(doc, inp.dataset.sync);
      inp.value = v == null ? '' : v;
    });
    var link = new URL('scoreboard.html?game=' + encodeURIComponent(game_id), location.href).href;
    if ($('#ov-link').value !== link) $('#ov-link').value = $('#ov-open').href = link;

    var past = window.BANDY.isPast(doc.cfg.when, new Date()) && pastSeen !== pastKey();
    $('#past').hidden = !past;
    if (past) $('#past-t').textContent = 'Матч был ' + doc.cfg.when.split(',')[0];
  }

  // ---------- Действия ----------
  // Пишется сразу (транзакция на боевой базе идёт около секунды);
  // пока идёт завершение, возврат или сброс, встаёт за ними в очередь
  function quick(fn, inc) {
    if (txPending) return tx(fn);
    var p = fn(doc);
    if (!p || !online()) return;
    if (inc) p[inc] = firebase.firestore.FieldValue.increment(1); // «−1» числом: счёт не уйдёт ниже нуля
    sent = Promise.all([sent, scoreboard_query.update(p).catch(fail)]);
  }
  function point(t) { vib(); quick(function (d) { return V.point(d, t); }, t + '_score'); }
  function unpoint(t) { vib(); quick(function (d) { return V.unpoint(d, t); }); }
  function won(t, delta) {
    quick(function (d) {
      var n = V.norm(d)[t + '_fouls'], v = Math.max(0, Math.min(3, n + delta)), p = {};
      p[t + '_fouls'] = v;
      return v === n ? null : p;
    });
  }
  function period(delta) {
    quick(function (d) {
      var n = V.norm(d), v = Math.max(1, Math.min(n.cfg.best, n.current_period + delta));
      return v === n.current_period ? null : { current_period: v };
    });
  }
  var TIE = 'Ничья: партию не завершить';
  function finish(btn) {
    if (txPending) return; // прошлое нажатие ещё пишется
    var go = function (early) {
      tx(function (d) {
        if (!V.leader(d)) return TIE;
        if (!early && !V.setReady(d)) return 'Счёт изменился, проверьте партию';
        return V.finishSet(d);
      });
    };
    if (V.setReady(doc)) { disarm(btn); return go(false); }
    if (!V.leader(doc)) return toast(TIE, true);
    twice(btn, function () { go(true); });
  }
  function setBit(on) { return quick(function (d) { var s = V.norm(d).show; return { show: on ? s | 4 : s & ~4 }; }); }
  function setFlag(key, on) { var p = {}; p[key] = on; upd(p); }
  function setLow(on) { upd(on ? { low: true, bug: true } : { low: false }); } // включили — сразу в эфире
  [['#sw-logos', function (on) { upd({ 'cfg.logos': on }); }], ['#sw-low', setLow], ['#sw-bug', function (on) { setFlag('bug', on); }], ['#sw-splash', function (on) { setFlag('splash', on); }], ['#sw-label', setBit]].forEach(function (p) {
    $(p[0]).addEventListener('change', function () {
      if (!doc) return;
      if (!online()) return render(); // вернуть переключатель
      p[1](this.checked);
    });
  });
  function reset() {
    tx(function (raw) {
      var d = V.norm(raw), o = { cfg: d.cfg };
      TEAMS.forEach(function (t) {
        o[t + 'Name'] = d[t + '_team']; o[t + 'Color'] = d[t + '_color'];
        o[t + 'City'] = d[t + '_city']; o[t + 'Logo'] = d[t + '_logo'];
      });
      return V.defaults(o);
    }, true).then(function (ok) { if (ok) toast('Матч сброшен'); });
  }

  // ---------- Команды и справочник ----------
  var TEAM_LIST = [];
  var mq = window.matchMedia('(min-width: 900px)');
  TEAMS.forEach(function (tm) {
    ['in-', 'ng-'].forEach(function (p) { fillLogos($('#' + p + tm + '-l'), pickTeam.bind(null, p + tm)); });
  });
  // справочник teams_volleyball; недоступен или пуст — ручной ввод
  try {
    firebase.firestore().collection('teams_volleyball').get().then(function (qs) {
      var l = [];
      qs.forEach(function (x) { var t = x.data(); l.push({ id: x.id, name: t.name || x.id, city: t.city || '', color: t.color || '',
        src: typeof t.logo === 'string' && t.logo.indexOf('data:image/') === 0 ? t.logo : '' }); });
      if (!l.length) return;
      l.sort(function (a, b) { return a.name.localeCompare(b.name, 'ru', { sensitivity: 'base' }); });
      TEAM_LIST = l;
      $$('.lsel').forEach(function (d) { d.setItems(l); });
    }).catch(function () {});
  } catch (e) { /* без справочника */ }
  mq.addEventListener('change', function () { $$('.lsel').forEach(manualSync); });
  // ручные поля: на десктопе всегда видны, на телефоне открыты, если команда не выбрана
  function manualSync(d) { var m = d.parentNode.querySelector('.manual'); if (m) m.open = mq.matches || d.value === ''; }
  function setF(el, v) { el.value = v; if (el.dataset.sync) el.dataset.dirty = '1'; }
  function pickTeam(p, d, id) {
    var t = TEAM_LIST.filter(function (x) { return x.id === id; })[0];
    if (!t) return;
    setF($('#' + p), t.name);
    setF($('#' + p + '-city'), t.city);
    if (t.color) setF($('#' + p + '-c'), t.color);
  }
  // Выбор команды: <details> + radio; .value (id команды) работает как у <select>
  function fillLogos(d, onPick) {
    var items = [{ id: '', name: '— вручную —' }];
    var sum = d.querySelector('summary'), box = document.createElement('div'), cur = '';
    box.className = 'lsel-list'; box.setAttribute('role', 'radiogroup'); box.setAttribute('aria-label', 'Команда');
    var q = document.createElement('input'), none = document.createElement('div');
    q.type = 'search'; q.className = 'lsel-q'; q.placeholder = 'Поиск команды'; q.autocomplete = 'off';
    none.className = 'lsel-none'; none.textContent = 'Ничего не найдено'; none.hidden = true;
    d.appendChild(q); d.appendChild(box);
    function low(v) { return (v || '').toLowerCase().replace(/ё/g, 'е'); }
    function filt() {
      var k = low(q.value.trim()), n = 0;
      $$('label', box).forEach(function (lb) { var h = !!k && lb.dataset.q.indexOf(k) < 0; lb.hidden = h; if (!h) n++; });
      none.hidden = n > 0;
    }
    q.addEventListener('input', filt);
    d.addEventListener('toggle', function () {
      if (d.open) { if (window.matchMedia('(pointer:fine)').matches) q.focus(); } else { q.value = ''; filt(); }
    });
    // логотип, а без него — метка цвета команды
    function pic(l) {
      var i = document.createElement(l.src ? 'img' : 'i');
      if (l.src) { i.alt = ''; i.src = l.src; }
      else { i.className = 'clr'; if (l.color) i.style.background = hex(l.color); else i.style.visibility = 'hidden'; }
      return i;
    }
    function cityEl(l) { var m = document.createElement('small'); m.textContent = l.city || ''; return m; }
    function row(l) {
      var lb = document.createElement('label'), r = document.createElement('input'), t = document.createElement('span');
      lb.className = 'lsel-r'; lb.dataset.q = l.id ? low(l.name + ' ' + (l.city || '')) : '\0'; r.type = 'radio'; r.name = d.id; r.value = l.id; t.textContent = l.name;
      t.appendChild(cityEl(l));
      lb.appendChild(r); lb.appendChild(pic(l)); lb.appendChild(t); box.appendChild(lb);
    }
    function fill() { box.textContent = ''; items.forEach(row); box.appendChild(none); }
    fill();
    d.setItems = function (list) { items = [items[0]].concat(list); fill(); filt(); show(cur); };
    function show(id) {
      var l = items.filter(function (x) { return x.id === id; })[0];
      if (!l) { l = { id: id, name: 'Нет в справочнике' }; items.push(l); row(l); }
      var ch = id !== cur;
      cur = id;
      $$('input', box).forEach(function (r) { r.checked = r.value === id; });
      sum.textContent = '';
      var s = document.createElement('small'), b = document.createElement('b');
      s.textContent = 'Команда'; b.textContent = l.name;
      sum.appendChild(s); sum.appendChild(pic(l)); sum.appendChild(b);
      if (l.city) sum.appendChild(cityEl(l));
      if (ch) manualSync(d);
    }
    Object.defineProperty(d, 'value', { get: function () { return cur; }, set: function (v) { show(v == null ? '' : String(v)); } });
    box.addEventListener('change', function (e) {
      show(e.target.value); d.dataset.dirty = '1'; d.open = false; sum.focus();
      onPick(d, e.target.value);
    });
    show('');
    manualSync(d);
  }
  function saveTeams() {
    if (!online()) return;
    var d = {};
    TEAMS.forEach(function (t) {
      d[t + '_team'] = $('#in-' + t).value.trim() || doc[t + '_team'] || DEF_NAME[t];
      d[t + '_color'] = $('#in-' + t + '-c').value;
      d[t + '_city'] = $('#in-' + t + '-city').value.trim().slice(0, 40);
      d[t + '_logo'] = $('#in-' + t + '-l').value;
    });
    clean('#tab-cfg .team-edit input, #tab-cfg .team-edit .lsel');
    upd(d, 'Команды сохранены');
  }

  function copyLink() {
    var inp = $('#ov-link');
    var ok = function () { toast('Ссылка скопирована'); };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(inp.value).then(ok, fallback);
    else fallback();
    function fallback() { inp.select(); try { document.execCommand('copy'); ok(); } catch (e) { toast('Скопируйте вручную', true); } }
  }

  // ---------- «Грязные» поля: не перезаписываем из снапшота, пока не сохранены ----------
  document.addEventListener('input', function (e) { if (e.target.dataset.sync) e.target.dataset.dirty = '1'; });
  function clean(sel) { $$(sel).forEach(function (i) { delete i.dataset.dirty; i.blur(); }); }

  $('#label-form').onsubmit = function (e) {
    e.preventDefault();
    if (!online()) return;
    var v = $('#label').value.trim();
    clean('#label');
    upd({ custom_label: v }, 'Сохранено');
  };
  $('#tour-form').onsubmit = function (e) {
    e.preventDefault();
    if (!online()) return;
    var c = { tournament: $('#tour').value.trim(), stage: $('#stage').value.trim(), when: $('#when').value.trim(),
      place: $('#place').value.trim(), splash_text: $('#splash-text').value.trim() };
    var d = {};
    Object.keys(c).forEach(function (k) { d['cfg.' + k] = c[k]; });
    clean('#tour-form input');
    upd(d, 'Сохранено');
    hist(c);
  };

  // ---------- Клики (делегирование) ----------
  document.addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b || b.closest('#newgame')) return;
    if (b.closest('.tabs')) return setTab(b.dataset.tab);
    if (!doc) return;
    var seg = b.closest('.seg[data-cfg]');
    if (seg) {
      var s = {};
      s['cfg.' + seg.dataset.cfg] = 'num' in seg.dataset ? +b.dataset.v : b.dataset.v;
      return upd(s);
    }
    var tm = b.dataset.team;
    switch (b.dataset.act) {
      case 'point': return point(tm);
      case 'unpoint': return unpoint(tm);
      case 'serve': return quick(function (d) { return V.setServe(d, tm); });
      case 'swap': document.body.classList.toggle('sw'); return render();
      case 'won': return won(tm, +b.dataset.d);
      case 'period': return period(+b.dataset.d);
      case 'finish': return finish(b);
      case 'undo': return twice(b, function () { tx(V.undoSet); });
      case 'teams': return saveTeams();
      case 'reset': return twice(b, reset);
      case 'newmatch': return twice(b, openNew);
      case 'copy': return copyLink();
      case 'keep':
        pastSeen = pastKey();
        save('volley_past', pastSeen);
        $('#past').hidden = true; return;
    }
  });

  function setTab(name) {
    document.body.dataset.tab = name;
    $$('.tabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === name); });
    save('volley_tab', name);
  }
  if (/^(match|show|cfg)$/.test(load('volley_tab'))) setTab(load('volley_tab'));

  // ---------- Горячие клавиши ----------
  document.addEventListener('keydown', function (e) {
    if (!doc || ngOpen || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    var el = e.target;
    if (el.isContentEditable || /^(TEXTAREA|SELECT)$/.test(el.tagName) ||
      (el.tagName === 'INPUT' && !/^(checkbox|radio|button|submit)$/.test(el.type))) return;
    var k = e.code;
    if (k === 'KeyQ' || k === 'KeyP') {
      var left = k === 'KeyQ', sw = document.body.classList.contains('sw');
      var t = left !== sw ? 'home' : 'away';
      return e.shiftKey ? unpoint(t) : point(t);
    }
    if (e.shiftKey) return;
    if (k === 'KeyB') return setFlag('bug', !doc.bug);
    if (k === 'KeyN') return setLow(!doc.low);
    if (k === 'KeyZ') return setFlag('splash', !doc.splash);
    if (k === 'KeyT') return setBit(!(doc.show & 4));
  });

  subscribe();
})();
