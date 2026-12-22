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
    if (!d || d.date !== opDay()) return { date: opDay(), line: {}, autoLine: {}, autoTrip: {}, autoTripLabel: {}, trip: {}, tripLabel: {} };
    if (!d.autoLine) d.autoLine = {};
    if (!d.autoTrip) d.autoTrip = {};
    if (!d.autoTripLabel) d.autoTripLabel = {};
    return d;
  }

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
    all: [], shown: 0, sort: 'all', t0: 0, date: null, net: null, current: null,
  };

  const hasDelays = () => Object.values(state.delays.line).some(Boolean) || Object.values(state.delays.autoLine || {}).some(Boolean) || Object.keys(state.delays.trip).length > 0 || Object.keys(state.delays.autoTrip || {}).length > 0;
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
  }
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
  function delaySummary() {
    const parts = [];
    for (const line of D.LINES) { const m = state.delays.line[line.id] ?? state.delays.autoLine?.[line.id]; if (m) parts.push(`${line.short} ${m}分`); }
    const n = Object.keys(state.delays.trip).length;
    if (n) parts.push(`列車${n}本`);
    const autoN = Object.keys(state.delays.autoTrip || {}).length;
    if (autoN) parts.push(`西鉄自動 ${autoN}本`);
    return parts.length ? `遅れを反映中: ${parts.join('・')}` : '';
  }
  function renderDelayBanners() {
    const s = delaySummary();
    $('#delay-banner').hidden = !s;
    $('#delay-banner').textContent = s ? `${s}(変える)` : '';
    $('#delay-banner-search').hidden = !s;
    $('#delay-banner-search').textContent = s ? `${s}。運行状況のタブで変えられます。` : '';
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

  // 柱の中身(乗車区間・乗換駅・乗換回数)
  function pillContent(net, j) {
    const parts = [];
    const legs = j.legs;
    for (let i = 0; i < legs.length; i++) {
      const l = legs[i];
      if (l.type === 'ride') {
        const line = lineOf(net, l.route);
        const type = infoOf(net, l).type;
        const dl = legDelay(net, l);
        parts.push(`<div class="seg" style="flex:${Math.max(l.arr - l.dep, 1)} 0 auto">${badge(line)}${
          type !== '普通' ? `<span class="seg-type" style="color:${line.color}">${esc(type)}</span>` : ''
        }${dl ? `<span class="seg-late">+${dl}分</span>` : ''}<i class="seg-bar" style="background:${line.color}"></i></div>`);
        // 次の乗車までの乗換(徒歩・待ち時間を含む)
        let k = i + 1;
        while (k < legs.length && legs[k].type === 'walk') k++;
        if (k < legs.length) {
          const wait = legs[k].dep - l.arr;
          parts.push(`<div class="xfer" style="flex:${Math.max(wait, 1)} 0 auto"><span class="xfer-name">${esc(net.stops[l.to].name)}</span><i class="xfer-gap"></i></div>`);
          i = k - 1;
        }
      } else {
        parts.push(`<div class="xfer" style="flex:${l.dur} 0 auto"><span class="walk-mark">徒歩</span><i class="xfer-gap"></i></div>`);
      }
    }
    parts.push(`<div class="count">乗換<b>${j.transfers}回</b></div>`);
    return parts.join('');
  }

  function renderResults() {
    const net = state.net;
    const list = state.all.slice(0, state.shown).sort(SORTS[state.sort]);
    const inner = $('#tl-inner');
    $('#tl-empty').hidden = !!list.length;
    $('#tl-wrap').hidden = !list.length;
    if (!list.length) {
      $('#tl-empty').textContent = state.arriveBy
        ? 'この時刻までに着く経路が見つかりません(3時間半前までに出る経路を探しています)。時刻を変えて検索してください。'
        : 'この時刻から2時間以内に出る経路が見つかりません。終電後か始発前の可能性があります。時刻を変えて検索してください。';
      return;
    }
    tagList(list);

    // 柱の中身(路線マーク・乗換駅名)が入る最低の高さ
    const minHeight = (j) => {
      const rides = j.legs.filter((l) => l.type === 'ride').length;
      const walks = j.legs.filter((l) => l.type === 'walk').length;
      return rides * 56 + j.transfers * 34 + walks * 18 + 80;
    };
    // 1分あたりの高さ(px)。全部の柱に同じ値を使い、同じ時刻の発着が同じ高さにそろうようにする。
    // どの柱も中身が入る値まで大きくする(短い経路の中身が入らないときは、ほかの柱も同じ割合で伸ばす)
    const minDur = Math.max(5, Math.min(...list.map((j) => j.dur)));
    const need = Math.max(...list.map((j) => minHeight(j) / Math.max(j.dur, 1)));
    const ppm = Math.max(3, 160 / minDur, need);
    const topT = Math.min(state.arriveBy ? Infinity : state.t0, ...list.map((j) => j.dep));
    const HEAD = 64, COL = 72, GAP = 8, LEFT = 48;
    const y = (t) => HEAD + (t - topT) * ppm;
    const offset = state.arriveBy ? COL + GAP : 0;            // 到着指定のときは左端に「さらに前」の列

    let maxBottom = 0;
    const cols = list.map((j, i) => {
      const top = y(j.dep);
      const h = Math.max((j.arr - j.dep) * ppm, minHeight(j));
      maxBottom = Math.max(maxBottom, top + h);
      const x = LEFT + offset + i * (COL + GAP);
      const late = j.legs.some((l) => legDelay(net, l)) ? ' late' : '';
      return `<button type="button" class="col" data-key="${esc(j.key)}" style="left:${x}px" aria-label="${E.fmt(j.dep)}発 ${E.fmt(j.arr)}着 ${j.dur}分 乗換${j.transfers}回 ${j.fare}円 乗車${j.ride}分">
        <div class="col-head" style="top:${top - 44}px"><span class="dur num">${j.dur}分</span><time class="time-dep">${E.fmt(j.dep)}</time></div>
        <div class="pill" style="top:${top}px;height:${h}px">${pillContent(net, j)}</div>
        <div class="col-foot" style="top:${top + h + 6}px"><time class="time-arr${late}">${E.fmt(j.arr)}</time><span class="fare">${j.fare.toLocaleString()}円</span>
          <span class="tags">${j.tags.map((t) => `<i class="tag tag-${t}">${t}</i>`).join('')}</span></div>
      </button>`;
    });
    const n = list.length;
    const width = LEFT + offset + n * (COL + GAP) + COL + LEFT;
    const height = maxBottom + 90;
    const moreX = LEFT + offset + n * (COL + GAP);
    let grid = '';
    for (let h = Math.ceil(topT / 60) * 60; HEAD + (h - topT) * ppm < height - 90; h += 60) {
      grid += `<i class="tl-hour" style="top:${y(h)}px;width:${width}px"></i>`;
    }
    inner.style.width = width + 'px';
    inner.style.height = height + 'px';
    const lineY = state.arriveBy ? y(state.t0) + 30 : y(state.t0) - 54;
    inner.innerHTML = grid +
      `<i class="tl-now" style="top:${lineY}px;width:${width}px"></i>` +
      cols.join('') +
      (state.arriveBy
        ? `<div class="more-col" style="left:${LEFT}px;top:${HEAD}px;height:${Math.max(200, maxBottom - HEAD)}px"><button type="button" id="btn-earlier">さらに前の経路</button></div>`
        : `<div class="more-col" style="left:${moreX}px;top:${HEAD}px;height:${Math.max(200, maxBottom - HEAD)}px"><button type="button" id="btn-more">さらに後の経路</button></div>`);
    $('#tl-wrap').querySelector('.tl-now-label')?.remove();
    $('#tl-wrap').insertAdjacentHTML('beforeend', `<span class="tl-now-label" style="top:${lineY - 10}px">${E.fmt(state.t0)}${state.arriveBy ? 'まで' : ''}</span>`);
    $('#btn-more')?.addEventListener('click', loadMore);
    $('#btn-earlier')?.addEventListener('click', loadEarlier);
    updateArrows();
  }

  $('#tl-inner').addEventListener('click', (e) => {
    const col = e.target.closest('.col'); if (!col) return;
    const j = state.all.find((x) => x.key === col.dataset.key);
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
    const rows = [];
    const stopRow = (time, stop, label) =>
      `<li class="stop-row"><time>${time != null ? E.fmt(time) : ''}</time><i class="nd"></i><span class="stop-name">${esc(stop.name)}<small>${esc(label || '')}</small></span></li>`;

    j.legs.forEach((l, i) => {
      const prev = j.legs[i - 1];
      if (l.type === 'ride') {
        const route = net.routes[l.route];
        const info = infoOf(net, l);
        const line = lineOf(net, l.route);
        if (!prev || prev.type !== 'ride' || prev.to !== l.from) rows.push(stopRow(l.dep, net.stops[l.from], `${E.fmt(l.dep)} 発`));
        else rows.push(stopRow(l.dep, net.stops[l.from], `${E.fmt(prev.arr)} 着 / ${E.fmt(l.dep)} 発`));
        const mids = [];
        for (let p = l.fromPos + 1; p < l.toPos; p++) mids.push(`<span class="num">${E.fmt(route.dep[l.trip][p])}</span><span>${esc(net.stops[route.stops[p]].name)}</span>`);
        const cur = state.delays.trip[info.id];
        const opts = DELAY_STEPS.map((m) => `<option value="${m}"${(cur ?? -1) === m ? ' selected' : ''}>${m ? m + '分遅れ' : '遅れなし'}</option>`).join('');
        rows.push(`<li class="leg-row"><span></span><i class="lr" style="background:${line.color}"></i><div class="leg-body">
          <div class="leg-head">${badge(line)}<div><div class="leg-name">${esc(line.name)}</div><div class="leg-sub">${esc(info.type)} ${esc(info.headsign)}行${info.delay ? ` <b class="late-text">${info.delay}分遅れで計算</b>` : ''}</div></div></div>
          <div class="leg-sub">${l.toPos - l.fromPos}駅 ・ ${l.arr - l.dep}分</div>
          ${line.id === 'nnr' ? posLink('西鉄の走行位置を見る') : ''}
          ${mids.length ? `<button type="button" class="mid-toggle" data-mid="${i}">途中の駅(${mids.length})</button><div class="mids" id="mid-${i}" hidden>${mids.join('')}</div>` : ''}
          <label class="trip-delay">この列車の遅れ <select data-trip="${esc(info.id)}" data-label="${esc(`${E.fmt(l.dep - (info.delay || 0))} ${net.stops[l.from].name}発 ${line.short} ${info.type} ${info.headsign}行`)}"><option value="">${cur == null ? '路線の設定のまま' : '列車の指定を外す'}</option>${opts}</select></label>
        </div></li>`);
        const next = j.legs[i + 1];
        if (!next || next.type !== 'ride' || next.from !== l.to) rows.push(stopRow(l.arr, net.stops[l.to], `${E.fmt(l.arr)} 着`));
      } else {
        if (!prev) rows.push(stopRow(l.dep, net.stops[l.from], '出発'));
        const next = j.legs[i + 1];
        const wait = next && next.type === 'ride' ? next.dep - l.arr : 0;
        rows.push(`<li class="leg-row"><span></span><i class="lr walk"></i><div class="leg-body"><div class="leg-name">徒歩 ${l.dur}分</div>${
          wait > 0 ? `<div class="leg-sub">乗換の待ち時間 ${wait}分</div>` : ''}</div></li>`);
        if (!next) rows.push(stopRow(l.arr, net.stops[l.to], '到着'));
      }
    });

    $('#detail-body').innerHTML = `
      <section class="sum">
        <div class="sum-time">${E.fmt(j.dep)}<span>→</span>${E.fmt(j.arr)}</div>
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
    $('#status-list').innerHTML = D.LINES.map((l) => {
      const auto = state.delays.autoLine?.[l.id];
      const m = state.delays.line[l.id] ?? auto ?? 0;
      return `<li>${badge(l)}<div class="grow"><b>${esc(l.name)}</b><small>${m ? `${m}分遅れで計算中${auto != null && state.delays.line[l.id] == null ? ' (自動)' : ''}` : '遅れなし'}</small>${l.id === 'nnr' ? posLink('走行位置') : ''}</div>
        <div class="stepper" data-line="${l.id}"><button type="button" data-d="-5" aria-label="${esc(l.short)}の遅れを5分減らす"${m ? '' : ' disabled'}>−</button><span class="num">${m}分</span><button type="button" data-d="5" aria-label="${esc(l.short)}の遅れを5分増やす">＋</button></div></li>`;
    }).join('');
    const trips = Object.keys(state.delays.trip);
    const manualTripHtml = trips.map((id) =>
      `<li><div class="grow"><b>${esc(state.delays.tripLabel[id] || id)}</b><small>${state.delays.trip[id]}分遅れで計算中</small></div><button type="button" class="ghost-btn" data-untrip="${esc(id)}">外す</button></li>`).join('');
    const autoTrips = Object.keys(state.delays.autoTrip || {});
    const autoTripHtml = autoTrips.map((id) =>
      `<li><div class="grow"><b>${esc(state.delays.autoTripLabel?.[id] || id)}</b><small>${state.delays.autoTrip[id]}分遅れで計算中 (西鉄から自動取得)</small></div></li>`).join('');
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
    state.delays = { date: opDay(), line: {}, autoLine: {}, autoTrip: {}, autoTripLabel: {}, trip: {}, tripLabel: {} };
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
    const bin = atob(b64 + '='.repeat((4 - b64.length % 4) % 4));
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
    let nnr = null, nnrStamp = '';
    if (params.has('nnr')) {
      try {
        const feed = E.parseNnrFeed(decodeShortcutValue(params.get('nnr')));
        nnr = E.matchNnrTrainDelays(feed.trains, serviceDay(new Date()).t, E.isHoliday(serviceDay(new Date()).day));
        nnrStamp = feed.sourceFetchedAt;
        state.delays.autoLine.nnr = 0;
        state.delays.autoTrip = nnr.delays;
        state.delays.autoTripLabel = nnr.labels;
        statuses.push('西鉄: 反映');
      } catch (err) {
        E.clearAutomaticDelaySource(state.delays, 'nnr');
        statuses.push(`西鉄: 失敗 (${err.message || err})`);
      }
    } else {
      E.clearAutomaticDelaySource(state.delays, 'nnr');
      statuses.push('西鉄: 未受取');
    }
    if (params.has('jr')) {
      try {
        const delay = parseJrShortcut(decodeShortcutValue(params.get('jr')));
        if (delay == null) {
          E.clearAutomaticDelaySource(state.delays, 'jr');
          statuses.push('JR: 分数を確認できず未反映');
        }
        else { state.delays.autoLine.jr = delay; statuses.push(`JR: ${delay ? `${delay}分遅れ` : '通常'}`); }
      } catch (err) {
        E.clearAutomaticDelaySource(state.delays, 'jr');
        statuses.push(`JR: 失敗 (${err.message || err})`);
      }
    } else {
      E.clearAutomaticDelaySource(state.delays, 'jr');
      statuses.push('JR: 未受取');
    }
    if (params.has('subway')) {
      try {
        const result = parseSubwayShortcut(decodeShortcutValue(params.get('subway')));
        if (result.recognized) {
          E.clearAutomaticDelaySource(state.delays, 'subway');
          Object.assign(state.delays.autoLine, result.lineDelays);
          statuses.push('地下鉄: 反映');
        } else {
          E.clearAutomaticDelaySource(state.delays, 'subway');
          statuses.push('地下鉄: 情報を判別できず未反映');
        }
      } catch (err) {
        E.clearAutomaticDelaySource(state.delays, 'subway');
        statuses.push(`地下鉄: 失敗 (${err.message || err})`);
      }
    } else {
      E.clearAutomaticDelaySource(state.delays, 'subway');
      statuses.push('地下鉄: 未受取');
    }
    state.delays.autoFetchedAt = new Date().toISOString();
    saveDelays(); renderStatus(); renderDelayBanners();
    $('#delay-updated').textContent = `ショートカットで受取: ${new Date().toLocaleString('ja-JP')}${nnrStamp ? ` / 西鉄在線データ生成: ${new Date(nnrStamp).toLocaleString('ja-JP')}` : ''}`;
    proxyStatus.textContent = `${statuses.join(' / ')}${nnr?.unmatched ? ` / 一意に対応しなかった西鉄${nnr.unmatched}列車は未反映` : ''}`;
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
      proxyStatus.textContent = message;
      cleanup(false);
    };
    timer = setTimeout(() => failed('取得できませんでした。手入力を利用してください。'), 15000);
    window[callback] = (result) => {
      if (!result || !result.ok || !result.fetchedAt) {
        failed(result?.error || '取得できませんでした。手入力を利用してください。'); return;
      }
      state.delays.autoLine = result.lineDelays || {};
      const sd = serviceDay(new Date());
      const nnr = E.matchNnrTrainDelays(result.trains || [], sd.t, E.isHoliday(sd.day));
      state.delays.autoTrip = nnr.delays;
      state.delays.autoTripLabel = nnr.labels;
      state.delays.autoFetchedAt = result.fetchedAt;
      const stamp = new Date(result.fetchedAt).toLocaleString('ja-JP');
      const nnrFetchedAt = result.sources?.nnr?.sourceFetchedAt;
      lastDelaySuccessAt = Date.now();
      lastDelayFailureAt = 0;
      store.set('delayUpdated', result.fetchedAt);
      store.set('delayFailedAt', 0);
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
