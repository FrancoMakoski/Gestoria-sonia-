'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { isButton } = require('../js/buttons');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// Mismos scripts que usa el sitio, sin acceso a red, almacenamiento o clientes reales.
function page(pathname, search = '', store = new Map()) {
  const handlers = {}, calls = [];
  const context = vm.createContext({
    URL, URLSearchParams, crypto: webcrypto, TextEncoder, AbortController, AbortSignal, setTimeout, clearTimeout,
    document: {
      getElementById() {},
      addEventListener(type, cb, options) { handlers[type] = { cb, options }; }
    },
    location: { origin: 'https://ejemplo.test', pathname, search },
    sessionStorage: {
      getItem: key => store.get(key), setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key)
    },
    addEventListener(type, cb) { handlers[type] = { cb }; },
    async fetch(url, opts) {
      calls.push({ url, opts, data: JSON.parse(opts.body) });
      return { ok: true, json: async () => ({ ok: true, id: 1 }) };
    }
  });
  context.window = context;
  const run = script => vm.runInContext(read('js/' + script + '.js'), context);
  run('buttons');
  run('site');
  context.initAnalyticsTracking();
  function click(selector, { href, zone, type = 'click', button = 0 } = {}) {
    const target = {
      href, textContent: 'Texto confidencial', value: 'Dato confidencial',
      matches: css => css === selector || (Boolean(href) && css === 'a[href], area[href]'),
      closest: css => css === zone ? {} : null
    };
    assert.equal(handlers[type].options.capture, true);
    handlers[type].cb({ type, button, target: { closest: () => target } });
  }
  const events = () => calls.filter(({ url }) => url === '/api/analytics/event').map(({ data }) => data);
  return { context, click, handlers, events, calls, run };
}

