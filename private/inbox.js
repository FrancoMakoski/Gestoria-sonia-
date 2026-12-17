'use strict';

const PAGE_SIZE = 20;
const { campaignOf } = require('./campaigns');
const SOURCES = ['contact', 'transfer', 'withdrawal'];
const STATUSES = ['new', 'responded', 'hired', 'closed'];
const DELIVERIES = ['sent', 'pending', 'failed', 'unknown'];

// Las tres tablas tienen secuencias de ID independientes. Nunca se modifican
// los datos recibidos ni el estado de la solicitud original.
const records = `
  SELECT 'contact' AS source, id, created_at AS createdAt, full_name AS name,
         email, NULL AS phone, NULL AS code, message AS subject, email_delivery_status AS delivery
  FROM contact_messages
  UNION ALL
  SELECT 'transfer', id, created_at, NULL, NULL, client_whatsapp, NULL,
         type_label || ' · ' || price_formatted, email_delivery_status
  FROM transferencia_quotes
  UNION ALL
  SELECT 'withdrawal', id, created_at, full_name, contact_email, contact_phone, code,
         service_name, email_delivery_status
  FROM consumer_withdrawal_requests`;

const inbox = `
  SELECT r.*, COALESCE(f.status, 'new') AS status, COALESCE(f.notes, '') AS notes,
         COALESCE(f.version, 0) AS version, f.updated_at AS updatedAt
  FROM (${records}) r LEFT JOIN inbox_followup f
    ON f.source = r.source AND f.record_id = r.id`;

function normalize(text) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

