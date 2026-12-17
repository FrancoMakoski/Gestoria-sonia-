'use strict';

const crypto = require('node:crypto');
const { campaignOf } = require('./campaigns');
const tables = new Set(['contact_messages', 'transferencia_quotes', 'consumer_withdrawal_requests']);

// El registro y la marca del intento quedan en la misma transacción. Un
// reintento tras perder la respuesta HTTP no vuelve a crear ni a notificar.
module.exports = function createRequests(db, httpError) {
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const table of tables) {
      const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name));
      for (const column of ['request_id', 'request_hash', 'email_delivery_status', 'email_delivery_message', 'campaign']) {
        if (!columns.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
      }
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS unique_${table}_request
               ON ${table}(request_id) WHERE request_id IS NOT NULL`);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  function save(table, requestId, input, create, campaign) {
    if (!tables.has(table)) throw new Error('Origen desconocido');
    // Los formularios de la versión anterior todavía pueden estar abiertos.
    const key = requestId === undefined ? crypto.randomUUID() : requestId;
    if (typeof key !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(key)) {
      throw httpError(400, 'Identificador de consulta inválido.', true);
    }
    const hash = crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex');
    db.exec('BEGIN IMMEDIATE');
    try {
      const existing = db.prepare(`SELECT id, request_hash FROM ${table} WHERE request_id = ?`).get(key);
      if (existing && existing.request_hash !== hash) {
        throw httpError(409, 'El contenido de esta solicitud cambió. Iniciá una consulta nueva.', true);
      }
      const id = existing ? existing.id : create();
      if (!existing) {
        const status = table === 'consumer_withdrawal_requests' ? null : 'pending';
        db.prepare(`UPDATE ${table} SET request_id = ?, request_hash = ?, email_delivery_status = ?, campaign = ? WHERE id = ?`)
          .run(key, hash, status, campaignOf(campaign), id);
      }
      db.exec('COMMIT');
      return { id, duplicate: Boolean(existing) };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  async function notify(table, id, callback) {
    if (!tables.has(table)) throw new Error('Origen desconocido');
    let delivery;
    try {
      delivery = await callback();
    } catch {
      delivery = { sent: false, reason: 'unknown' };
    }
    const uncertain = ['network_error', 'unknown'].includes(delivery.reason);
    const status = delivery.sent ? 'sent' : uncertain ? 'unknown' : 'failed';
    // Nunca reintentar un envío de estado incierto ni exponer sus destinatarios.
    db.prepare(`UPDATE ${table} SET email_delivery_status = ?, email_delivery_message = ? WHERE id = ?`)
      .run(status, delivery.reason || null, id);
  }
  return { save, notify };
};
