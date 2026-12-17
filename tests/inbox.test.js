'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const createRequests = require('../private/requests');
const createInbox = require('../private/inbox');

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  // Esquema anterior a la migración. Cada origen tiene una fila con ID 1.
  db.exec(`
    CREATE TABLE contact_messages (id INTEGER PRIMARY KEY, created_at, full_name, email, message,
      page_url, email_delivery_status, email_delivery_message, ip);
    CREATE TABLE transferencia_quotes (id INTEGER PRIMARY KEY, created_at, client_whatsapp,
      type_label, price_formatted, misiones_label, age_label, buyer_signature_label,
      service_fee_formatted, registry_amount_formatted, stamped_total_formatted, stamps_formatted,
      interest_formatted, penalty_formatted, total_formatted, registry_note, sellado_note,
      disclaimer, raw_payload_json);
    CREATE TABLE consumer_withdrawal_requests (id INTEGER PRIMARY KEY, created_at, full_name,
      contact_email, contact_phone, code, service_name, contract_date, details, origin_channel,
      page_url, status);
    CREATE TABLE page_views (created_at);
    CREATE TABLE analytics_events (created_at, event_name, element);
    INSERT INTO contact_messages VALUES (1, datetime('now'), 'Ángela', 'a@example.org',
      'Consulta <b>literal</b>', '/', 'failed', 'privado', '192.0.2.1');
    INSERT INTO transferencia_quotes (id, created_at, client_whatsapp, type_label, price_formatted,
      total_formatted, raw_payload_json) VALUES (1, datetime('now'), '123456789', 'Auto', '$100', '$5', 'privado');
    INSERT INTO consumer_withdrawal_requests (id, created_at, full_name, code, service_name, status)
      VALUES (1, datetime('now'), 'Persona de prueba', 'PRUEBA-1', 'Informe', 'received');
    INSERT INTO contact_messages (created_at, full_name) VALUES (datetime('now', '-45 days'), 'Anterior');
    INSERT INTO page_views VALUES (datetime('now')), (datetime('now', '-45 days'));
    INSERT INTO analytics_events VALUES (datetime('now'), 'whatsapp_intent', 'general'), (datetime('now'), 'click', 'general');
  `);
  const createHttpError = (statusCode, message) => Object.assign(new Error(message), { statusCode });
  createRequests(db, createHttpError);
  const handler = createInbox({
    db, createHttpError,
    requireAuth(req) { if (!req.admin) throw createHttpError(401, 'Acceso denegado'); },
    readJsonBody: async req => req.body,
    sendJson: (_, status, payload) => {
      assert.equal(status, 200);
      return JSON.parse(JSON.stringify(payload));
    }
  });
  const res = { setHeader: (key, value) => assert.equal(key + ': ' + value, 'Cache-Control: private, no-store') };
  const request = (path = '', method = 'GET', body, admin = true) =>
    handler({ method, body, admin }, res, new URL('/api/admin/inbox' + path, 'http://localhost'));
  return { db, request };
}

test('La lista, la búsqueda, los detalles y la edición exigen sesión', async t => {
  const { request } = fixture(t);
  for (const [path, method] of [['', 'GET'], ['/search', 'POST'], ['/contact/1', 'GET'], ['/contact/1', 'PUT']]) {
    await assert.rejects(request(path, method, {}, false), { statusCode: 401 });
  }
});

test('Se recuperan registros previos y avisos sin exponer direcciones IP, errores internos ni el cuerpo original', async t => {
  const { request } = fixture(t);
  const list = await request();
  assert.equal(list.total, 4);
  assert.deepEqual(list.metrics, {
    views: 1, whatsapp: 1, inquiries: 2, hired: 0, whatsappBySource: { general: 1 }, campaigns: {}
  });
  assert.equal((await request('?delivery=failed')).items[0].name, 'Ángela');
  assert.equal((await request('?delivery=unknown&source=transfer')).items[0].phone, '123456789');
  assert.equal((await request('?delivery=unknown&source=withdrawal')).total, 0);
  assert.equal((await request('/search', 'POST', { q: 'ANGELA' })).total, 1);
  assert.equal((await request('/search', 'POST', { q: '%' })).total, 0);
  assert.equal((await request('?q=PRUEBA-1')).items[0].source, 'withdrawal');
  const { item } = await request('/contact/1');
  assert.equal(item.subject, 'Consulta <b>literal</b>');
  const transfer = await request('/transfer/1');
  assert.equal(transfer.item.details.total_formatted, '$5');
  assert.doesNotMatch(JSON.stringify({ list, item, transfer }), /privado|192\.0\.2\.1|raw_payload_json/);
});