module.exports = function createInbox({ db, requireAuth, readJsonBody, sendJson, createHttpError }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS inbox_followup (
      source TEXT NOT NULL,
      record_id INTEGER NOT NULL,
      status TEXT NOT NULL,
      notes TEXT NOT NULL,
      version INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (source, record_id)
    )`);
  db.function('inbox_normalize', { deterministic: true }, normalize);

  const find = db.prepare(`SELECT * FROM (${inbox}) WHERE source = ? AND id = ?`);
  const details = {
    contact: db.prepare('SELECT page_url FROM contact_messages WHERE id = ?'),
    transfer: db.prepare(`
      SELECT type_label, price_formatted, misiones_label, age_label, buyer_signature_label,
             service_fee_formatted, registry_amount_formatted, stamped_total_formatted,
             stamps_formatted, interest_formatted, penalty_formatted, total_formatted,
             registry_note, sellado_note, disclaimer
      FROM transferencia_quotes WHERE id = ?`),
    withdrawal: db.prepare(`
      SELECT contract_date, details, origin_channel, page_url, status
      FROM consumer_withdrawal_requests WHERE id = ?`)
  };
  const save = db.prepare(`
    INSERT INTO inbox_followup (source, record_id, status, notes, version, updated_at)
    VALUES (?, ?, ?, ?, 1, ?)
    ON CONFLICT(source, record_id) DO UPDATE SET
      status = excluded.status, notes = excluded.notes, version = version + 1,
      updated_at = excluded.updated_at
    WHERE version = ?`);
  const metrics = db.prepare(`
    SELECT (SELECT COUNT(*) FROM page_views WHERE created_at >= $since) AS views,
           COUNT(*) AS inquiries, COUNT(*) FILTER (WHERE status = 'hired') AS hired
    FROM (${inbox}) WHERE source != 'withdrawal' AND createdAt >= $since`);
  const events = db.prepare(`
    SELECT event_name, element, COUNT(*) AS total FROM analytics_events
    WHERE created_at >= ? AND (
      (event_name = 'whatsapp_intent' AND element IN ('insurance', 'transfer', 'general')) OR
      event_name = 'campaign_entry')
    GROUP BY event_name, element`);

  function summary() {
    const since = new Date(Date.now() - 30 * 86400000).toISOString();
    const whatsappBySource = {};
    const campaigns = {};
    for (const row of events.all(since)) {
      if (row.event_name === 'campaign_entry' && !campaignOf(row.element)) continue;
      const counts = row.event_name === 'whatsapp_intent' ? whatsappBySource : campaigns;
      counts[row.element] = row.total;
    }
    const whatsapp = Object.values(whatsappBySource).reduce((sum, n) => sum + n, 0);
    return { ...metrics.get({ $since: since }), whatsapp, whatsappBySource, campaigns };
  }

  function list(params) {
    const source = params.get('source');
    const status = params.get('status');
    const delivery = params.get('delivery');
    const q = (params.get('q') || '').trim();
    const page = Number(params.get('page') || 1);
    if ((source && !SOURCES.includes(source)) || (status && !STATUSES.includes(status)) ||
        (delivery && !DELIVERIES.includes(delivery)) || q.length > 120 ||
        !Number.isSafeInteger(page) || page < 1) {
      throw createHttpError(400, 'Revisá los filtros de la bandeja.', true);
    }

    const conditions = [];
    const args = [];
    if (source) { conditions.push('source = ?'); args.push(source); }
    if (status) { conditions.push('status = ?'); args.push(status); }
    if (delivery) {
      conditions.push("source != 'withdrawal' AND COALESCE(delivery, 'unknown') = ?");
      args.push(delivery);
    }
    if (q) {
      conditions.push(`instr(inbox_normalize(concat_ws(' ', name, email, phone, code, subject, notes, '#' || id)), ?) > 0`);
      args.push(normalize(q));
    }
    const from = `FROM (${inbox}) ${conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''}`;
    const total = db.prepare(`SELECT COUNT(*) AS n ${from}`).get(...args).n;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const current = Math.min(page, pages);
    const items = db.prepare(`
      SELECT source, id, createdAt, name, email, phone, code, substr(subject, 1, 150) AS subject, status, delivery
      ${from} ORDER BY createdAt DESC, source, id DESC LIMIT ? OFFSET ?`)
      .all(...args, PAGE_SIZE, (current - 1) * PAGE_SIZE);
    return { items, total, page: current, pages, metrics: summary() };
  }

  return async function handleInbox(req, res, url) {
    res.setHeader('Cache-Control', 'private, no-store');
    requireAuth(req);
    if (req.method === 'GET' && url.pathname === '/api/admin/inbox') {
      return sendJson(res, 200, list(url.searchParams));
    }
    // El panel manda la búsqueda en el cuerpo para que los datos de contacto
    // no queden en las URL de los registros de acceso.
    if (req.method === 'POST' && url.pathname === '/api/admin/inbox/search') {
      const filters = await readJsonBody(req);
      return sendJson(res, 200, list(new URLSearchParams(filters)));
    }
    const match = url.pathname.match(/^\/api\/admin\/inbox\/(contact|transfer|withdrawal)\/([1-9]\d*)$/);
    if (!match || !Number.isSafeInteger(Number(match[2]))) {
      throw createHttpError(404, 'Ruta de bandeja inválida.', true);
    }
    const source = match[1];
    const id = Number(match[2]);
    if (req.method !== 'GET' && req.method !== 'PUT') {
      throw createHttpError(405, 'Método no permitido.', true);
    }
    const body = req.method === 'PUT' ? await readJsonBody(req) : null;
    let item = find.get(source, id);
    if (!item) throw createHttpError(404, 'No se encontró la consulta.', true);
    if (req.method === 'PUT') {
      const { status, notes, version } = body || {};
      if (!STATUSES.includes(status) || (source === 'withdrawal' && status === 'hired') ||
          typeof notes !== 'string' || notes.length > 4000 ||
          !Number.isSafeInteger(version) || version < 0) {
        throw createHttpError(400, 'Revisá el estado y las notas del seguimiento.', true);
      }
      if (item.version !== version ||
          !save.run(source, id, status, notes.trim(), new Date().toISOString(), version).changes) {
        throw createHttpError(409, 'El seguimiento cambió. Copiá tus notas y volvé a abrir la consulta.', true);
      }
      item = find.get(source, id);
    }
    return sendJson(res, 200, { item: { ...item, details: details[source].get(id) } });
  };
};
