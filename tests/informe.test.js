'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const createDaily = require('../private/daily-report');
const familyReport = require('../private/family-report');

function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let now = new Date('2026-12-10T12:15:00Z');
  db.exec(`
    CREATE TABLE page_views(created_at TEXT);
    CREATE TABLE analytics_events(created_at TEXT, event_name TEXT, page TEXT, element TEXT);
    CREATE TABLE inbox_followup(source TEXT, record_id INTEGER, status TEXT, version INTEGER, updated_at TEXT);
    CREATE TABLE contact_messages(id INTEGER PRIMARY KEY, created_at TEXT, campaign TEXT, email_delivery_status TEXT);
    CREATE TABLE transferencia_quotes(id INTEGER PRIMARY KEY, created_at TEXT, campaign TEXT, email_delivery_status TEXT);
    INSERT INTO contact_messages VALUES(1,'2026-12-01T22:20:00.000Z',NULL,'sent');
    INSERT INTO inbox_followup VALUES('contact',1,'hired',3,'2026-12-01T22:30:00.000Z');
  `);
  const settings = { db, analyticsPage: () => '/', clock: () => now,
    createHttpError: (statusCode, message) => Object.assign(new Error(message), { statusCode }) };
  const daily = createDaily(settings);
  return { db, daily, setClock: iso => { now = new Date(iso); }, restart: () => createDaily(settings) };
}

test('El día argentino termina a las 03 UTC y no se comparten rótulos ni rutas históricos', t => {
  const { db, daily, setClock } = setup(t);
  setClock('2026-12-18T12:00:00Z');
  db.exec(`
    INSERT INTO page_views VALUES('2026-12-17T02:59:59.999Z'),('2026-12-17T03:00:00.000Z'),
      ('2026-12-18T02:59:59.999Z'),('2026-12-18T03:00:00.000Z');
    INSERT INTO analytics_events VALUES('2026-12-17T05:10:00.000Z','button_click','/?correo=privado','nombre privado',NULL),
      ('2026-12-17T05:10:00.000Z','campaign_entry','/','privado',NULL);
  `);
  const report = daily.report();
  assert.equal(report.date, '2026-12-17');
  assert.equal(report.metrics.views, 2);
  assert.equal(report.metrics.clicks, 1);
  assert.doesNotMatch(JSON.stringify(report), /privado/);
  assert.equal(daily.report('2026-12-18').metrics.views, 1);
  assert.equal(daily.report('2026-12-09').metrics.hired, null);
  assert.equal(daily.report('2026-12-09').metrics.pending, null);
  assert.deepEqual(report.week, { inquiries:0, hired:0 });
  for (const date of ['2026-11-31','2026-12-19','2026-09-01','']) {
    assert.throws(() => daily.report(date), { statusCode:400 });
  }
});

test('Un cambio en otra sesión evita sobrescribir la carga de redes', t => {
  const { daily } = setup(t);
  const row = { date:'2026-12-10', network:'facebook', views:10, reach:2, interactions:0, followers:null, messages:1 };
  const { social } = daily.saveSocial(row);
  assert.throws(() => daily.saveSocial(row), {statusCode:409});
  const next = daily.saveSocial({ ...row, version:social[2].version, views:14 });
  assert.equal(next.social[2].views,14);
  assert.equal(next.social[2].version,2);
  assert.match(next.message, /14 vistas.*1 mensaje/);
});

