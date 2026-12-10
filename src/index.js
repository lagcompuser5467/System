const fs = require('fs');
const path = require('path');
const { initDb } = require('./db');
const { ObjectValidator } = require('./validator');
const { startSources } = require('./sources');
const { Processor } = require('./processor');
const { startServer } = require('./server');

function ensureConfigAndMetadata() {
  const configPath = path.join(__dirname, '..', 'config.json');
  if (!fs.existsSync(configPath)) require('../scripts/generate-config');
  const dbPath = path.join(__dirname, '..', 'data', 'param.db');
  const db = initDb(dbPath);
  const count = db.prepare('SELECT COUNT(*) c FROM object_metadata').get().c;
  if (!count) {
    db.close();
    require('../scripts/seed-metadata');
    return initDb(dbPath);
  }
  return db;
}

function recoverPending(db) {
  const pending = db.prepare("SELECT * FROM pending_writes WHERE status='pending' ORDER BY id").all();
  if (!pending.length) return;
  console.log('Восстановление незавершённых записей:', pending.length);
  const insertArchive = db.prepare('INSERT INTO archive (ts, source_id, object_name, value_text, value_type, is_trend) VALUES (?, ?, ?, ?, ?, ?)');
  const upsertTrend = db.prepare('INSERT INTO trend_window (trend_name, slot, value_text, ts) VALUES (?, ?, ?, ?) ON CONFLICT(trend_name, slot) DO UPDATE SET value_text=excluded.value_text, ts=excluded.ts');
  const mark = db.prepare("UPDATE pending_writes SET status='committed' WHERE id=?");
  const latest = db.prepare('INSERT INTO object_latest (source_id, object_name, ts, value_text, value_type, is_trend) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(source_id, object_name) DO UPDATE SET ts=excluded.ts, value_text=excluded.value_text, value_type=excluded.value_type, is_trend=excluded.is_trend');
  const tx = db.transaction(() => {
    for (const p of pending) {
      const batch = JSON.parse(p.payload);
      for (const item of batch.valid) {
        const storedValue = item.value === null ? 'null' : item.value;
        insertArchive.run(batch.ts, item.sourceId, item.name, storedValue, item.type, item.isTrend);
        latest.run(item.sourceId, item.name, batch.ts, storedValue, item.type, item.isTrend);
      }
      for (const trend of batch.trends) {
        if (trend.value !== null) upsertTrend.run(trend.name, batch.ts % 3600, trend.value, batch.ts);
      }
      mark.run(p.id);
    }
  });
  tx();
}

async function main() {
  const db = ensureConfigAndMetadata();
  recoverPending(db);
  const validator = new ObjectValidator(db);
  const processor = new Processor(db, validator);
  startServer(db, Number(process.env.PORT) || 3000);
  startSources(processor);
  console.log('System 2.0 запущена. Откройте http://localhost:3000');
  const shutdown = () => { try { db.close(); } finally { process.exit(0); } };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
main().catch(error => { console.error('Критическая ошибка:', error); process.exit(1); });
