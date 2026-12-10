const { initDb } = require('../src/db');
const fs = require('fs');
const path = require('path');

const configPath = path.join(__dirname, '..', 'config.json');
if (!fs.existsSync(configPath)) require('./generate-config');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const db = initDb(path.join(__dirname, '..', 'data', 'param.db'));
const trendSet = new Set(config.trends.map(t => `${t.source}:${t.name}`));

const insert = db.prepare(`
  INSERT INTO object_metadata (source_id, object_name, data_type, business_rule, is_trend)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(source_id, object_name) DO UPDATE SET
    data_type=excluded.data_type,
    business_rule=excluded.business_rule,
    is_trend=excluded.is_trend
`);
const tx = db.transaction(() => {
  for (const sid of config.sources) {
    for (const obj of config.objects[sid]) {
      insert.run(sid, obj.name, obj.type, obj.business_rule ? JSON.stringify(obj.business_rule) : null,
        trendSet.has(`${sid}:${obj.name}`) ? 1 : 0);
    }
  }
});
tx();
console.log('Метаданные загружены:', db.prepare('SELECT COUNT(*) c FROM object_metadata').get().c);
db.close();
