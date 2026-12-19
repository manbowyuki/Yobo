// 保存したシートを、同じURLを開いている全員で共有するためのAPI（Vercel Functions）。
// 保存先は Upstash Redis（Vercel の Storage から作成してプロジェクトに接続する）。
//   GET    /api/sheets          保存済みシートの一覧
//   POST   /api/sheets          シートを1件保存（{id,label,at,data}）
//   DELETE /api/sheets?id=xxx   シートを1件削除
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const HASH = 'yobo:sheets';
const MAX_SHEETS = 500;
const MAX_BYTES = 200 * 1024;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

async function redis(cmd) {
  const r = await fetch(URL_, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error || `redis ${r.status}`);
  return j.result;
}

function send(res, status, body) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).json(body);
}

module.exports = async (req, res) => {
  if (!URL_ || !TOKEN) return send(res, 503, { error: 'not_configured' });
  try {
    if (req.method === 'GET') {
      const flat = (await redis(['HGETALL', HASH])) || [];
      const sheets = [];
      for (let i = 0; i + 1 < flat.length; i += 2) {
        try { sheets.push(JSON.parse(flat[i + 1])); } catch (e) {}
      }
      sheets.sort((a, b) => (a.at || 0) - (b.at || 0));
      return send(res, 200, { sheets });
    }
    if (req.method === 'POST') {
      let b = req.body;
      if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
      if (!b || !ID_RE.test(String(b.id || '')) || typeof b.data !== 'object' || !b.data) {
        return send(res, 400, { error: 'bad_request' });
      }
      const sheet = {
        id: b.id,
        label: String(b.label || '').slice(0, 200),
        at: Number(b.at) || Date.now(),
        data: b.data,
      };
      const json = JSON.stringify(sheet);
      if (json.length > MAX_BYTES) return send(res, 413, { error: 'too_large' });
      const exists = await redis(['HEXISTS', HASH, sheet.id]);
      if (!exists && (await redis(['HLEN', HASH])) >= MAX_SHEETS) {
        return send(res, 409, { error: 'too_many' });
      }
      await redis(['HSET', HASH, sheet.id, json]);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'DELETE') {
      const id = String((req.query && req.query.id) || '');
      if (!ID_RE.test(id)) return send(res, 400, { error: 'bad_request' });
      await redis(['HDEL', HASH, id]);
      return send(res, 200, { ok: true });
    }
    res.setHeader('Allow', 'GET, POST, DELETE');
    return send(res, 405, { error: 'method_not_allowed' });
  } catch (e) {
    return send(res, 502, { error: 'storage_error' });
  }
};
