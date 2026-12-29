# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A static web scoreboard (volleyball; bandy / хоккей с мячом under `docs/bandy/`; футзал under `docs/futsal/`), served from `docs/` (GitHub Pages layout). No build, no bundler, no package.json — edit files and open them in a browser. jQuery + Firebase loaded via local vendored scripts in `docs/js/`.

State lives entirely in a single Firestore document per game: collection `volleyball`, doc id = the `?game=<id>` query param (default `test1`). There is no server code; both the control panel and the display subscribe to the same doc and sync in realtime.

## Three pages

- `index.html` — generates a random game id (uuid) and builds shareable links to the other two pages. A sport selector (remembered in `localStorage` key `vbvfv_sport`) switches the links between volleyball (`scoreboard.html` / `ctl.html`) and bandy (`bandy/overlay.html` / `bandy/ctl.html`).
- `ctl.html` + `js/ctl.js` — the operator's control panel. Writes to Firestore via `update_db()` / `scoreboard_query.update()`. Reset (`.reset-btn`) does a full `.set()` and is what creates the doc.
- `scoreboard.html` + `js/scoreboard.js` — the display/overlay (for OBS etc.). Read-only `onSnapshot` listener that animates the DOM.

`js/common.js` is shared by ctl and scoreboard: Firebase config, `getParameterByName`, and the `scoreboard_query` doc reference. It must load before the page-specific script.

## The `show` field is a bitmask

`scoreboard.js` reads `show` bit by bit; `ctl.js` writes specific combined values via `.show-select[data-val]` buttons. Bits:

- `1` — top score table visible
- `2` — big lower-third table slides in
- `4` — custom label visible
- `8` — (with bit 2) hide the time/bottom rows

So `6` = big table + label, `14` = big table + label + hidden time. Changing display logic means keeping these two files in agreement.

## Conventions that matter

- Scores/fouls are stored as numbers; `ctl.js` guards against going below 0. Periods are clamped 1–5 in `.period-btn`, which also auto-increments the set-winner's foul count (used here as a set/games-won counter) and zeroes scores.
- Local Firestore emulator: `common.js` auto-points at `localhost:8080` (no SSL) when on localhost/127.0.0.1.
- Own Firebase project `vbvfv-score`; config (incl. apiKey) is committed in `common.js` — normal for client-side Firebase; access is controlled by Firestore security rules in `firestore.rules`, published manually in the Firebase console (not by hiding the key).

## Bandy (хоккей с мячом) — `docs/bandy/`

Separate engine; the volleyball pages and `docs/js/*` are not touched by it. Full spec and acceptance scenarios: `PLAN.md`.

- `bandy/ctl.html` (+ `ctl.css`, `ctl.js`) — adaptive operator panel (mobile + desktop, hotkeys). `bandy/overlay.html` (+ `overlay.css`, `overlay.js`) — HTML/CSS overlay, 1920×1080 stage, transparent background, CSS animations, no jQuery, no PNG for layout (logos only, via logos.js).
- `bandy/core.js` — pure shared logic, no DOM/Firebase: `window.BANDY` in the browser, `module.exports` in Node (clock view, periods, penalties, shootout, `defaults()`). With `cfg.dir: 'up'` the clock runs continuously across periods — 2nd half 45:00→90:00, extra time 90→100→110 — via `BANDY.displayBase(doc)`; with `'down'` each period counts from its length to 0:00. Put any rule/time math here, not in the pages.
- Both pages load `../js/firebase-app.js`, `../js/firebase-firestore.js`, `../js/common.js` (same `scoreboard_query` / `?game=` / emulator logic; Firebase 6.1.1 namespaced API).
- Same collection `volleyball`; the doc is marked `sport: 'bandy'`. Fields: `home`/`away` `{ name, short, city (строка под названием на заставке; в старых доках нет → ''), color, score, logo (id из BANDY_LOGOS.teams или ''), pens: [{id, no, kind: '5'|'10'|'match', start}], so: [1,0,…] }`, `period` (`h1`→`brk`→`h2`→`ot1`→`ot2`→`so`→`end`), `clock { running, base, at, carry, added, sync, undo }`, `goal { team, n, at, ts }` (overlay animates when `n` changes; `goal.author` больше не используется — поле автора убрано), `show { bug, title, splash, partners }` (`title`: null|`intro`|`break`|`final`|`custom`; `splash`: bool, full-screen splash; `partners`: bool, undefined = true — ряд логотипов партнёров), `title_custom { h, s }`, `cfg { theme: fhmr|light|dark|ice, pos: tl|bc, dir: up|down, half, ot, tournament, when, place, stage, splash_text }` (`when` date/time, `place`, `stage`, `splash_text` — strings; `splash_text` — свой текст заставки). Old docs lack `show.splash`/`cfg.when|place|stage`: read as `show.splash === true`, `cfg.when || ''`. Writes are `update()` with dot paths; arrays `pens`/`so` are written whole; reset = `set(BANDY.defaults(...))`.
  - Добавленное время автоматическое: после конца периода часы не стопятся, main замирает (45:00 / 0:00), `view().extra` «+m:ss» растёт из clock (`clock.added` оставлен для совместимости, кнопка «Добавленное время» скрыта); `overlay.html?demo=1&tm=<сек>` — часы идут с этой секунды тайма.
  - `clock.sync` — `serverTimestamp()` written by ctl on load, on every start/pause/edit and every 15 s while running (offset source for reloaded pages). `clock.undo` — `{period, carry, base, added}` | null, snapshot taken before advancing the period; «◀» restores it (one level).
  - `goal.at` — matchMs of the goal («Вернуть №X» only for penalties with `start < goal.at`; early return after a conceded goal is an operator button for 5- and 10-min penalties — by the rules some 10-min penalties are non-returnable, the operator decides); `goal.ts` — `serverTimestamp()` of goal/replay (overlay skips animations older than 15 s); `goal.team` may be null after a goal is undone.
  - ctl writes: score and `goal.n` via `FieldValue.increment`; −1, penalties and shootout via queued transactions; dangerous actions need a second tap (no `confirm()`).