test('El grupo queda inactivo por defecto y el cierre tiene un único recibo incluso si se pierde la respuesta', async t => {
  const { db, daily, setClock } = setup(t);
  let iso = '2026-12-11T11:00:00Z';
  const env = { NODE_ENV:'production', GS_FAMILY_BOT_TOKEN:'123:simulado', GS_FAMILY_GROUP_ID:'-123' };
  const calls = [];
  const options = { db, env, clock:()=>new Date(iso), request:async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push(body);
    assert.equal(body.chat_id,'-123');
    if (calls.length > 1) throw Error('timeout simulado');
    return {ok:true,json:async()=>({ok:true,result:{chat:{id:-123},message_id:42}})};
  }};
  assert.equal(familyReport(options),null);
  env.GS_APPROVED_DAILY_GROUP = '-123';
  assert.equal(familyReport({...options,env:{...env,NODE_ENV:'test'}}),null);
  const send = familyReport(options);
  setClock(iso);
  daily.closeDays();
  await Promise.all([send(),send()]);
  assert.equal(calls.length,1);
  assert.equal(db.prepare('SELECT message_id FROM family_receipts').get().message_id,42);
  iso = '2026-12-12T12:00:00Z';
  setClock(iso);
  daily.closeDays();
  assert.equal(await send(),'unknown');
  await familyReport(options)();
  assert.equal(calls.length,2);
  iso = '2026-12-13T21:00:00Z';
  setClock(iso);
  daily.closeDays();
  await send();
  assert.equal(calls.length,2);
  assert.deepEqual(db.prepare('SELECT state FROM family_receipts ORDER BY date').all().map(row=>row.state), ['accepted','unknown']);
});

test('El primer cierre de una consulta se atribuye al día y campaña correctos aunque se edite o reabra', t => {
  const { db, daily, setClock, restart } = setup(t);
  setClock('2026-12-19T13:00:00Z');
  db.exec(`
    INSERT INTO transferencia_quotes VALUES(1,'2026-12-14T20:20:00.000Z','tiktok_seguros','sent');
    INSERT INTO inbox_followup VALUES('transfer',1,'responded',1,'2026-12-15T12:00:00.000Z');
    UPDATE inbox_followup SET status='hired',version=2,updated_at='2026-12-16T14:00:00.000Z' WHERE source='transfer';
    UPDATE inbox_followup SET status='hired',version=3,updated_at='2026-12-17T14:00:00.000Z' WHERE source='transfer';
    UPDATE inbox_followup SET status='new',version=4,updated_at='2026-12-17T18:00:00.000Z' WHERE source='transfer';
    UPDATE inbox_followup SET status='hired',version=5,updated_at='2026-12-18T14:00:00.000Z' WHERE source='transfer';
    INSERT INTO inbox_followup VALUES('withdrawal',1,'closed',1,'2026-12-18T14:00:00.000Z');
  `);
  assert.equal(daily.report('2026-12-10').metrics.hired, 0);
  assert.equal(daily.report('2026-12-14').metrics.pending, 1);
  assert.equal(daily.report('2026-12-15').metrics.pending, 0);
  assert.equal(daily.report('2026-12-16').metrics.hired, 1);
  assert.equal(daily.report('2026-12-16').campaigns[0].campaign, 'tiktok_seguros');
  assert.equal(daily.report('2026-12-17').metrics.pending, 1);
  assert.equal(restart().report().metrics.hired, 0);
  assert.deepEqual(daily.report().week, { inquiries:1, hired:1 });
});

test('A las 8 se guarda un solo resumen, se recuperan días perdidos y se actualiza al recibir métricas', t => {
  const { db, daily, setClock, restart } = setup(t);
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM daily_reports').get().n;
  setClock('2026-12-11T10:59:59Z');
  daily.closeDays();
  assert.equal(count(), 0);
  setClock('2026-12-11T11:00:00Z');
  daily.closeDays();
  daily.closeDays();
  assert.equal(count(), 1);
  setClock('2026-12-14T01:00:00Z');
  restart().closeDays();
  assert.equal(count(), 3);
  const row = { date:'2026-12-12', network:'instagram', views:37, reach:21, messages:null, followers:null, interactions:0 };
  daily.saveSocial(row, 'api');
  assert.throws(() => daily.saveSocial(row), { statusCode:409 });
  assert.match(db.prepare('SELECT message FROM daily_reports WHERE date=?').get(row.date).message, /37 vistas.*0 interacciones/);
  assert.equal(count(), 3);
  setClock('2027-03-16T11:00:00Z');
  daily.closeDays();
  assert.equal(count(), 89);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM social_totals').get().n, 0);
});
