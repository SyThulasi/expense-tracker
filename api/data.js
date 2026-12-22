import { timingSafeEqual } from 'node:crypto';

// Stores the whole trip as one JSON document in Upstash Redis (REST API).
// Env: KV_REST_API_URL + KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL/TOKEN),
// optional EDIT_PIN to require a PIN for changes, optional TRIP_KEY.
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const PIN = process.env.EDIT_PIN || '';
const KEY = process.env.TRIP_KEY || 'trip:main';
const MAX_BYTES = 1_000_000;

// Writes only if the stored version still matches what the client last saw.
const CAS_SCRIPT = `
local cur = redis.call('GET', KEYS[1])
local v = 0
if cur then v = tonumber(cjson.decode(cur).version) end
if v ~= tonumber(ARGV[1]) then return -1 end
redis.call('SET', KEYS[1], ARGV[2])
return v + 1`;

async function redis(command) {
  const r = await fetch(URL_, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  });
  const body = await r.json();
  if (!r.ok || body.error) throw new Error(`Redis ${command[0]} failed: ${body.error || r.status}`);
  return body.result;
}

async function readDoc() {
  const raw = await redis(['GET', KEY]);
  return raw ? JSON.parse(raw) : { version: 0, data: null };
}

function pinOk(given) {
  if (!PIN) return true;
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(PIN);
  return a.length === b.length && timingSafeEqual(a, b);
}

function validTrip(d) {
  return d && typeof d === 'object' && Array.isArray(d.members) && Array.isArray(d.currencies)
    && ['contributions', 'exchanges', 'expenses', 'payouts', 'audit'].every((k) => Array.isArray(d[k]));
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!URL_ || !TOKEN) return res.status(503).json({ mode: 'local', error: 'No database configured' });

  try {
    if (req.method === 'GET') {
      const doc = await readDoc();
      return res.status(200).json({ mode: 'shared', pinRequired: Boolean(PIN), ...doc });
    }
    if (req.method === 'PUT') {
      const { version, data, pin } = req.body || {};
      if (!pinOk(pin)) return res.status(401).json({ error: 'Wrong PIN' });
      if (!Number.isInteger(version) || !validTrip(data)) return res.status(400).json({ error: 'Invalid trip data' });
      const doc = JSON.stringify({ version: version + 1, data, updatedAt: new Date().toISOString() });
      if (doc.length > MAX_BYTES) return res.status(413).json({ error: 'Trip data too large' });

      const result = await redis(['EVAL', CAS_SCRIPT, '1', KEY, String(version), doc]);
      if (result === -1) return res.status(409).json({ error: 'Someone else saved first', ...(await readDoc()) });
      return res.status(200).json({ version: result });
    }
    res.setHeader('Allow', 'GET, PUT');
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('trip data request failed', { method: req.method, key: KEY, error: err.message });
    return res.status(502).json({ error: 'Storage unavailable, try again' });
  }
}
