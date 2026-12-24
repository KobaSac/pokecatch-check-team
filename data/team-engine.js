/* Offline map simulation. The bundled game runtime owns all combat rules. */
globalThis.createTeamEngine = function (R, labels = globalThis.TeamLabels, pokemonNames = {}) {
  const root = globalThis;
  const G = R.Game, A = R.Adventure, S = R.STORY;
  const SIMULATION_VERSION = 64;
  const BOSS_NON_LEGEND_LIMIT = 50;
  const SHINY_BOSS_TARGET = .9;
  // "Highest win rate" treats teams within this gap as equal and prefers the one needing less investment.
  const MAX_RATE_TOLERANCE = .01;
  // Check team: trials per check (95% interval about ±2.5% around 80%).
  const CHECK_TEAM_RUNS = 1000;
  const BATTLE_NODES = new Set(['wild', 'trainer', 'gym', 'static', 'heal', 'berry']);
  const clone = value => structuredClone(value);
  const label = name => labels?.[name] || name;
  const isMega = id => Boolean((G.DEX[id] ?? root.KalosRuntime?.Game.DEX[id])?.mega);
  const pokemonName = id => pokemonNames[id] || root.PokemonData?.[id]?.name || G.DEX[id].name;
  // Fixed-level trials do not award XP, evolve, or add buddy candy.
  G.gainXp = () => ({levels: 0});
  G.buddyKo = () => null;
  let frozenTime = Date.now();
  R.Clock = {now: () => frozenTime};

  function chaptersFor(chapter) {
    const league = S.leagueOf(chapter);
    return league ? league.slice(0, league.indexOf(chapter) + 1) : [chapter];
  }
  function mapLevel(chapter) {
    return Math.min(R.CONFIG.MAX_LEVEL, S.capOf(chapter));
  }
  function maps() {
    return S.REGIONS.filter(reg => reg.key && reg.dex && S.firstChapterOf(reg.key) >= 0).map(reg => ({
      key: reg.key, name: reg.key === 'unova' ? 'Unova' : reg.name,
      maps: S.chaptersOf(reg.key).map(index => {
        const chapters = chaptersFor(index);
        return {
          index, level: mapLevel(index), chapters, stages: chapters.map(chapter => label(S.CHAPTERS[chapter].name)),
          name: S.CHAPTERS[index].league ? `Pokémon League ${chapters.length} · ${label(S.CHAPTERS[index].name)}` : label(S.CHAPTERS[index].name),
          centers: [...new Set(chapters.flatMap(chapter => S.CHAPTERS[chapter].steps.filter(step => step.kind === 'heal').map(step => label(step.name))))]
        };
      })
    }));
  }
  function unlockedEvolutionRegions(save) {
    // The replay chapter can be ahead of the player's actual progress.
    const progress = Math.max(save.adv?.unlocked ?? 0, save.adv?.chapter ?? 0);
    return S.REGIONS.filter(region => {
      const first = region.dex ? S.firstChapterOf(region.key) : -1;
      return first >= 0 && first <= progress;
    });
  }
  function evolutionUnlocked(id, regions) {
    const base = R.FORMS.baseOf(id);
    const number = G.DEX[base]?.num ?? base;
    return !regions || regions.some(({dex: [first, last]}) => number >= first && number <= last);
  }
  function availableEvolutions(id, level, team, regions, planning = false) {
    return (R.EVOLUTIONS[id] || []).filter(rule =>
      evolutionUnlocked(rule.to, regions) &&
      (rule.item || (rule.level && level >= rule.level)) &&
      (!rule.party || team.some(member => member.id === rule.party)) &&
      ((planning && rule.item) || R.DAYTIME.matches(R.CONFIG.TIME_EVOLUTIONS[rule.to])));
  }
  function plannedForms(id, level, regions) {
    const options = availableEvolutions(id, level, [], regions, true);
    return options.length ? options.flatMap(rule => plannedForms(rule.to, level, regions)) : [id];
  }
  // A null level uses the saved Pokémon, including its enabled moves.
  function atLevel(source, level, team = [source], regions, keepForm = false) {
    if (level === null) return source;
    const {ban, ...mon} = source;
    if (keepForm) return {...mon, level};
    let id = mon.id;
    if (mon.simulationId != null && evolutionUnlocked(mon.simulationId, regions)) {
      return {...mon, id: mon.simulationId, level};
    }
    while (true) {
      const options = availableEvolutions(id, level, team, regions);
      if (!options.length) return {...mon, id, level};
      const branch = options.length === 1 ? 0 :
        [...(mon.uid || '')].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7) % options.length;
      id = options[branch].to;
    }
  }
  function stateFor(save, chapter, team, level, keepForm = false) {
    const state = G.freshState();
    state.trainer = clone(save.trainer);
    state.dex = clone(save.dex || {});
    state.seen = clone(save.seen || {});
    state.seenShiny = clone(save.seenShiny || {});
    state.link = save.link ? clone(save.link) : undefined;
    state.autoSwitch = save.autoSwitch;
    state.buffs = clone(save.buffs || {});
    state.items = clone(save.items || {});
    state.money = save.money ?? state.money;
    // Mega Stone counters and the game's one-time Mega rank migration flag (mega.r0): without it
    // the game would reset every Mega's rank to 0 at the start of a trial.
    if (save.mega) state.mega = clone(save.mega);
    const regions = unlockedEvolutionRegions(save);
    state.mons = team.map(mon => {
      const result = {...atLevel(clone(mon), level, team, regions, keepForm), xp: 0, hp: null};
      for (const key of ['status', 'stCap', 'foe', 'lockCd', 'missed']) delete result[key];
      return result;
    });
    state.team = state.mons.map(mon => mon.uid);
    // Replay the chosen chapter, including its gym, even if already completed.
    state.adv = {
      chapter, unlocked: chapter, layout: 6, nodes: [], node: 0,
      battle: null, pending: null, capture: {on: false, shiny: false},
      gifts: clone(save.adv?.gifts || {}), badges: [], loops: [], runs: 0, kept: {}, speed: 1
    };
    for (let index = 0; index < chapter; index++) {
      for (const step of S.CHAPTERS[index].steps) {
        if (step.kind === 'gym' && step.badge) state.adv.badges.push(step.badge);
      }
    }
    return state;
  }
  function trial(save, chapter, team, level, onLoss) {
    if (!team.length) return false;
    const chapters = chaptersFor(chapter);
    chapter = chapters[0];
    const state = stateFor(save, chapter, team, level);
    return G.sandbox(state, () => {
      A.buildChapter(chapter);
      // Story rewards and dialogue do not participate in combat or change the chosen team.
      state.adv.nodes = state.adv.nodes.filter(node => BATTLE_NODES.has(node.type));
      state.adv.pending = null;
      state.adv.capture = {on: false, shiny: false};
      // Region switching may restore a saved team: always use the requested lineup.
      state.team = state.mons.map(mon => mon.uid);
      state.road = null;
      G.healTeam();
      for (let step = 0; step < 30000 * chapters.length; step++) {
        const adv = state.adv;
        if (!adv.battle && adv.node >= adv.nodes.length && adv.chapter === chapters.at(-1)) return true;
        if (adv.pending) {
          // A scripted reward after combat must not block the map trial.
          adv.pending = null;
          adv.node++;
          continue;
        }
        // Let the game's chapterEnd handler advance to the next League chapter.
        // It preserves the lineup and applies the game's own transition healing.
        const battle = adv.battle;
        const location = adv.node;
        const stage = adv.chapter;
        const events = A.step();
        const transition = events.find(event => event.type === 'chapterEnd');
        if (transition) {
          if (!chapters.includes(state.adv.chapter)) throw new Error('Chuỗi League chuyển sang chapter ngoài phạm vi dự kiến.');
          state.adv.nodes = state.adv.nodes.filter(node => BATTLE_NODES.has(node.type));
          state.adv.capture = {on: false, shiny: false};
        }
        if (events.some(event => event.type === 'defeat' || event.type === 'noTeam' ||
            event.type === 'fled' && event.trainer)) {
          onLoss?.(battle, `${stage}:${location}`);
          return false;
        }
      }
      throw new Error('Mô phỏng vượt giới hạn lượt; chưa thể tính đáng tin cậy cho map này.');
    });
  }
  function ownedPokemon(save) {
    const pc = Array.isArray(save.mons) ? save.mons : [];
    const pension = (save.pension?.mons || []).map(entry => entry.mon).filter(Boolean);
    const slots = save.under?.slots || [];
    // Pokémon borrowed from a friend (v0.6.30) sit in the slot too, but are not the player's.
    const underground = slots.flatMap(slot => slot?.mons || []).filter(mon => !mon?.lent);
    const pensionIds = new Set(pension.map(mon => mon.uid));
    const undergroundIds = new Set([
      ...underground.map(mon => mon?.uid),
      ...slots.flatMap(slot => slot?.team || [])
    ]);
    return [...pc, ...pension, ...underground].map(mon => mon && ({
      ...mon, fromPension: pensionIds.has(mon.uid), fromUnderground: undergroundIds.has(mon.uid)
    }));
  }
  function maxedSave(save, mode = "ownedMax") {
    const maxed = clone(save);
    const rankMax = R.CONFIG.UNDERGROUND.RANK_MAX;
    const level = R.CONFIG.MAX_LEVEL;
    const full = mode === 'max';
    const allowed = mon => !full || (mon && G.DEX[mon.id] && (isMega(mon.id) || G.isLegend(mon.id) || (mon.shiny && G.tierIndex(mon.id) <= 2)));
    // Without the game's Mega rank migration flag (mega.r0), the game resets every Mega's rank to 0.
    const savedRank = mon => isMega(mon.id) && R.Mega && !save.mega?.r0 ? 0 : mon.rank || 0;
    const raise = mon => {
      if (!mon) return mon;
      const from = {level: mon.level || 1, rank: savedRank(mon)};
      const {upgradeFrom, ...rest} = mon;
      return {...rest, level, rank: rankMax, ...(from.level >= level && from.rank >= rankMax ? {} : {upgradeFrom: from})};
    };
    const raiseRoster = mons => mons.filter(allowed).map(raise);
    if (Array.isArray(maxed.mons)) maxed.mons = raiseRoster(maxed.mons);
    if (maxed.pension?.mons) {
      maxed.pension.mons = maxed.pension.mons.filter(entry => allowed(entry?.mon))
        .map(entry => entry?.mon ? {...entry, mon: raise(entry.mon)} : entry);
    }
    for (const slot of maxed.under?.slots || []) if (slot?.mons) slot.mons = raiseRoster(slot.mons);
    if (R.Mega) maxed.mega = {...maxed.mega, r0: 1};
    if (full) {
      maxed.mons ??= [];
      const owned = new Set(ownedPokemon(maxed).filter(Boolean).map(mon => mon.id + ':' + !!mon.shiny));
      const addMissing = (id, shiny) => {
        if (owned.has(id + ':' + shiny)) return;
        const uid = 'max-' + id + (shiny ? '-shiny' : '');
        maxed.mons.push({...G.makeMon(id, level, {shiny}), uid, rank: rankMax, needsCatch: true});
      };
      for (const {id, mega} of Object.values(G.DEX)) {
        if (mega) continue;
        if (G.isLegend(id)) {
          addMissing(id, false);
        } else if (G.tierIndex(id) <= 2) addMissing(id, true);
      }
    }
    return maxed;
  }
  // A worn stone stays on its current Pokémon. Only free stones can be attached.
  const isLegendMega = id => isMega(id) && G.isLegend(id);
  function megaVariants(mon) {
    if (isMega(mon.id)) return [];
    const M = R.Mega;
    return M.gemsFor(mon.id).filter(({key}) => M.ready(key, !!mon.shiny) > 0)
      .map(({key, mega}) => ({...mon, id: mega, megaSwap: {action: 'attach', gem: key, from: mon.id}}));
  }
  function eligible(save, chapter, zoneId = null, allowMega = false, megaSwap = false) {
    const all = ownedPokemon(save).filter(mon => allowMega || !isMega(mon?.id));
    const valid = all.filter(mon => mon && typeof mon.uid === 'string' && G.DEX[mon.id]);
    const unknown = all.length - valid.length;
    const state = stateFor(save, chapter, [], 1);
    return G.sandbox(state, () => {
      G.enterRegion(S.regionOf(chapter).key);
      const forms = megaSwap && R.Mega ? valid.flatMap(mon => [mon, ...megaVariants(mon)]) : valid;
      const seen = new Set();
      const once = mon => !seen.has(`${mon.uid}:${mon.id}`) && seen.add(`${mon.uid}:${mon.id}`);
      return {
        unknown,
        pool: forms.filter(mon => G.DEX[mon.id] && !isLegendMega(mon.id) && !G.can(mon, zoneId === null ? 'adventure' : 'zone', zoneId) &&
          once(mon)).map(clone)
      };
    });
  }
  function legal(team) {
    const seen = new Set();
    return team.every((mon, index) => {
      const key = G.beingOf(mon);
      if ((key && seen.has(key)) || team.slice(0, index).some(other => G.teamApart(mon, other))) return false;
      if (key) seen.add(key);
      return true;
    });
  }
  function branchOf(id) {
    id = R.FORMS.baseOf(id);
    while (G.PREVO[id]) {
      const parent = R.FORMS.baseOf(G.PREVO[id].from);
      const children = new Set((R.EVOLUTIONS[parent] || []).map(rule => R.FORMS.baseOf(rule.to)));
      if (children.size > 1) return id;
      id = parent;
    }
    return id;
  }
  function evolutionStage(id) {
    let stage = 0;
    id = R.FORMS.baseOf(id);
    while (G.PREVO[id]) {
      id = R.FORMS.baseOf(G.PREVO[id].from);
      stage++;
    }
    return stage;
  }
  function describe(mon, level, team, regions, keepForm = false) {
    const sample = atLevel(mon, level, team, regions, keepForm);
    const id = sample.id;
    // Stats depend on the mon's shiny/rank/taste, not on the user's current route.
    return {uid: mon.uid, id, name: pokemonName(id),
      evolvedFrom: id === mon.id ? null : pokemonName(mon.id),
      megaSwap: mon.megaSwap ? {action: mon.megaSwap.action, gem: mon.megaSwap.gem, from: pokemonName(mon.megaSwap.from)} : null,
      shiny: !!mon.shiny, rank: mon.rank || 0, taste: mon.taste || null,
      ...(mon.needsCatch ? {needsCatch: true} : {}),
      ...(mon.suggestedTaste ? {suggestedTaste: mon.suggestedTaste, trainTaste: !!mon.trainTaste} : {}),
      level: sample.level, types: G.DEX[id].types, fromPension: !!mon.fromPension, fromUnderground: !!mon.fromUnderground,
      upgradeFrom: mon.upgradeFrom ? {...mon.upgradeFrom} : null,
      stats: G.sandbox(G.freshState(), () => ({...G.statsOf(sample), hp: G.maxHp(sample)}))};
  }
  // Average real time of one boss run at the game's fastest speed (the "×3" button, data-speed 4).
  // In battle the game paces each step at ACTION_MS (its adaptive per-step delay starts there and
  // offline legend/raid runs count ACTION_MS per step), divided by that speed's SPEED_PACE.
  function runTime(steps, runs) {
    if (!runs) return null;
    const speed = Math.max(...R.CONFIG.SPEEDS);
    return {ms: steps / runs * R.CONFIG.ACTION_MS / (R.CONFIG.SPEED_PACE?.[speed] ?? speed)};
  }
  function confidence(wins, runs) {
    const p = wins / runs, z = 1.96, d = 1 + z * z / runs;
    const mid = (p + z * z / (2 * runs)) / d;
    const radius = z * Math.sqrt(p * (1 - p) / runs + z * z / (4 * runs * runs)) / d;
    return [Math.max(0, mid - radius), Math.min(1, mid + radius)];
  }
  function changes(team, original, key = mon => mon.uid) {
    const ids = new Set(original.map(key));
    return team.filter(mon => !ids.has(key(mon))).length + Math.max(0, original.length - team.length);
  }
  function matchupScore(mon, level, threats, regions) {
    if (!mon) return 0;
    const sample = atLevel(mon, level, undefined, regions);
    const types = G.DEX[sample.id].types;
    let score = 0;
    for (const {id, level: foeLevel, weight} of threats) {
      const foeTypes = G.DEX[id].types;
      const attack = G.bestMoveAgainst(sample, foeTypes);
      const reply = G.bestMoveAgainst({id, level: foeLevel}, types);
      const offense = attack?.power > 0 && !attack.typeless ? A.effectiveness(attack.type, foeTypes, true) : 0;
      const incoming = reply?.power > 0 && !reply.typeless ? A.effectiveness(reply.type, types, true) : 1;
      score += weight * (offense + (1 - incoming) / 2);
    }
    return score;
  }
  function teamSignature(team, memberKey = mon => mon.uid) {
    return JSON.stringify(team.map(memberKey).sort());
  }

  async function suggest(save, chapter, level, report = () => {}, boss = null, legend = root.LegendEngine, simulation = 'current', options = {}) {
    if (boss) {boss = legend.normalize(boss, save); chapter = boss.chapter;}
    // Boss Legend targets (not World Boss): search for the highest win rate instead of stopping at the first team over 80%.
    const maxRate = !!options.maxRate && !!boss && !boss.worldBoss;
    const maxed = boss && !boss.worldBoss && ['ownedMax', 'max'].includes(simulation);
    if (maxed) save = maxedSave(save, simulation);
    const megaSwap = !!boss && !boss.worldBoss && !maxed && !!R.Mega;
    if (!Number.isInteger(chapter) || !S.CHAPTERS[chapter]) throw new Error('Map không hợp lệ.');
    const singleBoss = !!boss && !boss.league;
    const currentBossRules = !!boss && !!G.isMegaMon;
    const keepBossForm = singleBoss || currentBossRules;
    const foeLevel = boss?.level ?? R.CONFIG.MAX_LEVEL;
    // Bosses use level 100 unless the caller passes null to keep the saved levels.
    level = boss ? (boss.worldBoss || level === null ? null : R.CONFIG.MAX_LEVEL) : level ?? mapLevel(chapter);
    if (level !== null && (!Number.isInteger(level) || level < 1 || level > R.CONFIG.MAX_LEVEL)) throw new Error(`Level phải từ 1 đến ${R.CONFIG.MAX_LEVEL}.`);
    frozenTime = Date.now();
    const {pool, unknown} = boss ? legend.eligible(save, boss, megaSwap) : eligible(save, chapter);
    const eliteBoss = !!boss?.tier;
    const legendLimit = eliteBoss && (!boss.league || currentBossRules) ? R.CONFIG.ELITE.LEGENDS : Infinity;
    const legalTeam = team => legal(team) &&
      (!eliteBoss || new Set(team.map(G.speciesOf)).size === team.length) &&
      team.filter(mon => G.isLegend(mon.id)).length <= legendLimit;
    let original = [];
    if (!boss) {
      const byUid = new Map(pool.map(mon => [mon.uid, mon]));
      const allOwned = new Map(ownedPokemon(save).filter(Boolean).map(mon => [mon.uid, mon]));
      const savedIds = (save.team || []).filter(uid => !isMega(allOwned.get(uid)?.id));
      original = savedIds.map(uid => allOwned.get(uid)).filter(Boolean);
      if (!original.length) throw new Error('Bản lưu chưa có đội hình. Hãy xếp đội trong game rồi đọc lại.');
      if (original.length !== savedIds.length) throw new Error('Có Pokémon trong đội không đọc được từ bản lưu.');
      if (original.some(mon => !byUid.has(mon.uid))) throw new Error('Đội hiện tại có Pokémon không được tham chiến tại vùng đã chọn. Hãy xếp đội hợp lệ rồi đọc lại.');
      if (!legalTeam(original)) throw new Error('Đội hiện tại có Pokémon mà game không cho xếp cùng đội.');
    }
    const mainTeam = new Set(original.map(mon => mon.uid));
    // Max simulation: Pokémon below R5 Lv. 100 in the save carry `upgradeFrom` (see maxedSave).
    const needsUpgrade = mon => !!mon.upgradeFrom || !!mon.needsCatch;
    const upgradeTier = mon => mon.needsCatch ? 2 : Number(needsUpgrade(mon));
    const upgradesOf = team => team.filter(mon => needsUpgrade(mon) || mon.trainTaste).length;
    const savedTaste = mon => mon.trainTaste ? {...mon, taste: mon.previousTaste, trainTaste: false} : mon;
    const tiered = pool.some(needsUpgrade) && pool.some(mon => !needsUpgrade(mon));
    const regions = unlockedEvolutionRegions(save);
    const sampleAtLevel = (mon, team) => atLevel(mon, level, team, regions, keepBossForm);
    const candidateKey = mon => JSON.stringify([mon.uid, sampleAtLevel(mon).id]);
    const teamKey = team => teamSignature(team, mon => candidateKey(mon) + (mon.trainTaste ? '-taste' : ''));
    const savedKeys = new Set(original.map(candidateKey));
    const savedForms = new Set(original.map(mon => sampleAtLevel(mon).id));
    const branchFor = mon => branchOf(sampleAtLevel(mon).id);
    const bossScores = new Map();
    const optimizeFoes = boss?.league
      ? legend.leagueFoes(boss).map(id => ({id, level: foeLevel, boss: false}))
      : boss ? [{id: boss.foeId, level: foeLevel, boss: true,
        ...(eliteBoss ? {rank: boss.battleTier ?? boss.tier, elite: boss.battleTier ?? boss.tier} : {})}] : [];
    const optimizeState = boss?.league ? stateFor(save, chapter, [], level) :
      boss ? legend.prepare(save, boss, [], level) : null;
    function counterScore(sample) {
      return boss.league ? {
        value: optimizeFoes.reduce((sum, foe) => sum + A.counterParts(sample, foe, level ?? foeLevel).value, 0) / optimizeFoes.length,
        dot: 0, para: 0
      } : A.counterParts(sample, optimizeFoes[0], level ?? foeLevel);
    }
    // Test one fully trained stat at a time. Taste gains share a single cap.
    if (maxed && R.TASTES) {
      const plans = new Map();
      const max = R.CONFIG.TASTES.MAX;
      G.sandbox(optimizeState, () => {
        for (const mon of pool) {
          const key = JSON.stringify([mon.id, !!mon.shiny]);
          if (!plans.has(key)) {
            let best;
            for (const increase of R.TASTES.ORDER) {
              for (const decrease of R.TASTES.ORDER) {
                if (increase === decrease) continue;
                const taste = {h: decrease, n: max, up: {[increase]: max}, sw: {}};
                const parts = counterScore({...mon, taste});
                if (!best || parts.value > best.parts.value) {
                  best = {taste, parts, suggestedTaste: {increase, decrease, level: max}};
                }
              }
            }
            plans.set(key, best);
          }
          const plan = plans.get(key);
          const {increase, decrease} = plan.suggestedTaste;
          mon.previousTaste = mon.taste;
          mon.trainTaste = mon.taste?.h !== decrease || mon.taste?.up?.[increase] !== max;
          if (mon.trainTaste) mon.taste = plan.taste;
          mon.suggestedTaste = plan.suggestedTaste;
          bossScores.set(candidateKey(mon), plan.parts);
        }
      });
    }
    function optimizeParts(mon) {
      const key = candidateKey(mon);
      if (!bossScores.has(key)) {
        const sample = sampleAtLevel(mon);
        bossScores.set(key, G.sandbox(optimizeState, () => counterScore(sample)));
      }
      return bossScores.get(key);
    }
    const representatives = new Map();
    const byPriority = (a, b) => (maxed ? needsUpgrade(a.mon)-needsUpgrade(b.mon) ||
      Number(a.mon.trainTaste)-Number(b.mon.trainTaste) : 0) || (boss ? optimizeParts(b.mon).value-optimizeParts(a.mon).value : 0) ||
      b.stage-a.stage ||
      b.inTargetTeam-a.inTargetTeam || b.inMainTeam-a.inMainTeam || b.stats-a.stats;
    for (const source of pool) {
      const forms = keepBossForm ? [] : [...new Set(plannedForms(source.id, level, regions))];
      for (const id of forms.length > 1 ? forms : [null]) {
        const mon = id === null ? source : {...source, simulationId: id};
        const sample = sampleAtLevel(mon);
        const inTargetTeam = savedKeys.has(candidateKey(mon));
        if (!singleBoss && !inTargetTeam && savedForms.has(sample.id)) continue;
        const branch = branchOf(sample.id);
        const stats = Object.values(G.sandbox(G.freshState(), () => G.statsOf(sample))).reduce((sum, stat) => sum + stat, 0);
        const candidate = {mon, stats, stage: singleBoss ? 0 : evolutionStage(source.id),
          inTargetTeam, inMainTeam: mainTeam.has(mon.uid)};
        const groupKey = simulation === 'max' && G.isLegend(sample.id)
          ? JSON.stringify([sample.id, !!sample.shiny])
          : currentBossRules
          ? `${sample.id}:${eliteBoss ? '' : G.beingOf(sample)}`
          : singleBoss ? sample.id : branch;
        const group = representatives.get(groupKey) || [];
        if (!group.length || candidate.stage > group[0].stage) representatives.set(groupKey, [candidate]);
        else if (candidate.stage === group[0].stage) group.push(candidate);
      }
    }
    // Shared sources can supply different branches only when they are distinct individuals.
    const candidatesByBranch = [...representatives.values()].flatMap(group => {
      group.sort(byPriority);
      return group[0].mon.simulationId == null ? group.slice(0, 1) : group;
    });
    const representativeKeys = new Set(candidatesByBranch.map(({mon}) => candidateKey(mon)));
    const familyConflicts = team => team.filter(mon => !representativeKeys.has(candidateKey(mon))).length +
      (currentBossRules ? 0 : team.length - new Set(team.map(branchFor)).size);
    let bossCandidates = [];
    if (boss) {
      // Already-maxed and to-be-upgraded Pokémon each keep their own best non-Legendary candidates.
      const nonLegends = [0, 0, 0];
      bossCandidates = candidatesByBranch.map(({mon}) => mon)
        .sort((a, b) => optimizeParts(b).value-optimizeParts(a).value)
        .filter(mon => (maxed && isMega(mon.id)) || G.isLegend(sampleAtLevel(mon).id) || nonLegends[upgradeTier(mon)]++ < BOSS_NON_LEGEND_LIMIT);
      if (!bossCandidates.length) throw new Error('Bản lưu chưa có Pokémon đủ điều kiện đánh boss này.');
      const counterPick = candidates => {
        const candidatesByKey = new Map(candidates.map(mon => [candidateKey(mon), mon]));
        let options = candidates.map(mon => ({
          uid: candidateKey(mon), ...optimizeParts(mon), legend: G.isLegend(sampleAtLevel(mon).id)
        }));
        while (options.length) {
          const team = A.counterTeam(options, R.CONFIG.TEAM_SIZE, legendLimit)
            .map(key => candidatesByKey.get(key));
          const conflict = team.find((mon, index) => {
            const prefix = team.slice(0, index + 1);
            return new Set(prefix.map(member => member.uid)).size !== prefix.length ||
              !legalTeam(prefix.map(member => sampleAtLevel(member, prefix))) || familyConflicts(prefix);
          });
          if (!conflict) return team;
          options = options.filter(option => option.uid !== candidateKey(conflict));
        }
        return [];
      };
      // Max simulation starts from a team of already-maxed Pokémon when there is one.
      if (tiered) original = counterPick(bossCandidates.filter(mon => !needsUpgrade(mon)));
      if (maxed && original.length < R.CONFIG.TEAM_SIZE) {
        // Preserve ready members when filling empty slots. Candidates within
        // each cost tier are already sorted by matchup.
        for (const mon of [...bossCandidates].sort((a, b) => upgradeTier(a)-upgradeTier(b))) {
          if (original.length === R.CONFIG.TEAM_SIZE) break;
          const team = [...original, mon];
          if (!original.some(member => member.uid === mon.uid) && legalTeam(team) && !familyConflicts(team)) original = team;
        }
      }
      if (!original.length) original = counterPick(bossCandidates);
      if (!original.length) throw new Error('Không tìm được đội hợp lệ cho boss này.');
    }
    const originalIds = original.map(mon => mon.uid);
    const originalKeys = new Set(original.map(candidateKey));
    const cache = new Map();
    let totalTrials = 0, evaluated = 0;
    const lossesByLocation = new Map();
    function recordLoss(battle, location) {
      const survivors = (battle?.enemies || []).filter(foe => foe.hp == null || foe.hp > 0);
      if (!survivors.length) return;
      const losses = lossesByLocation.get(location) || {count: 0, threats: new Map()};
      losses.count++;
      for (const foe of survivors) {
        const key = `${foe.id}:${foe.level}`;
        const threat = losses.threats.get(key) || {id: foe.id, level: foe.level, weight: 0};
        threat.weight += 1 / survivors.length;
        losses.threats.set(key, threat);
      }
      lossesByLocation.set(location, losses);
    }
    function evaluate(team, runs, onLoss) {
      const key = teamKey(team);
      let item = cache.get(key);
      if (!item) {
        item = {team, conflicts: familyConflicts(team), wins: 0, runs: 0, meter: {steps: 0}, changes: changes(team, original, candidateKey),
          upgrades: upgradesOf(team)};
        cache.set(key, item); evaluated++;
      }
      while (item.runs < runs) {
        const won = boss?.league ? legend.leagueTrial(save,boss,item.team,level,onLoss,item.meter) :
          boss ? legend.trial(save,boss,item.team,level,onLoss,item.meter) : trial(save,chapter,item.team,level,onLoss);
        if (won) item.wins++;
        item.runs++; totalTrials++;
      }
      return item;
    }
    const rate = item => item.wins / item.runs;
    const pause = () => new Promise(resolve => setTimeout(resolve, 0));
    const progress = (phase, depth) => report({phase, depth, totalTrials, evaluated});
    progress(boss ? 'Đang mô phỏng đội đề xuất ban đầu' : 'Đang mô phỏng đội hiện tại', 0);
    const baseline = evaluate(original.map(savedTaste), 500, recordLoss);
    await pause();
    const bottleneck = [...lossesByLocation.values()].sort((a, b) => b.count-a.count)[0];
    const threats = [...(bottleneck?.threats.values() || [])].sort((a, b) => b.weight-a.weight).slice(0, 5);
    const scores = new Map();
    function score(mon) {
      if (!mon) return 0;
      if (boss) return optimizeParts(mon).value;
      if (!threats.length) return 0;
      const key = candidateKey(mon);
      if (!scores.has(key)) scores.set(key, matchupScore(mon, level, threats, regions));
      return scores.get(key);
    }
    const replacements = (boss ? bossCandidates : candidatesByBranch.map(({mon}) => mon))
      .filter(mon => !originalKeys.has(candidateKey(mon)))
      .sort((a, b) => upgradeTier(a)-upgradeTier(b) || score(b)-score(a));
    const serialize = item => ({team: item.team.map(mon => describe(mon, level, item.team, regions, keepBossForm)), changes: item.changes,
      upgrades: item.upgrades,
      ...(maxed ? {tasteChanges: item.team.filter(mon => mon.trainTaste).length,
        catches: item.team.filter(mon => mon.needsCatch).length} : {}),
      wins: item.wins, runs: item.runs, rate: rate(item), interval: confidence(item.wins,item.runs),
      ...(boss ? {runTime: runTime(item.meter.steps, item.runs)} : {})});
    const result = (teams, fallback) => ({baseline: serialize(baseline), teams: teams.map(serialize), fallback: fallback.map(serialize),
      totalTrials, evaluated, poolCount: representatives.size, unknown,
      bottleneck: threats.map(({id}) => pokemonName(id)).filter((name, index, names) => names.indexOf(name) === index),
      originalIds, level, chapter, kind: boss ? 'legend' : 'map', shinyTarget: maximize && !maxRate ? SHINY_BOSS_TARGET : null,
      ...(maxRate ? {maxRate: true, maxRateTolerance: MAX_RATE_TOLERANCE} : {}), boss, chapters: boss ? [] : chaptersFor(chapter), simulationVersion: SIMULATION_VERSION, at: frozenTime, build: R.BUNDLE_BUILD});

    const byConflictsAndRate = (a, b) => (boss ? b.team.length-a.team.length : 0) ||
      a.conflicts-b.conflicts || rate(b)-rate(a) ||
      b.matchup-a.matchup;
    const complete = item => !boss || boss.worldBoss || item.team.length === R.CONFIG.TEAM_SIZE;
    const reachesTarget = item => complete(item) && rate(item) >= .8;
    // Max modes prioritize fewer upgrades at 80%. Other shiny bosses stop at the first verified team at or above 90%;
    // without one, the highest verified team at or above 80% is returned.
    const maximize = !maxed && !!boss && !boss.league && !!legend.isChroma?.(boss);
    const settles = item => !maximize || rate(item) >= SHINY_BOSS_TARGET;
    const byRateThenChanges = (a, b) => rate(b)-rate(a) || a.upgrades-b.upgrades || a.changes-b.changes;
    async function verify(item, depth) {
      if (!complete(item) || item.conflicts || rate(item) < .7) return false;
      if (item.runs >= 1000) return reachesTarget(item);
      progress('Đang xác minh tỷ lệ thắng', depth);
      await pause();
      evaluate(item.team, 1000);
      return reachesTarget(item);
    }
    // Beam search over slot replacements; returns the first verified team that meets the target.
    // exhaustive: keep searching every depth instead of returning the first verified team.
    async function beamSearch(replacements, note = '', seed = baseline, exhaustive = false) {
      const preferredCount = boss || threats.length ? 12 : replacements.length;
      let beam = [seed];
      for (let depth = 1; depth <= R.CONFIG.TEAM_SIZE; depth++) {
      const expanded = new Map();
      const parents = beam.map(parent => {
        const slots = Array.from({length: Math.min(R.CONFIG.TEAM_SIZE, parent.team.length + 1)}, (_, slot) => slot)
          .filter(slot => !parent.team[slot] || originalKeys.has(candidateKey(parent.team[slot])));
        const needsReplacement = slot => parent.team[slot] && !representativeKeys.has(candidateKey(parent.team[slot]));
        slots.sort((a, b) => Number(!!needsReplacement(b)) - Number(!!needsReplacement(a)) ||
          score(parent.team[a])-score(parent.team[b]));
        return {parent, slots};
      });
      let nextBeam = [];
      const passes = [
        {start: 0, end: 2, pool: replacements.slice(0, preferredCount), phase: (boss || threats.length ?
          'Đang thử đội ở vị trí ưu tiên khắc chế' : 'Đang thử ứng viên trong đội') + note},
        {start: 0, end: 2, pool: replacements.slice(preferredCount), phase: 'Đang thử các ứng viên còn lại' + note},
        {start: 2, end: R.CONFIG.TEAM_SIZE, pool: replacements, phase: 'Đang thử các vị trí còn lại' + note}
      ];
      for (const {start, end, pool, phase} of passes) {
        let added = 0;
        for (const {parent, slots} of parents) {
          for (const slot of slots.slice(start, end)) {
            for (const mon of pool) {
              if (parent.team.some((member, index) => index !== slot && member.uid === mon.uid)) continue;
              const team = parent.team.slice();
              team[slot] = mon;
              const key = teamKey(team);
              if (expanded.has(key) || familyConflicts(team) > Math.max(0, parent.conflicts - 1)) continue;
              if (!legalTeam(team.map(member => sampleAtLevel(member, team)))) continue;
              const item = evaluate(team, 10);
              item.matchup = team.reduce((sum, member) => sum + score(member), 0);
              expanded.set(key, item);
              if (!exhaustive && !item.conflicts && reachesTarget(item) && settles(item)) {
                evaluate(item.team, 80);
                if (await verify(item, depth) && settles(item)) return item;
              }
              if (++added % 12 === 0) {
                progress(phase, depth);
                await pause();
              }
            }
          }
        }
        if (!added) continue;
        const candidates = [...expanded.values()].sort(byConflictsAndRate).slice(0, 8);
        for (const item of candidates) {
          evaluate(item.team, 80); progress('Đang kiểm tra các đội triển vọng', depth); await pause();
        }
        candidates.sort(byConflictsAndRate);
        nextBeam = candidates.slice(0, 3);
        const finalists = exhaustive ? [] : candidates.filter(item => complete(item) && !item.conflicts && rate(item) >= .7 && settles(item)).slice(0, 4);
        for (const item of finalists) {
          if (await verify(item, depth) && settles(item)) return item;
        }
      }
      if (!nextBeam.length) break;
      beam = nextBeam;
      }
      return null;
    }
    // Max simulation: the same lineup with one or two members switched to their trained Taste.
    const trained = new Map(bossCandidates.map(mon => [candidateKey(mon), mon]));
    function tasteVariants(finalists) {
      const variants = Array.from({length: 3}, () => []);
      for (const item of finalists) {
        const team = item.team;
        for (let i = 0; i < team.length; i++) {
          const first = trained.get(candidateKey(team[i]));
          if (!first?.trainTaste) continue;
          const one = team.slice();
          one[i] = first;
          variants[1].push(one);
          for (let j = i + 1; j < team.length; j++) {
            const second = trained.get(candidateKey(team[j]));
            if (!second?.trainTaste) continue;
            const two = one.slice();
            two[j] = second;
            variants[2].push(two);
          }
        }
      }
      return variants;
    }
    if (maxRate) {
      // Search every cost tier without stopping early, verify the best lineups, then pick the highest
      // win rate. Teams within MAX_RATE_TOLERANCE of it count as equal: the one needing less investment wins.
      const catchesOf = item => item.team.filter(mon => mon.needsCatch).length;
      const tasteCount = item => item.team.filter(mon => mon.trainTaste).length;
      const byInvestment = (a, b) => catchesOf(a) - catchesOf(b) || a.upgrades - b.upgrades || tasteCount(a) - tasteCount(b);
      const usable = item => complete(item) && !item.conflicts && tasteCount(item) <= 2;
      const available = maxed ? replacements.map(savedTaste) : replacements;
      const tierLabels = ['đã max', 'đang có', 'có thể bắt thêm'];
      for (const tier of [...new Set(available.map(upgradeTier))].sort((a, b) => a - b)) {
        await beamSearch(available.filter(mon => upgradeTier(mon) <= tier),
          ' · Winrate cao nhất' + (maxed ? ' · ' + tierLabels[tier] : ''), baseline, true);
      }
      const byRate = (a, b) => rate(b) - rate(a) || byInvestment(a, b);
      if (maxed) {
        const ranked = [...cache.values()].filter(item => usable(item) && item.runs >= 80).sort(byRate);
        const variants = tasteVariants([...new Set([baseline, ...ranked.slice(0, 7)])].filter(usable));
        for (const team of [...variants[1], ...variants[2]]) {
          const item = evaluate(team, 10);
          if (rate(item) < .6) continue;
          progress('Đang thử đội sửa Taste · Winrate cao nhất', tasteCount(item));
          await pause();
          evaluate(team, 80);
        }
      }
      const contenders = [...cache.values()].filter(item => usable(item) && item.runs >= 80).sort(byRate);
      if (!contenders.length) return result([], []);
      // Top teams by rate, plus the two best at each investment level so cheaper near-ties get verified too.
      const shortlist = new Set(contenders.slice(0, 8));
      const perCost = new Map();
      for (const item of contenders) {
        if (rate(item) < rate(contenders[0]) - .05) break;
        const key = [catchesOf(item), item.upgrades, tasteCount(item)].join();
        const count = perCost.get(key) || 0;
        if (count < 2) {shortlist.add(item); perCost.set(key, count + 1);}
      }
      for (const item of shortlist) {
        progress('Đang xác minh tỷ lệ thắng · Winrate cao nhất', item.upgrades);
        await pause();
        evaluate(item.team, 1000);
      }
      const verified = [...shortlist].sort(byRate);
      // Near-ties get more runs so a 1% gap is decided on a tighter estimate.
      for (const item of verified.filter(item => rate(item) >= rate(verified[0]) - 2 * MAX_RATE_TOLERANCE)) {
        progress('Đang so sánh các đội gần bằng nhau', item.upgrades);
        await pause();
        evaluate(item.team, 3000);
      }
      verified.sort(byRate);
      const best = rate(verified[0]);
      const winner = verified.filter(item => rate(item) >= best - MAX_RATE_TOLERANCE - 1e-9)
        .sort((a, b) => byInvestment(a, b) || rate(b) - rate(a))[0];
      return result([winner], []);
    }
    if (maxed) {
      // Finish every no-Taste search tier before spending any Taste resources.
      const byCost = (a, b) => a.team.filter(mon => mon.needsCatch).length - b.team.filter(mon => mon.needsCatch).length ||
        a.upgrades - b.upgrades || rate(b) - rate(a);
      const eligibleResult = item => complete(item) && !item.conflicts;
      const catchesOf = item => item.team.filter(mon => mon.needsCatch).length;
      const tasteCount = item => item.team.filter(mon => mon.trainTaste).length;
      const tierOf = item => Math.max(0, ...item.team.map(upgradeTier));
      // Within one priority level: fewest Pokémon to catch/upgrade first, then the highest verified win rate.
      async function cheapest(items, phase, depth, limit = Infinity) {
        const groups = new Map();
        for (const item of new Set(items)) {
          const key = catchesOf(item) * 100 + item.upgrades;
          groups.set(key, [...(groups.get(key) || []), item]);
        }
        for (const key of [...groups.keys()].sort((a, b) => a - b)) {
          const group = groups.get(key);
          for (const item of group) {
            progress(phase, depth); await pause();
            evaluate(item.team, 80);
          }
          const passed = [];
          for (const item of group.sort((a, b) => rate(b) - rate(a))) {
            if (limit-- <= 0 || passed.length >= 3) break;
            if (await verify(item, depth)) passed.push(item);
          }
          if (passed.length) return passed.sort((a, b) => rate(b) - rate(a))[0];
          if (limit <= 0) break;
        }
        return null;
      }
      if (await verify(baseline, 0)) return result([baseline], []);
      const available = replacements.map(savedTaste);
      const phases = ['đã max', 'đang có', 'có thể bắt thêm'];
      for (const [tier, label] of phases.entries()) {
        if (!available.some(mon => upgradeTier(mon) === tier)) continue;
        const winner = await beamSearch(available.filter(mon => upgradeTier(mon) <= tier), ' · Giữ Taste · ' + label);
        if (winner) {
          // The beam stops at the first verified team; look for one in the same level that needs fewer upgrades.
          const sameLevel = [...cache.values()].filter(item => eligibleResult(item) && !tasteCount(item) &&
            tierOf(item) === tier && rate(item) >= .8 && byCost(item, winner) <= 0);
          const best = await cheapest(sameLevel, 'Đang tìm đội cần nâng ít hơn · ' + label, tier, 12);
          return result([best || winner], []);
        }
      }

      // Limit the expensive Taste trials to promising legal lineups. Include
      // the initial lineup even if its untrained win rate was low.
      const ranked = [...cache.values()].filter(item => eligibleResult(item) && item.runs >= 80)
        .sort(byConflictsAndRate);
      const finalists = [...new Set([baseline, ...ranked.slice(0, 7)])].filter(eligibleResult);
      const variants = tasteVariants(finalists);
      for (const count of [0, 1, 2]) {
        const candidates = count ? variants[count].map(team => evaluate(team, 10)) : ranked;
        const winner = await cheapest(candidates.filter(item => rate(item) >= .6),
          'Đang kiểm tra đội sửa Taste ' + count + ' Pokémon', count);
        if (winner) return result([winner], []);
      }

      // More than two changes are for comparison only, even above 80%.
      for (const item of finalists) {
        const team = item.team.map(mon => trained.get(candidateKey(mon)));
        if (team.filter(mon => mon.trainTaste).length <= 2) continue;
        progress('Đang kiểm tra phương án tham khảo', 0);
        await pause();
        evaluate(team, 80);
      }
      const fallback = [...cache.values()].filter(item => eligibleResult(item) && item.runs >= 80)
        .sort(byRateThenChanges).slice(0, 3);
      for (const item of fallback) {
        progress('Đang xác minh phương án tham khảo', 0);
        await pause();
        evaluate(item.team, 1000);
      }
      const qualified = fallback.filter(item => reachesTarget(item) && item.team.filter(mon => mon.trainTaste).length <= 2)
        .sort((a, b) => a.team.filter(mon => mon.trainTaste).length - b.team.filter(mon => mon.trainTaste).length || byCost(a, b));
      return qualified.length ? result([qualified[0]], []) : result([], fallback.sort(byRateThenChanges));
    }
    let winner = null;
    if (!baseline.conflicts && reachesTarget(baseline) && await verify(baseline, 0) && settles(baseline)) winner = baseline;
    // Max simulation: first search with already-maxed Pokémon only, then allow Pokémon that need upgrading
    // (already-maxed ones still tried first), and finally prefer a verified team with fewer upgrades.
    if (!winner && tiered) winner = await beamSearch(replacements.filter(mon => !needsUpgrade(mon)), ' · Pokémon đã max');
    if (!winner) winner = await beamSearch(replacements);
    if (winner?.upgrades && tiered) {
      const cheaper = [...cache.values()].filter(item => item.upgrades < winner.upgrades && complete(item) &&
        !item.conflicts && rate(item) >= .8 && settles(item)).sort((a, b) => a.upgrades-b.upgrades || rate(b)-rate(a)).slice(0, 8);
      for (const item of cheaper) {
        progress('Đang tìm đội cần nâng ít hơn', item.upgrades);
        await pause();
        evaluate(item.team, 80);
        if (await verify(item, item.upgrades) && settles(item)) {
          winner = item;
          break;
        }
      }
    }
    if (maximize && !winner) {
      const contenders = [...cache.values()].filter(item => complete(item) && !item.conflicts && item.runs >= 80);
      for (const item of contenders.filter(item => item.runs < 1000).sort(byRateThenChanges).slice(0, 5)) {
        await verify(item, item.changes);
      }
      winner = contenders.filter(item => item.runs >= 1000 && reachesTarget(item)).sort(byRateThenChanges)[0] || null;
    }
    // Low-rate fallback is clearly separated, never passed off as meeting the target.
    let fallback = [];
    if (!winner) {
      fallback = [...cache.values()].filter(item => complete(item) && !item.conflicts && item.team.length >= original.length && item.runs >= 80)
        .sort(byRateThenChanges).slice(0,3);
      for (const item of fallback) {
        progress('Đang xác minh phương án gần nhất', item.changes);
        await pause();
        evaluate(item.team, 1000);
        if (reachesTarget(item)) {
          winner = item;
          fallback = [];
          break;
        }
      }
      fallback.sort(byRateThenChanges);
    }
    return result(winner ? [winner] : [], fallback);
  }
  // Check team: Pokémon the player owns that may fight this boss, listed with their saved level and rank.
  function checkRoster(save, request, legend = root.LegendEngine) {
    const boss = legend.normalize(request, save);
    const {pool} = legend.eligible(maxedSave(save, 'ownedMax'), boss, false);
    return pool.map(mon => ({uid: mon.uid, id: mon.id, name: pokemonName(mon.id), shiny: !!mon.shiny,
      level: mon.upgradeFrom?.level ?? mon.level, rank: mon.upgradeFrom?.rank ?? mon.rank ?? 0,
      fromPension: !!mon.fromPension, fromUnderground: !!mon.fromUnderground}))
      .sort((a, b) => a.name.localeCompare(b.name) || Number(b.shiny) - Number(a.shiny) || b.level - a.level);
  }
  // Check team: the player's own six, all raised to R5 Lv. 100 (form, shiny and Taste kept), against one boss.
  async function checkTeam(save, request, uids, legend = root.LegendEngine, report = () => {}, runs = CHECK_TEAM_RUNS) {
    const boss = legend.normalize(request, save);
    const maxed = maxedSave(save, 'ownedMax');
    const {pool} = legend.eligible(maxed, boss, false);
    const byUid = new Map(pool.map(mon => [mon.uid, mon]));
    if (!Array.isArray(uids) || uids.length !== R.CONFIG.TEAM_SIZE || new Set(uids).size !== uids.length) {
      throw new Error(`Hãy chọn đủ ${R.CONFIG.TEAM_SIZE} Pokémon khác nhau.`);
    }
    const team = uids.map(uid => byUid.get(uid));
    if (team.some(mon => !mon)) throw new Error('Có Pokémon không còn trong bản lưu hoặc không được tham chiến boss này. Hãy đọc lại bản lưu.');
    const level = R.CONFIG.MAX_LEVEL;
    const regions = unlockedEvolutionRegions(maxed);
    const samples = team.map(mon => atLevel(mon, level, team, regions, true));
    if (!legal(samples)) throw new Error('Game không cho xếp các Pokémon này cùng đội (trùng cá thể hoặc quá một Mega).');
    if (boss.tier && new Set(samples.map(G.speciesOf)).size !== samples.length) throw new Error('Trận Elite không cho xếp hai Pokémon cùng loài.');
    const legendLimit = boss.tier && (!boss.league || G.isMegaMon) ? R.CONFIG.ELITE.LEGENDS : Infinity;
    if (samples.filter(mon => G.isLegend(mon.id)).length > legendLimit) throw new Error(`Trận này chỉ cho tối đa ${legendLimit} Legendary/Mythical.`);
    frozenTime = Date.now();
    let wins = 0;
    const meter = {steps: 0};
    for (let done = 0; done < runs; done++) {
      const won = boss.league ? legend.leagueTrial(maxed, boss, team, level, undefined, meter) : legend.trial(maxed, boss, team, level, undefined, meter);
      if (won) wins++;
      if ((done + 1) % 50 === 0) {
        report({phase: 'Đang mô phỏng đội đã chọn', depth: 0, totalTrials: done + 1, evaluated: 1});
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
    return {kind: 'check', boss, level, team: team.map(mon => describe(mon, level, team, regions, true)),
      upgrades: team.filter(mon => mon.upgradeFrom).length, wins, runs, rate: wins / runs, interval: confidence(wins, runs),
      runTime: runTime(meter.steps, runs), simulationVersion: SIMULATION_VERSION, at: frozenTime, build: R.BUNDLE_BUILD};
  }
  return {SIMULATION_VERSION, chaptersFor, maps, maxedSave, stateFor, trial, eligible, isLegendMega, legal, describe, confidence, changes, teamSignature, suggest, checkRoster, checkTeam};
};
globalThis.TeamEngine = globalThis.createTeamEngine(globalThis.GameRuntime);