test('Cada página pública incluye la medición local y el servidor solo acepta códigos conocidos', () => {
  for (const file of fs.readdirSync(root).filter(name => /^[a-z0-9-]+\.html$/.test(name) && name !== 'admin.html')) {
    const html = read(file);
    if (file === 'gracias-reserva.html') {
      const actions = html.match(/<(?:a|summary)\b[^>]*>/g);
      for (const tag of actions) assert.ok(isButton(tag.match(/data-action="([^"]+)"/)?.[1]), tag);
    } else {
      assert.equal(html.split('src="js/buttons.js').length, 2, file);
      assert.ok(html.indexOf('src="js/buttons.js') < html.indexOf('src="js/site.js'), file);
    }
  }
  for (const slug of [null, 1, 'nombre-apellido', 'ir-cliente-1234', 'barra-https://wa.me', 'ir-__proto__', 'enviar-contacto\n']) {
    assert.equal(isButton(slug), false);
  }
});

test('Menú, controles dinámicos, formulario y enlaces no filtran rótulos ni duplican intenciones', () => {
  const p = page('/cotizar-seguro', '?utm_source=tiktok&utm_campaign=seguros&nombre=privado');
  p.click('.nav-toggle');
  p.click('.quote-guide summary');
  p.click('#seguro-consulta-submit'); // con campos inválidos no abre WhatsApp
  p.click('.wa-float', { href: 'https://wa.me/12345678?text=privado' });
  p.click('#seguro-consulta-status a', { href: 'https://wa.me/12345678?text=privado' });
  p.click('a', { href: 'https://wa.me.invalid/privado?text=wa.me' });
  p.click('a', { href: 'https://ejemplo.test/cotizar-transferencia?email=privado', zone: '.home-intro', type: 'auxclick', button: 1 });
  p.click('a', { href: 'https://wa.me/12345678', type: 'auxclick', button: 2 });
  const actions = p.events().filter(item => item.event === 'button_click').map(item => item.element);
  assert.deepEqual(actions, [
    'menu-movil', 'guia-cotizador', 'consultar-seguro', 'whatsapp-flotante', 'reabrir-whatsapp-seguro',
    'ir-otro-enlace', 'portada-cotizar-transferencia'
  ]);
  assert.ok(actions.every(isButton));
  assert.deepEqual(p.events().filter(item => item.event === 'whatsapp_intent').map(item => item.element), ['insurance', 'insurance']);
  assert.ok(p.events().slice(1).every(item => item.campaign === 'tiktok_seguros'));
  assert.ok(p.calls.every(item => item.opts.referrerPolicy === 'no-referrer' && item.opts.credentials === 'omit'));
  assert.doesNotMatch(JSON.stringify(p.calls), /confidencial|privado|wa\.me|12345678/);
});

test('El último origen válido permanece en la pestaña sin contar dos veces la misma entrada', () => {
  const store = new Map();
  const first = page('/gestoria', '?utm_source=facebook&utm_campaign=gestoria', store);
  assert.equal(first.events()[0].element, 'facebook_gestoria');
  const next = page('/agendar-cita', '?utm_source=tiktok&utm_campaign=asesoramiento', store);
  assert.equal(next.context.currentCampaign(), 'tiktok_asesoramiento');
  const back = page('/gestoria', '?utm_source=facebook&utm_campaign=gestoria', store);
  assert.equal(back.events().length, 0);
  assert.equal(page('/').context.currentCampaign(), undefined);
  assert.equal(page('/autos', '?utm_source=privado&utm_campaign=otro', store).context.currentCampaign(), 'facebook_gestoria');
  store.set('gs:origen', 'sms_347123456');
  assert.equal(page('/autos', '', store).context.currentCampaign(), undefined);
  const blocked = page('/autos', '?utm_source=google&utm_campaign=inmuebles', null);
  assert.equal(blocked.context.currentCampaign(), 'google_inmuebles');
});

test('Calendly funciona sin Ads, ignora otros orígenes y deduplica tras recargar', async () => {
  const store = new Map();
  const id = 'ABCDABCDABCDABCD';
  const frame = { contentWindow: {} };
  const message = {
    source: frame.contentWindow, isTrusted: true, origin: 'https://calendly.com',
    data: { event: 'calendly.event_scheduled', payload: {
      event: { uri: 'https://api.calendly.com/scheduled_events/' + id },
      invitee: { uri: 'https://api.calendly.com/scheduled_events/' + id + '/invitees/' + id, email: 'privado' }
    } }
  };
  for (const expected of [1, 0]) {
    const p = page('/agendar-cita', '?utm_source=instagram&utm_campaign=asesoramiento', store);
    p.context.document.getElementById = () => ({ querySelector: () => frame });
    p.context.Calendly = { initInlineWidget() {} };
    p.run('reservas');
    const receive = p.handlers.message.cb;
    await receive({ ...message, origin: 'https://otro.test' });
    assert.ok(!p.events().some(item => item.event === 'calendar_booking'));
    await Promise.all([receive(message), receive(message)]);
    const events = p.events().filter(item => item.event === 'calendar_booking');
    assert.equal(events.length, expected);
    if (expected) assert.deepEqual(events[0], {
      event: 'calendar_booking', element: 'calendly', page: '/agendar-cita', campaign: 'instagram_asesoramiento'
    });
    assert.doesNotMatch(JSON.stringify([p.calls, [...store]]), /ABCD|privado|invitees/);
  }
});

test('La cotización y el contacto conservan el origen del primer intento', async () => {
  const store = new Map();
  const p = page('/cotizar-transferencia', '?utm_source=tiktok&utm_campaign=transferencias', store);
  const form = {
    elements: { nombre: { value: 'Nombre' }, correo: { value: 'correo' }, mensaje: { value: 'Consulta' } },
    addEventListener(type, cb) { this[type] = cb; }, reportValidity: () => true,
    querySelector: () => ({ classList: { toggle() {}, add() {}, remove() {} } })
  };
  p.context.document.getElementById = () => form;
  p.run('transferencia-cotizacion-resultado');
  const quote = { typeLabel: 'Auto', includeBreakdown: true, requestId: webcrypto.randomUUID() };
  await p.context.TransferenciaResultado.submit(quote);
  const sent = p.calls.find(call => call.url === '/api/transferencia/quote').data;
  assert.equal(sent.campaign, 'tiktok_transferencias');
  assert.equal(sent.requestId, quote.requestId);
  p.context.initContactForm();
  const attempts = [];
  p.context.fetch = async (_, { body }) => { attempts.push(JSON.parse(body)); throw Error('Sin conexión'); };
  await form.submit({ preventDefault() {} });
  store.set('gs:origen', 'google_gestoria');
  await form.submit({ preventDefault() {} });
  assert.equal(attempts[0].campaign, 'tiktok_transferencias');
  assert.ok(attempts[0].requestId);
  assert.deepEqual(attempts[1], attempts[0]);
});
