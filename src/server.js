const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

function sendJson(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
function startServer(db, port = 3000) {
  const publicDir = path.join(__dirname, '..', 'public');
  const queries = {
    summary: db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM object_metadata) AS totalObjects,
        (SELECT COUNT(*) FROM archive) AS archiveRows,
        (SELECT COUNT(*) FROM invalid_log) AS invalidRows,
        (SELECT COUNT(*) FROM pending_writes WHERE status='pending') AS pendingRows,
        (SELECT COUNT(*) FROM object_latest WHERE value_text <> 'null') AS objectsWithValues,
        (SELECT MAX(ts) FROM archive) AS lastTs
    `),
    bySource: db.prepare(`
      SELECT m.source_id AS source, COUNT(*) AS total,
        SUM(CASE WHEN a.value_text IS NOT NULL AND a.value_text <> 'null' THEN 1 ELSE 0 END) AS saved
      FROM object_metadata m
      LEFT JOIN object_latest a ON a.source_id=m.source_id AND a.object_name=m.object_name
      GROUP BY m.source_id ORDER BY m.source_id
    `)
  };

  function getObjects(params) {
    const source = params.get('source');
    const search = (params.get('search') || '').trim();
    const page = Math.max(1, Number(params.get('page') || 1));
    const limit = Math.min(250, Math.max(10, Number(params.get('limit') || 100)));
    const where = [];
    const args = [];
    if (source && source !== 'all') { where.push('m.source_id=?'); args.push(Number(source)); }
    if (search) { where.push('m.object_name LIKE ?'); args.push(`%${search}%`); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS c FROM object_metadata m ${clause}`).get(...args).c;
    const rows = db.prepare(`
      SELECT m.source_id, m.object_name, m.data_type, m.is_trend, m.business_rule,
        a.value_text, a.value_type, a.ts
      FROM object_metadata m
      LEFT JOIN object_latest a ON a.source_id=m.source_id AND a.object_name=m.object_name
      ${clause}
      ORDER BY m.source_id, m.object_name
      LIMIT ? OFFSET ?
    `).all(...args, limit, (page - 1) * limit);
    return { rows, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) };
  }

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const route = parsed.pathname;
    try {
      if (req.method === 'GET' && route === '/') {
        const html = fs.readFileSync(path.join(publicDir, 'index.html'));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      if (req.method !== 'GET' || !route.startsWith('/api/')) {
        return sendJson(res, { error: 'not_found' }, 404);
      }
      if (route === '/api/dashboard') {
        return sendJson(res, { summary: queries.summary.get(), sources: queries.bySource.all(),
          recentInvalid: db.prepare('SELECT ts, source_id, object_name, raw_value, reason FROM invalid_log ORDER BY id DESC LIMIT 8').all(),
          recentSaved: db.prepare(`
            SELECT source_id, object_name, value_text, value_type, ts, is_trend
            FROM object_latest ORDER BY ts DESC LIMIT 12
          `).all() });
      }
      if (route === '/api/objects' || route === '/api/requirements') {
        if (route === '/api/requirements') {
          return sendJson(res, db.prepare('SELECT source_id, object_name, data_type, business_rule, is_trend FROM object_metadata ORDER BY source_id, object_name').all());
        }
        return sendJson(res, getObjects(parsed.searchParams));
      }
      if (route === '/api/invalid') {
        const limit = Math.min(500, Math.max(1, Number(parsed.searchParams.get('limit') || 100)));
        const rows = db.prepare('SELECT * FROM invalid_log ORDER BY id DESC LIMIT ?').all(limit);
        return sendJson(res, rows);
      }
      if (route === '/api/archive') {
        const object = parsed.searchParams.get('object');
        const source = parsed.searchParams.get('source');
        const from = Number(parsed.searchParams.get('from') || 0);
        const to = Number(parsed.searchParams.get('to') || Math.floor(Date.now() / 1000));
        let sql = 'SELECT ts, source_id, object_name, value_text, value_type, is_trend FROM archive WHERE ts BETWEEN ? AND ?';
        const args = [from, to];
        if (object) { sql += ' AND object_name=?'; args.push(object); }
        if (source) { sql += ' AND source_id=?'; args.push(Number(source)); }
        sql += ' ORDER BY id DESC LIMIT 1000';
        return sendJson(res, db.prepare(sql).all(...args));
      }
      if (route === '/api/trends') {
        const name = parsed.searchParams.get('name');
        if (!name) return sendJson(res, { error: 'need name' }, 400);
        return sendJson(res, db.prepare('SELECT slot, value_text, ts FROM trend_window WHERE trend_name=? ORDER BY ts DESC LIMIT 3600').all(name));
      }
      return sendJson(res, { error: 'not_found' }, 404);
    } catch (error) {
      return sendJson(res, { error: 'server_error', message: error.message }, 500);
    }
  });
  server.listen(port, () => console.log(`Веб-панель: http://localhost:${port}`));
  return server;
}
module.exports = { startServer };
