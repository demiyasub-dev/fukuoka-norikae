// 福岡乗換 経路探索エンジン(時刻表データの展開・遅れの反映・RAPTOR法による探索・運賃計算)
(function (root) {
  'use strict';
  const D = root.TRANSIT_DATA;

  const toMin = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
  const fmt = (m) => { m = Math.round(m); return `${Math.floor(m / 60) % 24}:${String(((m % 60) + 60) % 60).padStart(2, '0')}`; };

  // 祝日(土日以外で土休日ダイヤになる日)
  const HOLIDAYS = new Set([
    '2026-01-01', '2026-01-12', '2026-02-11', '2026-02-23', '2026-03-20', '2026-04-29', '2026-05-04', '2026-05-05', '2026-05-06',
    '2026-07-20', '2026-08-11', '2026-09-21', '2026-09-22', '2026-09-23', '2026-10-12', '2026-11-03', '2026-11-23',
    '2027-01-01', '2027-01-11', '2027-02-11', '2027-02-23', '2027-03-22', '2027-04-29', '2027-05-03', '2027-05-04', '2027-05-05',
    '2027-07-19', '2027-08-11', '2027-09-20', '2027-09-23', '2027-10-11', '2027-11-03', '2027-11-23',
  ]);
  function isHoliday(date) {
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    return date.getDay() === 0 || date.getDay() === 6 || HOLIDAYS.has(key);
  }

  // ---- 駅 ----
  const STOPS = [];            // {id, name, place, line, km, pos}
  const STOP_INDEX = new Map();
  const LINE_BY_ID = new Map();
  for (const line of D.LINES) {
    LINE_BY_ID.set(line.id, line);
    line.stations.forEach(([name, km, place], pos) => {
      const id = `${line.id}:${name}`;
      STOP_INDEX.set(id, STOPS.length);
      STOPS.push({ id, name, place: place || name, line: line.id, km, pos });
    });
  }
  const BY_PLACE = new Map();
  STOPS.forEach((s, i) => { if (!BY_PLACE.has(s.place)) BY_PLACE.set(s.place, []); BY_PLACE.get(s.place).push(i); });

  // 乗換・徒歩連絡
  const FOOTPATHS = STOPS.map(() => []);
  (function () {
    const walk = new Map();
    const add = (a, b, m) => { walk.set(`${a}|${b}`, m); walk.set(`${b}|${a}`, m); };
    for (const list of BY_PLACE.values()) for (const a of list) for (const b of list) if (a < b) add(a, b, D.TRANSFER_MIN);
    for (const [a, b, m] of D.WALKS) {
      const ia = STOP_INDEX.get(a), ib = STOP_INDEX.get(b);
      if (ia === undefined || ib === undefined) throw new Error(`WALKS の駅が見つからない: ${a} / ${b}`);
      add(ia, ib, m);
    }
    for (const [key, m] of walk) { const [a, b] = key.split('|').map(Number); FOOTPATHS[a].push({ to: b, dur: m }); }
  })();

  // ---- 列車(データの文字列を展開) ----
  const TRIPS = {};
  for (const day of ['weekday', 'holiday']) {
    TRIPS[day] = D.TRIPS[day].map(([li, ti, hi, start, code], k) => {
      const stops = [], arr = [], dep = [];
      let t = start;
      for (let p = 0; p < code.length; p += 3) {
        t += code.charCodeAt(p + 1) - D.OFF;
        stops.push(code.charCodeAt(p) - D.OFF);
        arr.push(t);
        t += code.charCodeAt(p + 2) - D.OFF;
        dep.push(t);
      }
      return { id: `${day}:${k}`, line: D.LINES[li].id, type: D.TYPES[ti], headsign: D.HEADS[hi], stops, arr, dep };
    });
  }

  // ---- ネットワーク(遅れを反映した時刻で、同じ停車駅の列車を系統にまとめる) ----
  //   手入力の列車 > 手入力の路線 > 自動の列車 > 自動の路線
  function delaySourceOf(trip, delays) {
    if (!delays) return '';
    if (delays.trip && delays.trip[trip.id] != null) return 'trip';
    if (delays.line && delays.line[trip.line] != null) return 'line';
    if (delays.autoTrip && delays.autoTrip[trip.id] != null) return 'autoTrip';
    if (delays.autoLine && delays.autoLine[trip.line] != null) return 'autoLine';
    return '';
  }
  function delayOf(trip, delays) {
    const source = delaySourceOf(trip, delays);
    if (source === 'trip') return delays.trip[trip.id];
    if (source === 'line') return delays.line[trip.line];
    if (source === 'autoTrip') return delays.autoTrip[trip.id];
    if (source === 'autoLine') return delays.autoLine[trip.line] || 0;
    return 0;
  }
  // Compare corresponding rows from searches made with the same request.
  function baselineJourneyAtRank(actualJourneys, baselineJourneys, selectedKey) {
    const rank = actualJourneys.findIndex((journey) => journey.key === selectedKey);
    return rank >= 0 ? (baselineJourneys[rank] || null) : null;
  }
  function isTopRankedJourney(orderedJourneys, selectedKey) {
    return !!orderedJourneys.length && orderedJourneys[0].key === selectedKey;
  }
  function finalRideDelay(rides) {
    for (let i = rides.length - 1; i >= 0; i--) {
      if (rides[i] && rides[i].delay != null) return Math.max(0, Number(rides[i].delay) || 0);
    }
    return 0;
  }
  function countAutomaticTripFreshness(delays, isPrevious) {
    let current = 0, previous = 0;
    for (const [id, delay] of Object.entries(delays.autoTrip || {})) {
      if (!delay) continue;
      if (isPrevious(id, delays.autoTripUpdatedAt?.[id])) previous++;
      else current++;
    }
    return { current, previous };
  }
  function estimatedTripArrival(trip, delay = 0) {
    if (!trip || !Array.isArray(trip.arr) || !trip.arr.length) return null;
    return trip.arr[trip.arr.length - 1] + Math.max(0, Number(delay) || 0);
  }
  function tripArrivalHasPassed(trip, delay, now) {
    const arrival = estimatedTripArrival(trip, delay);
    return arrival != null && arrival < now;
  }
  // Fukuoka City Subway FY2025 business overview: https://subway.city.fukuoka.lg.jp/subway/about/pdf/subway_all.pdf
  // Airport/Hakozaki line stock listed there has 4 doors per side; Nanakuma line stock has 3.
  function fixedDoorCount(lineId) {
    return ({ kuko: 4, hako: 4, nana: 3 })[lineId] || null;
  }
  function missedTransferIndex(actualRides, baselineRides) {
    let common = 0;
    while (common < baselineRides.length && common < actualRides.length && baselineRides[common].id === actualRides[common].id) common++;
    return common > 0 && common < baselineRides.length && common < actualRides.length ? common : -1;
  }

  function buildNetwork(holiday, delays) {
    const day = holiday ? 'holiday' : 'weekday';
    const groups = new Map();
    for (const trip of TRIPS[day]) {
      const key = trip.stops.join(',');
      if (!groups.has(key)) groups.set(key, []);
      const d = delayOf(trip, delays);
      groups.get(key).push({ trip, delay: d, arr: d ? trip.arr.map((x) => x + d) : trip.arr, dep: d ? trip.dep.map((x) => x + d) : trip.dep });
    }
    // RAPTOR は系統内で追い越しが無い前提なので、追い越しがあれば別の系統に分ける
    const routes = [];
    for (const list of groups.values()) {
      list.sort((a, b) => a.dep[0] - b.dep[0]);
      const buckets = [];
      for (const t of list) {
        let b = buckets.find((bk) => { const last = bk[bk.length - 1]; return t.dep.every((x, i) => x >= last.dep[i] && t.arr[i] >= last.arr[i]); });
        if (!b) { b = []; buckets.push(b); }
        b.push(t);
      }
      for (const b of buckets) {
        routes.push({
          idx: routes.length, line: b[0].trip.line, stops: b[0].trip.stops,
          arr: b.map((t) => t.arr), dep: b.map((t) => t.dep), info: b.map((t) => ({ id: t.trip.id, type: t.trip.type, headsign: t.trip.headsign, delay: t.delay })),
        });
      }
    }
    const stopRoutes = STOPS.map(() => []);
    for (const r of routes) r.stops.forEach((s, pos) => { if (pos < r.stops.length - 1) stopRoutes[s].push({ r: r.idx, pos }); });
    return { day, holiday, delays, stops: STOPS, stopIndex: STOP_INDEX, footpaths: FOOTPATHS, routes, stopRoutes, byPlace: BY_PLACE, lineById: LINE_BY_ID };
  }

  // 西鉄在線APIの列車を時刻表の便へ結びつける。行先・種別・在線駅・遅延補正後の
  // 到着時刻が合い、最良候補が十分離れている場合だけ自動便遅れにする。
  function matchNnrTrainDelays(liveTrains, now, holiday) {
    const delays = {}, labels = {}, doors = {}, ambiguousDoors = new Set();
    let unmatched = 0;
    const line = LINE_BY_ID.get('nnr');
    const trips = TRIPS[holiday ? 'holiday' : 'weekday'];
    for (const live of (Array.isArray(liveTrains) ? liveTrains : [])) {
      const delay = Number(live.delay);
      const m = String(live.stationNumber || '').match(/^T(\d+)$/);
      const stationNo = m ? Number(m[1]) : 0;
      const stationName = line && stationNo > 0 && stationNo <= line.stations.length ? line.stations[stationNo - 1][0] : '';
      const stopIndex = stationName ? STOP_INDEX.get(`nnr:${stationName}`) : undefined;
      if (!Number.isFinite(delay) || delay < 0 || stopIndex === undefined || !live.trainType || !live.destStationName) { if (delay > 0) unmatched++; continue; }
      const candidates = trips.filter((trip) => trip.line === 'nnr' && trip.type === live.trainType && trip.headsign === live.destStationName)
        .map((trip) => {
          const pos = trip.stops.indexOf(stopIndex);
          return pos < 0 ? null : { trip, delta: Math.abs(trip.arr[pos] + delay - now) };
        }).filter((candidate) => candidate && candidate.delta <= 12).sort((a, b) => a.delta - b.delta);
      if (!candidates.length || (candidates.length > 1 && candidates[1].delta - candidates[0].delta < 4)) { if (delay > 0) unmatched++; continue; }
      const trip = candidates[0].trip;
      delays[trip.id] = Math.max(delays[trip.id] || 0, delay);
      labels[trip.id] = `${fmt(trip.dep[0])} ${trip.type} ${trip.headsign}行`;
      const cars = Number(live.cars), doorsOfCar = Number(live.doors);
      if (Number.isInteger(cars) && cars > 0 && Number.isInteger(doorsOfCar) && doorsOfCar > 0) {
        const value = { cars, doors: doorsOfCar };
        if (doors[trip.id] && (doors[trip.id].cars !== cars || doors[trip.id].doors !== doorsOfCar)) ambiguousDoors.add(trip.id);
        else doors[trip.id] = value;
      }
    }
    for (const id of ambiguousDoors) delete doors[id];
    return { delays, labels, doors, unmatched };
  }

  // 系統の pos 番目の駅を time 以降に出る最初の列車
  function earliestTrip(route, pos, time) {
    const dep = route.dep;
    let lo = 0, hi = dep.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (dep[mid][pos] < time) lo = mid + 1; else hi = mid; }
    return lo < dep.length ? lo : -1;
  }

  // ---- RAPTOR(乗換回数ごとの最速到着) ----
  function raptor(net, originStops, t0, destStops, allowLine, maxRounds) {
    const S = net.stops.length;
    const best = new Float64Array(S).fill(Infinity);
    const bestRound = new Int8Array(S).fill(-1);
    const labels = [new Map()];
    const isDest = new Uint8Array(S);
    for (const s of destStops) isDest[s] = 1;
    let target = Infinity;

    let marked = new Set();
    for (const s of originStops) {
      labels[0].set(s, { time: t0, parent: null });
      best[s] = t0; bestRound[s] = 0; marked.add(s);
    }
    for (const s of originStops) {
      for (const f of net.footpaths[s]) {
        const t = t0 + f.dur;
        if (t < best[f.to]) {
          labels[0].set(f.to, { time: t, parent: { type: 'walk', from: s, dur: f.dur } });
          best[f.to] = t; bestRound[f.to] = 0; marked.add(f.to);
        }
      }
    }

    for (let k = 1; k <= maxRounds && marked.size; k++) {
      const prevBest = Float64Array.from(best);
      const prevRound = Int8Array.from(bestRound);
      const lab = new Map();
      labels.push(lab);
      const queue = new Map();
      for (const s of marked) {
        for (const { r, pos } of net.stopRoutes[s]) {
          if (!allowLine(net.routes[r].line)) continue;
          const q = queue.get(r);
          if (q === undefined || pos < q) queue.set(r, pos);
        }
      }
      const rideMarked = [];
      for (const [r, p0] of queue) {
        const route = net.routes[r];
        let trip = -1, boardPos = -1, boardStop = -1, boardRound = -1;
        for (let i = p0; i < route.stops.length; i++) {
          const s = route.stops[i];
          if (trip >= 0) {
            const arr = route.arr[trip][i];
            if (arr < best[s] && arr < target) {
              lab.set(s, { time: arr, parent: { type: 'ride', route: r, trip, from: boardPos, to: i, boardStop, boardRound } });
              best[s] = arr; bestRound[s] = k; rideMarked.push(s);
              if (isDest[s]) target = Math.min(target, arr);
            }
          }
          if (prevRound[s] >= 0 && i < route.stops.length - 1) {
            const pl = labels[prevRound[s]].get(s);
            // 同じ駅で別の列車に乗り継ぐときは最低1分
            const ready = prevBest[s] + (pl.parent && pl.parent.type === 'ride' ? 1 : 0);
            if (trip < 0 || ready <= route.dep[trip][i]) {
              const t = earliestTrip(route, i, ready);
              // 同じ列車にもっと後ろの駅から乗れるなら、そちらで乗る(例: 大牟田まで行かず新栄町で乗り換える。乗車時間と運賃が短く済む)
              if (t >= 0 && (trip < 0 || t <= trip)) { trip = t; boardPos = i; boardStop = s; boardRound = prevRound[s]; }
            }
          }
        }
      }
      const next = new Set(rideMarked);
      for (const s of rideMarked) {
        const ts = best[s];
        for (const f of net.footpaths[s]) {
          const t = ts + f.dur;
          if (t < best[f.to] && t < target) {
            lab.set(f.to, { time: t, parent: { type: 'walk', from: s, dur: f.dur } });
            best[f.to] = t; bestRound[f.to] = k; next.add(f.to);
            if (isDest[f.to]) target = Math.min(target, t);
          }
        }
      }
      marked = next;
    }

    const journeys = [];
    for (let k = 1; k < labels.length; k++) {
      let bestS = -1, bestT = Infinity;
      for (const s of destStops) { const l = labels[k].get(s); if (l && l.time < bestT) { bestT = l.time; bestS = s; } }
      if (bestS < 0) continue;
      const legs = [];
      let s = bestS, rk = k, guard = 0;
      while (guard++ < 50) {
        const l = labels[rk].get(s);
        if (!l || !l.parent) break;
        const p = l.parent;
        if (p.type === 'walk') {
          legs.unshift({ type: 'walk', from: p.from, to: s, dur: p.dur, arr: l.time, dep: l.time - p.dur });
          s = p.from;
        } else {
          const route = net.routes[p.route];
          legs.unshift({ type: 'ride', route: p.route, trip: p.trip, fromPos: p.from, toPos: p.to,
            from: route.stops[p.from], to: route.stops[p.to], dep: route.dep[p.trip][p.from], arr: route.arr[p.trip][p.to] });
          s = p.boardStop; rk = p.boardRound;
        }
      }
      // 到着駅の場所の中での最後の徒歩(例: 天神南に着いて天神へ)は不要
      while (legs.length && legs[legs.length - 1].type === 'walk' && isDest[legs[legs.length - 1].from]) legs.pop();
      if (legs.some((l) => l.type === 'ride')) journeys.push(legs);
    }
    return journeys;
  }

  // ---- 運賃 ----
  function fareLookup(table, km) { for (const [lim, yen] of table) if (km <= lim + 1e-9) return yen; return table[table.length - 1][1]; }
  // 同じ会社の乗り継ぎは通しで計算。ただし逆方向へ折り返すとき(例: 東甘木→新栄町→久留米)はそこで区切る
  // 乗車区間のキロ(地下鉄の空港線→箱崎線の直通は中洲川端で足す)
  function legKm(net, leg) {
    const route = net.routes[leg.route];
    let km = 0;
    for (let p = leg.fromPos; p < leg.toPos; p++) {
      const a = net.stops[route.stops[p]], b = net.stops[route.stops[p + 1]];
      km += a.line === b.line ? Math.abs(b.km - a.km) : Math.min(a.km, b.km);
    }
    return km;
  }
  function calcFare(net, legs) {
    const parts = [];
    let cur = null;
    for (const leg of legs) {
      if (leg.type !== 'ride') continue;
      const line = net.lineById.get(net.routes[leg.route].line);
      const a = net.stops[leg.from], b = net.stops[leg.to];
      const dir = Math.sign(b.km - a.km) * (a.line === b.line ? 1 : 0);
      const sameGroup = cur && cur.group === line.fare;
      if (sameGroup && (line.fare === 'subway' || !cur.dir || !dir || cur.dir === dir)) {
        cur.to = b; cur.km += legKm(net, leg); cur.names.add(line.short);
        if (!cur.dir) cur.dir = dir;
      } else {
        cur = { group: line.fare, from: a, to: b, km: legKm(net, leg), names: new Set([line.short]), dir };
        parts.push(cur);
      }
    }
    const detail = parts.map((p) => {
      let yen;
      if (p.group === 'nnr') yen = D.NNR_FARE[p.from.pos][p.to.pos];
      else if (p.group === 'jr') yen = fareLookup(D.FARES.jr, Math.ceil(p.km - 1e-9));
      else yen = fareLookup(D.FARES.subway, p.km);
      return { label: [...p.names].join('・'), from: p.from.name, to: p.to.name, km: p.km, yen };
    });
    return { total: detail.reduce((a, b) => a + b.yen, 0), detail };
  }

  // ---- 経路をまとめた形に ----
  function makeJourney(net, legs) {
    const rides = legs.filter((l) => l.type === 'ride');
    let dep = rides[0].dep;
    for (const l of legs) { if (l.type === 'ride') break; dep -= l.dur; }
    const arr = legs[legs.length - 1].arr;
    const fare = calcFare(net, legs);
    return {
      key: rides.map((l) => `${net.routes[l.route].info[l.trip].id}/${l.fromPos}/${l.toPos}`).join(','),
      legs, dep, arr, dur: arr - dep, transfers: rides.length - 1,
      ride: rides.reduce((a, l) => a + (l.arr - l.dep), 0), fare: fare.total, fareDetail: fare.detail,
    };
  }

  // a が b に「出発が遅くない・到着が早い・乗換が少ない・安い・乗車時間が短い」すべてで負けていないか
  function dominated(a, list) {
    return list.some((b) => b !== a &&
      b.dep >= a.dep && b.arr <= a.arr && b.transfers <= a.transfers && b.fare <= a.fare && b.ride <= a.ride &&
      (b.dep > a.dep || b.arr < a.arr || b.transfers < a.transfers || b.fare < a.fare || b.ride < a.ride));
  }
  function uniqueList(list) {
    const seen = new Map();
    for (const j of list) { const k = `${j.dep}|${j.arr}|${j.transfers}|${j.fare}|${j.ride}`; if (!seen.has(k)) seen.set(k, j); }
    return [...seen.values()];
  }

  const LINE_SETS = [
    () => true,
    (l) => l !== 'jr',
    (l) => l !== 'nnr',
    (l) => !['kuko', 'hako', 'nana'].includes(l),
  ];

  // 出発駅(と徒歩圏の駅)を time0〜time0+window に出る列車の時刻
  function departureTimes(net, origin, t0, window) {
    const access = new Map(origin.map((s) => [s, 0]));
    for (const s of origin) for (const f of net.footpaths[s]) if (!access.has(f.to) || access.get(f.to) > f.dur) access.set(f.to, f.dur);
    const cand = new Set([t0]);
    for (const [s, w] of access) {
      for (const { r, pos } of net.stopRoutes[s]) {
        for (const dep of net.routes[r].dep) { const d = dep[pos] - w; if (d >= t0 && d <= t0 + window) cand.add(d); }
      }
    }
    return [...cand].sort((a, b) => a - b);
  }

  // 出発時刻 t0 から window 分の間に出る経路を集める
  function collect(net, origin, dest, t0, window, maxRounds, sets = LINE_SETS) {
    const seen = new Map();
    for (const t of departureTimes(net, origin, t0, window)) {
      for (const allow of sets) {
        for (const legs of raptor(net, origin, t, dest, allow, maxRounds)) {
          const j = makeJourney(net, legs);
          if (!seen.has(j.key)) seen.set(j.key, j);
        }
      }
    }
    return [...seen.values()].filter((j) => j.dep >= t0 && j.dep <= t0 + window);
  }

  // 経由駅: 出発→経由 の各経路に、経由駅からの最速の続き(乗換回数ごと)をつなぐ
  function collectVia(net, origin, via, dest, t0, window, maxRounds) {
    const out = new Map();
    const add = (legs) => { const j = makeJourney(net, legs); j.via = true; if (!out.has(j.key)) out.set(j.key, j); };
    // legs2 の最初が、前半の最後の乗車と同じ列車か(経由駅で降りずに乗り続ける形)
    const sameTrain = (last, legs2) => last.type === 'ride' && legs2[0].type === 'ride' &&
      legs2[0].route === last.route && legs2[0].trip === last.trip;
    for (const j1 of collect(net, origin, via, t0, window, maxRounds)) {
      const last = j1.legs[j1.legs.length - 1];
      for (const allow of LINE_SETS) {
        // 経由駅で別の列車に乗り換える(同じ駅での乗換は最低1分)。停車中の同じ列車に乗り直すものは下でまとめて扱う
        for (const legs2 of raptor(net, [last.to], j1.arr + 1, dest, allow, maxRounds)) {
          if (!sameTrain(last, legs2)) add([...j1.legs, ...legs2]);
        }
        // 経由駅を同じ列車に乗ったまま通る: 経由駅から同じ列車に続けて乗る経路だけ拾い、1つの乗車にまとめる
        if (last.type !== 'ride') continue;
        for (const legs2 of raptor(net, [last.to], j1.arr, dest, allow, maxRounds)) {
          if (!sameTrain(last, legs2)) continue;
          const first = legs2[0];
          const merged = { ...last, toPos: first.toPos, to: first.to, arr: first.arr };
          add([...j1.legs.slice(0, -1), merged, ...legs2.slice(1)]);
        }
      }
    }
    return [...out.values()].filter((j) => j.dep >= t0 && j.dep <= t0 + window);
  }

  function tag(list) {
    const minArr = Math.min(...list.map((j) => j.arr));
    const minTr = Math.min(...list.map((j) => j.transfers));
    const minFare = Math.min(...list.map((j) => j.fare));
    const minRide = Math.min(...list.map((j) => j.ride));
    for (const j of list) {
      j.tags = [];
      if (j.arr === minArr) j.tags.push('早');
      if (j.transfers === minTr) j.tags.push('楽');
      if (j.fare === minFare) j.tags.push('安');
      if (j.ride === minRide) j.tags.push('短');
    }
  }

  // ---- 経路検索 ----
  //   opt.arriveBy: true なら time は到着の期限(その時刻までに着く経路を、出発の遅い順に)
  //   opt.via: 経由駅(場所名)
  function search(net, fromPlace, toPlace, time, opt = {}) {
    const maxRounds = opt.maxRounds ?? 5;
    const origin = net.byPlace.get(fromPlace), dest = net.byPlace.get(toPlace);
    const via = opt.via ? net.byPlace.get(opt.via) : null;
    if (!origin || !dest || (opt.via && !via)) return { error: '駅が見つかりません' };
    if (fromPlace === toPlace) return { error: '出発地と到着地が同じです' };
    if (opt.via && (opt.via === fromPlace || opt.via === toPlace)) return { error: '経由駅が出発・到着と同じです' };

    let list;
    if (opt.arriveBy) {
      const span = opt.span ?? 210;
      const t0 = time - span;
      list = (via ? collectVia(net, origin, via, dest, t0, span, maxRounds) : collect(net, origin, dest, t0, span, maxRounds))
        .filter((j) => j.arr <= time);
      // 到着の期限に間に合う中では、到着が遅くても出発が遅いほうが良い
      list = list.filter((a) => !list.some((b) => b !== a && b.dep >= a.dep && b.transfers <= a.transfers && b.fare <= a.fare &&
        (b.dep > a.dep || b.transfers < a.transfers || b.fare < a.fare || b.arr < a.arr)));
      list = uniqueList(list).sort((a, b) => b.dep - a.dep || a.arr - b.arr);
      if (!list.length) return { journeys: [] };
      const latest = list[0].dep;
      list = list.filter((j) => j.dep >= latest - 90).sort((a, b) => a.dep - b.dep || a.arr - b.arr);
    } else {
      const window = opt.window ?? 90;
      list = via ? collectVia(net, origin, via, dest, time, window, maxRounds) : collect(net, origin, dest, time, window, maxRounds);
      list = uniqueList(list.filter((a) => !dominated(a, list)));
      if (!list.length) return { journeys: [] };
      const minDur = Math.min(...list.map((j) => j.dur));
      list = list.filter((j) => j.dur <= minDur * 2 + 20).sort((a, b) => a.dep - b.dep || a.arr - b.arr);
    }
    tag(list);
    return { journeys: list };
  }

  // ---- 駅の時刻表 ----
  function stationTimetable(net, place) {
    const result = [];
    for (const s of net.byPlace.get(place) || []) {
      const stop = net.stops[s];
      const line = net.lineById.get(stop.line);
      const groups = new Map();
      for (const { r, pos } of net.stopRoutes[s]) {
        const route = net.routes[r];
        // 方面: 同じ路線の隣の駅が路線の後ろ側なら終点方面、前側なら起点方面
        const nb = net.stops[route.stops[pos + 1]];
        const pv = pos > 0 ? net.stops[route.stops[pos - 1]] : null;
        let forward;
        if (nb.line === stop.line) forward = nb.pos > stop.pos;
        else if (pv && pv.line === stop.line) forward = pv.pos < stop.pos;
        else forward = true;
        const end = forward ? line.stations[line.stations.length - 1][0] : line.stations[0][0];
        const key = `${forward}`;
        if (!groups.has(key)) groups.set(key, { line, direction: `${end}方面`, deps: [] });
        route.dep.forEach((dep, k) => groups.get(key).deps.push({ time: dep[pos], type: route.info[k].type, headsign: route.info[k].headsign }));
      }
      for (const g of groups.values()) { g.deps.sort((a, b) => a.time - b.time); g.stop = stop; result.push(g); }
    }
    return result;
  }

  // ショートカットから受け取る西鉄JSON。GAS版と同じ版・生成時刻検査を行い、
  // 公式ページの各駅ブロックの3行単位配置から在線駅を求める。
  const NNR_ROW_STATIONS = Array.from({ length: 50 }, (_, i) => [i === 0 ? 0 : i === 1 ? 4 : i * 3 + 1, `T${String(i + 1).padStart(2, '0')}`]);
  function nnrStationNumberForRow(row) {
    const n = Number(row);
    if (!Number.isFinite(n) || !NNR_ROW_STATIONS.length) return '';
    const nearest = NNR_ROW_STATIONS.reduce((best, item) => Math.abs(item[0] - n) < Math.abs(best[0] - n) ? item : best, NNR_ROW_STATIONS[0]);
    return Math.abs(nearest[0] - n) <= 2 ? nearest[1] : '';
  }
  function clearAutomaticDelaySource(delays, source) {
    if (!delays.autoLine) delays.autoLine = {};
    if (!delays.autoLineUpdatedAt) delays.autoLineUpdatedAt = {};
    if (!delays.autoTripUpdatedAt) delays.autoTripUpdatedAt = {};
    if (!delays.autoTripDoors) delays.autoTripDoors = {};
    if (!delays.autoTripDoorUpdatedAt) delays.autoTripDoorUpdatedAt = {};
    if (source === 'nnr') {
      delete delays.autoLine.nnr;
      delete delays.autoLineUpdatedAt.nnr;
      delays.autoTrip = {};
      delays.autoTripLabel = {};
      delays.autoTripUpdatedAt = {};
      delays.autoTripDoors = {};
      delays.autoTripDoorUpdatedAt = {};
    } else if (source === 'jr') { delete delays.autoLine.jr; delete delays.autoLineUpdatedAt.jr; }
    else if (source === 'subway') for (const id of ['kuko', 'hako', 'nana']) { delete delays.autoLine[id]; delete delays.autoLineUpdatedAt[id]; }
  }
  function mergeAutomaticLineDelays(delays, updates, fetchedAt) {
    delays.autoLine ||= {};
    delays.autoLineUpdatedAt ||= {};
    for (const [id, value] of Object.entries(updates || {})) {
      if (!Number.isFinite(Number(value))) continue;
      delays.autoLine[id] = Number(value);
      delays.autoLineUpdatedAt[id] = fetchedAt;
    }
  }
  function mergeAutomaticTripDelays(delays, updates, labels, fetchedAt) {
    delays.autoTrip ||= {};
    delays.autoTripLabel ||= {};
    delays.autoTripUpdatedAt ||= {};
    for (const [id, value] of Object.entries(updates || {})) {
      if (!Number.isFinite(Number(value))) continue;
      delays.autoTrip[id] = Number(value);
      if (labels && labels[id]) delays.autoTripLabel[id] = labels[id];
      delays.autoTripUpdatedAt[id] = fetchedAt;
    }
  }
  function mergeAutomaticTripDoors(delays, updates, fetchedAt) {
    delays.autoTripDoors ||= {};
    delays.autoTripDoorUpdatedAt ||= {};
    for (const [id, value] of Object.entries(updates || {})) {
      const cars = Number(value?.cars), doors = Number(value?.doors);
      if (!Number.isInteger(cars) || cars <= 0 || !Number.isInteger(doors) || doors <= 0) continue;
      delays.autoTripDoors[id] = { cars, doors };
      delays.autoTripDoorUpdatedAt[id] = fetchedAt;
    }
  }
  function parseNnrFeed(feed, nowMs = Date.now()) {
    if (typeof feed === 'string') {
      try { feed = JSON.parse(feed.replace(/^\uFEFF/, '')); }
      catch (err) { throw new Error('西鉄在線データを読み取れません。ショートカットの取得内容を確認してください。'); }
    }
    if (!feed || feed.fileVersion !== '1.0.0.0' || !Array.isArray(feed.locationObjects) || !feed.locationObjects.length) throw new Error('西鉄在線データの形式または版が違います。');
    const m = String(feed.fileCreatedTime || '').match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
    const at = m ? new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+09:00`).getTime() : NaN;
    const age = nowMs - at;
    if (!Number.isFinite(age) || age < -180000 || age > 180000) throw new Error('西鉄在線データが古いか、生成時刻を読めません。');
    const trains = feed.locationObjects.flatMap((loc) => {
      const info = (loc.trainInfoObjects || [])[0], delay = Number(loc.delay), row = Number(loc.locationRow);
      if (!info || !Number.isFinite(delay) || delay < 0) return [];
      return [{ delay, trainType: info.trainType || '', destStationName: info.destStationName || '', stationNumber: nnrStationNumberForRow(row), cars: info.carsOfTrain, doors: info.doorsOfCar }];
    });
    return { trains, sourceFetchedAt: new Date(at).toISOString(), liveCount: trains.length };
  }

  const api = { toMin, fmt, isHoliday, buildNetwork, search, stationTimetable, calcFare, matchNnrTrainDelays, parseNnrFeed, nnrStationNumberForRow, clearAutomaticDelaySource, mergeAutomaticLineDelays, mergeAutomaticTripDelays, mergeAutomaticTripDoors, fixedDoorCount, delaySourceOf, delayOf, baselineJourneyAtRank, isTopRankedJourney, finalRideDelay, countAutomaticTripFreshness, estimatedTripArrival, tripArrivalHasPassed, missedTransferIndex, TRIPS, STOPS, BY_PLACE };
  root.TransitEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
