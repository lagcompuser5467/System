class Processor {
  constructor(db, validator) {
    this.db = db;
    this.validator = validator;
    this.snapshot = new Map();
    this.allObjects = db.prepare(
      'SELECT source_id, object_name, data_type, is_trend FROM object_metadata ORDER BY source_id, object_name'
    ).all();

    for (const o of this.allObjects) {
      this.snapshot.set(`${o.source_id}:${o.object_name}`, {
        value: null, type: o.data_type, isTrend: o.is_trend
      });
    }

    this.insertInvalid = db.prepare(
      'INSERT INTO invalid_log (ts, source_id, object_name, raw_value, reason) VALUES (?, ?, ?, ?, ?)'
    );
    this.insertPending = db.prepare(
      'INSERT INTO pending_writes (ts, payload, created_at) VALUES (?, ?, ?)'
    );
    this.markCommitted = db.prepare("UPDATE pending_writes SET status='committed' WHERE id=?");
    this.insertArchive = db.prepare(
      'INSERT INTO archive (ts, source_id, object_name, value_text, value_type, is_trend) VALUES (?, ?, ?, ?, ?, ?)'
    );
    this.upsertLatest = db.prepare(
      'INSERT INTO object_latest (source_id, object_name, ts, value_text, value_type, is_trend) VALUES (?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(source_id, object_name) DO UPDATE SET ts=excluded.ts, value_text=excluded.value_text, value_type=excluded.value_type, is_trend=excluded.is_trend'
    );
    this.upsertTrend = db.prepare(
      'INSERT INTO trend_window (trend_name, slot, value_text, ts) VALUES (?, ?, ?, ?) ' +
      'ON CONFLICT(trend_name, slot) DO UPDATE SET value_text=excluded.value_text, ts=excluded.ts'
    );

    this.writeInvalidTx = db.transaction((now, rows) => {
      for (const row of rows) this.insertInvalid.run(now, row.sourceId, row.name, row.rawValue, row.reason);
    });
    this.writeBatchTx = db.transaction((now, rows, trends, intentId) => {
      for (const row of rows) {
        const storedValue = row.value === null ? 'null' : row.value;
        this.insertArchive.run(now, row.sourceId, row.name, storedValue, row.type, row.isTrend);
        this.upsertLatest.run(row.sourceId, row.name, now, storedValue, row.type, row.isTrend);
      }
      for (const trend of trends) {
        if (trend.value !== null) this.upsertTrend.run(trend.name, now % 3600, trend.value, now);
      }
      this.markCommitted.run(intentId);
    });
  }

  handleCycle(snapshot) {
    const now = Math.floor(Date.now() / 1000);
    const invalid = [];

    for (const [sourceIdText, objects] of Object.entries(snapshot)) {
      const sourceId = Number(sourceIdText);
      for (const [name, value] of Object.entries(objects)) {
        const result = this.validator.validate(sourceId, name, value);
        if (result.valid) {
          this.snapshot.set(`${sourceId}:${name}`, {
            value: String(result.value), type: result.type, isTrend: result.is_trend
          });
        } else {
          invalid.push({ sourceId, name, rawValue: String(value), reason: result.reason });
        }
      }
    }

    if (invalid.length) this.writeInvalidTx(now, invalid);

    const archiveRows = new Array(this.allObjects.length);
    const trends = [];
    for (let i = 0; i < this.allObjects.length; i++) {
      const obj = this.allObjects[i];
      const snap = this.snapshot.get(`${obj.source_id}:${obj.object_name}`);
      archiveRows[i] = {
        sourceId: obj.source_id, name: obj.object_name,
        value: snap.value, type: obj.data_type, isTrend: obj.is_trend ? 1 : 0
      };
      if (obj.is_trend) trends.push({ name: obj.object_name, value: snap.value });
    }

    const intent = { ts: now, valid: archiveRows, trends };
    const intentId = this.insertPending.run(now, JSON.stringify(intent), now).lastInsertRowid;
    try {
      this.writeBatchTx(now, archiveRows, trends, intentId);
    } catch (error) {
      console.error('Ошибка записи; намерение сохранено для восстановления:', intentId, error.message);
    }

    const saved = archiveRows.length;
    const actualValues = archiveRows.filter(row => row.value !== null).length;
    console.log(`[${new Date(now * 1000).toLocaleTimeString('ru-RU')}] Сохранено: ${saved} | со значением: ${actualValues} | ошибок: ${invalid.length} | трендов: ${trends.filter(t => t.value !== null).length}`);
    return { ts: now, saved, actualValues, invalid: invalid.length };
  }
}
module.exports = { Processor };
