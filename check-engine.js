/* Check team without a save: the player builds a lineup, the game's own rules run the boss trials.
 * Needs data/boss-runtime.js, data/legend-current-runtime.js, data/special-runtime.js (Candy Factory), the label files
 * and the two engines. */
(function (root) {
  const R = root.BossRuntime;
  const G = R.Game;
  const CONFIG = R.CONFIG;
  const mapLabels = {...root.TeamLabels, ...root.KalosLabels.maps};
  const pokemonLabels = root.KalosLabels.pokemon || {};
  const teamEngine = root.createTeamEngine(R, mapLabels, pokemonLabels);
  const legend = root.createLegendEngine(R, teamEngine, mapLabels, pokemonLabels);
  const DEFAULT_RUNS = 1000;
  const PROGRESS_EVERY = 50;
  const STATS = R.TASTES.ORDER;

  // The engines pin the game clock when they are created; pin it again at the start of each check.
  let frozenTime = Date.now();
  R.Clock = {now: () => frozenTime};

  const isMega = id => Boolean(G.DEX[id]?.mega);
  // Same names the extension's Legend engine shows for these forms.
  const formNames = {73821: 'Primal Kyogre', 73831: 'Primal Groudon'};
  const pokemonName = id => formNames[id] || pokemonLabels[id] || root.PokemonData?.[id]?.name || G.DEX[id]?.name || `#${id}`;

  const dexRegions = () => R.STORY.REGIONS.filter(region => region.dex);
  // The region whose shiny Pokédex buffs this Pokémon (a Mega uses its base form), as the game picks it.
  const shinyRegionOf = id => G.regionOfDex(R.FORMS?.isMega?.(id) ? R.FORMS.baseOf(id) : id) || null;

  function pokemonList() {
    return Object.values(G.DEX).map(entry => ({
      id: entry.id, name: pokemonName(entry.id), types: entry.types,
      legend: !!G.isLegend(entry.id), mega: isMega(entry.id),
      shinyAllowed: !R.SPECIALS?.noShiny?.(entry.id), region: shinyRegionOf(entry.id)
    })).sort((a, b) => a.id - b.id);
  }

  function catalog() {
    const bosses = [...legend.catalog(), ...legend.leagues()];
    const regions = R.STORY.REGIONS.filter(region => region.dex && bosses.some(boss => boss.region === region.key))
      .map(region => ({key: region.key, name: region.key === 'unova' ? 'Unova' : region.name,
        bosses: bosses.filter(boss => boss.region === region.key)}));
    const megaRaids = legend.catalog(true);
    if (megaRaids.length) regions.push({key: 'mega-raid', name: 'Legend Mega Raid', bosses: megaRaids});
    return {
      regions, build: R.BUNDLE_BUILD, maxLevel: CONFIG.MAX_LEVEL, rankMax: CONFIG.UNDERGROUND.RANK_MAX,
      teamSize: CONFIG.TEAM_SIZE, taste: {max: CONFIG.TASTES.MAX, cap: CONFIG.TASTES.CAP, raised: CONFIG.TASTES.RAISED, lin: CONFIG.TASTES.LIN,
        down: CONFIG.TASTES.DIS0, stats: STATS},
      shinyDex: {max: CONFIG.SHINY_DEX.MAX, steps: CONFIG.SHINY_DEX.STEPS,
        regions: dexRegions().map(region => ({key: region.key, name: region.key === 'unova' ? 'Unova' : region.name}))},
      pokemon: pokemonList(),
      underground: underCatalog(),
      candy: candyCatalog()
    };
  }

  // ---------- Underground ----------
  const U = R.Underground;
  const UNDER = CONFIG.UNDERGROUND;
  // English biome names, as the extension shows them.
  const THEME_NAMES = {flooded: 'Flooded', volcanic: 'Volcanic', crystal: 'Crystals', dark: 'Shadowy', ancient: 'Ancients', galleries: 'Tunnels'};
  const GEODE_TIERS = ['Thường', 'Uncommon', 'Rare', 'Legend', 'Mega'];

  function underCatalog() {
    return {
      teamSize: UNDER.TEAM, floors: UNDER.FLOORS, starts: [1, ...(UNDER.START_FLOORS || [])], geodeTiers: GEODE_TIERS,
      themes: UNDER.THEMES.map(theme => ({key: theme.key, name: THEME_NAMES[theme.key] || theme.name, types: theme.types}))
    };
  }

  // An account that has finished every story region, so the wild and guard pools are the full late-game ones.
  function underSave(mons, steps) {
    const save = fakeSave(mons, steps);
    const last = R.STORY.CHAPTERS.length - 1;
    save.adv = {...(save.adv || {}), unlocked: last + 1, badges: [], chapter: last};
    return save;
  }

  // Only the rules the game checks when a team is sent: exactly TEAM Pokémon that may go underground.
  function underErrors(mons, save) {
    const errors = [];
    if (mons.length !== UNDER.TEAM) errors.push(`Đội Underground cần đúng ${UNDER.TEAM} Pokémon.`);
    G.sandbox(save, () => mons.forEach((mon, index) => {
      const why = U.why(save.mons.find(other => other.uid === mon.uid));
      if (why) errors.push(`Ô ${index + 1}: game không cho đi Underground (${why}).`);
    }));
    return errors;
  }

  async function underCheck(request, report = () => {}, pause = () => new Promise(resolve => setTimeout(resolve, 0))) {
    const theme = UNDER.THEMES.find(item => item.key === request.theme);
    if (!theme) throw new Error('Biome không hợp lệ.');
    const from = +request.from || 1;
    if (!underCatalog().starts.includes(from)) throw new Error('Tầng xuất phát không hợp lệ.');
    const runs = Math.max(1, Math.min(1000, Math.round(+request.runs || 100)));
    const steps = buffSteps(request.shinyBuff);
    const mons = buildMons(request.team || []);
    const save = underSave(mons, steps);
    const errors = underErrors(mons, save);
    if (errors.length) throw new Error(errors.join('\n'));
    G.setOfflineState(save);
    const floors = [];
    let timeMs = 0, done = 0;
    const loot = {money: 0, shards: 0, fossils: 0, plates: 0, geodes: [0, 0, 0, 0, 0]};
    for (; done < runs; done++) {
      const result = await U.simulate(mons, U.themeOf(theme.key), from, null);
      floors.push(result.floors);
      // The game ends an expedition one step after its last event.
      timeMs += (Math.max(result.end ?? 0, result.at[result.at.length - 1] ?? result.steps) + 1) * UNDER.STEP_MS;
      const sum = U.lootSum({res: result}, result.floors);
      loot.money += sum.money;
      loot.shards += sum.shards;
      loot.fossils += sum.fossils.length;
      loot.plates += sum.plates.length;
      sum.geodes.forEach((count, tier) => { loot.geodes[tier] += count; });
      if ((done + 1) % 5 === 0 && done + 1 < runs) {
        report({done: done + 1, runs, floors: floors.reduce((a, b) => a + b, 0) / floors.length});
        if (await pause() === false) { done++; break; }
      }
    }
    const sorted = [...floors].sort((a, b) => a - b);
    const at = share => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
    const per = value => value / done;
    return {
      theme: underCatalog().themes.find(item => item.key === theme.key), from, runs: done,
      shinyBuff: Object.fromEntries(Object.entries(steps).map(([key, step]) => [key, step * CONFIG.SHINY_DEX.MAX / CONFIG.SHINY_DEX.STEPS])),
      floors: {average: per(floors.reduce((a, b) => a + b, 0)), min: sorted[0], low: at(.1), median: at(.5), high: at(.9), max: sorted[sorted.length - 1]},
      timeMs: per(timeMs),
      loot: {money: per(loot.money), shards: per(loot.shards), fossils: per(loot.fossils), plates: per(loot.plates), geodes: loot.geodes.map(per)},
      team: mons.map(mon => describe(mon, save)), at: Date.now(), build: R.BUNDLE_BUILD
    };
  }

  // ---------- Candy Factory ----------
  const Candy = R.CandyRun;
  const CANDY = CONFIG.CANDY_RUN;
  // The game has no last floor; a run that reaches this many floors stops here.
  const CANDY_FLOORS = 500;
  const CANDY_ITEMS = {'exp-candy-xl': 'Exp. Candy XL', 'exp-candy-big': 'Exp. Candy Big', 'rare-candy': 'Rare Candy'};
  // The game's day (Raids.dateKey): the calendar date in Europe/Paris. Each floor's trainer is rolled from
  // `candy|<day>|<floor>`, so the same type gives different opponents on different days.
  const PARIS_DAY = new Intl.DateTimeFormat('en-CA', {timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit'});
  function gameDay(time = Date.now()) {
    const parts = Object.fromEntries(PARIS_DAY.formatToParts(time).map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  function candyCatalog() {
    return {teamSize: CANDY.TEAM, types: [...Candy.TYPES], floors: CANDY_FLOORS, campEvery: CANDY.CAMP, items: CANDY_ITEMS};
  }

  // Story finished in every region, so the trainers use the full Pokédex pool (the game widens it as regions are done).
  function candySave(mons, steps) {
    const save = fakeSave(mons, steps);
    const last = R.STORY.CHAPTERS.length - 1;
    save.adv = {chapter: last, unlocked: last + 1, badges: [CANDY.UNLOCK], capture: {on: false, shiny: false}, gifts: {}, nodes: [], node: 0};
    return save;
  }

  // One run from floor 1, as Candy.newRun builds it: levels above 100 are capped, the team keeps rank and Taste.
  function candyTrial(save, mons, day, type) {
    const state = structuredClone(save);
    return G.sandbox(state, () => {
      const run = {day, type, from: 1, floor: 1, ms: 0, got: {}, skipPaid: true,
        mons: mons.map(mon => ({uid: 'c:' + mon.uid, src: mon.uid, id: mon.id, level: Math.min(mon.level, 100), xp: 0, shiny: !!mon.shiny,
          ...(mon.rank ? {rank: mon.rank} : {}), ...(mon.taste ? {taste: structuredClone(mon.taste)} : {})}))};
      Candy.state().run = run;
      let steps = 0;
      try {
        if (!R.Adventure.startTower(true, 'candy')) throw new Error('Không khởi tạo được Candy Factory.');
        for (; steps < 400000 && state.adv.tower && run.floor <= CANDY_FLOORS; steps++) R.Adventure.step();
        return {floors: run.floor - 1, steps, got: {...run.got}};
      } finally {
        Candy.finish();
      }
    });
  }

  async function candyCheck(request, report = () => {}, pause = () => new Promise(resolve => setTimeout(resolve, 0))) {
    const type = request.type;
    if (!Candy.TYPES.includes(type)) throw new Error('Hãy chọn hệ Candy Factory hôm nay.');
    const runs = Math.max(1, Math.min(1000, Math.round(+request.runs || 30)));
    const steps = buffSteps(request.shinyBuff);
    const mons = buildMons(request.team || []);
    const save = candySave(mons, steps);
    const errors = teamErrors(mons, {tier: 0});
    if (mons.length > CANDY.TEAM) errors.push(`Đội Candy Factory tối đa ${CANDY.TEAM} Pokémon.`);
    G.sandbox(save, () => mons.forEach((mon, index) => {
      if (!Candy.allowed(mon)) errors.push(`Ô ${index + 1}: game không cho vào Candy Factory.`);
    }));
    if (errors.length) throw new Error(errors.join('\n'));
    // The day is read once, when Check is pressed, like the game's own day at that moment.
    frozenTime = Date.now();
    const day = gameDay(frozenTime);
    const floors = [], got = {};
    let stepSum = 0, done = 0;
    for (; done < runs; done++) {
      const result = candyTrial(save, mons, day, type);
      floors.push(result.floors);
      stepSum += result.steps;
      for (const [item, count] of Object.entries(result.got)) got[item] = (got[item] || 0) + count;
      if ((done + 1) % 2 === 0 && done + 1 < runs) {
        report({done: done + 1, runs, floors: floors.reduce((a, b) => a + b, 0) / floors.length});
        if (await pause() === false) { done++; break; }
      }
    }
    const sorted = [...floors].sort((a, b) => a - b);
    const at = share => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
    // Floor 1's trainer for this day, to show that the lineup depends on the date.
    const firstFloor = G.sandbox(structuredClone(save), () => Candy.floorOf(1, {day, type}).team.map(([id]) => ({id, name: pokemonName(id)})));
    return {
      day, type, runs: done, capped: CANDY_FLOORS,
      shinyBuff: Object.fromEntries(Object.entries(steps).map(([key, step]) => [key, step * CONFIG.SHINY_DEX.MAX / CONFIG.SHINY_DEX.STEPS])),
      floors: {average: floors.reduce((a, b) => a + b, 0) / done, min: sorted[0], low: at(.1), median: at(.5), high: at(.9), max: sorted[sorted.length - 1]},
      timeMs: runTimeMs(stepSum / done),
      loot: Object.fromEntries(Object.keys(CANDY_ITEMS).map(item => [item, (got[item] || 0) / done])),
      firstFloor, team: mons.map(mon => describe(mon, save)), at: frozenTime, build: R.BUNDLE_BUILD
    };
  }

  // Species the game counts for one region's shiny Pokédex (no Legendary, Mythical or quest Pokémon).
  function shinyDexSpecies(region) {
    const quest = new Set(CONFIG.ONLINE_TRADE?.QUEST || []);
    return R.POKEDEX.filter(entry => entry.id >= region.dex[0] && entry.id <= region.dex[1] &&
      !entry.legendary && !entry.mythical && !quest.has(entry.id)).map(entry => entry.id);
  }

  // A Pokédex in which each region's shiny count reaches its chosen step, so the game's own
  // shiny bonus formula gives each shiny Pokémon the percentage of its region.
  function shinyDexFor(stepsByRegion) {
    const dex = {};
    const steps = CONFIG.SHINY_DEX.STEPS;
    for (const region of dexRegions()) {
      const ids = shinyDexSpecies(region);
      const need = Math.ceil((stepsByRegion[region.key] || 0) * ids.length / steps);
      for (const id of ids.slice(0, need)) dex[id] = {shiny: true};
    }
    return dex;
  }

  // Percent per region ({kanto: 4, ...}) to shiny Pokédex steps; a missing region counts as 0%.
  function buffSteps(percents = {}) {
    const per = CONFIG.SHINY_DEX.MAX / CONFIG.SHINY_DEX.STEPS * 100;
    return Object.fromEntries(dexRegions().map(region => {
      const percent = +(percents?.[region.key] ?? 0) || 0;
      const step = Math.round(percent / per);
      if (step < 0 || step > CONFIG.SHINY_DEX.STEPS || Math.abs(step * per - percent) > 1e-9) {
        throw new Error(`Buff shiny ${region.name}: phải là bội số của ${per}% trong khoảng 0–${CONFIG.SHINY_DEX.MAX * 100}%.`);
      }
      return [region.key, step];
    }));
  }

  function fakeSave(mons, stepsByRegion = {}) {
    const fresh = G.freshState();
    return {...fresh, dex: shinyDexFor(stepsByRegion), seen: {}, seenShiny: {}, link: undefined,
      mega: {...(fresh.mega || {}), r0: 1}, mons, team: mons.map(mon => mon.uid)};
  }

  function cleanTaste(taste, slot) {
    if (!taste || !taste.h) return null;
    const up = {};
    for (const [stat, level] of Object.entries(taste.up || {})) {
      const value = Math.min(CONFIG.TASTES.MAX, Math.max(0, +level || 0));
      if (value > 0) up[stat] = value;
    }
    const result = {h: taste.h, up, sw: {}, n: 0};
    if (!R.TASTES.valid(result)) throw new Error(`Ô ${slot}: Taste không hợp lệ (giảm 1 chỉ số, tăng tối đa ${CONFIG.TASTES.RAISED} chỉ số khác).`);
    const total = Object.values(up).reduce((sum, level) => sum + R.TASTES.eff(level), 0);
    if (total > CONFIG.TASTES.CAP + 1e-9) {
      throw new Error(`Ô ${slot}: tổng mức tăng của Taste vượt ${Math.round(CONFIG.TASTES.CAP * 100)}% (game không cho phép).`);
    }
    return result;
  }

  function buildMons(team) {
    return team.map((entry, index) => {
      const slot = index + 1;
      if (!G.DEX[entry.id]) throw new Error(`Ô ${slot}: Pokémon không có trong dữ liệu game.`);
      const shiny = !!entry.shiny;
      if (shiny && R.SPECIALS?.noShiny?.(entry.id)) throw new Error(`Ô ${slot}: ${pokemonName(entry.id)} không có bản shiny.`);
      const level = Math.round(+entry.level);
      if (!(level >= 1 && level <= CONFIG.MAX_LEVEL)) throw new Error(`Ô ${slot}: level phải từ 1 đến ${CONFIG.MAX_LEVEL}.`);
      const rank = Math.round(+entry.rank);
      if (!(rank >= 0 && rank <= CONFIG.UNDERGROUND.RANK_MAX)) throw new Error(`Ô ${slot}: rank phải từ R0 đến R${CONFIG.UNDERGROUND.RANK_MAX}.`);
      const taste = cleanTaste(entry.taste, slot);
      const mon = {...G.makeMon(entry.id, level, {shiny}), uid: `slot-${slot}`, shiny, rank};
      if (taste) mon.taste = taste;
      return mon;
    });
  }

  // Team rules the game enforces for boss fights.
  function teamErrors(mons, boss) {
    const errors = [];
    if (!mons.length) errors.push('Hãy chọn ít nhất 1 Pokémon.');
    if (mons.length > CONFIG.TEAM_SIZE) errors.push(`Đội tối đa ${CONFIG.TEAM_SIZE} Pokémon.`);
    const pair = (a, b) => `Ô ${a + 1} và ô ${b + 1}`;
    // The game treats every Mega as the same "being": one Mega per team.
    const byBeing = new Map();
    mons.forEach((mon, index) => {
      const being = G.beingOf(mon);
      if (byBeing.has(being)) {
        const other = byBeing.get(being);
        errors.push(`${pair(other, index)}: ${isMega(mon.id) && isMega(mons[other].id) ? 'đội chỉ được có 1 Mega/Primal' : 'trùng Pokémon (cùng dạng, cùng shiny)'}.`);
      } else byBeing.set(being, index);
      for (let other = 0; other < index; other++) {
        if (G.teamApart(mon, mons[other])) errors.push(`${pair(other, index)}: game không cho hai Pokémon này chung đội.`);
      }
    });
    if (boss.tier) {
      const bySpecies = new Map();
      mons.forEach((mon, index) => {
        const species = G.speciesOf(mon);
        if (!bySpecies.has(species)) bySpecies.set(species, index);
        else if (G.beingOf(mon) !== G.beingOf(mons[bySpecies.get(species)])) {
          errors.push(`${pair(bySpecies.get(species), index)}: trận Elite không cho xếp hai Pokémon cùng loài.`);
        }
      });
      const legendLimit = !boss.league || G.isMegaMon ? CONFIG.ELITE.LEGENDS : Infinity;
      const legends = mons.filter(mon => G.isLegend(mon.id)).length;
      if (legends > legendLimit) errors.push(`Trận này chỉ cho tối đa ${legendLimit} Legendary/Mythical (đội đang có ${legends}).`);
    }
    return errors;
  }

  function runTimeMs(steps) {
    const speed = Math.max(...CONFIG.SPEEDS);
    return steps * CONFIG.ACTION_MS / (CONFIG.SPEED_PACE?.[speed] ?? speed);
  }

  function confidence(wins, runs) {
    const p = wins / runs, z = 1.96, d = 1 + z * z / runs;
    const mid = (p + z * z / (2 * runs)) / d;
    const radius = z * Math.sqrt(p * (1 - p) / runs + z * z / (4 * runs * runs)) / d;
    return [Math.max(0, mid - radius), Math.min(1, mid + radius)];
  }

  // Stats as the game shows them for an owned Pokémon (the shiny bonus needs the mon in the roster).
  function describe(mon, save) {
    const state = {...G.freshState(), dex: save.dex, mons: save.mons, team: save.team};
    return {slot: mon.uid, id: mon.id, name: pokemonName(mon.id), shiny: !!mon.shiny, region: shinyRegionOf(mon.id), level: mon.level, rank: mon.rank,
      taste: mon.taste || null, stats: G.sandbox(state, () => ({...G.statsOf(mon, true), hp: G.maxHp(mon)}))};
  }

  async function check(request, report = () => {}, pause = () => new Promise(resolve => setTimeout(resolve, 0))) {
    const runs = Math.max(1, Math.min(100000, Math.round(+request.runs || DEFAULT_RUNS)));
    const steps = buffSteps(request.shinyBuff);
    const mons = buildMons(request.team || []);
    const save = fakeSave(mons, steps);
    const boss = legend.normalize(request.boss, save);
    const errors = teamErrors(mons, boss);
    if (errors.length) throw new Error(errors.join('\n'));
    frozenTime = Date.now();
    let wins = 0, winSteps = 0, done = 0;
    for (; done < runs; done++) {
      const meter = {steps: 0};
      const won = boss.league ? legend.leagueTrial(save, boss, mons, null, undefined, meter)
        : legend.trial(save, boss, mons, null, undefined, meter);
      if (won) {
        wins++;
        winSteps += meter.steps;
      }
      if ((done + 1) % PROGRESS_EVERY === 0 && done + 1 < runs) {
        report({done: done + 1, runs, wins});
        if (await pause() === false) break;
      }
    }
    return {
      boss: {name: boss.name, tier: boss.tier, league: !!boss.league, megaRaid: !!boss.megaRaid, place: boss.place},
      shinyBuff: Object.fromEntries(Object.entries(steps).map(([key, step]) => [key, step * CONFIG.SHINY_DEX.MAX / CONFIG.SHINY_DEX.STEPS])),
      team: mons.map(mon => describe(mon, save)), wins, runs: done, rate: done ? wins / done : 0,
      interval: done ? confidence(wins, done) : [0, 0],
      winTimeMs: wins ? runTimeMs(winSteps / wins) : null,
      at: frozenTime, build: R.BUNDLE_BUILD
    };
  }

  root.CheckEngine = {catalog, check, underCheck, candyCheck, gameDay, shinyDexFor, shinyDexSpecies, buildMons, fakeSave, pokemonName};
})(globalThis);
