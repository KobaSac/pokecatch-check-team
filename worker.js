/* Runs the boss trials off the page thread. No network, no save access. */
// The page's version ('?v=…'), added to every file so a new release never runs with cached old scripts.
const load = (...files) => importScripts(...files.map(file => file + self.location.search));
load('data/pokemon.js', 'data/game-labels.js', 'data/kalos-labels.js', 'data/boss-runtime.js', 'data/legend-current-runtime.js', 'data/special-runtime.js');
// The engines bind their default instance to GameRuntime; here the only runtime is BossRuntime.
globalThis.GameRuntime = globalThis.BossRuntime;
load('data/team-engine.js', 'data/legend-engine.js', 'check-engine.js');

self.onmessage = async ({data}) => {
  try {
    if (data.type === 'catalog') {
      self.postMessage({type: 'catalog', catalog: CheckEngine.catalog()});
    } else if (data.type === 'check') {
      const result = await CheckEngine.check(data.request, progress => self.postMessage({type: 'progress', ...progress}));
      self.postMessage({type: 'result', result});
    } else if (data.type === 'candy-check') {
      const result = await CheckEngine.candyCheck(data.request, progress => self.postMessage({type: 'candy-progress', ...progress}));
      self.postMessage({type: 'candy-result', result});
    } else if (data.type === 'under-check') {
      const result = await CheckEngine.underCheck(data.request, progress => self.postMessage({type: 'under-progress', ...progress}));
      self.postMessage({type: 'under-result', result});
    }
  } catch (error) {
    self.postMessage({type: 'error', message: error.message || String(error)});
  }
};
