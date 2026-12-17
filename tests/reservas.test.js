const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const widget = read('js/reservas.js');
const thanks = read('gracias-reserva.html');
const booking = read('agendar-cita.html');
const firstScript = html => html.match(/<script>([\s\S]*?)<\/script>/)[1];
const uuid = '401ce43d-7dc5-463c-b999-55a2067e983a';

function openWidget(storage = new Map(), sdk = true) {
  const calls = [];
  const frame = { contentWindow: {} };
  const host = { querySelector: selector => selector === 'iframe' ? frame : null };
  const status = {};
  const listeners = {};
  const window = {
    crypto: webcrypto,
    Calendly: sdk ? { initInlineWidget: settings => assert.equal(settings.parentElement, host) } : null,
    gtag: (...args) => calls.push(args),
    sessionStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    addEventListener: (type, callback) => { listeners[type] = callback; }
  };
  const document = { getElementById: id => id === 'calendly-embed' ? host : status };
  vm.runInNewContext(widget, { window, document, TextEncoder });
  const message = (id = uuid) => ({
    source: frame.contentWindow,
    isTrusted: true,
    origin: 'https://calendly.com',
    data: {
      event: 'calendly.event_scheduled',
      payload: {
        event: { uri: 'https://api.calendly.com/scheduled_events/' + id },
        invitee: {
          uri: 'https://api.calendly.com/api/v2/scheduled_events/' + id + '/invitees/ABCDABCDABCDABCD',
          email: 'prueba@example.org'
        }
      }
    }
  });
  return { calls, message, send: listeners.message, status, host };
}

test('Reservas solo acepta un evento agendado por el iframe de Calendly', async () => {
  const { calls, message, send } = openWidget();
  for (const patch of [
    { source: {} }, { source: null }, { origin: 'https://calendly.com.invalid' },
    { isTrusted: false }, { data: null }, { data: { event: 'calendly.date_and_time_selected' } }
  ]) await send({ ...message(), ...patch });
  await send(message(''));
  await send(message('uuid-invalido'));
  await send(message(uuid + '?correo=prueba'));
  const forged = message();
  forged.data.payload.invitee.uri = 'https://api.calendly.com/scheduled_events/AAAAAAAAAAAAAAAA/invitees/ABCDABCDABCDABCD';
  await send(forged);
  assert.equal(calls.length, 0);
});

test('Deduplica mensajes y recargas y envía a Ads solo el hash y el destino', async () => {
  const storage = new Map();
  const first = openWidget(storage);
  await Promise.all([first.send(first.message()), first.send(first.message())]);
  assert.equal(first.calls.length, 1);
  const [type, action, params] = first.calls[0];
  assert.equal(type, 'event');
  assert.equal(action, 'conversion');
  assert.deepEqual(Object.keys(params).sort(), ['send_to', 'transaction_id']);
  assert.match(params.transaction_id, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify([...storage]), /prueba|invitees|401ce43d-7dc5/);
  const reload = openWidget(storage);
  await reload.send(reload.message());
  assert.equal(reload.calls.length, 0);
  await reload.send(reload.message('ABCDABCDABCDABCD'));
  assert.equal(reload.calls.length, 1);
  assert.notEqual(reload.calls[0][2].transaction_id, params.transaction_id);
});

test('Funciona sin almacenamiento y avisa si el calendario no se cargó', async () => {
  const blocked = openWidget(null);
  await blocked.send(blocked.message());
  await blocked.send(blocked.message());
  assert.equal(blocked.calls.length, 1);
  const failure = openWidget(null, false);
  assert.equal(failure.host.hidden, true);
  assert.match(failure.status.textContent, /otra pestaña/);
  assert.equal(failure.calls.length, 0);
});

function openThanks(search) {
  let cleanUrl, render;
  const details = { hidden: true };
  const fields = [];
  const document = {
    addEventListener: (type, callback) => { if (type === 'DOMContentLoaded') render = callback; },
    createElement: () => ({}),
    getElementById: id => id === 'booking-meta' ? details : { append: (...rows) => fields.push(...rows) }
  };
  vm.runInNewContext(firstScript(thanks), {
    URLSearchParams, document, location: { pathname: '/gracias-reserva', search, hash: '#datos' },
    history: { replaceState: (state, title, url) => { assert.equal(state, null); cleanUrl = url; } }
  });
  assert.equal(cleanUrl, '/gracias-reserva');
  render();
  return { details, fields: fields.map(row => row.textContent) };
}

test('La página de gracias es neutra, sin etiquetas, y limpia antes de cargar recursos', () => {
  assert.doesNotMatch(thanks, /gtag|googletagmanager|Reserva confirmada|<script src=/i);
  assert.ok(thanks.indexOf('history.replaceState') < thanks.indexOf('<link'));
  assert.equal(openThanks('').details.hidden, true);
  assert.equal(openThanks('?event_start_time=sin-fecha').details.hidden, true);
  const { details, fields } = openThanks('?invitee_email=prueba@example.org&answer_1=%3Cb%3E&event_start_time=2026-12-17T13:00:00Z');
  assert.equal(details.hidden, false);
  assert.ok(fields.includes('prueba@example.org'));
  assert.ok(fields.includes('<b>'));
  assert.match(fields.join(' '), /10:00 h \(Argentina\)/);
});

test('La entrada de agenda descarta los datos personales antes de las etiquetas', () => {
  let cleanUrl;
  vm.runInNewContext(firstScript(booking), {
    URLSearchParams, location: { pathname: '/agendar-cita', search: '?invitee_email=prueba@example.org&gclid=Ad_123', hash: '#datos' },
    history: { replaceState: (_, __, url) => { cleanUrl = url; } }
  });
  assert.equal(cleanUrl, '/agendar-cita?gclid=Ad_123');
  assert.ok(booking.indexOf('history.replaceState') < booking.indexOf('googletagmanager'));
});
