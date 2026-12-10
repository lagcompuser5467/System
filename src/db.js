
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

function initDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), {
    recursive: true
  });

  const db = new Database(dbPath);

  // Настройки производительности SQLite
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('cache_size = -32000');
  db.pragma('temp_store = MEMORY');
  db.pragma('mmap_size = 268435456');
  db.pragma('foreign_keys = ON');

  db.exec(`
    -- Метаданные всех объектов
    CREATE TABLE IF NOT EXISTS object_metadata (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id INTEGER NOT NULL,
      object_name TEXT NOT NULL,
      data_type TEXT NOT NULL,
      business_rule TEXT,
      is_trend INTEGER DEFAULT 0,
      UNIQUE(source_id, object_name)
    );

    -- Архив только валидных значений
    CREATE TABLE IF NOT EXISTS archive (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      source_id INTEGER NOT NULL,
      object_name TEXT NOT NULL,
      value_text TEXT NOT NULL,
      value_type TEXT NOT NULL,
      is_trend INTEGER DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_archive_ts
      ON archive(ts DESC);

    CREATE INDEX IF NOT EXISTS idx_archive_object
      ON archive(source_id, object_name, id DESC);

    CREATE INDEX IF NOT EXISTS idx_archive_trend
      ON archive(is_trend, ts DESC);

    -- Последнее валидное значение каждого объекта
    CREATE TABLE IF NOT EXISTS object_latest (
      source_id INTEGER NOT NULL,
      object_name TEXT NOT NULL,
      ts INTEGER NOT NULL,
      value_text TEXT NOT NULL,
      value_type TEXT NOT NULL,
      is_trend INTEGER DEFAULT 0,
      PRIMARY KEY(source_id, object_name)
    );

    CREATE INDEX IF NOT EXISTS idx_latest_ts
      ON object_latest(ts DESC);

    -- История значений трендов
    CREATE TABLE IF NOT EXISTS trend_window (
      trend_name TEXT NOT NULL,
      slot INTEGER NOT NULL,
      value_text TEXT NOT NULL,
      ts INTEGER NOT NULL,
      PRIMARY KEY(trend_name, slot)
    );

    -- Журнал невалидных данных
    CREATE TABLE IF NOT EXISTS invalid_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      source_id INTEGER NOT NULL,
      object_name TEXT NOT NULL,
      raw_value TEXT,
      reason TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_invalid_ts
      ON invalid_log(ts DESC);

    CREATE INDEX IF NOT EXISTS idx_invalid_object
      ON invalid_log(source_id, object_name, ts DESC);

    -- Очередь незавершённых операций записи
    CREATE TABLE IF NOT EXISTS pending_writes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      payload TEXT NOT NULL,
      status TEXT DEFAULT 'pending',
      created_at INTEGER NOT NULL
    );

    -- Быстрый поиск незавершённых операций
    CREATE INDEX IF NOT EXISTS idx_pending_status
      ON pending_writes(status, id);
  `);

  return db;
}

module.exports = { initDb };
