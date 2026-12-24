/* Page logic: account-wide shiny buff, a My PC tab of the user's own Pokémon, and a Boss Legend tab and an
 * Underground tab and a Candy Factory tab, each with its own search box and drag-and-drop slots. All checks run in the worker.
 * A team slot is either a My PC Pokémon itself (linked: editing it edits the PC) or a temporary copy. */
(function () {
  const STORAGE_KEY = 'pokecatch-check-team-v2';
  const LEGACY_KEY = 'pokecatch-check-team-v1';
  const SAVED_KEY = 'pokecatch-under-saved-v1';
  const LEGEND_SAVED_KEY = 'pokecatch-legend-saved-v1';
  const PC_KEY = 'pokecatch-pc-v1';
  const CANDY_SAVED_KEY = 'pokecatch-candy-saved-v1';
  const TABS = ['pc', 'legend', 'under', 'candy'];
  const TEAM_TABS = ['legend', 'under', 'candy'];
  const STAT_LABELS = {hp: 'HP', atk: 'Atk', def: 'Def', spa: 'SpA', spd: 'SpD', spe: 'Spe'};
  const LEGEND_RUNS = [300, 1000, 3000];
  const UNDER_RUNS = [50, 100, 300];
  const CANDY_RUNS = [10, 30, 100];
  const SEARCH_LIMIT = 60;
  const DRAG_THRESHOLD = 6;
  const $ = id => document.getElementById(id);
  const VERSION = new URL(document.currentScript.src).search; // '?v=…' from index.html, passed on to the worker

  const VERSION_KEY = 'pokecatch-app-version';
  // The page's lists (Pokémon, bosses, biomes…) from the last load of this release: with it the page opens at once,
  // while the worker reads the game data in the background. Only a Check has to wait for the worker.
  const CATALOG_KEY = 'pokecatch-catalog-cache';
  let workerReady = false;
  try {
    const last = localStorage.getItem(VERSION_KEY);
    if (last && last !== VERSION) $('boot-text').textContent = 'Đang cập nhật phiên bản mới…';
  } catch { /* private mode */ }
  function bootDone() {
    try { localStorage.setItem(VERSION_KEY, VERSION); } catch { /* private mode */ }
    $('boot')?.remove();
  }
  function bootFailed(message) {
    const boot = $('boot');
    if (!boot) return false;
    boot.classList.add('failed');
    $('boot-text').textContent = 'Không tải được dữ liệu.';
    boot.querySelector('.boot-sub').textContent = `${message} Dữ liệu của bạn vẫn còn, hãy thử tải lại trang.`;
    boot.querySelector('.boot-box').append(el('button', {type: 'button', class: 'primary', text: 'Tải lại trang', onclick: () => location.reload()}));
    return true;
  }

  let catalog = null;
  let bosses = new Map();
  let entries = [];
  let worker = null;
  let running = null; // 'legend' | 'under' | 'candy' while a check runs
  const state = {
    tab: 'pc', buffs: {},
    legend: {region: '', boss: '', tier: 0, runs: 1000, team: []},
    under: {theme: '', from: 1, runs: 100, team: []},
    candy: {type: '', runs: 30, team: []}
  };
  let saved = [];
  let legendSaved = [];
  let pc = []; // My PC: slot objects with a uid and a note
  // Stored items this build cannot read (e.g. a Pokémon id or boss key that changed): kept as-is, never dropped on save.
  let pcUnknown = [], savedUnknown = [], legendUnknown = [];
  let candySaved = [], candyUnknown = [];
  const lastCheck = {legend: null, under: null, candy: null}; // {signature, result}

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
  // Icons come from two sprite sheets (icons/normal.png, icons/shiny.png) described by icons/sheet.js,
  // so the page loads 2 images instead of one per Pokémon. Each icon is scaled to fit a size × size box.
  const icon = (id, size, shiny = false) => {
    const sheets = globalThis.ICON_SHEET;
    const sheet = sheets && (shiny && sheets.s.at[id] ? sheets.s : sheets.n);
    const box = sheet?.at[id];
    const node = el('span', {class: 'icon', 'aria-hidden': 'true'});
    node.style.width = node.style.height = `${size}px`;
    if (!box) return node;
    const [x, y, w, h] = box, k = Math.min(size / w, size / h);
    const sprite = el('span');
    Object.assign(sprite.style, {
      width: `${w * k}px`, height: `${h * k}px`, backgroundImage: `url("${sheet.src}")`,
      backgroundPosition: `${-x * k}px ${-y * k}px`, backgroundSize: `${sheet.w * k}px ${sheet.h * k}px`
    });
    node.append(sprite);
    return node;
  };
  const typeTags = types => el('span', {class: 'types'}, (types || []).map(type => el('span', {class: 'type', text: type})));
  const norm = text => String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const percent = (value, digits = 1) => `${(value * 100).toFixed(digits)}%`;
  const number = new Intl.NumberFormat('vi-VN', {maximumFractionDigits: 1});
  const pokemonById = id => catalog.pokemon.find(p => p.id === id);
  const emptySlots = size => Array.from({length: size}, () => null);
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
    if (tier === 6 && boss?.shinyAfter) return `✦ Shiny (sau khi bắt shiny ${boss.shinyAfter})`;
    if (tier === 6) return '✦ Shiny sau Elite V';
    if (tier) return `Elite ${['', 'I', 'II', 'III', 'IV', 'V'][tier]}`;
    return 'Thường';
  }
  const tasteText = taste => taste ? [...Object.entries(taste.up || {}).map(([stat, level]) => `${STAT_LABELS[stat]}+${level}`), `${STAT_LABELS[taste.h]}−`].join(' ') : '—';
  const themeOf = key => catalog.underground.themes.find(theme => theme.key === key);
  function fillSelect(select, options, value) {
    select.replaceChildren(...options.map(([key, label]) => el('option', {value: key, text: label})));
    if (options.some(([key]) => String(key) === String(value))) select.value = String(value);
    return select.value;
  }

  // ---------- persistence ----------
  // A copy of the slot's settings; saved teams keep these so their results stay true.
  function snapshotWire(slot) {
    if (!slot) return 0;
    const ups = slot.taste.ups.flatMap(up => [up.stat || '', +up.level || 0]);
    return [slot.id, slot.shiny ? 1 : 0, slot.level, slot.rank, slot.taste.h || '', ...ups];
  }
  const slotToWire = slot => slot?.uid ? ['pc', slot.uid] : snapshotWire(slot);
  function slotFromWire(wire) {
    if (!Array.isArray(wire)) return null;
    if (wire[0] === 'pc') return pc.find(entry => entry.uid === wire[1]) || null;
    const [id, shiny, level, rank, h, s1, l1, s2, l2] = wire;
    if (!catalog || !pokemonById(+id)) return null;
    return newSlot(+id, !!shiny, {level, rank, taste: {h: h || '', ups: [{stat: s1 || '', level: +l1 || 0}, {stat: s2 || '', level: +l2 || 0}]}});
  }
  const teamFromWire = (wire, size) => {
    const team = emptySlots(size);
    (wire || []).slice(0, size).forEach((slot, index) => { team[index] = slotFromWire(slot); });
    return team;
  };
  const toWire = () => ({
    s: state.buffs, tab: state.tab,
    l: {b: state.legend.boss, t: state.legend.tier, n: state.legend.runs, m: state.legend.team.map(slotToWire)},
    u: {th: state.under.theme, f: state.under.from, n: state.under.runs, m: state.under.team.map(slotToWire)},
    c: {ty: state.candy.type, n: state.candy.runs, m: state.candy.team.map(slotToWire)}
  });
  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(toWire()));
      localStorage.setItem(PC_KEY, JSON.stringify([...pc.map(entry => ({u: entry.uid, n: entry.note || '', w: snapshotWire(entry)})), ...pcUnknown]));
    } catch { /* private mode */ }
  }
  const sameMon = (a, b) => a.id === b.id && !!a.shiny === !!b.shiny; // same form, both normal or both shiny
  const newUid = () => `pc-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  function readJson(key) {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
  }
  // Before the first load of each game-data build, copy the stored data to a backup key, so an update can never lose it.
  // Only the newest BACKUP_KEEP copies are kept, so old builds never fill the storage.
  const BACKUP_PREFIX = 'pokecatch-backup-', BACKUP_KEEP = 3;
  function backupOnce() {
    try {
      const key = `${BACKUP_PREFIX}${catalog.build}`;
      if (localStorage.getItem(key)) return;
      const data = Object.fromEntries([STORAGE_KEY, LEGACY_KEY, PC_KEY, LEGEND_SAVED_KEY, SAVED_KEY, CANDY_SAVED_KEY].map(k => [k, readJson(k)]).filter(([, v]) => v != null));
      if (!Object.keys(data).length) return;
      pruneBackups(BACKUP_KEEP - 1); // make room first, so a nearly full storage still takes the new copy
      localStorage.setItem(key, JSON.stringify({at: new Date().toISOString(), data}));
    } catch { /* private mode or storage full */ }
  }
  function pruneBackups(keep) {
    const backups = Object.keys(localStorage).filter(k => k.startsWith(BACKUP_PREFIX))
      .map(k => ({k, at: String(readJson(k)?.at || '')})) // an unreadable copy sorts as the oldest
      .sort((a, b) => b.at.localeCompare(a.at));
    for (const {k} of backups.slice(keep)) localStorage.removeItem(k);
  }
  function restore() {
    let wire = readJson(STORAGE_KEY);
    const legacy = !wire && readJson(LEGACY_KEY);
    if (legacy) wire = {s: legacy.s, l: {b: legacy.b, t: legacy.t, n: legacy.n, m: legacy.m}};
    backupOnce();
    pc = []; pcUnknown = [];
    for (const item of readJson(PC_KEY) || []) {
      const slot = item && typeof item.u === 'string' ? slotFromWire(item.w) : null;
      if (!slot) { if (item) pcUnknown.push(item); continue; } // unreadable here: keep it for a later build
      if (!pc.some(other => sameMon(other, slot))) pc.push(Object.assign(slot, {uid: item.u, note: String(item.n || '')})); // one normal and one shiny of each form
    }
    state.legend.team = emptySlots(catalog.teamSize);
    state.under.team = emptySlots(catalog.underground.teamSize);
    state.candy.team = emptySlots(catalog.candy.teamSize);
    const rawSaved = (readJson(SAVED_KEY) || []).filter(Boolean);
    saved = rawSaved.filter(item => themeOf(item.theme));
    savedUnknown = rawSaved.filter(item => !themeOf(item.theme));
    const rawLegend = (readJson(LEGEND_SAVED_KEY) || []).filter(Boolean);
    legendSaved = rawLegend.filter(item => bosses.has(item.boss));
    legendUnknown = rawLegend.filter(item => !bosses.has(item.boss));
    const rawCandy = (readJson(CANDY_SAVED_KEY) || []).filter(Boolean);
    candySaved = rawCandy.filter(item => catalog.candy.types.includes(item.type));
    candyUnknown = rawCandy.filter(item => !catalog.candy.types.includes(item.type));
    if (!wire) return;
    state.buffs = Object.fromEntries(catalog.shinyDex.regions.map(region => [region.key, validBuff(wire.s?.[region.key])]));
    if (TABS.includes(wire.tab)) state.tab = wire.tab;
    const l = wire.l || {};
    if (bosses.has(l.b)) Object.assign(state.legend, {boss: l.b, region: bosses.get(l.b).regionKey, tier: +l.t || 0});
    if (LEGEND_RUNS.includes(+l.n)) state.legend.runs = +l.n;
    state.legend.team = teamFromWire(l.m, catalog.teamSize);
    const u = wire.u || {};
    if (themeOf(u.th)) state.under.theme = u.th;
    if (catalog.underground.starts.includes(+u.f)) state.under.from = +u.f;
    if (UNDER_RUNS.includes(+u.n)) state.under.runs = +u.n;
    state.under.team = teamFromWire(u.m, catalog.underground.teamSize);
    const c = wire.c || {};
    if (catalog.candy.types.includes(c.ty)) state.candy.type = c.ty;
    if (CANDY_RUNS.includes(+c.n)) state.candy.runs = +c.n;
    state.candy.team = teamFromWire(c.m, catalog.candy.teamSize);
  }
  function storeSaved() {
    try {
      localStorage.setItem(SAVED_KEY, JSON.stringify([...saved, ...savedUnknown]));
      localStorage.setItem(LEGEND_SAVED_KEY, JSON.stringify([...legendSaved, ...legendUnknown]));
      localStorage.setItem(CANDY_SAVED_KEY, JSON.stringify([...candySaved, ...candyUnknown]));
    } catch { /* private mode */ }
  }

  // ---------- shiny buff per region (account-wide) ----------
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
  const buffLine = buffs => catalog.shinyDex.regions.map(region => `${region.name} ${percent(buffs?.[region.key] || 0, 0)}`).join(', ');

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
  const statOptions = noneLabel => [['', noneLabel], ...catalog.taste.stats.map(stat => [stat, STAT_LABELS[stat]])];
  const requestTeam = team => team.filter(Boolean).map(slot => ({id: slot.id, shiny: slot.shiny, level: slot.level, rank: slot.rank,
    taste: slot.taste.h ? {h: slot.taste.h, up: Object.fromEntries(slot.taste.ups.filter(up => up.stat && +up.level > 0).map(up => [up.stat, +up.level]))} : null}));
  const tasteErrors = team => team.map((slot, index) => slot && tasteSummary(slot.taste).error ? `Ô ${index + 1}: ${tasteSummary(slot.taste).error}` : null).filter(Boolean);

  const shortSummary = slot => [`Lv ${slot.level}`, `R${slot.rank}`, slot.taste.h ? tasteText(tasteOf(slot)) : null].filter(Boolean).join(' · ');
  const tasteOf = slot => slot.taste.h ? {h: slot.taste.h, up: Object.fromEntries(slot.taste.ups.filter(up => up.stat && +up.level > 0).map(up => [up.stat, +up.level]))} : null;
  const slotName = slot => `${slot.shiny ? '✨ ' : ''}${pokemonById(slot.id).name}`;

  // Search box with a dropdown. A form the user has in My PC appears only as that PC Pokémon ({pc: entry}), listed first;
  // PC Pokémon in taken() are left out.
  function attachSearch(prefix, onPick, taken = () => []) {
    const search = $(`${prefix}-search`), list = $(`${prefix}-search-list`);
    let active = -1, results = [];
    const matcher = query => {
      let tokens = norm(query).split(/\s+/).filter(Boolean);
      const shinyOnly = tokens.includes('shiny');
      tokens = tokens.filter(token => token !== 'shiny');
      return entry => (!shinyOnly || entry.shiny) &&
        tokens.every(token => entry.search.includes(token) || (/^\d+$/.test(token) && entry.idText.startsWith(token)));
    };
    function searchResults(query) {
      if (!norm(query).trim()) return [];
      const matches = matcher(query);
      const head = norm(query).split(/\s+/).filter(token => token && token !== 'shiny')[0] || '';
      const score = entry => (entry.idText === head ? 0 : entry.search.startsWith(head) ? 1 : 2);
      const order = (a, b) => score(a) - score(b) || a.id - b.id || Number(a.shiny) - Number(b.shiny);
      const owned = new Set(pc.map(slot => `${slot.id}:${!!slot.shiny}`));
      const mine = pc.filter(slot => !taken().includes(slot)).map(slot => ({pc: slot, id: slot.id, shiny: slot.shiny, idText: String(slot.id),
        search: norm(`${pokemonById(slot.id).name} ${slot.note || ''}`)})).filter(matches).sort(order);
      return [...mine, ...entries.filter(entry => !owned.has(`${entry.id}:${!!entry.shiny}`) && matches(entry)).sort(order).slice(0, SEARCH_LIMIT)];
    }
    function row(entry, index) {
      const p = pokemonById(entry.id);
      const parts = entry.pc
        ? [el('span', {class: 'tag pc', text: 'PC'}), el('span', {text: p.name}), entry.shiny ? el('span', {class: 'star', text: '✨'}) : null,
          el('span', {class: 'num', text: `${shortSummary(entry.pc)}${entry.pc.note ? ` · ${entry.pc.note}` : ''}`})]
        : [el('span', {text: p.name}), entry.shiny ? el('span', {class: 'star', text: '✨ Shiny'}) : null,
          p.mega ? el('span', {class: 'tag', text: 'Mega'}) : null, p.legend ? el('span', {class: 'tag', text: 'Legend'}) : null,
          el('span', {class: 'num', text: `#${p.id}${p.region ? ` · ${regionName(p.region)}` : ''}`})];
      return el('li', {
        role: 'option', id: `${prefix}-opt-${index}`, 'aria-selected': index === active ? 'true' : 'false', class: entry.pc ? 'mine' : null,
        onpointerdown: event => { event.preventDefault(); choose(entry); }
      }, [icon(entry.id, 32, entry.shiny), ...parts]);
    }
    function renderDropdown() {
      const query = search.value.trim();
      if (!query) { closeDropdown(); return; }
      results = searchResults(query);
      active = results.length ? Math.min(Math.max(active, 0), results.length - 1) : -1;
      list.replaceChildren(...(results.length ? results.map(row) : [el('li', {class: 'empty', text: 'Không tìm thấy Pokémon.'})]));
      list.hidden = false;
      search.setAttribute('aria-expanded', 'true');
      if (active >= 0) {
        search.setAttribute('aria-activedescendant', `${prefix}-opt-${active}`);
        $(`${prefix}-opt-${active}`).scrollIntoView({block: 'nearest'});
      }
    }
    function closeDropdown() {
      list.hidden = true;
      search.setAttribute('aria-expanded', 'false');
      search.removeAttribute('aria-activedescendant');
      active = -1;
    }
    function choose(entry) {
      if (onPick(entry) === false) return;
      search.value = '';
      closeDropdown();
    }
    search.addEventListener('input', () => { active = 0; renderDropdown(); });
    search.addEventListener('focus', renderDropdown);
    search.addEventListener('blur', () => setTimeout(closeDropdown, 100));
    search.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (list.hidden) renderDropdown();
        if (!results.length) return;
        active = (active + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
        renderDropdown();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        if (results[active] && !list.hidden) choose(results[active]);
      } else if (event.key === 'Escape') closeDropdown();
    });
    return {enable: () => { search.disabled = false; }, focus: () => search.focus()};
  }

  // Level, Rank and Taste controls for one slot. `box` gets the invalid class; onEdit runs after each change.
  function slotFields(slot, box, onEdit) {
      const levelInput = el('input', {type: 'number', min: 1, max: catalog.maxLevel, value: slot.level, inputmode: 'numeric'});
      levelInput.addEventListener('change', () => {
        const value = Math.min(catalog.maxLevel, Math.max(1, Math.round(+levelInput.value) || catalog.maxLevel));
        levelInput.value = slot.level = value; onEdit();
      });
      const rankSelect = el('select', {}, Array.from({length: catalog.rankMax + 1}, (_, rank) => el('option', {value: rank, text: `R${rank}`})));
      rankSelect.value = slot.rank;
      rankSelect.addEventListener('change', () => { slot.rank = +rankSelect.value; onEdit(); });

      const line = el('div', {class: 'taste-line'});
      const down = el('select');
      fillSelect(down, statOptions('Không có Taste'), slot.taste.h);
      const upControls = slot.taste.ups.map(up => {
        const stat = el('select');
        fillSelect(stat, statOptions('—'), up.stat);
        const level = el('input', {type: 'number', min: 0, max: catalog.taste.max, step: 1, value: up.level, inputmode: 'numeric'});
        stat.addEventListener('change', () => {
          up.stat = stat.value;
          if (up.stat && !(+up.level > 0)) level.value = up.level = highestLevelLeft(slot.taste, up);
          refresh(true);
        });
        level.addEventListener('change', () => {
          level.value = up.level = Math.min(catalog.taste.max, Math.max(0, Math.round(+level.value) || 0)); refresh(true);
        });
        return {stat, level};
      });
      function refresh(edited) {
        for (const control of upControls) { control.stat.disabled = !slot.taste.h; control.level.disabled = !slot.taste.h; }
        const summary = tasteSummary(slot.taste);
        line.textContent = summary.error || summary.text;
        line.classList.toggle('err', !!summary.error);
        box.classList.toggle('invalid', !!summary.error);
        if (edited) onEdit();
      }
      down.addEventListener('change', () => { slot.taste.h = down.value; refresh(true); });
      const fields = [
        el('div', {class: 'pair'}, [el('label', {}, ['Level', levelInput]), el('label', {}, ['Rank', rankSelect])]),
        el('div', {class: 'taste'}, [
          el('label', {class: 'full'}, ['Taste · chỉ số giảm', down]),
          el('label', {}, ['Tăng 1', upControls[0].stat]), el('label', {}, [`Mức (0–${catalog.taste.max})`, upControls[0].level]),
          el('label', {}, ['Tăng 2', upControls[1].stat]), el('label', {}, [`Mức (0–${catalog.taste.max})`, upControls[1].level]),
          line])];
      refresh(false);
      return fields;
  }

  // A search box plus drag-and-drop slots bound to one team array (state[key].team).
  function createTeamEditor(key) {
    const message = $(`${key}-team-msg`), box = $(`${key}-team`);
    const team = () => state[key].team;
    let drag = null;
    const search = attachSearch(key, entry => {
      const index = team().indexOf(null);
      if (index < 0) {
        message.textContent = `Đội đã đủ ${team().length} Pokémon. Xóa bớt một con rồi chọn lại.`;
        return false;
      }
      if (entry.pc && team().includes(entry.pc)) {
        message.textContent = `${slotName(entry.pc)} trong PC đã có trong đội này (mỗi cá thể chỉ vào đội một lần).`;
        return false;
      }
      team()[index] = entry.pc || newSlot(entry.id, entry.shiny);
      message.textContent = `Đã thêm ${slotName(team()[index])}${entry.pc ? ' từ PC' : ''} vào ô ${index + 1}.`;
      changed();
      render();
    }, team);

    function slotCard(slot, index) {
      if (!slot) return el('div', {class: 'slot empty', 'data-index': index}, [el('span', {text: `Ô ${index + 1} · trống`})]);
      const p = pokemonById(slot.id);
      const card = el('div', {class: `slot${slot.uid ? ' linked' : ''}`, 'data-index': index});
      const head = el('div', {class: 'slot-head', title: 'Kéo để đổi chỗ'}, [
        el('span', {class: 'grip', text: '⋮⋮', 'aria-hidden': 'true'}), icon(slot.id, 40, slot.shiny),
        el('div', {}, [el('div', {class: 'name'}, [p.name, slot.shiny ? el('span', {class: 'star', text: ' ✨'}) : null,
          slot.uid ? el('span', {class: 'tag pc', text: 'PC', title: 'Pokémon trong My PC: sửa ở đây là sửa trong PC'}) : null]),
          el('div', {class: 'meta'}, [`Ô ${index + 1} · #${p.id}${p.region ? ` · ${regionName(p.region)}` : ''} `, typeTags(p.types)]),
          slot.note ? el('div', {class: 'meta', text: slot.note}) : null]),
        el('button', {class: 'remove', type: 'button', title: 'Bỏ khỏi đội', 'aria-label': `Bỏ ${p.name} khỏi ô ${index + 1}`,
          onclick: () => { team()[index] = null; changed(); render(); }}, '×')]);
      head.addEventListener('pointerdown', event => startDrag(event, index, card, p, slot));
      const owned = slot.uid ? null : pc.find(entry => sameMon(entry, slot));
      const toPc = slot.uid ? null : owned ? el('button', {type: 'button', class: 'to-pc', text: 'Dùng con trong PC',
        title: `PC đã có ${slotName(owned)} (${shortSummary(owned)}). Thay ô này bằng con đó; thông số trong ô hiện tại bỏ đi`,
        onclick: () => {
          if (team().includes(owned)) { message.textContent = `${slotName(owned)} trong PC đã có trong đội này.`; return; }
          team()[index] = owned;
          message.textContent = `Ô ${index + 1} giờ dùng ${slotName(owned)} trong PC.`;
          changed();
          render();
        }}) : el('button', {type: 'button', class: 'to-pc', text: 'Lưu vào PC',
        title: 'Thêm con này vào My PC với thông số đang có; sau đó sửa ở đây sẽ sửa trong PC',
        onclick: () => {
          const entry = Object.assign(structuredClone(slot), {uid: newUid(), note: ''});
          pc.push(entry);
          team()[index] = entry;
          message.textContent = `Đã lưu ${slotName(entry)} vào My PC.`;
          changed();
          render();
        }});
      card.append(head, el('div', {class: 'slot-body'}, [...slotFields(slot, card, changed), toPc]));
      return card;
    }
    // Empties every slot. PC entries stay in My PC; only this team's slots are cleared.
    const clear = $(`${key}-clear`);
    clear.addEventListener('click', () => {
      if (!team().some(Boolean)) return;
      team().fill(null);
      message.textContent = 'Đã xóa tất cả Pokémon khỏi đội.';
      changed();
      render();
    });
    function render() {
      box.replaceChildren(...team().map(slotCard));
      clear.disabled = !team().some(Boolean);
    }

    // Drag and drop with pointer events (mouse, pen and touch), only between this editor's slots.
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
        drag.ghost = el('div', {class: 'drag-ghost'}, [icon(drag.p.id, 32, drag.slot.shiny), drag.p.name + (drag.slot.shiny ? ' ✨' : '')]);
        document.body.append(drag.ghost);
      }
      drag.ghost.style.left = `${event.clientX + 12}px`;
      drag.ghost.style.top = `${event.clientY + 12}px`;
      const found = document.elementFromPoint(event.clientX, event.clientY)?.closest('.slot');
      const target = found && box.contains(found) ? found : null;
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
        [team()[index], team()[to]] = [team()[to], team()[index]];
        changed();
        render();
      }
    }
    return {render, enable: search.enable};
  }

  // ---------- My PC ----------
  const teamsUsing = entry => [['legend', 'Đội Boss Legend'], ['under', 'Đội Underground'], ['candy', 'Đội Candy Factory']].filter(([key]) => state[key].team.includes(entry)).map(([, label]) => label);
  function renderPc() {
    const filter = norm($('pc-filter').value.trim());
    const shown = pc.filter(entry => !filter || norm(`${pokemonById(entry.id).name} ${entry.note || ''} ${entry.id}`).includes(filter))
      .sort((a, b) => a.id - b.id || Number(a.shiny) - Number(b.shiny));
    $('pc-count').textContent = pc.length ? `${pc.length} Pokémon${filter ? ` · đang lọc ${shown.length}` : ''}` : '';
    $('pc-grid').replaceChildren(...shown.map(entry => {
      const title = `${slotName(entry)} · ${shortSummary(entry)}${entry.note ? ` · ${entry.note}` : ''}`;
      return el('button', {type: 'button', class: 'pc-item', title, 'aria-label': title, onclick: () => openPcDialog(entry)}, [
        icon(entry.id, 48, entry.shiny),
        entry.shiny ? el('span', {class: 'badge shiny', text: '✨'}) : null,
        entry.taste.h ? el('span', {class: 'badge taste', title: 'Có Taste'}) : null,
        entry.level !== catalog.maxLevel ? el('span', {class: 'badge lv', text: `Lv${entry.level}`}) : null,
        el('span', {class: 'badge rank', text: `R${entry.rank}`})]);
    }), el('button', {type: 'button', class: 'pc-item add', text: '+', title: 'Thêm Pokémon vào PC', 'aria-label': 'Thêm Pokémon vào PC',
      onclick: () => pcSearch.focus()}));
    $('pc-empty').hidden = pc.length > 0;
  }
  function addToPc(entry) {
    const existing = pc.find(other => sameMon(other, entry));
    if (existing) { openPcDialog(existing); return; }
    const slot = Object.assign(newSlot(entry.id, entry.shiny), {uid: newUid(), note: ''});
    pc.push(slot);
    changed();
    renderPc();
    openPcDialog(slot);
  }
  function openPcDialog(entry) {
    const dialog = $('pc-dialog');
    const p = pokemonById(entry.id);
    const box = el('div', {class: 'pc-edit'});
    const usage = el('p', {class: 'hint'});
    const showUsage = () => {
      const used = teamsUsing(entry);
      usage.textContent = used.length ? `Đang dùng trong: ${used.join(' · ')}. Sửa ở đây sẽ đổi cả trong đội.` : 'Chưa nằm trong đội nào.';
    };
    const onEdit = () => { changed(); renderPc(); };
    const note = el('input', {type: 'text', maxlength: 40, value: entry.note || '', placeholder: 'Ví dụ: con tốc, con đi Underground…'});
    note.addEventListener('change', () => { entry.note = note.value.trim(); onEdit(); });
    const remove = el('button', {type: 'button', class: 'danger', text: 'Xóa khỏi PC', onclick: () => {
      const used = teamsUsing(entry);
      const question = used.length ? `${slotName(entry)} đang nằm trong ${used.join(' và ')}. Xóa khỏi PC và bỏ nó ra khỏi các đội đó?` : `Xóa ${slotName(entry)} khỏi PC?`;
      if (!confirm(question)) return;
      pc = pc.filter(other => other !== entry);
      for (const key of TEAM_TABS) state[key].team = state[key].team.map(slot => slot === entry ? null : slot);
      changed();
      renderPc();
      for (const editor of Object.values(editors)) editor.render();
      dialog.close();
    }});
    box.append(...slotFields(entry, box, onEdit), el('label', {class: 'full'}, ['Ghi chú', note]));
    showUsage();
    dialog.replaceChildren(el('div', {class: 'pc-dialog'}, [
      el('div', {class: 'pc-head'}, [icon(entry.id, 64, entry.shiny), el('div', {}, [
        el('div', {class: 'name'}, [p.name, entry.shiny ? el('span', {class: 'star', text: ' ✨'}) : null]),
        el('div', {class: 'meta'}, [`#${p.id}${p.region ? ` · ${regionName(p.region)}` : ''} `, typeTags(p.types)])]),
        el('button', {type: 'button', class: 'close', text: '×', 'aria-label': 'Đóng', onclick: () => dialog.close()})]),
      box, usage,
      el('div', {class: 'pc-actions'}, [remove, el('button', {type: 'button', class: 'primary', text: 'Xong', onclick: () => dialog.close()})])]));
    dialog.showModal();
  }

  // ---------- tabs ----------
  function showTab(tab) {
    state.tab = tab;
    for (const name of TABS) {
      $(`tab-${name}`).setAttribute('aria-selected', String(name === tab));
      $(`panel-${name}`).hidden = name !== tab;
    }
    // A PC Pokémon may have been edited on another tab: redraw what becomes visible.
    if (tab === 'pc') renderPc();
    else editors[tab].render();
    if (tab === 'candy') renderCandyPicker(); // the game's day may have changed since
    save();
  }

  // ---------- boss picker ----------
  function renderBossPicker() {
    const legend = state.legend;
    legend.region = fillSelect($('region'), catalog.regions.map(region => [region.key, region.name]), legend.region);
    const region = catalog.regions.find(r => r.key === legend.region);
    legend.boss = fillSelect($('boss'), region.bosses.map(boss => [boss.key, boss.name]), legend.boss);
    const boss = bosses.get(legend.boss);
    legend.tier = +fillSelect($('tier'), (boss.tiers || [0]).map(tier => [tier, difficultyLabel(boss, tier)]), legend.tier);
    $('legend-runs').value = String(legend.runs);
    const place = boss.megaRaid ? 'Vào thẳng trận Legend Mega Raid.' : boss.league ? 'Đánh toàn bộ League Elite, hồi phục theo luật game.' :
      boss.roaming && !legend.tier ? 'Trận roaming trên map.' :
      `${boss.place}. ${boss.worldBoss ? 'Vào thẳng trận sau khi phá giáp.' : `${legend.tier ? 0 : boss.wildBefore} trận hoang dã trước boss, không hồi máu giữa đường.`}`;
    $('boss-info').replaceChildren(...[boss.league ? null : icon(boss.id, 40), el('div', {}, [
      el('div', {}, [el('b', {text: boss.name}), ' ', typeTags(boss.types)]),
      el('div', {class: 'hint', text: place})])].filter(Boolean));
  }

  // ---------- biome picker ----------
  function renderBiomePicker() {
    const under = state.under, info = catalog.underground;
    under.theme = fillSelect($('biome'), info.themes.map(theme => [theme.key, theme.name]), under.theme);
    under.from = +fillSelect($('from'), info.starts.map(floor => [floor, `Tầng ${floor}`]), under.from);
    $('under-runs').value = String(under.runs);
    const theme = themeOf(under.theme);
    $('biome-info').replaceChildren(el('div', {}, [
      el('div', {}, [el('b', {text: theme.name}), ' ', typeTags(theme.types)]),
      el('div', {class: 'hint', text: `Đội ${info.teamSize} Pokémon, tối đa ${number.format(info.floors)} tầng. Tầng xuất phát cao hơn cần đã đạt tầng đó trong game.`})]));
  }

  // ---------- Candy Factory picker ----------
  const typeName = type => type[0].toUpperCase() + type.slice(1);
  // The game's day (Europe/Paris date): the trainers of every floor are rolled from it.
  const PARIS_DAY = new Intl.DateTimeFormat('en-CA', {timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit'});
  const gameDay = () => PARIS_DAY.format(new Date());
  function renderCandyPicker() {
    const candy = state.candy, info = catalog.candy;
    candy.type = fillSelect($('candy-type'), [['', '— Chọn hệ —'], ...info.types.map(type => [type, typeName(type)])], candy.type);
    $('candy-runs').value = String(candy.runs);
    $('candy-info').replaceChildren(el('div', {}, [
      candy.type ? el('div', {}, [el('b', {text: `Hệ ${typeName(candy.type)}`}), ' ', typeTags([candy.type])]) : null,
      el('div', {class: 'hint', text: 'Hệ của Candy Factory do server game chọn mỗi ngày: mở Candy Factory trong game để xem hệ hôm nay rồi chọn đúng hệ đó ở đây.'}),
      el('div', {class: 'hint', text: `Game random đội đối thủ của từng tầng theo ngày, nên cùng một hệ nhưng mỗi ngày gặp đối thủ khác nhau. Khi bấm Check, trang lấy đúng ngày của game lúc đó (giờ Paris, hôm nay là ${gameDay()}); sang ngày mới cần check lại.`})]));
  }

  // ---------- check ----------
  const WIRE_KEY = {legend: 'l', under: 'u', candy: 'c'};
  const signature = key => {
    const {m, ...choice} = toWire()[WIRE_KEY[key]];
    return JSON.stringify([key, state.buffs, choice, state[key].team.map(snapshotWire)]);
  };
  function changed() {
    save();
    for (const key of TEAM_TABS) {
      const stale = $(`${key}-result`).querySelector('.stale');
      if (stale) stale.hidden = !(lastCheck[key] && lastCheck[key].signature !== signature(key));
    }
  }
  const setStatus = (key, text, error = false) => {
    $(`${key}-status`).textContent = text;
    $(`${key}-status`).classList.toggle('err', error);
  };
  function startWorker() {
    worker = new Worker(`worker.js${VERSION}`);
    worker.onmessage = ({data}) => {
      if (data.type === 'catalog') {
        workerReady = true;
        if (running) setStatus(running, 'Dữ liệu game đã sẵn sàng, đang mô phỏng…');
        storeCatalog(data.catalog);
        try { onCatalog(data.catalog); } catch (error) { bootFailed(error.message || String(error)); throw error; }
      }
      else if (data.type === 'progress') onProgress('legend', data.done / data.runs, `Đang mô phỏng ${data.done}/${data.runs} lượt · tạm tính ${percent(data.wins / data.done)} thắng`);
      else if (data.type === 'under-progress') onProgress('under', data.done / data.runs, `Đang mô phỏng ${data.done}/${data.runs} chuyến · tạm tính ${number.format(data.floors)} tầng`);
      else if (data.type === 'result') onLegendResult(data.result);
      else if (data.type === 'under-result') onUnderResult(data.result);
      else if (data.type === 'candy-progress') onProgress('candy', data.done / data.runs, `Đang mô phỏng ${data.done}/${data.runs} lượt · tạm tính ${number.format(data.floors)} tầng`);
      else if (data.type === 'candy-result') onCandyResult(data.result);
      else if (data.type === 'error') onError(data.message);
    };
    worker.onerror = event => onError(event.message || 'Không tải được worker. Hãy mở trang qua http(s), không mở trực tiếp file.');
  }
  function setRunning(key) {
    running = key;
    for (const name of TEAM_TABS) {
      $(`${name}-check`).disabled = !!key || !catalog;
      $(`${name}-stop`).hidden = key !== name;
      $(`${name}-progress`).hidden = key !== name;
    }
    for (const id of ['region', 'boss', 'tier', 'legend-runs', 'biome', 'from', 'under-runs', 'candy-type', 'candy-runs']) $(id).disabled = !!key || !catalog;
    for (const input of $('buffs').querySelectorAll('input')) input.disabled = !!key;
  }
  function startCheck(key, type, request) {
    lastCheck[key] = {signature: signature(key), result: null};
    setRunning(key);
    $(`${key}-progress`).firstElementChild.style.width = '0';
    if (!workerReady) setStatus(key, 'Đang chuẩn bị dữ liệu game, sẽ tự chạy ngay sau đó…');
    worker.postMessage({type, request}); // queued by the browser until the worker has loaded
  }
  function storeCatalog(data) {
    try {
      const text = JSON.stringify({v: VERSION, catalog: data});
      if (localStorage.getItem(CATALOG_KEY) !== text) localStorage.setItem(CATALOG_KEY, text);
    } catch { /* private mode or storage full: the page just waits for the worker next time */ }
  }
  function checkLegend() {
    const legend = state.legend;
    if (!legend.team.some(Boolean)) { setStatus('legend', 'Hãy thêm ít nhất 1 Pokémon vào đội.', true); return; }
    const bad = tasteErrors(legend.team);
    if (bad.length) { setStatus('legend', bad.join('\n'), true); return; }
    const boss = bosses.get(legend.boss);
    setStatus('legend', `Đang mô phỏng 0/${legend.runs} lượt…`);
    startCheck('legend', 'check', {
      boss: boss.league ? {league: boss.league, tier: legend.tier} : {zoneId: boss.zoneId, foeId: boss.foeId, tier: legend.tier},
      shinyBuff: state.buffs, runs: legend.runs, team: requestTeam(legend.team)});
  }
  function checkUnder() {
    const under = state.under;
    const size = catalog.underground.teamSize;
    if (under.team.filter(Boolean).length !== size) { setStatus('under', `Đội Underground cần đủ ${size} Pokémon.`, true); return; }
    const bad = tasteErrors(under.team);
    if (bad.length) { setStatus('under', bad.join('\n'), true); return; }
    setStatus('under', `Đang mô phỏng 0/${under.runs} chuyến…`);
    startCheck('under', 'under-check', {theme: under.theme, from: under.from, shinyBuff: state.buffs, runs: under.runs, team: requestTeam(under.team)});
  }
  function checkCandy() {
    const candy = state.candy;
    if (!candy.type) { setStatus('candy', 'Hãy chọn hệ Candy Factory hôm nay (xem trong game).', true); return; }
    if (!candy.team.some(Boolean)) { setStatus('candy', 'Hãy thêm ít nhất 1 Pokémon vào đội.', true); return; }
    const bad = tasteErrors(candy.team);
    if (bad.length) { setStatus('candy', bad.join('\n'), true); return; }
    setStatus('candy', `Đang mô phỏng 0/${candy.runs} lượt…`);
    startCheck('candy', 'candy-check', {type: candy.type, shinyBuff: state.buffs, runs: candy.runs, team: requestTeam(candy.team)});
  }
  function stop() {
    const key = running;
    worker.terminate();
    workerReady = false;
    startWorker();
    worker.postMessage({type: 'catalog'});
    setRunning(null);
    if (key) setStatus(key, 'Đã dừng.');
  }
  function onProgress(key, share, text) {
    $(`${key}-progress`).firstElementChild.style.width = `${share * 100}%`;
    setStatus(key, text);
  }
  function onError(message) {
    if (!catalog && bootFailed(message)) return; // the page never loaded: say so on the cover
    const key = running || state.tab;
    setRunning(null);
    setStatus(key, message, true);
  }

  // ---------- results ----------
  function statsTable(team) {
    return el('div', {class: 'wrap'}, [el('table', {}, [
      el('thead', {}, el('tr', {}, ['Pokémon', 'Lv', 'Rank', 'Taste', ...Object.values(STAT_LABELS)].map(text => el('th', {text})))),
      el('tbody', {}, team.map(mon => el('tr', {}, [
        el('td', {}, [icon(mon.id, 28, mon.shiny), ` ${mon.name}${mon.shiny ? ' ✨' : ''}`]),
        el('td', {text: mon.level}), el('td', {text: `R${mon.rank}`}), el('td', {text: tasteText(mon.taste)}),
        ...Object.keys(STAT_LABELS).map(stat => el('td', {text: mon.stats[stat]}))])))])]);
  }
  const bigStat = (value, label, extra = '') => el('div', {class: `stat ${extra}`}, [el('b', {text: value}), el('span', {text: label})]);
  const staleNote = () => el('p', {class: 'hint stale', hidden: true, text: 'Đội, lựa chọn hoặc buff đã thay đổi sau lần check này. Bấm Check để tính lại.'});
  function showResult(key, nodes) {
    const box = $(`${key}-result`);
    box.replaceChildren(...nodes);
    box.hidden = false;
    box.scrollIntoView({behavior: 'smooth', block: 'nearest'});
  }

  function onLegendResult(result) {
    setRunning(null);
    setStatus('legend', `Xong ${result.runs} lượt.`);
    lastCheck.legend.result = result;
    const boss = bosses.get(state.legend.boss);
    const goal = boss?.league ? 'thắng toàn chuỗi League Elite' : 'hạ boss (không phải tỉ lệ bắt)';
    const rate = result.rate;
    const wire = toWire().l;
    const team = state.legend.team.map(snapshotWire);
    const saveButton = el('button', {type: 'button', class: 'primary', text: 'Save đội này'});
    saveButton.addEventListener('click', () => {
      legendSaved.push({id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, at: result.at, boss: wire.b, tier: result.boss.tier,
        rate, wins: result.wins, runs: result.runs, winTimeMs: result.winTimeMs, buffs: result.shinyBuff, team});
      storeSaved();
      renderLegendSaved();
      saveButton.disabled = true;
      saveButton.textContent = 'Đã lưu';
    });
    showResult('legend', [
      el('h2', {text: `${result.boss.name} · ${difficultyLabel(boss, result.boss.tier)}`}),
      staleNote(),
      el('div', {class: 'big'}, [
        bigStat(percent(rate), `Tỉ lệ ${goal}`, rate >= .8 ? 'good' : rate < .5 ? 'low' : ''),
        bigStat(formatTime(result.winTimeMs), 'Thời gian trung bình các lượt thắng'),
        bigStat(`${result.wins}/${result.runs}`, `Khoảng tin cậy 95%: ${percent(result.interval[0])} – ${percent(result.interval[1])}`)]),
      statsTable(result.team),
      el('p', {class: 'hint', text: `Buff shiny: ${buffLine(result.shinyBuff)} · chỉ số như game hiển thị · thời gian theo tốc độ nhanh nhất của game.`}),
      el('div', {class: 'save-row'}, [saveButton, el('span', {class: 'hint', text: 'Lưu thành một dòng trong bảng Đội đã lưu bên dưới.'})])]);
  }

  function lootText(loot) {
    const tiers = catalog.underground.geodeTiers;
    const geodes = loot.geodes.flatMap((count, tier) => count > 0 ? [`${tiers[tier]} ${number.format(count)}`] : []);
    return [`${number.format(Math.round(loot.money))} Pokédollars`, `${number.format(loot.shards)} Shard`,
      geodes.length ? `Geode ${geodes.join(' / ')}` : null,
      loot.fossils ? `Hóa thạch ${number.format(loot.fossils)}` : null, loot.plates ? `Plate ${number.format(loot.plates)}` : null].filter(Boolean).join(' · ');
  }
  function onUnderResult(result) {
    setRunning(null);
    setStatus('under', `Xong ${result.runs} chuyến.`);
    const check = lastCheck.under;
    check.result = result;
    const team = state.under.team.map(snapshotWire);
    const f = result.floors;
    const saveButton = el('button', {type: 'button', class: 'primary', text: 'Save đội này'});
    saveButton.addEventListener('click', () => {
      saved.push({id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, at: result.at, theme: result.theme.key,
        from: result.from, runs: result.runs, floors: f, timeMs: result.timeMs, loot: result.loot, buffs: result.shinyBuff, team});
      storeSaved();
      renderSaved();
      saveButton.disabled = true;
      saveButton.textContent = 'Đã lưu';
    });
    showResult('under', [
      el('h2', {text: `${result.theme.name} · xuất phát tầng ${result.from}`}),
      staleNote(),
      el('div', {class: 'big'}, [
        bigStat(number.format(f.average), 'Số tầng trung bình đạt được'),
        bigStat(`${f.low} – ${f.high}`, `80% số chuyến nằm trong khoảng này (thấp nhất ${f.min}, cao nhất ${f.max})`),
        bigStat(formatTime(result.timeMs), 'Thời gian chuyến trung bình')]),
      el('p', {class: 'loot', text: `Thưởng trung bình mỗi chuyến: ${lootText(result.loot)}.`}),
      statsTable(result.team),
      el('p', {class: 'hint', text: `${result.runs} chuyến · buff shiny: ${buffLine(result.shinyBuff)} · chỉ số như game hiển thị.`}),
      el('div', {class: 'save-row'}, [saveButton, el('span', {class: 'hint', text: 'Lưu vào bảng bên dưới, trong cột của biome này.'})])]);
  }

  function onCandyResult(result) {
    setRunning(null);
    setStatus('candy', `Xong ${result.runs} lượt.`);
    lastCheck.candy.result = result;
    const f = result.floors, items = catalog.candy.items;
    const loot = Object.entries(result.loot).filter(([, count]) => count > 0).map(([item, count]) => `${items[item] || item} ${number.format(count)}`);
    const team = state.candy.team.map(snapshotWire);
    const saveButton = el('button', {type: 'button', class: 'primary', text: 'Save đội này'});
    saveButton.addEventListener('click', () => {
      candySaved.push({id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, at: result.at || new Date().toISOString(), day: result.day,
        type: result.type, runs: result.runs, floors: f, timeMs: result.timeMs, loot: result.loot, buffs: result.shinyBuff, team});
      storeSaved(); renderCandySaved();
      saveButton.disabled = true; saveButton.textContent = 'Đã lưu';
    });
    showResult('candy', [
      el('h2', {text: `Candy Factory · hệ ${typeName(result.type)} · ngày ${result.day}`}),
      staleNote(),
      el('div', {class: 'big'}, [
        bigStat(number.format(f.average), 'Số tầng trung bình vượt qua'),
        bigStat(`${f.low} – ${f.high}`, `80% số lượt nằm trong khoảng này (thấp nhất ${f.min}, cao nhất ${f.max})`),
        bigStat(formatTime(result.timeMs), 'Thời gian lượt trung bình (tốc độ nhanh nhất)')]),
      el('p', {class: 'loot', text: loot.length ? `Thưởng trung bình mỗi lượt: ${loot.join(' · ')}.` : 'Chưa qua tầng nào có thưởng.'}),
      el('p', {class: 'hint', text: `Đối thủ tầng 1 ngày ${result.day}: ${result.firstFloor.map(mon => mon.name).join(', ')}. Ngày khác cùng hệ sẽ gặp đội khác.`}),
      f.max >= result.capped ? el('p', {class: 'hint', text: `Có lượt chạm giới hạn mô phỏng ${number.format(result.capped)} tầng nên số tầng thật có thể cao hơn.`}) : null,
      statsTable(result.team),
      el('p', {class: 'hint', text: `${result.runs} lượt · buff shiny: ${buffLine(result.shinyBuff)} · chỉ số như game hiển thị. Kết quả chỉ đúng cho ngày ${result.day}.`}),
      el('div', {class: 'save-row'}, [saveButton, el('span', {class: 'hint', text: 'Lưu thành một dòng trong bảng Đội đã lưu bên dưới.'})])].filter(Boolean));
  }

  // ---------- saved Boss Legend teams: one row per team ----------
  const slotTitle = slot => `${slot.shiny ? '✨ ' : ''}${pokemonById(slot.id).name} · Lv ${slot.level} · R${slot.rank}${slot.taste.h ? ` · Taste ${tasteText({h: slot.taste.h, up: Object.fromEntries(slot.taste.ups.filter(up => up.stat && up.level > 0).map(up => [up.stat, up.level]))})}` : ''}`;
  // A saved team reopened: a Pokémon whose form (and shiny) is in My PC becomes that PC Pokémon again, with the PC's
  // current settings; the rest stay temporary copies of the snapshot. Returns the team and the status line.
  function openSavedTeam(wire, size) {
    const team = teamFromWire(wire, size), differs = [];
    team.forEach((slot, index) => {
      const owned = slot && pc.find(entry => entry.id === slot.id && entry.shiny === slot.shiny);
      if (!owned) return;
      if (JSON.stringify(snapshotWire(owned)) !== JSON.stringify(snapshotWire(slot))) differs.push(`ô ${index + 1}`);
      team[index] = owned;
    });
    const note = differs.length ? ` Con trong PC ở ${differs.join(', ')} đang có thông số khác lúc lưu; dùng thông số hiện tại trong PC.` : '';
    return {team, status: `Đã mở đội đã lưu.${note} Bấm Check để tính lại với buff hiện tại.`};
  }
  function openLegendSaved(item) {
    const boss = bosses.get(item.boss);
    const opened = openSavedTeam(item.team, catalog.teamSize);
    Object.assign(state.legend, {boss: item.boss, region: boss.regionKey, tier: item.tier, team: opened.team});
    renderBossPicker();
    legendEditor.render();
    changed();
    setStatus('legend', opened.status);
    $('panel-legend').scrollIntoView({behavior: 'smooth', block: 'start'});
  }
  function renderLegendSaved() {
    if (!legendSaved.length) {
      $('legend-saved').replaceChildren(el('p', {class: 'hint', text: 'Chưa có đội. Check xong bấm Save đội này để lưu.'}));
      return;
    }
    const bossName = item => bosses.get(item.boss).name;
    const rows = [...legendSaved].sort((a, b) => bossName(a).localeCompare(bossName(b)) || a.tier - b.tier || b.rate - a.rate);
    $('legend-saved').replaceChildren(el('table', {class: 'saved-table'}, [
      el('thead', {}, el('tr', {}, ['Boss', 'Cấp', 'Đội', 'Tỉ lệ thắng', 'TG thắng TB', 'Lượt', 'Ngày', ''].map(text => el('th', {text})))),
      el('tbody', {}, rows.map(item => {
        const boss = bosses.get(item.boss);
        const mons = item.team.map(slotFromWire).filter(Boolean);
        return el('tr', {}, [
          el('td', {text: boss.name}),
          el('td', {text: difficultyLabel(boss, item.tier)}),
          el('td', {}, el('div', {class: 'mons'}, mons.map(slot => {
            const mon = icon(slot.id, 30, slot.shiny);
            mon.title = slotTitle(slot);
            mon.removeAttribute('aria-hidden');
            return mon;
          }))),
          el('td', {class: 'num'}, el('span', {class: `rate ${item.rate >= .8 ? 'good' : item.rate < .5 ? 'low' : ''}`, text: percent(item.rate)})),
          el('td', {class: 'num', text: formatTime(item.winTimeMs)}),
          el('td', {class: 'num', text: number.format(item.runs)}),
          el('td', {text: new Date(item.at).toLocaleDateString('vi-VN'), title: `Buff shiny: ${buffLine(item.buffs)}`}),
          el('td', {}, el('div', {class: 'btns'}, [
            el('button', {type: 'button', text: 'Mở', title: 'Mở đội này để chỉnh và check lại', onclick: () => openLegendSaved(item)}),
            el('button', {type: 'button', text: 'Xóa', onclick: () => {
              if (!confirm('Xóa đội đã lưu này?')) return;
              legendSaved = legendSaved.filter(other => other !== item);
              storeSaved();
              renderLegendSaved();
            }})]))]);
      }))]));
  }

  // ---------- saved Candy Factory teams: one row per team ----------
  function openCandySaved(item) {
    const opened = openSavedTeam(item.team, catalog.candy.teamSize);
    Object.assign(state.candy, {type: item.type, team: opened.team});
    renderCandyPicker(); candyEditor.render(); changed();
    setStatus('candy', `${opened.status} Đối thủ đổi theo ngày: kết quả cũ là của ngày ${item.day}.`);
    $('panel-candy').scrollIntoView({behavior: 'smooth', block: 'start'});
  }
  function renderCandySaved() {
    if (!candySaved.length) { $('candy-saved').replaceChildren(el('p', {class: 'hint', text: 'Chưa có đội. Check xong bấm Save đội này để lưu.'})); return; }
    const rows = [...candySaved].sort((a, b) => a.type.localeCompare(b.type) || b.floors.average - a.floors.average);
    $('candy-saved').replaceChildren(el('table', {class: 'saved-table'}, [
      el('thead', {}, el('tr', {}, ['Hệ', 'Đội', 'Tầng TB', '80%', 'TG TB', 'Lượt', 'Ngày game', ''].map(text => el('th', {text})))),
      el('tbody', {}, rows.map(item => {
        const mons = item.team.map(slotFromWire).filter(Boolean);
        return el('tr', {}, [
          el('td', {text: typeName(item.type)}),
          el('td', {}, el('div', {class: 'mons'}, mons.map(slot => { const mon = icon(slot.id, 30, slot.shiny); mon.title = slotTitle(slot); mon.removeAttribute('aria-hidden'); return mon; }))),
          el('td', {class: 'num', text: number.format(item.floors.average)}),
          el('td', {class: 'num', text: `${item.floors.low}–${item.floors.high}`}),
          el('td', {class: 'num', text: formatTime(item.timeMs)}),
          el('td', {class: 'num', text: number.format(item.runs)}),
          el('td', {text: item.day || new Date(item.at).toLocaleDateString('vi-VN'), title: `Buff shiny: ${buffLine(item.buffs)}`}),
          el('td', {}, el('div', {class: 'btns'}, [
            el('button', {type: 'button', text: 'Mở', title: 'Mở đội này để chỉnh và check lại', onclick: () => openCandySaved(item)}),
            el('button', {type: 'button', text: 'Xóa', onclick: () => {
              if (!confirm('Xóa đội đã lưu này?')) return;
              candySaved = candySaved.filter(other => other !== item); storeSaved(); renderCandySaved();
            }})]))]);
      }))]));
  }

  // ---------- saved Underground teams ----------
  function openSaved(item) {
    state.under.theme = item.theme;
    state.under.from = item.from;
    const opened = openSavedTeam(item.team, catalog.underground.teamSize);
    state.under.team = opened.team;
    renderBiomePicker();
    underEditor.render();
    changed();
    setStatus('under', opened.status);
    $('panel-under').scrollIntoView({behavior: 'smooth', block: 'start'});
  }
  function savedCard(item) {
    const mons = item.team.map(slotFromWire).filter(Boolean);
    const date = new Date(item.at).toLocaleDateString('vi-VN');
    return el('div', {class: 'saved'}, [
      el('div', {}, [el('span', {class: 'avg', text: number.format(item.floors.average)}), el('span', {class: 'muted', text: ' tầng TB'})]),
      el('div', {class: 'muted', text: `${item.floors.low}–${item.floors.high} · ${formatTime(item.timeMs)} · từ tầng ${item.from}`}),
      ...mons.map(slot => el('div', {class: 'mon', title: `Lv ${slot.level} · R${slot.rank} · Taste ${tasteText(slot.taste.h ? {h: slot.taste.h, up: Object.fromEntries(slot.taste.ups.filter(up => up.stat && up.level > 0).map(up => [up.stat, up.level]))} : null)}`},
        [icon(slot.id, 28, slot.shiny), el('span', {text: `${slot.shiny ? '✨ ' : ''}${pokemonById(slot.id).name}`})])),
      el('div', {class: 'muted', text: `${number.format(item.loot.shards)} Shard · Geode Legend ${number.format(item.loot.geodes[3] || 0)}`}),
      el('div', {class: 'muted', text: `${item.runs} chuyến · ${date}`}),
      el('div', {class: 'btns'}, [
        el('button', {type: 'button', text: 'Mở', title: 'Mở đội này để chỉnh và check lại', onclick: () => openSaved(item)}),
        el('button', {type: 'button', text: 'Xóa', onclick: () => {
          if (!confirm('Xóa đội đã lưu này?')) return;
          saved = saved.filter(other => other !== item);
          storeSaved();
          renderSaved();
        }})])]);
  }
  function renderSaved() {
    $('saved').replaceChildren(...catalog.underground.themes.map(theme => {
      const items = saved.filter(item => item.theme === theme.key).sort((a, b) => b.floors.average - a.floors.average);
      return el('div', {class: 'col'}, [
        el('div', {class: 'col-head'}, [theme.name, typeTags(theme.types)]),
        ...(items.length ? items.map(savedCard) : [el('div', {class: 'col-empty', text: 'Chưa có đội.'})])]);
    }));
  }

  // ---------- export / import: one JSON file with everything this page keeps in localStorage ----------
  const DATA_KEYS = [STORAGE_KEY, PC_KEY, LEGEND_SAVED_KEY, SAVED_KEY, CANDY_SAVED_KEY];
  const EXPORT_APP = 'pokecatch-check-team';
  function exportData() {
    if (catalog) save(); // before the catalog loads, state is not restored yet: export what is stored
    const data = Object.fromEntries(DATA_KEYS.map(key => [key, readJson(key)]).filter(([, value]) => value != null));
    const file = new Blob([JSON.stringify({app: EXPORT_APP, version: 1, at: new Date().toISOString(), data}, null, 1)], {type: 'application/json'});
    const link = el('a', {href: URL.createObjectURL(file), download: `pokecatch-check-team-${new Date().toISOString().slice(0, 10)}.json`});
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  async function importData(file) {
    let parsed;
    try { parsed = JSON.parse(await file.text()); } catch { parsed = null; }
    const data = parsed?.app === EXPORT_APP && parsed.data && typeof parsed.data === 'object' ? parsed.data : null;
    if (!data || !DATA_KEYS.some(key => key in data)) { alert('File không đúng: hãy chọn file đã tạo bằng nút Xuất dữ liệu.'); return; }
    const count = (key, part) => (Array.isArray(data[key]) ? data[key].length : 0) + part;
    const summary = `${count(PC_KEY, ' Pokémon trong PC')}, ${count(LEGEND_SAVED_KEY, ' đội Boss Legend')}, ${count(SAVED_KEY, ' đội Underground')} và ${count(CANDY_SAVED_KEY, ' đội Candy Factory')} đã lưu`;
    const when = parsed.at ? ` (xuất lúc ${new Date(parsed.at).toLocaleString('vi-VN')})` : '';
    if (!confirm(`Nạp file${when}: ${summary}, kèm buff shiny và đội đang xếp.\nToàn bộ dữ liệu hiện tại trên trang sẽ bị thay. Tiếp tục?`)) return;
    try {
      for (const key of DATA_KEYS) {
        if (data[key] == null) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(data[key]));
      }
    } catch { alert('Trình duyệt không cho lưu dữ liệu (chế độ ẩn danh?).'); return; }
    location.reload();
  }

  // ---------- startup ----------
  let legendEditor, underEditor, candyEditor, pcSearch;
  const editors = {};
  function onCatalog(data) {
    if (catalog) return; // a restarted worker sends the catalog again
    catalog = data;
    for (const region of catalog.regions) for (const boss of region.bosses) bosses.set(boss.key, {...boss, regionKey: region.key});
    entries = catalog.pokemon.flatMap(p => [false, ...(p.shinyAllowed ? [true] : [])].map(shiny => ({
      ...p, shiny, search: norm(p.name), idText: String(p.id)})));
    $('build').textContent = `Dữ liệu game: build ${catalog.build}.`;
    restore();
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    legendEditor = createTeamEditor('legend');
    underEditor = createTeamEditor('under');
    candyEditor = createTeamEditor('candy');
    Object.assign(editors, {legend: legendEditor, under: underEditor, candy: candyEditor});
    pcSearch = attachSearch('pc', entry => (entry.pc ? openPcDialog(entry.pc) : addToPc(entry)));
    pcSearch.enable();
    $('pc-filter').disabled = false;
    renderBuffs();
    renderBossPicker();
    renderBiomePicker();
    renderCandyPicker();
    for (const editor of Object.values(editors)) { editor.render(); editor.enable(); }
    renderSaved();
    renderLegendSaved();
    renderCandySaved();
    showTab(state.tab);
    setRunning(null);
    bootDone();
  }
  $('tab-pc').addEventListener('click', () => showTab('pc'));
  // Discord user ID (the number in discord.com/users/<id>): set it to link straight to the profile, where "Message" opens a DM.
  // While it is empty, clicking the name copies it instead.
  const DISCORD_NAME = 'kobasac', DISCORD_USER_ID = '1528600264272117800';
  $('donate-open').addEventListener('click', () => $('donate-dialog').showModal());
  $('donate-close').addEventListener('click', () => $('donate-dialog').close());
  $('donate-dialog').addEventListener('click', event => { if (event.target === $('donate-dialog')) $('donate-dialog').close(); });
  function linkDiscord(link) {
    if (DISCORD_USER_ID) { Object.assign(link, {href: `https://discord.com/users/${DISCORD_USER_ID}`, target: '_blank', rel: 'noopener', title: 'Mở trang Discord của kobasac để nhắn tin'}); return; }
    link.title = 'Bấm để sao chép tên Discord';
    link.addEventListener('click', async event => {
      event.preventDefault();
      const html = link.innerHTML;
      try { await navigator.clipboard.writeText(DISCORD_NAME); } catch { return; }
      link.textContent = 'Đã sao chép tên Discord';
      setTimeout(() => { link.innerHTML = html; }, 1500);
    });
  }
  linkDiscord($('donate-discord'));
  const donateQr = $('donate-qr'), donateQrImage = $('donate-qr-image'), donateQrToggle = $('donate-qr-toggle');
  donateQrImage.addEventListener('load', () => { donateQr.hidden = false; });
  donateQrImage.src = donateQrImage.dataset.src;
  donateQrToggle.addEventListener('click', () => {
    donateQrImage.hidden = false;
    donateQrToggle.remove();
  });
  linkDiscord($('discord'));
  $('data-open').addEventListener('click', () => $('data-dialog').showModal());
  $('data-close').addEventListener('click', () => $('data-dialog').close());
  $('data-dialog').addEventListener('click', event => { if (event.target === $('data-dialog')) $('data-dialog').close(); });
  $('export').addEventListener('click', exportData);
  $('import').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', () => {
    const file = $('import-file').files[0];
    $('import-file').value = '';
    if (file) importData(file);
  });
  $('tab-legend').addEventListener('click', () => showTab('legend'));
  $('pc-filter').addEventListener('input', () => renderPc());
  $('pc-dialog').addEventListener('click', event => { if (event.target === $('pc-dialog')) $('pc-dialog').close(); });
  $('pc-dialog').addEventListener('close', () => { if (state.tab === 'pc') renderPc(); });
  $('tab-under').addEventListener('click', () => showTab('under'));
  $('region').addEventListener('change', () => { state.legend.region = $('region').value; state.legend.boss = ''; renderBossPicker(); changed(); });
  $('boss').addEventListener('change', () => { state.legend.boss = $('boss').value; renderBossPicker(); changed(); });
  $('tier').addEventListener('change', () => { state.legend.tier = +$('tier').value; renderBossPicker(); changed(); });
  $('legend-runs').addEventListener('change', () => { state.legend.runs = +$('legend-runs').value; changed(); });
  $('biome').addEventListener('change', () => { state.under.theme = $('biome').value; renderBiomePicker(); changed(); });
  $('from').addEventListener('change', () => { state.under.from = +$('from').value; changed(); });
  $('under-runs').addEventListener('change', () => { state.under.runs = +$('under-runs').value; changed(); });
  $('legend-check').addEventListener('click', checkLegend);
  $('under-check').addEventListener('click', checkUnder);
  $('tab-candy').addEventListener('click', () => showTab('candy'));
  $('candy-type').addEventListener('change', () => { state.candy.type = $('candy-type').value; renderCandyPicker(); changed(); });
  $('candy-runs').addEventListener('change', () => { state.candy.runs = +$('candy-runs').value; changed(); });
  $('candy-check').addEventListener('click', checkCandy);
  $('candy-stop').addEventListener('click', stop);
  $('legend-stop').addEventListener('click', stop);
  $('under-stop').addEventListener('click', stop);
  startWorker();
  worker.postMessage({type: 'catalog'});
  // Open at once from the lists kept by the last visit of this same release.
  const cached = readJson(CATALOG_KEY);
  if (cached?.v === VERSION && cached.catalog) {
    try { onCatalog(cached.catalog); } catch { try { localStorage.removeItem(CATALOG_KEY); } catch {} location.reload(); } // a bad copy: start clean
  }
})();
