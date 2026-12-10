
class Processor {
  constructor(db, validator) {
    this.db = db;
    this.validator = validator;
    this.snapshot = new Map();

    this.allObjects = db.prepare(
      `SELECT source_id, object_name, data_type, is_trend
       FROM object_metadata
       ORDER BY source_id, object_name`
    ).all();

    this.metadata = new Map();

    for (const obj of this.allObjects) {
      const key = `${obj.source_id}:${obj.object_name}`;

      this.metadata.set(key, obj);

      this.snapshot.set(key, {
        value: null,
        type: obj.data_type,
        isTrend: obj.is_trend
      });
    }

    // Запись невалидных данных
    this.insertInvalid = db.prepare(
      `INSERT INTO invalid_log
       (ts, source_id, object_name, raw_value, reason)
       VALUES (?, ?, ?, ?, ?)`
    );

    // Сохранение намерения записи для восстановления
    this.insertPending = db.prepare(
      `INSERT INTO pending_writes
       (ts, payload, created_at)
       VALUES (?, ?, ?)`
    );

    this.markCommitted = db.prepare(
      `UPDATE pending_writes
       SET status = 'committed'
       WHERE id = ?`
    );

    // Архив валидных значений
    this.insertArchive = db.prepare(
      `INSERT INTO archive
       (ts, source_id, object_name, value_text, value_type, is_trend)
       VALUES (?, ?, ?, ?, ?, ?)`
    );

    // Последнее актуальное значение объекта
    this.upsertLatest = db.prepare(
      `INSERT INTO object_latest
       (source_id, object_name, ts, value_text, value_type, is_trend)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(source_id, object_name)
       DO UPDATE SET
         ts = excluded.ts,
         value_text = excluded.value_text,
         value_type = excluded.value_type,
         is_trend = excluded.is_trend`
    );

    // Окно трендов
    this.upsertTrend = db.prepare(
      `INSERT INTO trend_window
       (trend_name, slot, value_text, ts)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(trend_name, slot)
       DO UPDATE SET
         value_text = excluded.value_text,
         ts = excluded.ts`
    );

    // Отдельная транзакция для ошибок
    this.writeInvalidTx = db.transaction((now, rows) => {
      for (const row of rows) {
        this.insertInvalid.run(
          now,
          row.sourceId,
          row.name,
          row.rawValue,
          row.reason
        );
      }
    });

    // Атомарная запись валидных данных
    this.writeBatchTx = db.transaction(
      (now, rows, trends, intentId) => {
        for (const row of rows) {
          const storedValue =
            row.value === null ? 'null' : row.value;

          this.insertArchive.run(
            now,
            row.sourceId,
            row.name,
            storedValue,
            row.type,
            row.isTrend
          );

          this.upsertLatest.run(
            row.sourceId,
            row.name,
            now,
            storedValue,
            row.type,
            row.isTrend
          );
        }

        for (const trend of trends) {
          if (trend.value !== null) {
            this.upsertTrend.run(
              trend.name,
              now % 3600,
              trend.value,
              now
            );
          }
        }

        this.markCommitted.run(intentId);
      }
    );
  }

  handleCycle(currentData) {
    const now = Math.floor(Date.now() / 1000);

    const invalid = [];
    const archiveRows = [];
    const trends = [];

    // Обрабатываем только объекты,
    // реально полученные в текущем цикле.
    for (const [sourceIdText, objects] of Object.entries(currentData)) {
      const sourceId = Number(sourceIdText);

      for (const [name, rawValue] of Object.entries(objects)) {
        let result;

        try {
          result = this.validator.validate(
            sourceId,
            name,
            rawValue
          );
        } catch (error) {
          invalid.push({
            sourceId,
            name,
            rawValue: String(rawValue),
            reason: error.message || 'Ошибка валидации'
          });

          continue;
        }

        // Невалидные данные отправляем только в лог.
        if (!result.valid) {
          invalid.push({
            sourceId,
            name,
            rawValue: String(rawValue),
            reason: result.reason || 'Данные не прошли проверку'
          });

          continue;
        }

        // Получаем метаданные объекта.
        const key = `${sourceId}:${name}`;
        const metadata = this.metadata.get(key);

        const type =
          result.type ?? metadata?.data_type ?? 'unknown';

        const isTrend = Boolean(
          result.is_trend ?? metadata?.is_trend ?? false
        );

        // Нормализуем значение.
        const value =
          result.value === null || result.value === undefined
            ? null
            : String(result.value);

        // Обновляем последнее значение только после валидации.
        this.snapshot.set(key, {
          value,
          type,
          isTrend
        });

        // В архив добавляем только валидные
        // данные текущего цикла.
        const row = {
          sourceId,
          name,
          value,
          type,
          isTrend: isTrend ? 1 : 0
        };

        archiveRows.push(row);

        // В тренды также попадают только
        // валидные значения текущего цикла.
        if (isTrend) {
          trends.push({
            name,
            value
          });
        }
      }
    }

    // Сохраняем ошибки отдельно от архива.
    if (invalid.length > 0) {
      this.writeInvalidTx(now, invalid);
    }

    // Если валидных данных нет,
    // ничего не записываем в архив.
    if (archiveRows.length > 0) {
      const intent = {
        ts: now,
        valid: archiveRows,
        trends
      };

      // Создаём намерение записи.
      const intentId = this.insertPending.run(
        now,
        JSON.stringify(intent),
        now
      ).lastInsertRowid;

      try {
        // Сохраняем архив, последние значения
        // и тренды в одной транзакции.
        this.writeBatchTx(
          now,
          archiveRows,
          trends,
          intentId
        );
      } catch (error) {
        console.error(
          'Ошибка записи; намерение сохранено для восстановления:',
          intentId,
          error.message
        );
      }
    }

    // Статистика текущего цикла.
    const saved = archiveRows.length;

    const actualValues = archiveRows.filter(
      row => row.value !== null
    ).length;

    const trendCount = trends.filter(
      trend => trend.value !== null
    ).length;

    console.log(
      `[${new Date(now * 1000).toLocaleTimeString('ru-RU')}] ` +
      `Получено и сохранено: ${saved} | ` +
      `С валидными значениями: ${actualValues} | ` +
      `Ошибок: ${invalid.length} | ` +
      `Трендов: ${trendCount}`
    );

    return {
      ts: now,
      saved,
      actualValues,
      invalid: invalid.length,
      trends: trendCount
    };
  }
}

module.exports = { Processor };