- Clock sync without per-second writes: start writes `clock.running: true` + `clock.at: serverTimestamp()`; pause writes `base` (elapsed ms) and `at: null`. Readers compute `elapsed = base + (serverNow − at)` with `serverNow = Date.now() + offset`, not clamped: past the period length the main digits freeze and `view().extra` «+m:ss» grows (no auto-stop). `offset` = max of samples `value.toMillis() − Date.now()` over server-confirmed changes of `clock.at` / `clock.sync`; before the first sample, a rough estimate from the `Date` header of a HEAD request to the own site.
- Overlay (stage 3): splash 1920×1080 — ледяной фон по образцу `logo/fill.jpeg` (CSS + SVG feTurbulence, цвета от темы), крупное слово (cfg.splash_text или авто: СКОРО НАЧАЛО / ПЕРЕРЫВ / МАТЧ ОКОНЧЕН / название периода), росчерки цветом хозяев (слева сверху) и гостей (справа снизу), логотипы команд или круги с коротким названием, «×» до старта, затем счёт; дата/место и турнир/стадия мелко сверху; ряд логотипов партнёров снизу слева; enter/exit animation; takes priority over bug and Title. Title is horizontally centred; the bug hides under Title in every position (not only bc). Значок в табло — `logos/partners/fhmr.png`. Текст на цвете команды и на заставке с контуром. Заставка по образцу пользователя (10.webp): плашки-параллелограммы `.pl` (тёмно-синий градиент, светлый край), слово и названия/счёт — Russo One с наклоном (`.sp-tx`), по бокам плашки названия косые полосы цвета команды; раскладка: шапка 40–160, слово 180–420, логотипы 440–660, плашки названий/городов 670–810, партнёры 930–1040; длинное название уменьшается до 34 px, дальше перенос не более 2 строк. Penalty strip: per team under (tl) / above (bc) its name block, same width, column of ≤2 rows + «+N», no team name. Goal animation plays inside the scoring team's name block: только «ГОЛ!». In bc the score sits at screen centre.
- Logos (stage 4): `docs/bandy/logos.js` — справочник команд: `window.BANDY_LOGOS = {partners:[{src,alt}], teams:[]}` (команды — только в Firestore `teams`); в пульте выбор «Команда» (новый матч и «Настройки») заполняет название, город, короткое, цвет (`color` или основной цвет логотипа по canvas) и `logo`=id, поля остаются редактируемыми; файлы в `docs/bandy/logos/partners/` и `logos/teams/`. Команду добавлять через `teams.html?sport=bandy`. Оверлей берёт логотип из `teams/{id}` (только `data:image/`); картинки только через `<img>`. Логотипы также на табло (рядом с названием, заменяют цветную метку; при ошибке загрузки — метка) и в Title intro/break/final (custom не затрагивается). Исходники лежат в `vbvfv/logo/`.
- ctl (stage 3): label «Табло» (not «Скорбаг»); `role=switch` toggles «Табло» (B) and «Заглушка» (Z); card «Турнир и матч» (tournament, stage, date/time, place, select «Логотип» у команд, переключатель «Логотипы партнёров», поле «Свой текст заставки»); direct jumps in card «Период» via `advance()`: h2 → «Доп. время» / «Серия 12-м» / «Конец матча»; ot1/ot2 → «Серия 12-м» / «Конец матча»; so, h1, brk → «Конец матча»; undo ◀ via `clock.undo`; double tap while period time has not run out.
- Teams (Firestore): коллекция `teams`, doc `{name, city, short, color, arena (стадион, опц.; место матча = `${city}, ${arena}` домашней команды), logo (data URL ≤300 КБ, опц.)}`, id авто (или прежний id из logos.js после импорта). Управление — `teams.html?sport=bandy` (+ `js/teams.js`, `css/teams.css`): вход Google (`firebase-auth.js`), CRUD; читать список можно без входа.
- `firestore.rules`: `teams` — read всем, write только `request.auth.uid in ['ADMIN_UID']` (подставить UID со страницы teams.html) + `hasOnly` полей. `logos.js` — только партнёры.
- Stand: external URL https://score.secureload.top/ (Caddy → node server :5600, root `docs/`, config `vbvfv-lan` in `D:\Downloads\Soft\Programming\Volleyball\.claude\launch.json`); hostname ≠ localhost → live Firestore. If the PC clock is fast (Windows time sync off), on the local/external stand the preliminary offset from the `Date` header is inaccurate until the first `clock.sync` (≤15 s); on GitHub Pages the header is accurate.
- Tests: `node tests/core.test.js` (plain `assert`, covers `core.js`).
- Local testing: the Firestore emulator does not work on the dev machine (port 8080 is in a Windows reserved range; loopback HTTP/2 breaks the network filter). Open pages via `http://vbvfv.localhost:5500` (`common.js` enables the emulator only for `localhost`/`127.0.0.1`), i.e. against the live project, with test ids `zz-claude-test-*` that are deleted afterwards. Local server: `node .claude/serve.js` (outside the repo, in the parent folder).
- Fonts: `docs/fonts/oswald-500.woff2`, `docs/fonts/oswald-700.woff2` (Oswald, Latin + Cyrillic); заставка bandy — `russo-one-{cyr,lat}.woff2` (Russo One) и `fira-xc-{700i,800i}-{cyr,lat}.woff2` (Fira Sans Extra Condensed italic, семейство `'Fira XC'`; вместо Barlow Condensed — у того на Google Fonts нет кириллицы), @font-face с unicode-range в `bandy/overlay.css`. All from Google Fonts; licenses (OFL) `docs/fonts/OFL.txt`.
- `bandy/overlay.html?demo=1` — проверка вида без Firestore: пример из `BANDY.defaults()` (Восток — Кузбасс-2, заставка включена); `&p=brk` (любой id периода) — после старта, счёт 2:1; `&theme=light|dark|ice`; `&splash=0` (без заставки), `&t=intro|break|final` (Title), `&pos=bc`; `&hn=`/`&an=` — свои названия (проверка длинных).

