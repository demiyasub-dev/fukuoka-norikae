// 福岡乗換 画面の動き
(function () {
  'use strict';
  const E = window.TransitEngine, D = window.TRANSIT_DATA;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const PAGE = 8;           // 一度に並べる経路の数
  const NNR_POSITION = 'https://busnavi-railway.nnr.co.jp/tenjin_omuta/';   // 西鉄公式の列車走行位置(天神大牟田線)
  const posLink = (text) => `<a class="pos-link" href="${NNR_POSITION}" target="_blank" rel="noopener">${esc(text)} ↗</a>`;
  const OFFICIAL = [
    ['西鉄電車', 'https://www.nishitetsu.jp/train/'],
    ['西鉄電車 列車走行位置(天神大牟田線)', NNR_POSITION],
    ['JR九州 運行情報', 'https://www.jrkyushu.co.jp/trains/info/'],
    ['福岡市地下鉄 運行情報', 'https://subway.city.fukuoka.lg.jp/status/'],
    ['九州のりものinfo.com(九州全体)', 'https://www.norimono-info.com/'],
  ];

  // ---- 保存(端末内だけ。使えなくても動く) ----
  const store = {
    get(k, d) { try { const v = localStorage.getItem('fkn:' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('fkn:' + k, JSON.stringify(v)); } catch (e) { /* 保存できなくても続ける */ } },
  };
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const hasPlace = (p) => E.BY_PLACE.has(p);

  // 遅れは今日だけ有効(日付が変わったら消す)
  // 遅れは「その日の運行」だけ有効。日付は検索と同じく4時で区切る(0時台はまだ前日の終電まで)
  function opDay() { return ymd(serviceDay(new Date()).day); }
  function loadDelays() {
    const d = store.get('delays', null);
    if (!d || d.date !== opDay()) {
      store.set('shortcutSourceStates', []);
      return { date: opDay(), line: {}, autoLine: {}, autoLineUpdatedAt: {}, autoTrip: {}, autoTripLabel: {}, autoTripUpdatedAt: {}, autoTripDoors: {}, autoTripDoorUpdatedAt: {}, trip: {}, tripLabel: {} };
    }
    if (!d.autoLine) d.autoLine = {};
    if (!d.autoLineUpdatedAt) d.autoLineUpdatedAt = {};
    if (!d.autoTrip) d.autoTrip = {};
    if (!d.autoTripLabel) d.autoTripLabel = {};
    if (!d.autoTripUpdatedAt) d.autoTripUpdatedAt = {};
    if (!d.autoTripDoors) d.autoTripDoors = {};
    if (!d.autoTripDoorUpdatedAt) d.autoTripDoorUpdatedAt = {};
    return d;
  }
  const savedShortcutNotice = store.get('shortcutNotice', null);
  const currentShortcutNotice = savedShortcutNotice?.date === opDay() ? (savedShortcutNotice.message || '') : '';
  if (savedShortcutNotice && !currentShortcutNotice) store.set('shortcutNotice', null);

  const state = {
    from: hasPlace(store.get('from', '')) ? store.get('from') : '天神',
    to: hasPlace(store.get('to', '')) ? store.get('to') : '西鉄久留米',
    via: hasPlace(store.get('via', '')) ? store.get('via') : '',
    timeMode: 'dep',
    dayMode: store.get('dayMode', 'auto'),
    recent: store.get('recent', []).filter((r) => hasPlace(r.from) && hasPlace(r.to) && (!r.via || hasPlace(r.via))),
    station: hasPlace(store.get('station', '')) ? store.get('station') : '博多',
    delays: loadDelays(),
    stationDay: null,
    pickTarget: 'from',
    favs: store.get('favs', []).filter(hasPlace),
    shortcutNotice: currentShortcutNotice,
    shortcutNoticeDate: currentShortcutNotice ? savedShortcutNotice.date : '',
    all: [], shown: 0, sort: 'all', t0: 0, date: null, net: null, current: null,
  };

  const hasDelays = () => Object.values(state.delays.line).some(Boolean) || Object.values(state.delays.autoLine || {}).some(Boolean) || Object.keys(state.delays.trip).length > 0 || Object.values(state.delays.autoTrip || {}).some(Boolean);
  const nets = {};
  function netFor(holiday, withDelays = true) {
    const key = `${holiday}|${withDelays ? JSON.stringify([state.delays.line, state.delays.autoLine, state.delays.trip, state.delays.autoTrip]) : ''}`;
    if (!nets[key]) nets[key] = E.buildNetwork(holiday, withDelays ? state.delays : null);
    return nets[key];
  }
  const holidayFor = (date) => state.dayMode === 'auto' ? E.isHoliday(date) : state.dayMode === 'holiday';
  const lineOf = (net, routeIdx) => net.lineById.get(net.routes[routeIdx].line);
  const infoOf = (net, leg) => net.routes[leg.route].info[leg.trip];
  const WEEK = '日月火水木金土';

  function badge(line) {
    const small = /[^\x00-\x7f]/.test(line.code) ? ' small-text' : '';
    return `<span class="badge${small}" style="--c:${line.color}" title="${esc(line.name)}">${esc(line.code)}</span>`;
  }
  function timeMarkup(scheduled, estimated, delay, context, className = '') {
    const from = E.fmt(scheduled), to = E.fmt(estimated);
    const extraClass = className ? ` ${className}` : '';
    if (delay !== 0 && from !== to) {
      return `<span class="time-change${extraClass}" role="group" aria-label="${esc(context)}、定刻 ${from}、見込み ${to}"><span class="scheduled-time" aria-hidden="true">${from}</span><span class="time-arrow" aria-hidden="true">→</span><time class="estimated-time" aria-hidden="true">${to}</time></span>`;
    }
    return `<time class="time-value${extraClass}" aria-label="${esc(context)} ${to}">${to}</time>`;
  }
  // 定刻はその経路の列車自身の時刻。二重線は同じ列車が遅れたときだけ出す
  function endpointTimes(net, journey) {
    const rides = routeRideEntries(net, journey);
    const firstDelay = rides[0]?.info.delay || 0;
    const lastDelay = rides[rides.length - 1]?.info.delay || 0;
    const depText = firstDelay ? `出発 定刻 ${E.fmt(journey.dep - firstDelay)}、見込み ${E.fmt(journey.dep)}` : `出発 ${E.fmt(journey.dep)}`;
    const arrText = lastDelay ? `到着 定刻 ${E.fmt(journey.arr - lastDelay)}、見込み ${E.fmt(journey.arr)}` : `到着 ${E.fmt(journey.arr)}`;
    return {
      arrival: timeMarkup(journey.arr - lastDelay, journey.arr, lastDelay, '経路の到着時刻', 'time-arr'),
      departure: timeMarkup(journey.dep - firstDelay, journey.dep, firstDelay, '経路の出発時刻', 'time-dep'),
      arrivalDelay: lastDelay,
      aria: `${depText}、${arrText}`,
    };
  }
  // 遅れなしで検索したときの予定と比べた文(別の列車に乗るときだけ)
  function baselineSentence(journey, comparison) {
    if (!comparison.baseline || comparison.sameTrains) return '';
    const diff = journey.arr - comparison.scheduledArrival;
    const plan = `遅れなしの予定(${E.fmt(comparison.scheduledDeparture)}発 ${E.fmt(comparison.scheduledArrival)}着)`;
    if (diff > 0) return `${plan}より${diff}分遅く着きます。`;
    if (diff < 0) return `${plan}より${-diff}分早く着きます。`;
    return `${plan}と同じ時刻に着きます。`;
  }
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true; }, 2200);
  }

  // ---- 画面遷移(端末の「戻る」にも対応) ----
  const TABS = { search: 'search', results: 'search', detail: 'search', picker: null, status: 'status', station: 'station', more: 'more' };
  function show(name, push = true) {
    document.querySelectorAll('.screen').forEach((s) => { s.hidden = s.id !== 'screen-' + name; });
    const tab = TABS[name];
    $('#tabbar').hidden = tab === null;
    document.querySelectorAll('#tabbar button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    if (push) history.pushState({ screen: name }, '');
    window.scrollTo(0, 0);
    state.screen = name;
    $('#quick-search').hidden = name !== 'results' && name !== 'detail';
    if ($('#quick-search').hidden) {
      $('#quick-search').classList.remove('expanded');
      $('#quick-extra').hidden = true;
      $('#quick-expand').setAttribute('aria-expanded', 'false');
      $('#quick-expand').setAttribute('aria-label', '検索条件の詳細を開く');
    } else renderQuickSearch();
  }
  window.addEventListener('popstate', (e) => show((e.state && e.state.screen) || 'search', false));
  document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', () => history.back()));
  document.querySelectorAll('#tabbar button').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.tab === 'station') renderStation();
    if (b.dataset.tab === 'status') renderStatus();
    show(b.dataset.tab);
  }));

  // ---- 検索フォーム ----
  function setNow() {
    const d = new Date();
    $('#in-date').value = ymd(d);
    $('#in-time').value = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    updateDayNote();
    renderQuickSearch();
  }
  function formDate() {
    const [y, m, d] = $('#in-date').value.split('-').map(Number);
    const [hh, mm] = ($('#in-time').value || '0:0').split(':').map(Number);
    return new Date(y, m - 1, d, hh, mm);
  }
  // 0時〜3時台は前日のダイヤの続き(24時台〜27時台)として探す
  function serviceDay(date) {
    const t = date.getHours() * 60 + date.getMinutes();
    if (t >= 240) return { day: date, t };
    const prev = new Date(date); prev.setDate(prev.getDate() - 1);
    return { day: prev, t: t + 1440 };
  }
  function updateDayNote() {
    const d = formDate();
    if (isNaN(d)) { $('#day-note').textContent = ''; return; }
    const auto = state.dayMode === 'auto' ? '(日付から自動)' : '(設定で固定)';
    $('#day-note').textContent = `${holidayFor(serviceDay(d).day) ? '土休日' : '平日'}ダイヤで検索します${auto}`;
  }
  function renderOD() {
    $('#from-value').textContent = state.from;
    $('#to-value').textContent = state.to;
    $('#via-value').textContent = state.via || '指定なし';
    $('#via-value').classList.toggle('placeholder', !state.via);
    $('#btn-via-clear').hidden = !state.via;
    $('#station-value').textContent = state.station;
    renderFavs();
    renderQuickSearch();
  }
  function renderQuickSearch() {
    if (!$('#quick-search')) return;
    const expanded = $('#quick-search').classList.contains('expanded');
    if (document.activeElement !== $('#quick-date')) $('#quick-date').value = $('#in-date').value;
    if (document.activeElement !== $('#quick-time')) $('#quick-time').value = $('#in-time').value;
    $('#quick-from').textContent = expanded ? state.from : `${state.from} → ${state.to}`;
    $('#quick-to').textContent = state.to;
    const [dateYear, dateMonth, dateDay] = ($('#quick-date').value || '').split('-').map(Number);
    $('#quick-date-label').textContent = dateYear ? `${dateMonth}/${dateDay}` : '';
    $('#quick-time-label').textContent = $('#quick-time').value || '';
    if (!expanded) {
      $('#quick-expand').textContent = `${state.from} → ${state.to}`;
      $('#quick-expand').title = `${state.from}から${state.to}。押して駅を編集`;
    }
    $('#quick-via-value').textContent = state.via || '指定なし';
    $('#quick-via-clear').hidden = !state.via;
    document.querySelectorAll('#quick-time-mode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.timeMode));
  }
  function syncQuickSearch() {
    $('#in-date').value = $('#quick-date').value;
    $('#in-time').value = $('#quick-time').value;
    updateDayNote();
    renderQuickSearch();
  }
  $('#quick-expand').addEventListener('click', () => {
    const expanded = !$('#quick-search').classList.contains('expanded');
    $('#quick-search').classList.toggle('expanded', expanded);
    $('#quick-extra').hidden = !expanded;
    $('#quick-expand').textContent = expanded ? '閉じる⌃' : '詳細⌄';
    $('#quick-expand').setAttribute('aria-expanded', String(expanded));
    $('#quick-expand').setAttribute('aria-label', expanded ? '検索条件の詳細を閉じる' : '検索条件の詳細を開く');
    renderQuickSearch();
  });
  $('#quick-swap').addEventListener('click', () => { [state.from, state.to] = [state.to, state.from]; renderOD(); });
  $('#quick-now').addEventListener('click', () => { setNow(); renderQuickSearch(); });
  $('#quick-via-clear').addEventListener('click', () => { state.via = ''; store.set('via', ''); renderOD(); });
  $('#quick-time-mode').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mode]'); if (!b) return;
    state.timeMode = b.dataset.mode; renderTimeMode(); renderQuickSearch();
  });
  $('#quick-search').addEventListener('submit', (e) => { e.preventDefault(); syncQuickSearch(); runSearch(); });
  $('#quick-date').addEventListener('change', syncQuickSearch);
  $('#quick-time').addEventListener('change', syncQuickSearch);
  function renderTimeMode() {
    document.querySelectorAll('#time-mode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.timeMode));
  }
  // よく使う駅: 押すとその駅を出発にする。登録・解除は駅選択画面で
  function renderFavs() {
    $('#fav-chips').innerHTML = state.favs.map((p) =>
      `<button type="button" class="fav-chip${p === state.from ? ' on' : ''}" data-fav="${esc(p)}">${esc(p)}</button>`).join('') +
      `<button type="button" class="fav-chip fav-edit" data-target="fav">${state.favs.length ? '編集' : '＋ 登録する'}</button>`;
  }
  $('#fav-chips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-fav]'); if (!b) return;
    state.from = b.dataset.fav; store.set('from', state.from); renderOD();
    toast(`出発を ${state.from} にしました`);
  });
  function routeLabel(r) { return `${r.from} → ${r.via ? r.via + ' → ' : ''}${r.to}`; }
  function renderRecent() {
    $('#recent-wrap').hidden = !state.recent.length;
    $('#recent-list').innerHTML = state.recent.map((r, i) =>
      `<li><button type="button" data-i="${i}">${esc(routeLabel(r))}<span>›</span></button></li>`).join('');
  }
  $('#recent-list').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const r = state.recent[b.dataset.i];
    state.from = r.from; state.to = r.to; state.via = r.via || ''; renderOD(); runSearch();
  });
  $('#btn-swap').addEventListener('click', () => { [state.from, state.to] = [state.to, state.from]; renderOD(); });
  $('#btn-via-clear').addEventListener('click', () => { state.via = ''; store.set('via', ''); renderOD(); });
  $('#time-mode').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.timeMode = b.dataset.mode; renderTimeMode();
  });
  $('#btn-now').addEventListener('click', setNow);
  $('#in-date').addEventListener('change', updateDayNote);
  $('#in-time').addEventListener('change', updateDayNote);
  $('#search-form').addEventListener('submit', (e) => { e.preventDefault(); runSearch(); });

  // ---- 駅を選ぶ ----
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-target]'); if (!b) return;
    state.pickTarget = b.dataset.target;
    $('#fav-help').hidden = state.pickTarget !== 'fav';
    $('#picker-q').value = '';
    renderPicker('');
    show('picker');
    if (state.pickTarget !== 'fav') $('#picker-q').focus({ preventScroll: true });
  });
  $('#picker-q').addEventListener('input', (e) => renderPicker(e.target.value.trim()));
  // 駅名の絞り込み: 漢字の駅名・場所名のほか、読みがな(ひらがな・カタカナ)の部分一致でも探せる
  const PLACE_YOMI = new Map();      // 場所名 → その場所にある駅の読み(天神 → てんじん・にしてつふくおかてんじん…)
  for (const line of D.LINES) for (const [name, , place, yomi] of line.stations) {
    const p = place || name;
    if (!PLACE_YOMI.has(p)) PLACE_YOMI.set(p, []);
    if (yomi) PLACE_YOMI.get(p).push(yomi);
  }
  const toHira = (s) => s.replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
  function normQuery(q) {
    q = q.normalize('NFKC').replace(/\s/g, '');   // 半角カナ・全角英数をそろえる
    const cut = q.replace(/(駅|えき|エキ)$/, '');   // 「はかたえき」「博多駅」でも探せるように
    return cut || q;                                // 「えき」だけのときは消さない
  }
  function matches(q, name, place, yomi) {
    if (!q) return true;
    const h = toHira(q);
    return name.includes(q) || place.includes(q) || (!!yomi && yomi.includes(h)) ||
      (PLACE_YOMI.get(place) || []).some((y) => y.includes(h));
  }
  function renderPicker(q) {
    q = normQuery(q);
    const editing = state.pickTarget === 'fav';
    const favSet = new Set(state.favs);
    const item = (name, place) => `<button type="button" data-place="${esc(place)}"${favSet.has(place) ? ' class="is-fav"' : ''}>${favSet.has(place) ? '★ ' : ''}${esc(name)}</button>`;
    const favs = state.favs.filter((p) => matches(q, p, p, ''));
    const top = !editing && favs.length ? `<section class="pick-group"><h3>よく使う駅</h3><div class="pick-grid">${favs.map((p) => item(p, p)).join('')}</div></section>` : '';
    const html = top + D.LINES.map((line) => {
      const items = line.stations.filter(([name, , place, yomi]) => matches(q, name, place || name, yomi));
      if (!items.length) return '';
      return `<section class="pick-group"><h3>${badge(line)}${esc(line.name)}</h3><div class="pick-grid">${
        items.map(([name, , place]) => item(name, place || name)).join('')
      }</div></section>`;
    }).join('');
    $('#picker-list').innerHTML = html || '<p class="empty">見つかりません。別の書き方で探してください。</p>';
  }
  $('#picker-list').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-place]'); if (!b) return;
    if (state.pickTarget === 'fav') {
      const p = b.dataset.place;
      state.favs = state.favs.includes(p) ? state.favs.filter((x) => x !== p) : [...state.favs, p];
      store.set('favs', state.favs);
      renderFavs(); renderPicker($('#picker-q').value.trim());
      toast(state.favs.includes(p) ? `${p} を登録しました` : `${p} の登録を外しました`);
      return;
    }
    state[state.pickTarget] = b.dataset.place;
    store.set(state.pickTarget, b.dataset.place);
    renderOD();
    if (state.pickTarget === 'station') renderStation();
    history.back();
  });

  // ---- 検索 ----
  function sourceName(source) { return source === 'nnr' ? '西鉄' : source === 'jr' ? 'JR' : '地下鉄'; }
  function sourcePrevious(source, updatedAt) {
    if (!updatedAt) return true;
    const status = store.get('shortcutSourceStates', []).find((x) => x.name === sourceName(source));
    if (!status) return true;
    if (/失敗|未受取|未反映|判別できず|確認できず|取得できず|unavailable|unknown/i.test(status.status || '')) return true;
    const attempt = Date.parse(status.atIso || '');
    const valueAt = Date.parse(updatedAt);
    return Number.isFinite(attempt) && Number.isFinite(valueAt) && attempt > valueAt + 1000;
  }
  function autoTimeLabel(updatedAt) {
    const t = updatedAt ? new Date(updatedAt) : null;
    return t && !Number.isNaN(t.getTime()) ? `${pad(t.getHours())}:${pad(t.getMinutes())}取得` : '取得時刻不明';
  }
  function autoClock(updatedAt) {
    const t = updatedAt ? new Date(updatedAt) : null;
    return t && !Number.isNaN(t.getTime()) ? `${pad(t.getHours())}:${pad(t.getMinutes())}` : '';
  }
  function autoStamp(updatedAt, source, forcePrevious = false) {
    const previous = forcePrevious || sourcePrevious(source, updatedAt);
    const clock = autoClock(updatedAt);
    if (!clock) return previous ? '取得時刻不明の前回の値' : '自動取得、取得時刻不明';
    return previous ? `${clock}に取得した前回の値` : `${clock}に自動取得`;
  }
  function delaySummary() {
    const parts = [];
    for (const line of D.LINES) {
      const m = state.delays.line[line.id] ?? state.delays.autoLine?.[line.id];
      if (!m) continue;
      const isAuto = state.delays.line[line.id] == null;
      const source = line.id === 'kuko' || line.id === 'hako' || line.id === 'nana' ? 'subway' : line.id;
      const stamp = isAuto ? `(${autoStamp(state.delays.autoLineUpdatedAt?.[line.id], source)})` : '';
      parts.push(`${line.short} ${m}分${stamp}`);
    }
    const n = Object.keys(state.delays.trip).length;
    if (n) parts.push(`列車${n}本`);
    const autoTripCounts = E.countAutomaticTripFreshness(state.delays, (id, updatedAt) => sourcePrevious('nnr', updatedAt));
    if (autoTripCounts.current) parts.push(`西鉄自動 ${autoTripCounts.current}本`);
    if (autoTripCounts.previous) {
      const previousStamps = Object.entries(state.delays.autoTrip || {})
        .filter(([id, value]) => value && sourcePrevious('nnr', state.delays.autoTripUpdatedAt?.[id]))
        .map(([id]) => state.delays.autoTripUpdatedAt?.[id]).filter(Boolean).sort();
      const latestPrevious = previousStamps[previousStamps.length - 1];
      const clock = autoClock(latestPrevious);
      parts.push(`前回の値の列車 ${autoTripCounts.previous}本(${clock ? `${clock}に取得` : '取得時刻不明'})`);
    }
    return parts.length ? `遅れを反映中: ${parts.join('、')}` : '';
  }
  function renderDelayBanners() {
    if (state.shortcutNotice && state.shortcutNoticeDate !== opDay()) {
      state.shortcutNotice = '';
      state.shortcutNoticeDate = '';
      store.set('shortcutNotice', null);
    }
    const s = delaySummary();
    $('#delay-banner').hidden = !s;
    $('#delay-banner').innerHTML = s ? `<span>${esc(s)}</span><span class="delay-banner-action">変える ›</span>` : '';
    const shortcut = state.shortcutNotice;
    $('#delay-banner-search').hidden = !s && !shortcut;
    $('#delay-banner-search').textContent = [shortcut, s ? `${s}。運行状況のタブで変えられます。` : ''].filter(Boolean).join(' ');
  }
  $('#delay-banner').addEventListener('click', () => { renderStatus(); show('status'); });

  function runSearch(keepScroll) {
    if (state.from === state.to) { toast('出発と到着が同じ駅です'); return; }
    if (state.via && (state.via === state.from || state.via === state.to)) { toast('経由駅が出発・到着と同じです'); return; }
    const date = formDate();
    if (isNaN(date)) { toast('日付と時刻を入れてください'); return; }
    refreshDelayIfDue();
    store.set('from', state.from); store.set('to', state.to); store.set('via', state.via);
    const r = { from: state.from, to: state.to, via: state.via };
    state.recent = [r, ...state.recent.filter((x) => routeLabel(x) !== routeLabel(r))].slice(0, 6);
    store.set('recent', state.recent);
    renderRecent();

    const sd = serviceDay(date);
    state.date = date;
    state.holiday = holidayFor(sd.day);
    state.net = netFor(state.holiday);
    state.t0 = sd.t;
    state.arriveBy = state.timeMode === 'arr';
    const opt = state.arriveBy ? { arriveBy: true, via: state.via || undefined } : { window: 120, via: state.via || undefined };
    const res = E.search(state.net, state.from, state.to, state.t0, opt);
    if (res.error) { toast(res.error); return; }
    state.all = res.journeys || [];
    state.shown = state.arriveBy ? state.all.length : Math.min(PAGE, state.all.length);
    state.sort = 'all';
    document.querySelectorAll('#sort-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.sort === 'all'));

    $('#rt-od').textContent = `${state.from} → ${state.via ? state.via + ' → ' : ''}${state.to}`;
    $('#rt-sub').textContent = `${date.getMonth() + 1}月${date.getDate()}日(${WEEK[date.getDay()]}) ${E.fmt(state.t0)} ${state.arriveBy ? '到着' : '出発'}・${state.holiday ? '土休日' : '平日'}`;
    renderDelayBanners();
    if (state.screen !== 'results') show('results');
    renderResults();
    if (!keepScroll) $('#tl-scroll').scrollLeft = state.arriveBy ? $('#tl-scroll').scrollWidth : 0;
  }

  function loadMore() {
    if (state.shown < state.all.length) { state.shown = Math.min(state.shown + PAGE, state.all.length); renderResults(); return; }
    const last = state.all.reduce((a, j) => (j.dep > a.dep ? j : a), state.all[0]);
    if (!last) return;
    const res = E.search(state.net, state.from, state.to, last.dep + 1, { window: 120, via: state.via || undefined });
    const keys = new Set(state.all.map((j) => j.key));
    const add = (res.journeys || []).filter((j) => !keys.has(j.key) && j.dep > last.dep);
    if (!add.length) { toast('これより後の経路はありません'); return; }
    state.all.push(...add);
    state.shown = Math.min(state.shown + PAGE, state.all.length);
    renderResults();
  }
  function loadEarlier() {
    const first = state.all.reduce((a, j) => (j.arr < a.arr ? j : a), state.all[0]);
    if (!first) return;
    const res = E.search(state.net, state.from, state.to, first.arr - 1, { arriveBy: true, via: state.via || undefined });
    const keys = new Set(state.all.map((j) => j.key));
    const add = (res.journeys || []).filter((j) => !keys.has(j.key) && j.arr < first.arr);
    if (!add.length) { toast('これより前の経路はありません'); return; }
    state.all.unshift(...add);
    state.shown = state.all.length;
    renderResults();
  }

  function tagList(list) {
    const minArr = Math.min(...list.map((j) => j.arr));
    const minTr = Math.min(...list.map((j) => j.transfers));
    const minFare = Math.min(...list.map((j) => j.fare));
    const minRide = Math.min(...list.map((j) => j.ride));
    const maxDep = Math.max(...list.map((j) => j.dep));
    for (const j of list) {
      j.tags = [];
      if (state.arriveBy ? j.dep === maxDep : j.arr === minArr) j.tags.push('早');
      if (j.transfers === minTr) j.tags.push('楽');
      if (j.fare === minFare) j.tags.push('安');
      if (j.ride === minRide) j.tags.push('短');
    }
  }

  const SORTS = {
    all: (a, b) => a.dep - b.dep || a.arr - b.arr,
    早: (a, b) => (state.arriveBy ? b.dep - a.dep : a.arr - b.arr) || b.dep - a.dep,
    楽: (a, b) => a.transfers - b.transfers || a.arr - b.arr,
    安: (a, b) => a.fare - b.fare || a.arr - b.arr,
    短: (a, b) => a.ride - b.ride || a.arr - b.arr,
  };
  document.querySelectorAll('#sort-tabs button').forEach((b) => b.addEventListener('click', () => {
    state.sort = b.dataset.sort;
    document.querySelectorAll('#sort-tabs button').forEach((x) => x.classList.toggle('on', x === b));
    renderResults();
    $('#tl-scroll').scrollLeft = 0;
  }));

  const legDelay = (net, l) => (l.type === 'ride' ? infoOf(net, l).delay : 0);
  function delayOrigin(info, line) {
    const source = E.delaySourceOf({ id: info.id, line: line.id }, state.delays);
    if (source === 'trip' || source === 'line') return '手入力';
    if (source === 'autoTrip' || source === 'autoLine') return line.id === 'nnr' ? '西鉄の自動' : line.short;
    return '';
  }

  function routeRideEntries(net, journey) {
    return journey.legs.filter((l) => l.type === 'ride').map((l) => ({ leg: l, info: infoOf(net, l), line: lineOf(net, l.route) }));
  }
  function compareScheduledRoute(journey) {
    const actual = routeRideEntries(state.net, journey);
    if (!actual.length) return { delay: null, missed: null, baseline: false };
    const scheduledNet = netFor(state.holiday, false);
    const options = state.arriveBy
      ? { arriveBy: true, via: state.via || undefined }
      : { window: 120, via: state.via || undefined };
    const currentOrder = state.all.slice(0, state.shown).sort(SORTS[state.sort]);
    if (!E.isTopRankedJourney(currentOrder, journey.key)) return { delay: null, missed: null, baseline: false };
    const result = E.search(scheduledNet, state.from, state.to, state.t0, options);
    const describe = (entries) => entries.map(({ leg, info, line }) => ({
      id: info.id, line: line.id, headsign: info.headsign, type: info.type, dep: leg.dep - (info.delay || 0),
    }));
    const actualRides = describe(actual);
    const baselineOrder = (result.journeys || []).slice().sort(SORTS[state.sort]);
    const baseJourney = E.baselineJourneyAtRank(currentOrder, baselineOrder, journey.key);
    if (!baseJourney) return { delay: null, missed: null, baseline: false };
    const baselineRides = describe(routeRideEntries(scheduledNet, baseJourney));
    const delay = Math.max(0, journey.arr - baseJourney.arr);
    const sameTrains = actualRides.length === baselineRides.length && actualRides.every((r, i) => r.id === baselineRides[i].id);
    const missedIndex = E.missedTransferIndex(actualRides, baselineRides);
    const missed = missedIndex > 0
      ? {
        stop: state.net.stops[actual[missedIndex - 1].leg.to].name,
        train: baselineRides[missedIndex], alternateLine: baselineRides[missedIndex].line !== actualRides[missedIndex].line,
        delay,
      }
      : null;
    return { delay, missed, sameTrains, baseline: true, scheduledDeparture: baseJourney.dep, scheduledArrival: baseJourney.arr };
  }

  function journeyCard(net, journey) {
    const entries = routeRideEntries(net, journey);
    const comparison = compareScheduledRoute(journey);
    const endpoints = endpointTimes(net, journey);
    const planNote = baselineSentence(journey, comparison);
    const steps = entries.map(({ leg, info, line }, index) => {
      const delay = info.delay || 0;
      const next = entries[index + 1];
      let transfer = '';
      if (next) {
        const fromIndex = journey.legs.indexOf(leg), toIndex = journey.legs.indexOf(next.leg);
        const walk = journey.legs.slice(fromIndex + 1, toIndex).filter((x) => x.type === 'walk').reduce((sum, x) => sum + x.dur, 0);
        const wait = next.leg.dep - leg.arr;
        const station = net.stops[leg.to].name;
        const nextStation = net.stops[next.leg.from].name;
        const nextDelay = next.info.delay || 0;
        transfer = `<div class="journey-transfer"><strong>乗換 ${esc(station)}${station !== nextStation ? ` → ${esc(nextStation)}` : ''}</strong>
          <div class="journey-transfer-times"><span>着 ${timeMarkup(leg.arr - delay, leg.arr, delay, `${station}の到着時刻`)}</span><span>発 ${timeMarkup(next.leg.dep - nextDelay, next.leg.dep, nextDelay, `${nextStation}の発車時刻`)}</span></div>
          <small>徒歩 ${walk}分 ・乗換待ち ${wait}分</small></div>`;
      }
      return `<div class="journey-leg" style="--line-color:${line.color}"><div class="journey-leg-heading">${badge(line)}<span><b>${esc(line.name)}</b><small>${esc(info.type)} ${esc(info.headsign)}行${delay ? ` ・${delay}分遅れ` : ''}</small></span></div>
        <div class="journey-leg-times"><div><span>乗る · ${esc(net.stops[leg.from].name)}</span>${timeMarkup(leg.dep - delay, leg.dep, delay, `${net.stops[leg.from].name}の発車時刻`)}</div>
          <div><span>降りる · ${esc(net.stops[leg.to].name)}</span>${timeMarkup(leg.arr - delay, leg.arr, delay, `${net.stops[leg.to].name}の到着時刻`)}</div></div></div>${transfer}`;
    }).join('');
    const aria = `${endpoints.aria}、${planNote}所要 ${journey.dur}分、乗換 ${journey.transfers}回、${journey.fare}円`;
    return `<button type="button" class="journey-option" data-key="${esc(journey.key)}" aria-label="${esc(aria)}">
      <div class="journey-option-summary"><span class="journey-summary-time"><small>出発</small>${endpoints.departure}</span><span class="journey-summary-arrow" aria-hidden="true">→</span><span class="journey-summary-time"><small>到着</small>${endpoints.arrival}</span>
        ${planNote ? `<span class="journey-plan-note">${esc(planNote)}</span>` : ''}<span class="journey-metrics">所要 ${journey.dur}分 ・乗換 ${journey.transfers}回 ・${journey.fare.toLocaleString()}円</span><span class="tags">${journey.tags.map((tag) => `<i class="tag tag-${tag}">${tag}</i>`).join('')}</span></div>
      <div class="journey-route">${steps}</div>
    </button>`;
  }

  function renderResults() {
    const net = state.net;
    const list = state.all.slice(0, state.shown).sort(SORTS[state.sort]);
    const inner = $('#tl-inner');
    $('#tl-empty').hidden = !!list.length;
    $('#tl-wrap').hidden = !list.length;
    $('#tl-left').hidden = true;
    $('#tl-right').hidden = true;
    if (!list.length) {
      $('#tl-empty').textContent = state.arriveBy
        ? 'この時刻までに着く経路が見つかりません(3時間半前までに出る経路を探しています)。時刻を変えて検索してください。'
        : 'この時刻から2時間以内に出る経路が見つかりません。終電後か始発前の可能性があります。時刻を変えて検索してください。';
      return;
    }
    tagList(list);
    inner.style.width = '100%';
    inner.style.height = 'auto';
    inner.innerHTML = list.map((journey) => journeyCard(net, journey)).join('') +
      `<button type="button" class="journey-more" id="${state.arriveBy ? 'btn-earlier' : 'btn-more'}">${state.arriveBy ? 'さらに前の経路' : 'さらに後の経路'}</button>`;
    $('#btn-more')?.addEventListener('click', loadMore);
    $('#btn-earlier')?.addEventListener('click', loadEarlier);
  }

  $('#tl-inner').addEventListener('click', (e) => {
    const item = e.target.closest('.journey-option'); if (!item) return;
    const j = state.all.find((x) => x.key === item.dataset.key);
    if (j) openDetail(j);
  });
  const scroller = $('#tl-scroll');
  function updateArrows() {
    $('#tl-left').disabled = scroller.scrollLeft <= 4;
    $('#tl-right').disabled = scroller.scrollLeft + scroller.clientWidth >= scroller.scrollWidth - 4;
  }
  scroller.addEventListener('scroll', updateArrows, { passive: true });
  $('#tl-left').addEventListener('click', () => scroller.scrollBy({ left: -scroller.clientWidth * 0.8, behavior: 'smooth' }));
  $('#tl-right').addEventListener('click', () => scroller.scrollBy({ left: scroller.clientWidth * 0.8, behavior: 'smooth' }));

  // ---- 詳細 ----
  const DELAY_STEPS = [0, 1, 2, 3, 5, 7, 10, 15, 20, 30, 45, 60, 90];
  function openDetail(j) {
    const net = state.net;
    state.current = j;
    const comparison = compareScheduledRoute(j);
    const rows = [];
    const stopRow = (time, stop, label, scheduledTime = null, delay = 0, labelHtml = null) => {
      const timeHtml = time == null ? '' : timeMarkup(scheduledTime == null ? time : scheduledTime, time, delay, `${stop.name}の時刻`, 'stop-time');
      return `<li class="stop-row"><span class="stop-time-wrap">${timeHtml}</span><i class="nd"></i><span class="stop-name">${esc(stop.name)}${labelHtml != null ? `<small class="station-time-lines">${labelHtml}</small>` : label ? `<small>${esc(label)}</small>` : ''}</span></li>`;
    };

    j.legs.forEach((l, i) => {
      const prev = j.legs[i - 1];
      if (l.type === 'ride') {
        const route = net.routes[l.route];
        const info = infoOf(net, l);
        const line = lineOf(net, l.route);
        const delay = info.delay || 0, origin = delay ? delayOrigin(info, line) : '';
        const subwayDoors = E.fixedDoorCount(line.id);
        const doorValue = line.id === 'nnr' ? state.delays.autoTripDoors?.[info.id] : subwayDoors ? { doors: subwayDoors } : null;
        const doorStamp = state.delays.autoTripDoorUpdatedAt?.[info.id];
        const doorLabel = doorValue ? `${doorValue.cars ? `${doorValue.cars}両・` : ''}${doorValue.doors}ドア${doorStamp && sourcePrevious('nnr', doorStamp) ? ` (前回の値・${autoTimeLabel(doorStamp)})` : ''}` : '';
        if (!prev || prev.type !== 'ride' || prev.to !== l.from) rows.push(stopRow(l.dep, net.stops[l.from], '乗車', l.dep - delay, delay));
        else {
          const prevDelay = legDelay(net, prev);
          const transferTimes = `<span class="station-time-line">着 ${timeMarkup(prev.arr - prevDelay, prev.arr, prevDelay, `${net.stops[l.from].name}の到着時刻`)}</span><span class="station-time-line">発 ${timeMarkup(l.dep - delay, l.dep, delay, `${net.stops[l.from].name}の発車時刻`)}</span>`;
          rows.push(stopRow(null, net.stops[l.from], '', null, 0, transferTimes));
        }
        const mids = [];
        for (let p = l.fromPos + 1; p < l.toPos; p++) mids.push(`<span class="mids-time">${timeMarkup(route.dep[l.trip][p] - delay, route.dep[l.trip][p], delay, `${net.stops[route.stops[p]].name}の時刻`)}</span><span>${esc(net.stops[route.stops[p]].name)}</span>`);
        const cur = state.delays.trip[info.id];
        const opts = DELAY_STEPS.map((m) => `<option value="${m}"${(cur ?? -1) === m ? ' selected' : ''}>${m ? m + '分遅れ' : '遅れなし'}</option>`).join('');
        rows.push(`<li class="leg-row"><span></span><i class="lr" style="background:${line.color}"></i><div class="leg-body">
          <div class="leg-head">${badge(line)}<div><div class="leg-name">${esc(line.name)}</div><div class="leg-sub">${esc(info.type)} ${esc(info.headsign)}行${info.delay ? ` <b class="late-text">${info.delay}分遅れで計算</b>` : ''}</div></div></div>
          <div class="leg-times"><div><span>乗る</span><b>${timeMarkup(l.dep - delay, l.dep, delay, `${net.stops[l.from].name}の発車時刻`)}</b><small>${esc(net.stops[l.from].name)}${delay ? ` ・${delay}分遅れ` : ''}</small></div><div><span>降りる</span><b>${timeMarkup(l.arr - delay, l.arr, delay, `${net.stops[l.to].name}の到着時刻`)}</b><small>${esc(net.stops[l.to].name)}${origin ? ` ・${esc(origin)}` : ''}</small></div></div>
          <div class="leg-sub">${l.toPos - l.fromPos}駅 ・ ${l.arr - l.dep}分${origin ? ` ・遅れ: ${esc(origin)}` : ''}${doorLabel ? ` ・<span class="door-count">${esc(doorLabel)}</span>` : ''}</div>
          ${line.id === 'nnr' ? posLink('西鉄の走行位置を見る') : ''}
          ${mids.length ? `<button type="button" class="mid-toggle" data-mid="${i}">途中の駅(${mids.length})</button><div class="mids" id="mid-${i}" hidden>${mids.join('')}</div>` : ''}
          <label class="trip-delay">この列車の遅れ <select data-trip="${esc(info.id)}" data-label="${esc(`${E.fmt(l.dep - (info.delay || 0))} ${net.stops[l.from].name}発 ${line.short} ${info.type} ${info.headsign}行`)}"><option value="">${cur == null ? '路線の設定のまま' : '列車の指定を外す'}</option>${opts}</select></label>
        </div></li>`);
        const next = j.legs[i + 1];
        if (!next || next.type !== 'ride' || next.from !== l.to) {
          let k = i + 1, walk = 0;
          while (k < j.legs.length && j.legs[k].type === 'walk') { walk += j.legs[k].dur; k++; }
          const transfer = j.legs[k]?.type === 'ride' ? j.legs[k].dep - l.arr : null;
          const lateRisk = transfer != null && transfer < walk;
          const note = transfer == null ? '到着' : `乗換 ${transfer}分 (徒歩 ${walk}分)${lateRisk ? ' ・遅れで乗換不可' : ''}`;
          rows.push(stopRow(l.arr, net.stops[l.to], note, l.arr - delay, delay));
          if (lateRisk) rows.push(`<li class="transfer-alert">遅れで乗換時間が徒歩分を下回っています。駅係員に確認してください。</li>`);
        }
      } else {
        if (!prev) rows.push(stopRow(l.dep, net.stops[l.from], '出発'));
        const next = j.legs[i + 1];
        const wait = next && next.type === 'ride' ? next.dep - l.arr : 0;
        rows.push(`<li class="leg-row"><span></span><i class="lr walk"></i><div class="leg-body"><div class="leg-name">徒歩 ${l.dur}分</div>${
          wait > 0 ? `<div class="leg-sub">乗換の待ち時間 ${wait}分</div>` : ''}</div></li>`);
        if (!next) {
          let lastRideDelay = 0;
          for (let k = i - 1; k >= 0; k--) if (j.legs[k].type === 'ride') { lastRideDelay = legDelay(net, j.legs[k]); break; }
          rows.push(stopRow(l.arr, net.stops[l.to], '到着', l.arr - lastRideDelay, lastRideDelay));
        }
      }
    });

    const endpoints = endpointTimes(net, j);
    const diff = comparison.baseline && !comparison.sameTrains ? j.arr - comparison.scheduledArrival : 0;
    const missedText = comparison.missed && diff > 0
      ? comparison.missed.alternateLine
        ? `遅れなしなら${comparison.missed.train.headsign}行へ乗り換える予定でしたが、遅れのため別の路線を使います。`
        : `遅れなしなら乗れた${comparison.missed.train.headsign}行に乗れず、${comparison.missed.stop}で次の便に乗ります。`
      : '';
    const planNote = baselineSentence(j, comparison);
    const delayText = diff > 0 ? `遅れなしの予定より${diff}分遅く着く`
      : endpoints.arrivalDelay ? `到着は定刻より${endpoints.arrivalDelay}分遅れ` : '遅れなし';
    const noteText = missedText + planNote;
    $('#detail-body').innerHTML = `
      <section class="sum"><p class="delay-outlook"><span>経路全体の見込み時刻</span><strong class="delay-total">${delayText}</strong></p>
        ${noteText ? `<p class="${missedText ? 'transfer-alert' : 'plan-note'}">${esc(noteText)}</p>` : ''}
        <div class="sum-time"><span class="sum-time-endpoint"><small>出発</small>${endpoints.departure}</span><span class="sum-time-arrow" aria-hidden="true">→</span><span class="sum-time-endpoint"><small>到着</small>${endpoints.arrival}</span></div>
        <div class="sum-meta"><span>所要 <b>${j.dur}</b>分</span><span>乗車 <b>${j.ride}</b>分</span><span>乗換 <b>${j.transfers}</b>回</span><span><b>${j.fare.toLocaleString()}</b>円</span>
          <span class="tags">${(j.tags || []).map((t) => `<i class="tag tag-${t}">${t}</i>`).join('')}</span></div>
      </section>
      <ul class="steps">${rows.join('')}</ul>
      <h2 class="section-title">運賃の内訳</h2>
      <table class="fare-table"><tbody>${j.fareDetail.map((f) => `<tr><td>${esc(f.label)} ${esc(f.from)}〜${esc(f.to)}<br><small class="leg-sub">${f.km.toFixed(1)}km</small></td><td>${f.yen.toLocaleString()}円</td></tr>`).join('')}
        <tr><td><b>合計</b></td><td><b>${j.fare.toLocaleString()}円</b></td></tr></tbody></table>
      <p class="fine">IC運賃・割引・JRの特定区間運賃は考えていません。同じ会社でも逆方向へ折り返す乗り方は、折り返す駅で分けて計算しています。</p>`;
    show('detail');
  }
  $('#detail-body').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mid]'); if (!b) return;
    const box = $('#mid-' + b.dataset.mid); box.hidden = !box.hidden;
  });
  $('#detail-body').addEventListener('change', (e) => {
    const sel = e.target.closest('select[data-trip]'); if (!sel) return;
    const id = sel.dataset.trip;
    if (sel.value === '') { delete state.delays.trip[id]; delete state.delays.tripLabel[id]; }
    else { state.delays.trip[id] = Number(sel.value); state.delays.tripLabel[id] = sel.dataset.label; }
    saveDelays();
    // 結果画面に戻ってから検索し直す
    const again = () => {
      window.removeEventListener('popstate', again);
      runSearch(true);
      window.scrollTo(0, 0);
      toast('遅れを反映して検索し直しました');
    };
    window.addEventListener('popstate', again);
    history.back();
  });
  $('#btn-copy').addEventListener('click', () => {
    const j = state.current, net = state.net; if (!j) return;
    const lines = [`${state.from} → ${state.via ? state.via + ' → ' : ''}${state.to}`, `${E.fmt(j.dep)}発 → ${E.fmt(j.arr)}着(${j.dur}分・乗換${j.transfers}回・${j.fare}円)`];
    for (const l of j.legs) {
      if (l.type === 'ride') { const info = infoOf(net, l); lines.push(`${E.fmt(l.dep)} ${net.stops[l.from].name} 〜 ${lineOf(net, l.route).name} ${info.type} ${info.headsign}行 〜 ${E.fmt(l.arr)} ${net.stops[l.to].name}`); }
      else lines.push(`徒歩${l.dur}分`);
    }
    const text = lines.join('\n');
    navigator.clipboard?.writeText(text).then(() => toast('経路をコピーしました'), () => toast('コピーできませんでした'));
  });

  // ---- 遅れ(運行状況) ----
  function saveDelays() { state.delays.date = opDay(); store.set('delays', state.delays); renderDelayBanners(); }
  function renderStatus() {
    const sourceStates = store.get('shortcutSourceStates', []);
    $('#source-status-list').innerHTML = sourceStates.length ? sourceStates.map((x) => `<li><b>${esc(x.name)}</b><span>${esc(x.status)}</span><small>${esc(x.at || '')}</small></li>`).join('') : '<li class="source-empty">ショートカットからの受取はありません。#nnr=…&jr=…&subway=… を付けて開くと、受取結果がここに表示されます。</li>';
    $('#status-list').innerHTML = D.LINES.map((l) => {
      const auto = state.delays.autoLine?.[l.id];
      const m = state.delays.line[l.id] ?? auto ?? 0;
      const source = l.id === 'kuko' || l.id === 'hako' || l.id === 'nana' ? 'subway' : l.id;
      const autoText = auto != null && state.delays.line[l.id] == null ? ` (${autoStamp(state.delays.autoLineUpdatedAt?.[l.id], source)})` : '';
      return `<li>${badge(l)}<div class="grow"><b>${esc(l.name)}</b><small>${m ? `${m}分遅れで計算中${autoText}` : '遅れなし'}</small>${l.id === 'nnr' ? posLink('走行位置') : ''}</div>
        <div class="stepper" data-line="${l.id}"><button type="button" data-d="-5" aria-label="${esc(l.short)}の遅れを5分減らす"${m ? '' : ' disabled'}>−</button><span class="num">${m}分</span><button type="button" data-d="5" aria-label="${esc(l.short)}の遅れを5分増やす">＋</button></div></li>`;
    }).join('');
    const trips = Object.keys(state.delays.trip);
    const manualTripHtml = trips.map((id) =>
      `<li><div class="grow"><b>${esc(state.delays.tripLabel[id] || id)}</b><small>${state.delays.trip[id]}分遅れで計算中</small></div><button type="button" class="ghost-btn" data-untrip="${esc(id)}">外す</button></li>`).join('');
    const service = serviceDay(new Date());
    const trainById = new Map(E.TRIPS[E.isHoliday(service.day) ? 'holiday' : 'weekday'].map((trip) => [trip.id, trip]));
    const autoTrips = Object.keys(state.delays.autoTrip || {}).filter((id) => state.delays.autoTrip[id]).map((id) => ({
      id, trip: trainById.get(id), passed: E.tripArrivalHasPassed(trainById.get(id), state.delays.autoTrip[id], service.t),
    }));
    const autoTripItem = ({ id }) => `<li><div class="grow"><b>${esc(state.delays.autoTripLabel?.[id] || id)}</b><small>${state.delays.autoTrip[id]}分遅れで計算中 (西鉄 ${autoStamp(state.delays.autoTripUpdatedAt?.[id], 'nnr')})</small></div></li>`;
    const activeAutoTrips = autoTrips.filter((item) => !item.passed).map(autoTripItem).join('');
    const pastAutoTrips = autoTrips.filter((item) => item.passed).map(autoTripItem).join('');
    const pastAutoTripGroup = pastAutoTrips ? `<li class="past-trip-group"><details><summary>見込み到着済みの便 (${autoTrips.filter((item) => item.passed).length}本)</summary><ul class="status-list">${pastAutoTrips}</ul></details></li>` : '';
    const autoTripHtml = activeAutoTrips + pastAutoTripGroup;
    $('#trip-delay-list').innerHTML = manualTripHtml + autoTripHtml;
    $('#official-links').innerHTML = OFFICIAL.map(([name, url]) => `<li><a href="${url}" target="_blank" rel="noopener">${esc(name)} ↗</a></li>`).join('');
  }
  $('#status-list').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-d]'); if (!b) return;
    const id = b.closest('[data-line]').dataset.line;
    const m = Math.max(0, Math.min(180, (state.delays.line[id] ?? state.delays.autoLine?.[id] ?? 0) + Number(b.dataset.d)));
    if (m) state.delays.line[id] = m; else delete state.delays.line[id];
    saveDelays(); renderStatus();
  });
  $('#trip-delay-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-untrip]'); if (!b) return;
    delete state.delays.trip[b.dataset.untrip]; delete state.delays.tripLabel[b.dataset.untrip];
    saveDelays(); renderStatus();
  });
  $('#btn-delay-clear').addEventListener('click', () => {
    state.delays = { date: opDay(), line: {}, autoLine: {}, autoLineUpdatedAt: {}, autoTrip: {}, autoTripLabel: {}, autoTripUpdatedAt: {}, autoTripDoors: {}, autoTripDoorUpdatedAt: {}, trip: {}, tripLabel: {} };
    state.shortcutNotice = '';
    state.shortcutNoticeDate = '';
    store.set('shortcutNotice', null);
    store.set('shortcutSourceStates', []);
    saveDelays(); renderStatus(); toast('遅れをすべて消しました');
  });

  // GAS中継はJSONPで呼び出す(Apps Script WebアプリのCORS制約を回避)。取得失敗時は既存設定を保持する。
  const proxyInput = $('#delay-proxy-url');
  const proxyStatus = $('#delay-fetch-status');
  proxyInput.value = store.get('delayProxyUrl', '');
  const updated = store.get('delayUpdated', '');
  $('#delay-updated').textContent = updated ? `最終取得: ${new Date(updated).toLocaleString('ja-JP')}` : 'まだ自動取得していません。';

  const DELAY_REFRESH_MS = 2 * 60 * 1000;
  const DELAY_RETRY_MS = 30 * 1000;
  let delayFetchPromise = null;
  let lastDelaySuccessAt = Date.parse(store.get('delayUpdated', '') || '') || 0;
  let lastDelayFailureAt = Number(store.get('delayFailedAt', 0)) || 0;
  const MAX_SHORTCUT_VALUE_LENGTH = 100000;

  function decodeShortcutValue(value) {
    const source = String(value || '');
    if (source.length > MAX_SHORTCUT_VALUE_LENGTH) throw new Error('受取データが大きすぎます。');
    const b64 = source.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
    if (b64.length % 4 === 1) throw new Error('Base64データの形式が違います。');
    let bin;
    try { bin = atob(b64 + '='.repeat((4 - b64.length % 4) % 4)); }
    catch (err) { throw new Error('Base64形式が正しくありません。ショートカットの設定を確認してください。'); }
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }
  function plainOfficialText(input) {
    return String(input).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>').replace(/&quot;/gi, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/\s+/g, ' ');
  }
  function extractMinutes(text) {
    const matches = [...String(text).matchAll(/(\d{1,3})\s*分(?:程度)?(?:の)?\s*(?:遅れ|遅延)|(?:遅れ|遅延)(?:が|約)?\s*(\d{1,3})\s*分/g)];
    return matches.length ? Math.max(...matches.map((m) => Number(m[1] || m[2]))) : null;
  }
  function parseJrShortcut(raw) {
    const t = plainOfficialText(raw);
    const sections = [];
    let from = 0;
    while (true) {
      const start = t.indexOf('●', from);
      if (start < 0) break;
      const next = t.indexOf('●', start + 1);
      const section = t.slice(start, next < 0 ? start + 500 : Math.min(next, start + 500));
      if (/^●\s*鹿児島本線/.test(section)) sections.push(section);
      from = next < 0 ? t.length : next;
    }
    const areaAt = raw.indexOf('<nm>Fukuoka-Kitakyushu</nm>');
    const areaStart = areaAt < 0 ? -1 : raw.lastIndexOf('<aif ', areaAt);
    const areaHead = areaStart < 0 ? '' : raw.slice(areaStart, areaAt);
    const fukuoka = /<aif all="(\d+)">/.exec(areaHead);
    const normal = /<IDS2Web\b/.test(raw) ? !!(fukuoka && fukuoka[1] === '0') : /遅れ等の情報はありません|遅れの情報はありません|通常運行しています/.test(t);
    const mins = extractMinutes(sections.join(' '));
    if (normal) return 0;
    if (mins != null && /遅延|遅れ/.test(sections.join(' '))) return mins;
    return null;
  }
  function parseSubwayShortcut(raw) {
    const lineDelays = {};
    const t = plainOfficialText(raw);
    const rules = [['kuko', /空港線|空港・箱崎線/], ['hako', /箱崎線|空港・箱崎線/], ['nana', /七隈線/]];
    const normal = /通常運行しています|通常どおり運行/.test(t);
    for (const [id, pattern] of rules) {
      if (normal) lineDelays[id] = 0;
      else { const ix = t.search(pattern); if (ix >= 0) { const area = t.slice(Math.max(0, ix - 100), ix + 500), mins = extractMinutes(area); if (mins != null && /遅れ|遅延/.test(area)) lineDelays[id] = mins; } }
    }
    return { lineDelays, recognized: normal || Object.keys(lineDelays).length > 0 };
  }
  function receiveShortcutData() {
    const raw = location.hash.slice(1);
    if (!/(?:^|&)nnr=|(?:^|&)jr=|(?:^|&)subway=/.test(raw)) return;
    // URLSearchParams converts raw '+' to a space; preserve standard Base64 plus signs.
    const params = new URLSearchParams(raw.replace(/\+/g, '%2B'));
    history.replaceState(history.state, '', `${location.pathname}${location.search}`);
    const statuses = [];
    const receivedAt = new Date().toISOString();
    let nnr = null, nnrStamp = '';
    const duplicatedSources = ['nnr', 'jr', 'subway'].every((key) => params.has(key)) &&
      params.get('nnr') === params.get('jr') && params.get('jr') === params.get('subway');
    if (duplicatedSources) {
      statuses.push('西鉄: 同じ内容が3項目に渡され未反映', 'JR: 同じ内容が3項目に渡され未反映', '地下鉄: 同じ内容が3項目に渡され未反映');
    } else {
    if (params.has('nnr')) {
      try {
        const feed = E.parseNnrFeed(decodeShortcutValue(params.get('nnr')));
        nnr = E.matchNnrTrainDelays(feed.trains, serviceDay(new Date()).t, E.isHoliday(serviceDay(new Date()).day));
        nnrStamp = feed.sourceFetchedAt;
        E.mergeAutomaticLineDelays(state.delays, { nnr: 0 }, receivedAt);
        E.mergeAutomaticTripDelays(state.delays, nnr.delays, nnr.labels, receivedAt);
        E.mergeAutomaticTripDoors(state.delays, nnr.doors, receivedAt);
        statuses.push('西鉄: 反映');
      } catch (err) {
        statuses.push(`西鉄: 失敗 (${err.message || err})`);
      }
    } else {
      statuses.push('西鉄: 未受取');
    }
    if (params.has('jr')) {
      try {
        const delay = parseJrShortcut(decodeShortcutValue(params.get('jr')));
        if (delay == null) {
          statuses.push('JR: 分数を確認できず未反映');
        }
        else { E.mergeAutomaticLineDelays(state.delays, { jr: delay }, receivedAt); statuses.push(`JR: ${delay ? `${delay}分遅れ` : '通常'}`); }
      } catch (err) {
        statuses.push(`JR: 失敗 (${err.message || err})`);
      }
    } else {
      statuses.push('JR: 未受取');
    }
    if (params.has('subway')) {
      try {
        const result = parseSubwayShortcut(decodeShortcutValue(params.get('subway')));
        if (result.recognized) {
          E.mergeAutomaticLineDelays(state.delays, result.lineDelays, receivedAt);
          statuses.push('地下鉄: 反映');
        } else {
          statuses.push('地下鉄: 情報を判別できず未反映');
        }
      } catch (err) {
        statuses.push(`地下鉄: 失敗 (${err.message || err})`);
      }
    } else {
      statuses.push('地下鉄: 未受取');
    }
    }
    state.delays.autoFetchedAt = receivedAt;
    store.set('shortcutSourceStates', statuses.map((status) => ({ name: status.split(':')[0], status: status.slice(status.indexOf(':') + 1).trim(), at: new Date(receivedAt).toLocaleString('ja-JP'), atIso: receivedAt })));
    const failures = statuses.filter((status) => !status.endsWith(': 未受取') && /失敗|未反映|判別できず|確認できず/.test(status));
    const unmatched = nnr?.unmatched || 0;
    const receivedSummary = [];
    if (params.has('nnr')) receivedSummary.push(`西鉄の遅れ${Object.values(nnr?.delays || {}).filter(Boolean).length}本`);
    receivedSummary.push(...statuses.filter((s) => !s.startsWith('西鉄:') && !s.endsWith(': 未受取')).map((s) => s.replace(': ', ' ')));
    const failureDetails = [...failures, ...(unmatched ? [`西鉄${unmatched}本は便を照合できず未反映`] : [])];
    state.shortcutNotice = failureDetails.length
      ? `ショートカット: ${failureDetails.join(' / ')}。運行状況で確認してください。`
      : `ショートカット受取: ${receivedSummary.join(' / ')}`;
    state.shortcutNoticeDate = opDay();
    store.set('shortcutNotice', { date: opDay(), message: state.shortcutNotice });
    saveDelays(); renderStatus(); renderDelayBanners();
    $('#delay-updated').textContent = `ショートカットで受取: ${new Date().toLocaleString('ja-JP')}${nnrStamp ? ` / 西鉄在線データ生成: ${new Date(nnrStamp).toLocaleString('ja-JP')}` : ''}`;
    proxyStatus.textContent = `${statuses.join(' / ')}${unmatched ? ` / 一意に対応しなかった西鉄${unmatched}列車は未反映` : ''}`;
  }
  window.addEventListener('hashchange', receiveShortcutData);

  function validProxyUrl(value) {
    return /^https:\/\/script\.google\.com\/macros\/s\/[^/?#]+\/exec$/.test(String(value || ''));
  }

  function readProxyFromUrl() {
    const url = new URL(window.location.href);
    const queryHasProxy = url.searchParams.has('proxy');
    const queryProxy = url.searchParams.get('proxy');
    const rawHash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
    const hashParams = new URLSearchParams(rawHash);
    const hashHasProxy = hashParams.has('proxy');
    const hashProxy = hashParams.get('proxy');
    const supplied = queryHasProxy || hashHasProxy;
    if (!supplied) return { supplied: false, valid: false, value: '' };

    const value = queryHasProxy ? queryProxy : hashProxy;
    if (queryHasProxy) url.searchParams.delete('proxy');
    if (hashHasProxy) {
      const remainingHash = rawHash.split('&').filter((part) => {
        const rawKey = part.split('=', 1)[0];
        try { return decodeURIComponent(rawKey.replace(/\+/g, ' ')) !== 'proxy'; }
        catch (e) { return true; }
      });
      url.hash = remainingHash.length ? `#${remainingHash.join('&')}` : '';
    }
    history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);

    if (!validProxyUrl(value)) return { supplied: true, valid: false, value: '' };
    store.set('delayProxyUrl', value);
    proxyInput.value = value;
    return { supplied: true, valid: true, value };
  }

  function requestDelayUpdate(url, { force = false, quiet = false } = {}) {
    if (!validProxyUrl(url)) {
      if (!quiet) proxyStatus.textContent = 'GAS Webアプリの /exec URL を入力してください。';
      return Promise.resolve(false);
    }
    if (delayFetchPromise) return delayFetchPromise;
    const now = Date.now();
    if (!force && now - lastDelaySuccessAt < DELAY_REFRESH_MS) return Promise.resolve(false);
    if (!force && now - lastDelayFailureAt < DELAY_RETRY_MS) return Promise.resolve(false);

    if (!quiet) proxyStatus.textContent = '公式情報を確認しています…';
    const callback = `fknDelayCb${now}${Math.random().toString(36).slice(2)}`;
    const script = document.createElement('script');
    let timer = null;
    let finish;
    delayFetchPromise = new Promise((resolve) => { finish = resolve; });
    const cleanup = (ok) => {
      delete window[callback];
      script.remove();
      if (timer) clearTimeout(timer);
      delayFetchPromise = null;
      finish(ok);
    };
    const failed = (message) => {
      lastDelayFailureAt = Date.now();
      store.set('delayFailedAt', lastDelayFailureAt);
      const at = new Date().toISOString();
      store.set('shortcutSourceStates', ['西鉄', 'JR', '地下鉄'].map((name) => ({ name, status: 'GASから取得できず。前回の値を保持中', at: new Date(at).toLocaleString('ja-JP'), atIso: at })));
      proxyStatus.textContent = message;
      renderStatus(); renderDelayBanners();
      cleanup(false);
    };
    timer = setTimeout(() => failed('取得できませんでした。手入力を利用してください。'), 15000);
    window[callback] = (result) => {
      if (!result || !result.ok || !result.fetchedAt) {
        failed(result?.error || '取得できませんでした。手入力を利用してください。'); return;
      }
      const fetchedAt = result.fetchedAt;
      E.mergeAutomaticLineDelays(state.delays, result.lineDelays || {}, fetchedAt);
      const sd = serviceDay(new Date());
      const nnr = E.matchNnrTrainDelays(result.trains || [], sd.t, E.isHoliday(sd.day));
      E.mergeAutomaticTripDelays(state.delays, nnr.delays, nnr.labels, result.sources?.nnr?.sourceFetchedAt || fetchedAt);
      E.mergeAutomaticTripDoors(state.delays, nnr.doors, result.sources?.nnr?.sourceFetchedAt || fetchedAt);
      state.delays.autoFetchedAt = result.fetchedAt;
      const stamp = new Date(result.fetchedAt).toLocaleString('ja-JP');
      const nnrFetchedAt = result.sources?.nnr?.sourceFetchedAt;
      lastDelaySuccessAt = Date.now();
      lastDelayFailureAt = 0;
      store.set('delayUpdated', result.fetchedAt);
      store.set('delayFailedAt', 0);
      store.set('shortcutSourceStates', Object.entries(result.sources || {}).map(([name, source]) => ({
        name: name === 'nnr' ? '西鉄' : name === 'jr' ? 'JR' : name === 'subway' ? '地下鉄' : name,
        status: source.note || source.status || '取得情報なし', at: new Date(source.sourceFetchedAt || result.fetchedAt).toLocaleString('ja-JP'),
        atIso: source.sourceFetchedAt || result.fetchedAt,
      })));
      $('#delay-updated').textContent = `最終取得: ${stamp}${nnrFetchedAt ? ` / 西鉄在線データ生成: ${new Date(nnrFetchedAt).toLocaleString('ja-JP')}` : ''} (西鉄は一意に対応できた便、その他は路線単位で反映)`;
      saveDelays(); renderStatus();
      proxyStatus.textContent = `${result.message || '取得しました。'}${nnr.unmatched ? ` アプリの便に一意に対応しなかった西鉄${nnr.unmatched}列車は自動反映せず、必要なら手入力してください。` : ''}`;
      cleanup(true);
      if (state.screen === 'results' || state.screen === 'detail') runSearch(true);
    };
    script.onerror = () => failed('中継に接続できません。手入力を利用してください。');
    script.src = `${url}?callback=${encodeURIComponent(callback)}&t=${Date.now()}`;
    document.head.appendChild(script);
    return delayFetchPromise;
  }

  function refreshDelayIfDue(force = false) {
    const url = store.get('delayProxyUrl', '');
    if (!validProxyUrl(url)) return Promise.resolve(false);
    return requestDelayUpdate(url, { force, quiet: !force });
  }

  receiveShortcutData();
  const initialProxy = readProxyFromUrl();
  if (initialProxy.supplied && !initialProxy.valid) {
    proxyStatus.textContent = 'URLの形式が違います。GAS Webアプリの /exec URL を指定してください。';
  }

  $('#btn-delay-fetch').addEventListener('click', () => {
    const url = proxyInput.value.trim();
    if (!validProxyUrl(url)) {
      proxyStatus.textContent = 'GAS Webアプリの /exec URL を入力してください。'; return;
    }
    store.set('delayProxyUrl', url);
    requestDelayUpdate(url, { force: true });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshDelayIfDue();
  });

  // ---- 駅の時刻表 ----
  const TYPE_MARK = { 特急: '特', 急行: '急', 快速: '快', 区間快速: '区' };
  function renderStation() {
    if (!state.stationDay) state.stationDay = E.isHoliday(serviceDay(new Date()).day) ? 'holiday' : 'weekday';
    document.querySelectorAll('#station-day button').forEach((b) => b.classList.toggle('on', b.dataset.day === state.stationDay));
    const net = netFor(state.stationDay === 'holiday', false);
    const groups = E.stationTimetable(net, state.station);
    const nowH = new Date().getHours();
    $('#station-body').innerHTML = groups.map((g) => {
      const hours = new Map();
      for (const d of g.deps) { const h = Math.floor(d.time / 60); if (!hours.has(h)) hours.set(h, []); hours.get(h).push(d); }
      const rows = [...hours].map(([h, ds]) => `<div class="tt-row${h % 24 === nowH ? ' now' : ''}"><div class="tt-h">${h % 24}</div><div class="tt-m">${
        ds.map((d) => `<span title="${esc(d.type)} ${esc(d.headsign)}行">${pad(d.time % 60)}${TYPE_MARK[d.type] ? `<sup style="color:${g.line.color}">${TYPE_MARK[d.type]}</sup>` : ''}<small>${esc(d.headsign.slice(0, 2))}</small></span>`).join('')
      }</div></div>`).join('');
      const marks = [...new Set(g.deps.map((d) => d.type))].filter((t) => TYPE_MARK[t]).map((t) => `${TYPE_MARK[t]}=${t}`).join(' ');
      return `<section class="tt"><div class="tt-head">${badge(g.line)}<div><b>${esc(g.direction)}</b><small>${esc(g.line.name)} ${esc(g.stop.name)}駅</small></div></div>${rows}<div class="tt-legend">${
        marks ? esc(marks) + ' 印のないものは普通。' : ''}小さい字は行先の頭2文字</div></section>`;
    }).join('') || '<p class="empty">この駅に止まる列車がありません。</p>';
  }
  $('#station-day').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.stationDay = b.dataset.day; renderStation();
  });

  // ---- もっと見る ----
  function renderLists() {
    $('#line-list').innerHTML = D.LINES.map((l) => `<li>${badge(l)}<div class="grow"><b>${esc(l.name)}</b><small>${esc(l.stations[0][0])} 〜 ${esc(l.stations[l.stations.length - 1][0])}(${l.stations.length}駅)</small></div></li>`).join('');
    const s = D.meta.sources;
    $('#source-list').innerHTML = [['西鉄', s.nnr], ['JR', s.jr], ['地下鉄', s.subway], ['運賃のキロ', s.km], ['駅名の読み', s.yomi]]
      .map(([k, v]) => `<li><b>${esc(k)}</b> ${esc(v)}</li>`).join('') + `<li>取得日 ${esc(D.meta.built)}</li>`;
    $('#data-chip').textContent = `時刻表 ${D.meta.built.slice(5).replace('-', '/')} 取得`;
    $('#data-note').textContent = `時刻表は ${D.meta.built} に各社の公式サイトから取得。JRの特急・新幹線、臨時ダイヤは入っていません。`;
  }
  function renderDayMode() {
    document.querySelectorAll('#day-mode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.dayMode));
  }
  $('#day-mode').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.dayMode = b.dataset.mode; store.set('dayMode', state.dayMode); renderDayMode(); updateDayNote();
    toast('ダイヤの選び方を変更しました');
  });
  $('#btn-clear').addEventListener('click', () => { state.recent = []; store.set('recent', []); renderRecent(); toast('検索履歴を消しました'); });

  // ---- 起動 ----
  setNow(); renderOD(); renderTimeMode(); renderRecent(); renderLists(); renderDayMode(); renderDelayBanners();
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  history.replaceState({ screen: 'search' }, '');
  show('search', false);
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => { /* 使えない環境では何もしない */ });
  }
  refreshDelayIfDue(initialProxy.valid);
  // 見本: 起動直後から検索結果を見せる(#demo のとき)
  if (location.hash === '#demo') runSearch();
})();
