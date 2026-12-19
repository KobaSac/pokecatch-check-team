/* Runs the boss trials off the page thread. No network, no save access. */
importScripts('data/pokemon.js', 'data/game-labels.js', 'data/kalos-labels.js', 'data/boss-runtime.js', 'data/legend-current-runtime.js');
// The engines bind their default instance to GameRuntime; here the only runtime is BossRuntime.
globalThis.GameRuntime = globalThis.BossRuntime;
importScripts('data/team-engine.js', 'data/legend-engine.js', 'check-engine.js');

self.onmessage = async ({data}) => {
  try {
    if (data.type === 'catalog') {
      self.postMessage({type: 'catalog', catalog: CheckEngine.catalog()});
    } else if (data.type === 'check') {
      const result = await CheckEngine.check(data.request, progress => self.postMessage({type: 'progress', ...progress}));
      self.postMessage({type: 'result', result});
    }
  } catch (error) {
    self.postMessage({type: 'error', message: error.message || String(error)});
  }
};
