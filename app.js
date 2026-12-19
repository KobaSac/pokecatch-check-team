/* Page logic: boss picker, Pokémon search, six drag-and-drop slots, and the check worker. */
(function () {
  const STORAGE_KEY = 'pokecatch-check-team-v1';
  const STAT_LABELS = {hp: 'HP', atk: 'Atk', def: 'Def', spa: 'SpA', spd: 'SpD', spe: 'Spe'};
  const SEARCH_LIMIT = 60;
  const DRAG_THRESHOLD = 6;
  const $ = id => document.getElementById(id);

  let catalog = null;
  let bosses = new Map();
  let entries = [];
  let worker = null;
  let running = false;
  let lastSignature = null;
  const state = {region: '', boss: '', tier: 0, buffs: {}, runs: 1000, team: []};

  // ---------- helpers ----------
  const el = (tag, props = {}, children = []) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (value !== undefined && value !== null && value !== false) node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of [].concat(children)) if (child != null) node.append(child);
    return node;
  };
  const icon = (id, size) => {
    const img = el('img', {src: `icons/${id}.png`, alt: '', loading: 'lazy', width: size, height: size});
    img.addEventListener('error', () => { img.style.visibility = 'hidden'; }, {once: true});
    return img;
  };
  const typeTags = types => el('span', {class: 'types'}, (types || []).map(type => el('span', {class: 'type', text: type})));
  const norm = text => String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const percent = (value, digits = 1) => `${(value * 100).toFixed(digits)}%`;
  const pokemonById = id => catalog.pokemon.find(p => p.id === id);
  const emptySlots = () => Array.from({length: catalog?.teamSize || 6}, () => null);
  const tasteEffect = level => {
    const t = catalog.taste;
    const f = Math.min(Math.max(+level || 0, 0), t.max) / t.max;
    return t.cap * ((1 - t.lin) * (1 - (1 - f) ** 2) + t.lin * f);
  };
  function formatTime(ms) {
    if (ms == null) return '—';
    const total = Math.round(ms / 1000);
    const h = Math.floor(total / 3600), m = Math.floor(total % 3600 / 60), s = total % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  }
  function difficultyLabel(boss, tier) {
    if (tier === 7) return 'Bắt thường';
    if (tier === 6 && boss?.megaRaid) return '✦ Bắt shiny sau Elite V';
    if (tier === 6) return '✦ Shiny sau Elite V';
    if (tier) return `Elite ${['', 'I', 'II', 'III', 'IV', 'V'][tier]}`;
    return 'Thường';
  }
  function setStatus(text, error = false) {
    $('status').textContent = text;
    $('status').classList.toggle('err', error);
  }

  // ---------- persistence & share link ----------
  function slotToWire(slot) {
    if (!slot) return 0;
    const ups = slot.taste.ups.flatMap(up => [up.stat || '', +up.level || 0]);
    return [slot.id, slot.shiny ? 1 : 0, slot.level, slot.rank, slot.taste.h || '', ...ups];
  }
  function slotFromWire(wire) {
    if (!Array.isArray(wire)) return null;
    const [id, shiny, level, rank, h, s1, l1, s2, l2] = wire;
    if (!catalog || !pokemonById(+id)) return null;
    return newSlot(+id, !!shiny, {level, rank, taste: {h: h || '', ups: [{stat: s1 || '', level: +l1 || 0}, {stat: s2 || '', level: +l2 || 0}]}});
  }
  const toWire = () => ({b: state.boss, t: state.tier, s: state.buffs, n: state.runs, m: state.team.map(slotToWire)});
  const encode = value => btoa(unescape(encodeURIComponent(JSON.stringify(value)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const decode = text => JSON.parse(decodeURIComponent(escape(atob(text.replace(/-/g, '+').replace(/_/g, '/')))));
  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(toWire())); } catch { /* private mode */ }
  }
  function restore() {
    let wire = null;
    if (location.hash.length > 1) {
      try { wire = decode(location.hash.slice(1)); } catch { wire = null; }
      history.replaceState(null, '', location.pathname + location.search);
    }
    if (!wire) {
      try { wire = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); } catch { wire = null; }
    }
    state.team = emptySlots();
    if (!wire) return;
    if (bosses.has(wire.b)) {
      state.boss = wire.b;
      state.region = bosses.get(wire.b).regionKey;
      state.tier = +wire.t || 0;
    }
    // Older links hold one number for every region.
    state.buffs = Object.fromEntries(catalog.shinyDex.regions.map(region =>
      [region.key, validBuff(typeof wire.s === 'object' ? wire.s?.[region.key] : wire.s)]));
    if ([300, 1000, 3000].includes(+wire.n)) state.runs = +wire.n;
    (wire.m || []).slice(0, state.team.length).forEach((slot, index) => { state.team[index] = slotFromWire(slot); });
  }

  // ---------- boss picker ----------
  function fillSelect(select, options, value) {
    select.replaceChildren(...options.map(([key, label]) => el('option', {value: key, text: label})));
    if (options.some(([key]) => String(key) === String(value))) select.value = String(value);
    return select.value;
  }
  function renderBossPicker() {
    state.region = fillSelect($('region'), catalog.regions.map(region => [region.key, region.name]), state.region);
    const region = catalog.regions.find(r => r.key === state.region);
    state.boss = fillSelect($('boss'), region.bosses.map(boss => [boss.key, boss.name]), state.boss);
    const boss = bosses.get(state.boss);
    state.tier = +fillSelect($('tier'), (boss.tiers || [0]).map(tier => [tier, difficultyLabel(boss, tier)]), state.tier);
    $('runs').value = String(state.runs);
    const info = $('boss-info');
    const place = boss.megaRaid ? 'Vào thẳng trận Legend Mega Raid.' : boss.league ? 'Đánh toàn bộ League Elite, hồi phục theo luật game.' :
      boss.roaming && !state.tier ? 'Trận roaming trên map.' :
      `${boss.place}. ${boss.worldBoss ? 'Vào thẳng trận sau khi phá giáp.' : `${state.tier ? 0 : boss.wildBefore} trận hoang dã trước boss, không hồi máu giữa đường.`}`;
    info.replaceChildren(...[boss.league ? null : icon(boss.id, 40), el('div', {}, [
      el('div', {}, [el('b', {text: boss.name}), ' ', typeTags(boss.types)]),
      el('div', {class: 'hint', text: place})])].filter(Boolean));
  }

  // ---------- shiny buff per region ----------
  function validBuff(value) {
    const max = catalog.shinyDex.max * 100, step = max / catalog.shinyDex.steps;
    return Math.min(max, Math.max(0, Math.round((+value || 0) / step) * step));
  }
  function renderBuffs() {
    const max = catalog.shinyDex.max * 100, step = max / catalog.shinyDex.steps;
    $('buffs').replaceChildren(...catalog.shinyDex.regions.map(region => {
      state.buffs[region.key] = validBuff(state.buffs[region.key]);
      const input = el('input', {type: 'number', min: 0, max, step, value: state.buffs[region.key], inputmode: 'numeric'});
      input.addEventListener('change', () => {
        input.value = state.buffs[region.key] = validBuff(input.value);
        changed();
      });
      return el('label', {}, [region.name, input]);
    }));
  }
  const regionName = key => catalog.shinyDex.regions.find(region => region.key === key)?.name || '';

  // ---------- search ----------
  function buildEntries() {
    entries = catalog.pokemon.flatMap(p => [false, ...(p.shinyAllowed ? [true] : [])].map(shiny => ({
      ...p, shiny, search: norm(p.name), idText: String(p.id)})));
  }
  function searchResults(query) {
    let tokens = norm(query).split(/\s+/).filter(Boolean);
    if (!tokens.length) return [];
    const shinyOnly = tokens.includes('shiny');
    tokens = tokens.filter(token => token !== 'shiny');
    const matches = entries.filter(entry => (!shinyOnly || entry.shiny) &&
      tokens.every(token => entry.search.includes(token) || (/^\d+$/.test(token) && entry.idText.startsWith(token))));
    const head = tokens[0] || '';
    const score = entry => (entry.idText === head ? 0 : entry.search.startsWith(head) ? 1 : 2);
    return matches.sort((a, b) => score(a) - score(b) || a.id - b.id || Number(a.shiny) - Number(b.shiny)).slice(0, SEARCH_LIMIT);
  }
  let active = -1, results = [];
  function renderDropdown() {
    const list = $('search-list');
    const query = $('search').value.trim();
    if (!query) { closeDropdown(); return; }
    results = searchResults(query);
    active = results.length ? Math.min(Math.max(active, 0), results.length - 1) : -1;
    list.replaceChildren(...(results.length ? results.map((entry, index) => el('li', {
      role: 'option', id: `opt-${index}`, 'aria-selected': index === active ? 'true' : 'false',
      onpointerdown: event => { event.preventDefault(); pick(entry); }
    }, [icon(entry.id, 32), el('span', {text: entry.name}), entry.shiny ? el('span', {class: 'star', text: '✨ Shiny'}) : null,
      entry.mega ? el('span', {class: 'tag', text: 'Mega'}) : null, entry.legend ? el('span', {class: 'tag', text: 'Legend'}) : null,
      el('span', {class: 'num', text: `#${entry.id}${entry.region ? ` · ${regionName(entry.region)}` : ''}`})])) : [el('li', {class: 'empty', text: 'Không tìm thấy Pokémon.'})]));
    list.hidden = false;
    $('search').setAttribute('aria-expanded', 'true');
    if (active >= 0) {
      $('search').setAttribute('aria-activedescendant', `opt-${active}`);
      $(`opt-${active}`).scrollIntoView({block: 'nearest'});
    }
  }
  function closeDropdown() {
    $('search-list').hidden = true;
    $('search').setAttribute('aria-expanded', 'false');
    $('search').removeAttribute('aria-activedescendant');
    active = -1;
  }
  function pick(entry) {
    const index = state.team.indexOf(null);
    if (index < 0) {
      $('team-msg').textContent = `Đội đã đủ ${state.team.length} Pokémon. Xóa bớt một con rồi chọn lại.`;
      return;
    }
    state.team[index] = newSlot(entry.id, entry.shiny);
    $('search').value = '';
    closeDropdown();
    $('team-msg').textContent = `Đã thêm ${entry.name}${entry.shiny ? ' ✨' : ''} vào ô ${index + 1}.`;
    changed();
    renderTeam();
  }

  // ---------- team slots ----------
  function newSlot(id, shiny, from = {}) {
    const level = Math.round(+from.level);
    const rank = Math.round(+from.rank);
    return {id, shiny, level: level >= 1 && level <= catalog.maxLevel ? level : catalog.maxLevel,
      rank: rank >= 0 && rank <= catalog.rankMax ? rank : catalog.rankMax,
      taste: from.taste || {h: '', ups: [{stat: '', level: 0}, {stat: '', level: 0}]}};
  }
  function tasteSummary(taste) {
    if (!taste.h) return {text: 'Không có Taste.', error: null};
    const ups = taste.ups.filter(up => up.stat && +up.level > 0);
    const stats = ups.map(up => up.stat);
    if (stats.includes(taste.h)) return {error: 'Chỉ số tăng phải khác chỉ số giảm.'};
    if (new Set(stats).size !== stats.length) return {error: 'Hai chỉ số tăng phải khác nhau.'};
    const total = ups.reduce((sum, up) => sum + tasteEffect(up.level), 0);
    const parts = ups.map(up => `${STAT_LABELS[up.stat]} +${percent(tasteEffect(up.level))}`);
    parts.push(`${STAT_LABELS[taste.h]} −${percent(catalog.taste.down, 0)}`);
    if (total > catalog.taste.cap + 1e-9) return {error: `Tổng tăng ${percent(total)} vượt ${percent(catalog.taste.cap, 0)} (game không cho phép).`};
    return {text: parts.join(' · '), error: null};
  }
  // Highest whole level for one raised stat that keeps the Taste within the game's cap.
  function highestLevelLeft(taste, current) {
    const used = taste.ups.filter(up => up !== current && up.stat && +up.level > 0).reduce((sum, up) => sum + tasteEffect(up.level), 0);
    let level = catalog.taste.max;
    while (level > 0 && used + tasteEffect(level) > catalog.taste.cap + 1e-9) level--;
    return level;
  }
  function statOptions(includeNone, noneLabel) {
    return [...(includeNone ? [['', noneLabel]] : []), ...catalog.taste.stats.map(stat => [stat, STAT_LABELS[stat]])];
  }
  function slotCard(slot, index) {
    if (!slot) return el('div', {class: 'slot empty', 'data-index': index}, [el('span', {text: `Ô ${index + 1} · trống`})]);
    const p = pokemonById(slot.id);
    const card = el('div', {class: 'slot', 'data-index': index});
    const head = el('div', {class: 'slot-head', title: 'Kéo để đổi chỗ'}, [
      el('span', {class: 'grip', text: '⋮⋮', 'aria-hidden': 'true'}), icon(slot.id, 40),
      el('div', {}, [el('div', {class: 'name'}, [p.name, slot.shiny ? el('span', {class: 'star', text: ' ✨'}) : null]),
        el('div', {class: 'meta'}, [`Ô ${index + 1} · #${p.id}${p.region ? ` · ${regionName(p.region)}` : ''} `, typeTags(p.types)])]),
      el('button', {class: 'remove', type: 'button', title: 'Xóa khỏi đội', 'aria-label': `Xóa ${p.name} khỏi ô ${index + 1}`,
        onclick: () => { state.team[index] = null; changed(); renderTeam(); }}, '×')]);
    head.addEventListener('pointerdown', event => startDrag(event, index, card, p, slot));

    const levelInput = el('input', {type: 'number', min: 1, max: catalog.maxLevel, value: slot.level, inputmode: 'numeric'});
    levelInput.addEventListener('change', () => {
      const value = Math.min(catalog.maxLevel, Math.max(1, Math.round(+levelInput.value) || catalog.maxLevel));
      levelInput.value = slot.level = value; changed();
    });
    const rankSelect = el('select', {}, Array.from({length: catalog.rankMax + 1}, (_, rank) => el('option', {value: rank, text: `R${rank}`})));
    rankSelect.value = slot.rank;
    rankSelect.addEventListener('change', () => { slot.rank = +rankSelect.value; changed(); });

    const line = el('div', {class: 'taste-line'});
    const down = el('select');
    fillSelect(down, statOptions(true, 'Không có Taste'), slot.taste.h);
    const upControls = slot.taste.ups.map(up => {
      const stat = el('select');
      fillSelect(stat, statOptions(true, '—'), up.stat);
      const level = el('input', {type: 'number', min: 0, max: catalog.taste.max, step: 1, value: up.level, inputmode: 'numeric'});
      stat.addEventListener('change', () => {
        up.stat = stat.value;
        if (up.stat && !(+up.level > 0)) level.value = up.level = highestLevelLeft(slot.taste, up);
        refresh();
      });
      level.addEventListener('change', () => {
        level.value = up.level = Math.min(catalog.taste.max, Math.max(0, Math.round(+level.value) || 0)); refresh();
      });
      return {stat, level};
    });
    function refresh() {
      const disabled = !slot.taste.h;
      for (const control of upControls) { control.stat.disabled = disabled; control.level.disabled = disabled; }
      const summary = tasteSummary(slot.taste);
      line.textContent = summary.error || summary.text;
      line.classList.toggle('err', !!summary.error);
      card.classList.toggle('invalid', !!summary.error);
      changed();
    }
    down.addEventListener('change', () => { slot.taste.h = down.value; refresh(); });

    card.append(head, el('div', {class: 'slot-body'}, [
      el('div', {class: 'pair'}, [el('label', {}, ['Level', levelInput]), el('label', {}, ['Rank', rankSelect])]),
      el('div', {class: 'taste'}, [
        el('label', {class: 'full'}, ['Taste · chỉ số giảm', down]),
        el('label', {}, ['Tăng 1', upControls[0].stat]), el('label', {}, [`Mức (0–${catalog.taste.max})`, upControls[0].level]),
        el('label', {}, ['Tăng 2', upControls[1].stat]), el('label', {}, [`Mức (0–${catalog.taste.max})`, upControls[1].level]),
        line])]));
    const summary = tasteSummary(slot.taste);
    for (const control of upControls) { control.stat.disabled = !slot.taste.h; control.level.disabled = !slot.taste.h; }
    line.textContent = summary.error || summary.text;
    line.classList.toggle('err', !!summary.error);
    card.classList.toggle('invalid', !!summary.error);
    return card;
  }
  function renderTeam() {
    $('team').replaceChildren(...state.team.map(slotCard));
  }

  // ---------- drag and drop (pointer events: mouse, pen and touch) ----------
  let drag = null;
  function startDrag(event, index, card, p, slot) {
    if (event.button !== 0 || event.target.closest('button')) return;
    drag = {index, card, p, slot, x: event.clientX, y: event.clientY, started: false, ghost: null, target: null, pointer: event.pointerId};
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.addEventListener('pointermove', moveDrag);
    event.currentTarget.addEventListener('pointerup', endDrag);
    event.currentTarget.addEventListener('pointercancel', endDrag);
  }
  function moveDrag(event) {
    if (!drag || event.pointerId !== drag.pointer) return;
    if (!drag.started) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_THRESHOLD) return;
      drag.started = true;
      drag.card.classList.add('dragging');
      drag.ghost = el('div', {class: 'drag-ghost'}, [icon(drag.p.id, 32), drag.p.name + (drag.slot.shiny ? ' ✨' : '')]);
      document.body.append(drag.ghost);
    }
    drag.ghost.style.left = `${event.clientX + 12}px`;
    drag.ghost.style.top = `${event.clientY + 12}px`;
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('.slot');
    if (drag.target && drag.target !== target) drag.target.classList.remove('drop-target');
    drag.target = target && +target.dataset.index !== drag.index ? target : null;
    drag.target?.classList.add('drop-target');
    const edge = 70;
    if (event.clientY < edge) window.scrollBy(0, -12);
    else if (event.clientY > window.innerHeight - edge) window.scrollBy(0, 12);
  }
  function endDrag(event) {
    if (!drag || event.pointerId !== drag.pointer) return;
    const head = event.currentTarget;
    head.removeEventListener('pointermove', moveDrag);
    head.removeEventListener('pointerup', endDrag);
    head.removeEventListener('pointercancel', endDrag);
    const {started, target, index, ghost, card} = drag;
    drag = null;
    ghost?.remove();
    card.classList.remove('dragging');
    target?.classList.remove('drop-target');
    if (started && target && event.type === 'pointerup') {
      const to = +target.dataset.index;
      [state.team[index], state.team[to]] = [state.team[to], state.team[index]];
      changed();
      renderTeam();
    }
  }

  // ---------- check ----------
  function request() {
    const boss = bosses.get(state.boss);
    return {
      boss: boss.league ? {league: boss.league, tier: state.tier} : {zoneId: boss.zoneId, foeId: boss.foeId, tier: state.tier},
      shinyBuff: state.buffs, runs: state.runs,
      team: state.team.filter(Boolean).map(slot => ({id: slot.id, shiny: slot.shiny, level: slot.level, rank: slot.rank,
        taste: slot.taste.h ? {h: slot.taste.h, up: Object.fromEntries(slot.taste.ups.filter(up => up.stat && +up.level > 0).map(up => [up.stat, +up.level]))} : null}))
    };
  }
  const signature = () => JSON.stringify(toWire());
  function changed() {
    save();
    const result = $('result');
    if (!result.hidden && lastSignature && signature() !== lastSignature) result.querySelector('.stale')?.removeAttribute('hidden');
    else result.querySelector('.stale')?.setAttribute('hidden', '');
  }
  function startWorker() {
    worker = new Worker('worker.js');
    worker.onmessage = ({data}) => {
      if (data.type === 'catalog') onCatalog(data.catalog);
      else if (data.type === 'progress') onProgress(data);
      else if (data.type === 'result') onResult(data.result);
      else if (data.type === 'error') onError(data.message);
    };
    worker.onerror = event => onError(event.message || 'Không tải được worker. Hãy mở trang qua http(s), không mở trực tiếp file.');
  }
  function setRunning(value) {
    running = value;
    $('check').disabled = value || !catalog;
    $('stop').hidden = !value;
    $('progress').hidden = !value;
    for (const id of ['region', 'boss', 'tier', 'runs']) $(id).disabled = value;
    for (const input of $('buffs').querySelectorAll('input')) input.disabled = value;
  }
  function check() {
    const team = state.team.filter(Boolean);
    if (!team.length) { setStatus('Hãy thêm ít nhất 1 Pokémon vào đội.', true); return; }
    const bad = state.team.map((slot, index) => slot && tasteSummary(slot.taste).error ? `Ô ${index + 1}: ${tasteSummary(slot.taste).error}` : null).filter(Boolean);
    if (bad.length) { setStatus(bad.join('\n'), true); return; }
    lastSignature = signature();
    setRunning(true);
    setStatus(`Đang mô phỏng 0/${state.runs} lượt…`);
    $('progress').firstElementChild.style.width = '0';
    worker.postMessage({type: 'check', request: request()});
  }
  function stop() {
    worker.terminate();
    startWorker();
    setRunning(false);
    setStatus('Đã dừng.');
  }
  function onProgress({done, runs, wins}) {
    $('progress').firstElementChild.style.width = `${done / runs * 100}%`;
    setStatus(`Đang mô phỏng ${done}/${runs} lượt · tạm tính ${percent(wins / done)} thắng`);
  }
  function onError(message) {
    setRunning(false);
    setStatus(message, true);
  }
  function onResult(result) {
    setRunning(false);
    setStatus(`Xong ${result.runs} lượt.`);
    const rate = result.rate;
    const box = $('result');
    const boss = bosses.get(state.boss);
    const goal = boss?.league ? 'thắng toàn chuỗi League Elite' : 'hạ boss (không phải tỉ lệ bắt)';
    box.replaceChildren(
      el('h2', {text: `${result.boss.name} · ${difficultyLabel(boss, result.boss.tier)}`}),
      el('p', {class: 'hint stale', hidden: true, text: 'Đội hoặc boss đã thay đổi sau lần check này. Bấm Check để tính lại.'}),
      el('div', {class: 'big'}, [
        el('div', {class: `stat ${rate >= .8 ? 'good' : rate < .5 ? 'low' : ''}`}, [el('b', {text: percent(rate)}), el('span', {text: `Tỉ lệ ${goal}`})]),
        el('div', {class: 'stat'}, [el('b', {text: formatTime(result.winTimeMs)}), el('span', {text: 'Thời gian trung bình các lượt thắng'})]),
        el('div', {class: 'stat'}, [el('b', {text: `${result.wins}/${result.runs}`}),
          el('span', {text: `Khoảng tin cậy 95%: ${percent(result.interval[0])} – ${percent(result.interval[1])}`})])]),
      el('div', {class: 'wrap'}, [el('table', {}, [
        el('thead', {}, el('tr', {}, ['Pokémon', 'Lv', 'Rank', 'Taste', ...Object.values(STAT_LABELS)].map(text => el('th', {text})))),
        el('tbody', {}, result.team.map(mon => el('tr', {}, [
          el('td', {}, [icon(mon.id, 28), ` ${mon.name}${mon.shiny ? ' ✨' : ''}`]),
          el('td', {text: mon.level}), el('td', {text: `R${mon.rank}`}),
          el('td', {text: mon.taste ? [...Object.entries(mon.taste.up).map(([stat, level]) => `${STAT_LABELS[stat]}+${level}`), `${STAT_LABELS[mon.taste.h]}−`].join(' ') : '—'}),
          ...Object.keys(STAT_LABELS).map(stat => el('td', {text: mon.stats[stat]}))])))])]),
      el('p', {class: 'hint', text: `Buff shiny: ${catalog.shinyDex.regions.map(region => `${region.name} ${percent(result.shinyBuff[region.key] || 0, 0)}`).join(', ')} · chỉ số như game hiển thị cho Pokémon của bạn · thời gian theo tốc độ nhanh nhất của game.`}));
    box.hidden = false;
    box.scrollIntoView({behavior: 'smooth', block: 'nearest'});
  }

  // ---------- startup ----------
  function onCatalog(data) {
    if (catalog) return; // a restarted worker sends the catalog again
    catalog = data;
    for (const region of catalog.regions) for (const boss of region.bosses) bosses.set(boss.key, {...boss, regionKey: region.key});
    $('build').textContent = `Dữ liệu game: build ${catalog.build}.`;
    buildEntries();
    restore();
    renderBuffs();
    renderBossPicker();
    renderTeam();
    for (const id of ['region', 'boss', 'tier', 'search']) $(id).disabled = false;
    setRunning(false);
    setStatus('');
  }
  $('region').addEventListener('change', () => { state.region = $('region').value; state.boss = ''; renderBossPicker(); changed(); });
  $('boss').addEventListener('change', () => { state.boss = $('boss').value; renderBossPicker(); changed(); });
  $('tier').addEventListener('change', () => { state.tier = +$('tier').value; renderBossPicker(); changed(); });
  $('runs').addEventListener('change', () => { state.runs = +$('runs').value; changed(); });
  $('search').addEventListener('input', () => { active = 0; renderDropdown(); });
  $('search').addEventListener('focus', renderDropdown);
  $('search').addEventListener('blur', () => setTimeout(closeDropdown, 100));
  $('search').addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if ($('search-list').hidden) renderDropdown();
      if (!results.length) return;
      active = (active + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
      renderDropdown();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (results[active] && !$('search-list').hidden) pick(results[active]);
    } else if (event.key === 'Escape') closeDropdown();
  });
  $('check').addEventListener('click', check);
  $('stop').addEventListener('click', stop);
  $('share').addEventListener('click', async () => {
    const url = `${location.origin}${location.pathname}#${encode(toWire())}`;
    try {
      await navigator.clipboard.writeText(url);
      setStatus('Đã sao chép link đội. Người nhận mở link sẽ thấy đúng boss và đội này.');
    } catch {
      setStatus(`Link đội: ${url}`);
    }
  });
  startWorker();
  worker.postMessage({type: 'catalog'});
})();
