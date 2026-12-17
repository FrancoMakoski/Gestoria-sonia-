'use strict';

const { isButton } = require('../js/buttons');
const { campaignOf } = require('./campaigns');
const networks = { instagram: 'Instagram', tiktok: 'TikTok', facebook: 'Facebook' };
const fields = { views: 'vista', reach: 'cuenta alcanzada', interactions: 'interacción', followers: 'seguidor', messages: 'mensaje' };
const plurals = {
  'página vista': 'páginas vistas', 'cuenta alcanzada': 'cuentas alcanzadas', 'interacción': 'interacciones',
  'contratación': 'contrataciones', seguidor: 'seguidores', 'reserva web':'reservas web'
};
const quantity = (n, text) => number(n) + ' ' + (n === 1 ? text : (plurals[text] || text + 's'));
function campaignLabel(value) {
  const [network, topic] = value.split('_');
  return (networks[network] || 'Google') + ' · ' + (topic === 'gestoria' ? 'gestoría' : topic);
}
const day = 86400000;
// Jardín América, Misiones, UTC−03:00. Los límites son [inicio, fin), sin depender de la PC.
const localDate = now => new Date(now.getTime() - 3 * 3600000).toISOString().slice(0, 10);
const move = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * day).toISOString().slice(0, 10);
const start = date => date + 'T03:00:00.000Z';
const number = value => value == null ? 's/d' : value.toLocaleString('es-AR');

function suggestion({ metrics: m, campaigns, social }) {
  if (m.pending) return 'Revisen las consultas sin gestionar y marquen las que ya respondieron.';
  if (m.failed || m.unconfirmed) return 'Revisen en la bandeja qué avisos quedaron sin confirmar antes de volver a contactar.';
  if (m.hired && !m.inquiries) return 'Revisen qué ayudó a cerrar las consultas de días anteriores para repetirlo.';
  if (m.whatsapp && !m.inquiries) return 'Comprueben cuántos clics terminaron en conversaciones reales de WhatsApp.';
  const source = campaigns.find(row => row.inquiries > 0);
  if (source) return 'Pregunten qué publicación vieron quienes llegaron por ' + campaignLabel(source.campaign) + '.';
  if (m.inquiries) return 'Anoten de dónde llegó cada consulta y qué trámite necesita.';
  if (social.some(s => s.views > 0) && !campaigns.some(c => c.entries)) {
    return 'Revisen si la publicación lleva al cotizador con el enlace de campaña correcto.';
  }
  if (m.views) return 'Prueben desde el celular el recorrido desde la portada hasta el contacto.';
  return 'Comprueben que el enlace del perfil lleve a la web y conserve la campaña.';
}

// El texto compartible se construye solo con contadores, fechas y etiquetas cerradas.
// Nunca se incluyen entradas del formulario, nombres, URL de origen ni detalles de casos.
function summary(report) {
  const { date, partial, metrics: m, week, social, campaigns, trackingSince } = report;
  const lines = [
    'Gestoría Sonia · ' + date.split('-').reverse().join('/') + (partial ? ' · hasta ahora' : ''),
    'Web · ' + quantity(m.views, 'página vista') + ' · ' + quantity(m.clicks, 'clic') + ' · ' + quantity(m.whatsapp, 'intento') + ' de contacto por WhatsApp',
    'Recibimos ' + quantity(m.contacts, 'contacto') + ' y ' + quantity(m.quotes, 'presupuesto') + ' por la web.',
    'Calendario integrado · ' + quantity(m.bookings, 'reserva web'),
    'Seguimiento · ' + quantity(m.hired, 'contratación') + ' · ' + number(m.pending) + ' sin gestionar al corte'
  ];
  if (m.failed || m.unconfirmed) lines.push('Avisos de consultas · ' + quantity(m.failed, 'fallido') + ' · ' + m.unconfirmed + ' sin confirmar');
  if (date <= trackingSince) lines.push(date === trackingSince
    ? 'La medición ampliada empezó durante el día.' : 'Histórico con medición limitada. s/d indica datos faltantes.');
  if (week) lines.push('7 días · ' + quantity(week.inquiries, 'consulta') + ' web · ' + quantity(week.hired, 'contratación'));
  if (campaigns.length) {
    const top = campaigns[0];
    lines.push('Campaña destacada · ' + campaignLabel(top.campaign) + ' · ' +
      quantity(top.entries, 'entrada') + ' · ' + quantity(top.inquiries, 'consulta') + ' · ' + quantity(top.hired, 'contratación'));
  }
  const missing = [];
  for (const row of social) {
    const data = Object.keys(fields).filter(f => row[f] != null).map(f => quantity(row[f], fields[f]));
    if (data.length) lines.push(networks[row.network] + (row.source === 'manual' ? ' (manual)' : ' (día de la red)') + ' · ' + data.join(' · '));
    else missing.push(networks[row.network]);
  }
  if (missing.length) lines.push('Sin datos de ' + new Intl.ListFormat('es-AR').format(missing) + '.');
  if (date >= trackingSince) lines.push('Para hoy · ' + suggestion(report));
  return lines.join('\n');
}