## Футзал — `docs/futsal/`

- Файлы: `ctl.html/.css/.js` (пульт), `overlay.html/.css/.js` (оверлей 1920×1080), `core.js` (`window.FUTSAL` / Node; правила и время — сюда). Использует `bandy/core.js` и `js/common.js`.
- Документ: та же коллекция `volleyball`, `sport: 'futsal'`. `home`/`away` `{name, short, city, color, logo, score, fouls, tos, pens: [{id, no, start}], so}`, `period` (`h1`→`brk`→`h2`→`so`→`end`), `clock {running, base, at, carry, sync, undo}`, `timeout {team, at}`, `goal {team, n, at, ts, ret}`, `show {bug, title, splash}`, `title_custom`, `cfg` (полный список — `FUTSAL.defaults()`).
- Отличия от bandy: в конце тайма часы встают на длине тайма без записи в базу, `live` = false; добавленного времени нет.
- Гол в большинстве сам снимает удаление и запоминает его в `goal.ret`; «−1» возвращает его. После двух ошибочных голов подряд «−1» вернёт только последнее снятое удаление.
- Оформление: `cfg.theme` arena|light|winter, `cfg.layout` A–D, заставки `cfg.splash_bg` pitch|wood|winter (`bg-*.webp`); выбор темы winter ставит заставку winter, остальных — pitch.
- Демо без Firestore: `overlay.html?demo=1` + `layout, theme, names, p, t, splash, bg, fouls=2,6, pen=ha, to=h, tm, hn, an, logo=0, goal=h` (`bg=1` — паркет под табло).
- Справочник: коллекция `teams_futsal` (`teams.html?sport=futsal`). Тест: `node tests/futsal.test.js`.

## Общее: виды спорта и справочник
- `docs/js/sports.js` — реестр видов спорта `window.SPORTS` (name, icon, overlay, ctl, teams).
- Общий справочник: `teams.html?sport=<key>`, коллекция Firestore = `SPORTS[key].teams` (у bandy — `teams`).
- Форма «Новый матч» в пульте: турнир (обязателен), стадия (чипсы), дата/время (datetime-local → cfg.when «дд месяца, ЧЧ:ММ»), место; автозаполнение из localStorage (последние значения, datalist), сезон дописывается автоматически (июль — граница).
- Напоминание: точка на «Подготовка» и метки у Заставка/Перерыв/Итог при пустом турнире.
- Админы — отдельный список UID в `firestore.rules` на каждую коллекцию справочника.
