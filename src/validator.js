class ObjectValidator {
  constructor(db) {
    this.metadata = new Map();
    const rows = db.prepare('SELECT * FROM object_metadata').all();
    for (const row of rows) this.metadata.set(`${row.source_id}:${row.object_name}`, row);
    console.log('Загружено метаданных:', this.metadata.size);
  }

  validate(sourceId, objectName, rawValue) {
    const meta = this.metadata.get(`${sourceId}:${objectName}`);
    if (!meta) return { valid: false, reason: 'unknown_object' };
    const parsed = this.parseValue(rawValue, meta.data_type);
    if (parsed === null) return { valid: false, reason: 'type_mismatch' };

    if (meta.business_rule) {
      let rule;
      try { rule = JSON.parse(meta.business_rule); }
      catch { return { valid: false, reason: 'invalid_business_rule' }; }
      if (rule.min !== undefined && parsed < rule.min) return { valid: false, reason: 'business_rule' };
      if (rule.max !== undefined && parsed > rule.max) return { valid: false, reason: 'business_rule' };
    }
    return { valid: true, value: parsed, type: meta.data_type, is_trend: meta.is_trend, isTrend: meta.is_trend };
  }

  parseValue(raw, type) {
    if (type === 'boolean') {
      if (typeof raw === 'boolean') return raw;
      if (raw === 'true' || raw === '1') return true;
      if (raw === 'false' || raw === '0') return false;
      return null;
    }
    if (type === 'number') {
      if (raw === '' || raw === null || raw === undefined || typeof raw === 'boolean') return null;
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }
}
module.exports = { ObjectValidator };
