/* Offline Legendary encounters; battle/status/damage rules stay in GameRuntime. */
globalThis.createLegendEngine = function (R, teamEngine, labels = globalThis.TeamLabels, pokemonNames = {}) {
  const G = R.Game, A = R.Adventure, S = R.STORY, L = R.LegendZones;
  const root = globalThis;
  const chromaTier = 6;
  // Genesect Drives have no Elite tiers of their own (noElite), but their shiny raid opens once the shiny of
  // chromaOf (Genesect) is caught. It is fought with the Elite V rules like every other shiny raid.
  const hasChroma = zone => !zone.wb && (!zone.noElite || !!zone.chromaOf) && !!R.CONFIG.ELITE.CHROMA?.ON;
  const isChroma = boss => boss.tier === chromaTier;
  const captureTier = 7;
  const battleTier = boss => boss.tier === captureTier ? 1 :
    isChroma(boss) ? R.CONFIG.ELITE.TIERS.at(-1) : boss.tier;
  // Since v0.6.291 the zone run turns chroma 1 into 2: the shiny raid starts at Elite V with no win needed first.
  const chromaStage = () => 2;
  const formNames = {
    73821:'Primal Kyogre',73831:'Primal Groudon',
    38601:'Deoxys (Attack)',38602:'Deoxys (Defense)',38603:'Deoxys (Speed)',
    487:'Giratina (Altered)',48701:'Giratina (Origin)',492:'Shaymin (Land)',49201:'Shaymin (Sky)',
    641:'Tornadus (Incarnate)',64101:'Tornadus (Therian)',642:'Thundurus (Incarnate)',64201:'Thundurus (Therian)',
    645:'Landorus (Incarnate)',64501:'Landorus (Therian)',64601:'Black Kyurem',64602:'White Kyurem',
    648:'Meloetta (Aria)',64801:'Meloetta (Pirouette)',64901:'Genesect (Douse Drive)',
    64902:'Genesect (Shock Drive)',64903:'Genesect (Burn Drive)',64904:'Genesect (Chill Drive)',720:'Hoopa (Confined)',72001:'Hoopa (Unbound)'
  };
  const tiersFor = zone => zone.wb ? [0] :
    [zone.mega ? captureTier : 0, ...(zone.noElite ? [] : R.CONFIG.ELITE.TIERS), ...(hasChroma(zone) ? [chromaTier] : [])];
  const nameOf = id => formNames[id] || pokemonNames[id] || root.PokemonData?.[id]?.name || G.DEX[id].name;
  function zoneFor(boss) {
    const zone = L.get(boss?.zoneId);
    if (!zone || !(zone.forms || [zone.id]).includes(boss.foeId)) throw new Error('Boss Legendary không hợp lệ.');
    const tier = boss.tier ?? 0;
    if (!tiersFor(zone).includes(tier)) throw new Error('Cấp Elite không hợp lệ cho boss này.');
    return zone;
  }
  function zoneChapter(zone) {
    const chapter = L.atChapter(zone);
    if (chapter != null) return chapter;
    const location = R.CONFIG.ELITE.CHROMA ? S.chaptersOf(zone.region)
      .find(index => S.CHAPTERS[index].steps.some(step => step.name === zone.zone)) : undefined;
    return location ?? S.firstChapterOf(zone.region);
  }
  // MegaRaid.ve in app.f62bce8f30 uses a different order from MEGA_ZONES.
  const raidRotation = [71501, 73801, 73821, 77191, 71502, 73841, 73811, 73831];
  const raidOrder = id => raidRotation.includes(id) ? raidRotation.indexOf(id) : raidRotation.length;
  function catalog(megaRaid = false) {
    const zones = megaRaid
      ? [...L.MEGA_ZONES].sort((a, b) => raidOrder(a.id) - raidOrder(b.id))
      : [...L.ZONES,...L.ROAM_ZONES,L.get(493)];
    return zones.flatMap(zone => (zone.forms || [zone.id]).map(id => ({
      key: `legend:${zone.id}:${id}`, zoneId: zone.id, foeId: id, id,
      region: zone.region,
      chapter: zoneChapter(zone),
      name: zone.wb ? 'Arceus (World Boss)' : nameOf(id),
      megaRaid: !!zone.mega,
      worldBoss: !!zone.wb,
      roaming: !!zone.roam,
      level: R.CONFIG.MAX_LEVEL, types: G.DEX[id].types,
      place: labels?.[zone.zone] || zone.zone,
      tiers: tiersFor(zone),
      ...(zone.chromaOf ? {shinyAfter: nameOf(zone.chromaOf)} : {}),
      wildBefore: zone.areas?.length ? R.CONFIG.LEGEND_ZONE.WILD : 0
    })));
  }
  function normalize(boss, save) {
    if (boss?.league) {
      const entry = leagues().find(entry => entry.league === boss.league);
      if (!entry || !R.CONFIG.ELITE.TIERS.includes(boss.tier)) throw new Error('League Elite không hợp lệ.');
      return {...entry, tier: boss.tier};
    }
    const zone = zoneFor(boss);
    const entry = catalog(!!zone.mega).find(entry => entry.zoneId === zone.id && entry.foeId === boss.foeId);
    return {...entry, chapter: encounterChapter(zone, boss, save), tier: boss.tier ?? 0, battleTier: battleTier(boss)};
  }
  function prepare(save, boss, team, level) {
    const zone = zoneFor(boss);
    const chapter = encounterChapter(zone, boss, save);
    const state = teamEngine.stateFor(save, chapter, team, zone.wb ? null : level, true);
    if (zone.roam && !boss.tier) return state;
    state.adv.zone = {id: zone.id, foe: boss.foeId, level: R.CONFIG.MAX_LEVEL, back: chapter,
      ...(boss.tier ? {elite: battleTier(boss)} : {}), ...(isChroma(boss) ? {chroma: chromaStage(zone)} : {}),
      ...(boss.tier === captureTier ? {mcap: true} : {})};
    if (zone.mega) {
      // Simulate the selected stage with only the preceding stages completed.
      const cleared = isChroma(boss) ? 5 : battleTier(boss) - 1;
      state.elite = {[zone.id]: {r: {t: cleared, ats: {}}, mc: {caught: boss.tier !== captureTier}}};
    }
    // The fixed simulation lineup takes priority over a user's saved zone-specific team.
    state.eventTeams = {};
    return state;
  }
  function encounterChapter(zone, boss, save) {
    if (zone.roam && !boss.tier) {
      const chapter = save?.roam?.at?.[boss.foeId]?.ch;
      if (Number.isInteger(chapter) && S.chaptersOf(zone.region).includes(chapter) && !S.CHAPTERS[chapter].league) return chapter;
      return S.firstChapterOf(zone.region);
    }
    return zoneChapter(zone);
  }
  function buildNodes(zone, boss, chapter) {
    if (zone.roam && !boss.tier) return [{type:'wild', roamer:boss.foeId, ch:chapter, indoor:false}];
    // Matches Adventure's zone-run builder, including the normal approach encounters.
    const base = {name: zone.zone, bg: zone.bg, fallback: zone.fallback, scene: zone.scene,
      sky: zone.sky, habitat: zone.habitat, ch: chapter, ...('weather' in zone ? {weather: zone.weather} : {})};
    const config = R.CONFIG.LEGEND_ZONE;
    const [minOffset, maxOffset] = R.CONFIG.ELITE.CHROMA ? config.WILD_LV : [0, 0];
    const wild = !boss.tier && zone.areas?.length ? Array.from({length: config.WILD}, () => ({
      ...base, type: 'wild', way: true, dexCh: S.firstChapterOf(zone.region), dex: [1,zone.dex[1]],
      areas: zone.areas, lv: [zone.level - minOffset, zone.level - maxOffset]
    })) : [];
    return [...wild,{...base,type:'static',id:boss.foeId,level:boss.tier ? R.CONFIG.MAX_LEVEL : zone.level,
      zone:zone.id,...(boss.tier ? {elite: battleTier(boss)} : {}),
      ...(isChroma(boss) ? {chroma: chromaStage(zone), shiny: true} : {}), text:zone.zone}];
  }
  // meter (optional) accumulates the game steps a trial took: {steps}.
  function trial(save, boss, team, level, onLoss, meter) {
    if (!team.length) return false;
    const zone = zoneFor(boss), state = prepare(save,boss,team,level);
    const roaming = zone.roam && !boss.tier;
    const isTarget = battle => roaming ? battle?.roam === boss.foeId : battle?.zone === zone.id;
    // These trials measure combat once entry conditions are satisfied, regardless of
    // current unlocks, lunar phase, or whether the boss was already caught.
    const oldOver=L.over, oldShut=L.shut, oldPhase=R.DAYTIME.forced, oldRoaming=R.Roaming;
    const oldMegaRaid = R.MegaRaid;
    try {
      // Adventure checks the weekly gates on every step. Keep the trial offline.
      if (zone.mega) R.MegaRaid = {
        on: () => R.CONFIG.MEGA_RAID.ON,
        capDone: id => !!G.S.elite?.[id]?.mc?.caught
      };
      if (roaming) {
        // Pin the selected encounter for this trial and let Adventure start a real roaming battle.
        const config = R.CONFIG.ROAMING;
        const at = chapter => chapter === state.adv.chapter ? boss.foeId : null;
        R.Roaming = {unlocked: () => true, free: id => id === boss.foeId, level: () => R.CONFIG.MAX_LEVEL, at,
          weatherAt: chapter => config.WEATHER[at(chapter)], caught() {}};
      } else {
        L.over=()=>false; L.shut=()=>false;
        if (zone.when) R.DAYTIME.force(zone.when);
      }
      return G.sandbox(state, () => {
        G.enterRegion(zone.region);
        state.team=state.mons.map(mon=>mon.uid);state.road=null;
        state.adv.nodes=buildNodes(zone,boss,state.adv.chapter);
        G.healTeam();
        const reportLoss = (battle, location) => {
          if (!onLoss) return;
          const foe = isTarget(battle) && battle.enemies?.find(mon => mon.id === boss.foeId);
          const damage = foe ? 1 - G.curHp(foe) / G.maxHp(foe) : 0;
          onLoss(battle, location, damage);
        };
        for (let step=0;step<30000;step++) {
          // Count the boss KO only; the capture outcome never determines a win.
          const battle=state.adv.battle;
          if (isTarget(battle) && battle.enemies?.length && battle.enemies.every(mon=>mon.hp<=0)) return true;
          const location = state.adv.node;
          const events=A.step();
          if (meter) meter.steps++;
          if (events.some(event=>event.type==='defeat'||event.type==='noTeam'||event.type==='fled'&&event.enemy?.id===boss.foeId)) {
            reportLoss(battle, location);
            return false;
          }
          if (isTarget(battle) && events.some(event=>event.type==='enemyKo')) return true;
          if (events.some(event=>['zoneOver','zoneShut','zoneDone','eliteDone'].includes(event.type))) throw new Error('Boss kết thúc ngoài giao chiến; chưa thể xác minh kết quả.');
          if ((!roaming && !state.adv.zone) || state.adv.node>=state.adv.nodes.length) throw new Error('Không nhận diện được kết quả trận boss.');
        }
        reportLoss(state.adv.battle, state.adv.node);
        return false; // The same turn limit also applies to stalemates in the game.
      });
    } finally {
      L.over=oldOver;L.shut=oldShut;
      if (zone.mega) {
        if (oldMegaRaid === undefined) delete R.MegaRaid;
        else R.MegaRaid = oldMegaRaid;
      }
      if (roaming) {
        if (oldRoaming === undefined) delete R.Roaming;
        else R.Roaming = oldRoaming;
      }
      if (R.DAYTIME.forced !== oldPhase) R.DAYTIME.force(oldPhase);
    }
  }
  function eligible(save,boss,megaSwap=false) {
    if (boss.league) return teamEngine.eligible(save, boss.chapter, null, true, megaSwap);
    const zone=zoneFor(boss);
    const chapter=encounterChapter(zone,boss,save);
    return teamEngine.eligible(save,chapter,zone.roam && !boss.tier ? null : zone.id, true, megaSwap);
  }
  function leagues() {
    return S.REGIONS.filter(region => region.dex && S.chaptersOf(region.key).some(ch => S.CHAPTERS[ch].league)).map(region => ({
      key: `league:${region.key}`, league: region.key, region: region.key,
      chapter: S.chaptersOf(region.key).find(ch => S.CHAPTERS[ch].league),
      name: `Pokémon League Elite · ${region.key}`, level: R.CONFIG.MAX_LEVEL,
      types: L.leagueTypes(region.key), place: 'Toàn bộ Pokémon League', tiers: [...R.CONFIG.ELITE.TIERS], wildBefore: 0
    }));
  }
  function leagueFoes(boss) {
    return [...new Set(S.chaptersOf(boss.league).filter(chapter => S.CHAPTERS[chapter].league)
      .flatMap(chapter => S.CHAPTERS[chapter].steps.filter(step => step.kind === 'gym'))
      .flatMap(step => (step.team || []).map(([id]) => id)))];
  }
  function leagueTrial(save, boss, team, level, onLoss, meter) {
    const state = teamEngine.stateFor(save, boss.chapter, team, level, !!G.isMegaMon);
    const oldOpen=L.leagueOpen, oldCan=L.leagueCan;
    L.leagueOpen=()=>true; L.leagueCan=()=>true;
    try {
      return G.sandbox(state, () => {
        if (!A.startLeague(boss.league,boss.tier)) throw new Error('Không dựng được League Elite.');
        state.team=state.mons.map(mon=>mon.uid); state.road=null;
        state.adv.league.team=[...state.team]; G.healTeam();
        for(let step=0;step<30000*S.chaptersOf(boss.league).length;step++) {
          const battle=state.adv.battle;
          const events=A.step();
          if (meter) meter.steps++;
          if(events.some(event=>event.type==='leagueEliteDone')) return true;
          if(events.some(event=>event.type==='defeat'||event.type==='noTeam')) {
            onLoss?.(battle,state.adv.node); return false;
          }
        }
        throw new Error('League Elite vượt giới hạn mô phỏng.');
      });
    } finally {L.leagueOpen=oldOpen;L.leagueCan=oldCan;}
  }
  return {catalog,leagues,leagueFoes,leagueTrial,normalize,zoneFor,prepare,buildNodes,trial,eligible,isChroma};
};
globalThis.LegendEngine = globalThis.createLegendEngine(globalThis.GameRuntime, globalThis.TeamEngine);
