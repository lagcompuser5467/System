const fs = require('fs');
const path = require('path');

function loadConfig() {
  const file = path.join(__dirname, '..', 'config.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function randInt(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }

function makeSource(sourceId, config) {
  const state = new Map();
  const objects = config.objects[String(sourceId)] || [];
  const meta = new Map(objects.map(obj => [obj.name, obj]));
  for (const obj of objects) state.set(obj.name, obj.type === 'number' ? 0 : false);

  return {
    id: sourceId,
    tick() {
      const names = [...state.keys()];
      const count = Math.min(names.length, randInt(100, 600));
      const changed = {};
      for (let i = 0; i < count; i++) {
        const name = names[randInt(0, names.length - 1)];
        const obj = meta.get(name);
        let value = obj.type === 'number'
          ? randInt(obj.min ?? 0, obj.max ?? 10000)
          : Math.random() < 0.5;
        if (Math.random() < 0.05) value = obj.type === 'number' ? 'abc' : 'not_bool';
        state.set(name, value);
        changed[name] = value;
      }
      return changed;
    }
  };
}

function startSources(processor, intervalMs = 1000) {
  const config = loadConfig();
  const sources = config.sources.map(id => makeSource(id, config));
  const timer = setInterval(() => {
    const snapshot = {};
    for (const source of sources) snapshot[source.id] = source.tick();
    processor.handleCycle(snapshot);
  }, intervalMs);
  console.log(`Источники запущены: ${sources.length}`);
  return timer;
}
module.exports = { startSources, loadConfig, makeSource };