test('El seguimiento conserva el original, separa IDs por origen y detecta cambios simultáneos', async t => {
  const { db, request } = fixture(t);
  const update = { status: 'responded', notes: '  Llamar mañana  ', version: 0 };
  const { item } = await request('/contact/1', 'PUT', update);
  assert.equal(item.version, 1);
  assert.equal(item.notes, 'Llamar mañana');
  await assert.rejects(request('/contact/1', 'PUT', update), { statusCode: 409 });
  assert.equal((await request('/transfer/1')).item.status, 'new');
  await request('/contact/1', 'PUT', { ...update, status: 'hired', version: 1 });
  await request('/withdrawal/1', 'PUT', { ...update, status: 'closed' });
  assert.equal(db.prepare('SELECT status FROM consumer_withdrawal_requests').get().status, 'received');
  const filtered = await request('?status=hired&q=llamar');
  assert.equal(filtered.total, 1);
  assert.equal(filtered.metrics.hired, 1);
  assert.equal(filtered.metrics.inquiries, 2);
});

test('Se validan los filtros, el registro y las notas. Un arrepentimiento no es una contratación', async t => {
  const { request } = fixture(t);
  const update = { status: 'hired', notes: '', version: 0 };
  await assert.rejects(request('/transfer/2', 'PUT', update), { statusCode: 404 });
  await assert.rejects(request('/withdrawal/1', 'PUT', update), { statusCode: 400 });
  await assert.rejects(request('/contact/1', 'PUT', { ...update, notes: 'a'.repeat(4001) }), { statusCode: 400 });
  await assert.rejects(request('/contact/1', 'PUT', { ...update, status: 'bad' }), { statusCode: 400 });
  await assert.rejects(request('?source=bad'), { statusCode: 400 });
  await assert.rejects(request('?page=-1'), { statusCode: 400 });
});

test('El desglose de 30 días distingue campañas y clics, sin inflar las conversiones', async t => {
  const { db, request } = fixture(t);
  db.exec(`
    INSERT INTO analytics_events VALUES
      (datetime('now'), 'whatsapp_intent', 'transfer'),
      (datetime('now'), 'whatsapp_intent', 'insurance'),
      (datetime('now'), 'whatsapp_intent', 'insurance'),
      (datetime('now'), 'campaign_entry', 'google_transferencias'),
      (datetime('now'), 'campaign_entry', 'instagram_transferencias'),
      (datetime('now'), 'campaign_entry', 'google_seguros'),
      (datetime('now'), 'campaign_entry', 'instagram_seguros'),
      (datetime('now'), 'campaign_entry', 'otro'),
      (datetime('now'), 'whatsapp_intent', 'google_seguros'),
      (datetime('now', '-31 days'), 'whatsapp_intent', 'transfer'),
      (datetime('now', '-31 days'), 'campaign_entry', 'google_seguros');
  `);
  const { metrics } = await request('?source=withdrawal');
  assert.deepEqual(metrics, {
    views: 1, inquiries: 2, hired: 0, whatsapp: 4,
    whatsappBySource: { general: 1, transfer: 1, insurance: 2 },
    campaigns: { google_transferencias: 1, instagram_transferencias: 1, google_seguros: 1, instagram_seguros: 1 }
  });
  db.exec('DELETE FROM analytics_events');
  const empty = await request();
  assert.equal(empty.metrics.whatsapp, 0);
  assert.deepEqual(empty.metrics.whatsappBySource, {});
  assert.deepEqual(empty.metrics.campaigns, {});
});

test('La paginación es estable incluso con fechas iguales', async t => {
  const { db, request } = fixture(t);
  for (let i = 0; i < 20; i++) db.exec("INSERT INTO contact_messages(created_at) VALUES ('2026-01-01')");
  const first = await request();
  const last = await request('?page=2');
  assert.equal(first.items.length, 20);
  assert.equal(last.items.length, 4);
  assert.equal(new Set([...first.items, ...last.items].map(r => r.source + r.id)).size, 24);
});