function migrate(db, now) {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare('PRAGMA table_info(analytics_events)').all().some(row => row.name === 'campaign')) {
      db.exec('ALTER TABLE analytics_events ADD COLUMN campaign TEXT');
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS daily_start (id INTEGER PRIMARY KEY CHECK(id=1), activated TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS social_totals (
        date TEXT NOT NULL, network TEXT NOT NULL, source TEXT NOT NULL,
        views INTEGER, reach INTEGER, interactions INTEGER, followers INTEGER, messages INTEGER,
        PRIMARY KEY(date, network));
      CREATE TABLE IF NOT EXISTS daily_reports (date TEXT PRIMARY KEY, message TEXT NOT NULL, generated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS followup_changes (
        source TEXT NOT NULL, record_id INTEGER NOT NULL, version INTEGER NOT NULL,
        status TEXT NOT NULL, changed_at TEXT NOT NULL, initial INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(source, record_id, version));
      CREATE INDEX IF NOT EXISTS changes_by_date ON followup_changes(changed_at);
      CREATE TRIGGER IF NOT EXISTS daily_insert AFTER INSERT ON inbox_followup
        WHEN NEW.source IN ('contact','transfer')
        BEGIN INSERT INTO followup_changes(source,record_id,version,status,changed_at)
          VALUES(NEW.source,NEW.record_id,NEW.version,NEW.status,NEW.updated_at); END;
      CREATE TRIGGER IF NOT EXISTS daily_update AFTER UPDATE OF status ON inbox_followup
        WHEN NEW.source IN ('contact','transfer') AND OLD.status != NEW.status
        BEGIN INSERT INTO followup_changes(source,record_id,version,status,changed_at)
          VALUES(NEW.source,NEW.record_id,NEW.version,NEW.status,NEW.updated_at); END;
    `);
    if (db.prepare('INSERT OR IGNORE INTO daily_start VALUES(1,?)').run(now.toISOString()).changes) {
      // Una ficha ya contratada al migrar no es una contratación nueva.
      db.prepare(`INSERT INTO followup_changes SELECT source,record_id,version,status,?,1
        FROM inbox_followup WHERE source IN ('contact','transfer')`).run(now.toISOString());
    }
    if (!db.prepare('PRAGMA table_info(social_totals)').all().some(row => row.name === 'version')) {
      db.exec('ALTER TABLE social_totals ADD COLUMN version INTEGER NOT NULL DEFAULT 1');
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

module.exports = function createDaily({ db, createHttpError, analyticsPage, clock = () => new Date(), preview = false }) {
  migrate(db, clock());
  const trackingSince = localDate(new Date(db.prepare('SELECT activated FROM daily_start').get().activated));
  const inquiries = `SELECT 'contact' AS source,id,created_at,campaign,email_delivery_status AS delivery FROM contact_messages
    UNION ALL SELECT 'transfer',id,created_at,campaign,email_delivery_status FROM transferencia_quotes`;
  const arrivals = db.prepare(`SELECT source,campaign,COUNT(*) AS total,
    COUNT(*) FILTER(WHERE delivery='failed') AS failed,
    COUNT(*) FILTER(WHERE delivery IN ('unknown','pending')) AS unconfirmed FROM (${inquiries})
    WHERE created_at>=? AND created_at<? GROUP BY source,campaign`);
  const hires = db.prepare(`SELECT i.campaign,COUNT(*) AS total FROM (${inquiries}) i JOIN followup_changes c
    ON i.source=c.source AND i.id=c.record_id WHERE c.status='hired' AND c.initial=0
    AND c.changed_at>=? AND c.changed_at<? AND NOT EXISTS (
      SELECT 1 FROM followup_changes prev WHERE prev.source=c.source AND prev.record_id=c.record_id
      AND prev.version<c.version AND prev.status='hired') GROUP BY i.campaign`);
  const pending = db.prepare(`SELECT COUNT(*) AS n FROM (${inquiries}) i WHERE i.created_at<? AND
    COALESCE((SELECT status FROM followup_changes WHERE source=i.source AND record_id=i.id
      AND changed_at<? ORDER BY version DESC LIMIT 1),'new')='new'`);
  const events = db.prepare(`SELECT event_name,element,page,campaign,COUNT(*) AS total
    FROM analytics_events WHERE created_at>=? AND created_at<? GROUP BY event_name,element,page,campaign`);
  const views = db.prepare('SELECT COUNT(*) AS n FROM page_views WHERE created_at>=? AND created_at<?');
  const getSocial = db.prepare('SELECT network,source,views,reach,interactions,followers,messages,version FROM social_totals WHERE date=? AND network=?');
  function period(date) {
    const today = localDate(clock());
    const minDate = move(today, -89);
    if (date === undefined) date = move(today, -1);
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < minDate || date > today ||
        !Number.isFinite(Date.parse(date)) || move(date, 0) !== date) {
      throw createHttpError(400, 'Elegí una fecha válida de los últimos 90 días.', true);
    }
    return { date, today, minDate, trackingSince, partial: date === today };
  }

  function report(requested) {
    const info = period(requested);
    const { date, minDate } = info;
    const from = start(date);
    const until = start(move(date, 1));
    const measured = date >= trackingSince;
    const metrics = {
      views: views.get(from, until).n, clicks: 0, whatsapp: 0, contacts: 0, quotes: 0,
      bookings: measured ? 0 : null, hired: measured ? 0 : null, pending: measured ? pending.get(until, until).n : null, failed: 0, unconfirmed: 0
    };
    const byButton = new Map();
    const byCampaign = new Map();
    function attribute(campaign, field, n) {
      if (!campaignOf(campaign)) return;
      if (!byCampaign.has(campaign)) byCampaign.set(campaign, { campaign, entries: 0, whatsapp: 0, inquiries: 0, hired: 0 });
      byCampaign.get(campaign)[field] += n;
    }
    for (const row of arrivals.all(from, until)) {
      metrics[row.source === 'contact' ? 'contacts' : 'quotes'] += row.total;
      metrics.failed += row.failed;
      metrics.unconfirmed += row.unconfirmed;
      attribute(row.campaign, 'inquiries', row.total);
    }
    metrics.inquiries = metrics.contacts + metrics.quotes;
    for (const row of hires.all(from, until)) {
      metrics.hired += row.total;
      attribute(row.campaign, 'hired', row.total);
    }
    for (const { event_name: event, element, page, campaign, total } of events.all(from, until)) {
      if (event === 'campaign_entry') attribute(element, 'entries', total);
      if (event === 'whatsapp_intent' && ['insurance','general','transfer'].includes(element)) {
        metrics.whatsapp += total;
        attribute(campaign, 'whatsapp', total);
      }
      if (measured && event === 'calendar_booking' && element === 'calendly') metrics.bookings += total;
      if (event !== 'button_click') continue;
      metrics.clicks += total;
      const cleanPage = analyticsPage(page);
      const label = isButton(element) ? element : 'anterior-sin-clasificar';
      const key = cleanPage + '#' + label;
      if (!byButton.has(key)) byButton.set(key, { page: cleanPage, element: label, total: 0 });
      byButton.get(key).total += total;
    }
    const buttons = [...byButton.values()].sort((a,b) => b.total - a.total || a.element.localeCompare(b.element));
    const campaigns = [...byCampaign.values()].sort((a,b) => b.hired-a.hired || b.inquiries-a.inquiries || b.entries-a.entries || b.whatsapp-a.whatsapp);
    if (!measured) {
      for (const row of campaigns) row.whatsapp = row.hired = row.inquiries = null;
    }
    const social = Object.keys(networks).map(network => getSocial.get(date, network) || {
      network, views:null, reach:null, interactions:null, followers:null, messages:null, source:null, version:0
    });
    const first = move(date, -6);
    const sum = rows => rows.reduce((acc,row) => acc + row.total, 0);
    const week = first > trackingSince && first >= minDate && !info.partial ? {
      inquiries: sum(arrivals.all(start(first), until)), hired: sum(hires.all(start(first), until))
    } : null;
    const result = { ...info, metrics, buttons, campaigns, social, week };
    return { ...result, message: (preview ? 'DEMOSTRACIÓN · Datos de prueba\n' : '') + summary(result) };
  }

  function saveSocial(input, source = 'manual') {
    const { network, date } = input || {};
    if (typeof date !== 'string' || typeof network !== 'string' || !Object.hasOwn(networks, network) ||
        !['api','manual'].includes(source)) throw createHttpError(400, 'Revisá la fecha y la red.', true);
    period(date);
    const values = Object.keys(fields).map(field => input[field]);
    if (values.some(n => n !== null && (!Number.isInteger(n) || n < 0 || n > 2147483647))) {
      throw createHttpError(400, 'Usá números enteros positivos, cero o dejá el campo vacío.', true);
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = getSocial.get(date, network);
      if (current && current.source !== source) throw createHttpError(409, 'El registro ya tiene otra fuente.', true);
      if (source === 'manual' && (current?.version ?? 0) !== (input.version ?? 0)) {
        throw createHttpError(409, 'Los datos cambiaron. Volvé a abrir el informe antes de guardar.', true);
      }
      if (source === 'api' && current) {
        // Si un proveedor responde parcialmente, conservar lo que ya había informado.
        Object.keys(fields).forEach((key, index) => { values[index] ??= current[key]; });
      }
      if (values.every(n => n == null)) {
        db.prepare('DELETE FROM social_totals WHERE date=? AND network=?').run(date, network);
      } else {
        db.prepare('INSERT OR REPLACE INTO social_totals VALUES(?,?,?,?,?,?,?,?,?)')
          .run(date, network, source, ...values, (current?.version ?? 0) + 1);
      }
      const updated = report(date);
      db.prepare('UPDATE daily_reports SET message=?,generated_at=? WHERE date=?').run(updated.message, clock().toISOString(), date);
      db.exec('COMMIT');
      return updated;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function closeDays() {
    const now = clock();
    const { today, minDate } = period();
    const last = db.prepare('SELECT MAX(date) AS date FROM daily_reports').get().date;
    const first = last ? move(last, 1) : trackingSince;
    // Cierre de ayer desde las 08:00 de Misiones. Si se perdió un día se recupera en orden.
    const cutoff = move(today, now.getUTCHours() >= 11 || now.getUTCHours() < 3 ? -1 : -2);
    for (let date = first < minDate ? minDate : first; date <= cutoff; date = move(date, 1)) {
      db.prepare('INSERT OR IGNORE INTO daily_reports VALUES(?,?,?)').run(date, report(date).message, now.toISOString());
    }
    db.prepare('DELETE FROM daily_reports WHERE date<?').run(minDate);
    db.prepare('DELETE FROM social_totals WHERE date<?').run(minDate);
  }
  return { report, saveSocial, closeDays };
};
