// node --test tests/transferencia.test.js
// Sin navegador, base de datos ni red. Se ejecutan los scripts reales con un DOM mínimo.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto').webcrypto;

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const ok = { ok: true, id: 17, duplicate: false };
const money = str => Number(str.replace(/[^0-9,]/g, '').replace(',', '.'));

function page({ responses = [ok], session = new Map(), result = false, blocked = false } = {}) {
  const events = [];
  const posts = [];
  const nodes = new Map();
  const ready = [];
  const onShow = [];
  const get = id => nodes.get(id);
  const html = read(result ? 'cotizacion-transferencia-resultado.html' : 'cotizar-transferencia.html');

  function loadElements(markup) {
    for (const [, id] of markup.matchAll(/\sid="([^"]+)"/g)) {
      nodes.set(id, {
        value: '', hidden: false, disabled: false,
        classList: { toggle() {}, add() {}, remove() {} },
        focus() {}, scrollIntoView() {}, replaceChildren() {}, setAttribute() {},
        setCustomValidity(message) { this.error = message; },
        addEventListener(type, cb) { this[type] = cb; },
        set innerHTML(content) { loadElements(content); },
        get selectedOptions() { return [{ textContent: this.value }]; },
        reportValidity() {
          return ![...nodes.values()].some(n => n.error || (n.required && !n.value));
        }
      });
    }
  }

  loadElements(html);
  if (!result) {
    const form = get('transferencia-form');
    form.elements = { vehicleType: { value: 'auto' }, misionesResidence: { value: 'si' } };
    form.querySelectorAll = () => [];
    get('transfer-price').value = '1.000.000';
    get('client-whatsapp').value = '+54 9 3743 123456';
    get('transfer-age').value = 'lt90';
    get('buyer-signature-range').value = 'lt15';
  }

  const context = vm.createContext({
    crypto, Intl, AbortController, setTimeout, clearTimeout,
    Date: class extends Date {
      constructor(...params) {
        super(...(params.length ? params : ['2026-12-18T01:00:00Z'])); // 17/12 en Misiones.
      }
    },
    location: { href: '' },
    document: {
      getElementById: get,
      addEventListener(type, cb) { if (type === 'DOMContentLoaded') ready.push(cb); }
    },
    addEventListener(type, cb) { if (type === 'pageshow') onShow.push(cb); },
    sessionStorage: {
      getItem(key) { if (blocked) throw Error(); return session.get(key); },
      setItem(key, value) { if (blocked) throw Error(); session.set(key, value); },
      removeItem(key) { session.delete(key); }
    },
    gtag(...args) { events.push(args); },
    trackLead(...args) { events.push(args); },
    async fetch(url, { method, body }) {
      posts.push({ url, method, body: JSON.parse(body) });
      const reply = await responses.shift();
      if (reply instanceof Error) throw reply;
      return { ok: reply !== 500 && !reply?.status, status: reply?.status, json: async () => reply };
    }
  });
  context.window = context;
  for (const [, file] of html.matchAll(/<script src="(js\/transferencia-[^?]+)\?/g)) {
    vm.runInContext(read(file), context, { filename: file });
  }
  ready.forEach(cb => cb());
  return {
    get, session, posts, events, context, form: get('transferencia-form'),
    back: () => onShow.forEach(cb => cb({ persisted: true })),
    send: () => get('transferencia-form').submit({ preventDefault() {} })
  };
}

test('Auto, respuesta demorada y doble toque. Solo el acuse confirma una consulta', async () => {
  const deferred = Promise.withResolvers();
  const p = page({ responses: [deferred.promise] });
  const first = p.send();
  await p.send();
  assert.equal(p.events.length, 0);
  assert.equal(p.posts.length, 1);
  deferred.resolve(ok);
  await first;
  const { url, method, body } = p.posts[0];
  assert.equal(url, '/api/transferencia/quote');
  assert.equal(method, 'POST');
  assert.match(body.requestId, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
  assert.equal(body.typeLabel, 'Auto');
  assert.equal(money(body.totalFormatted), 190000);
  assert.equal(p.events.length, 2);
  assert.equal(p.events[0][2].transaction_id, body.requestId);
  assert.equal(p.events[1][0], 'cotizador_transferencia');
  assert.ok(!JSON.stringify(p.events).includes('123456'));
  assert.equal(p.context.location.href, 'cotizacion-transferencia-resultado');
  const result = page({ result: true, session: p.session });
  assert.equal(money(result.get('breakdown-total').textContent), 190000);
  assert.match(result.get('quote-status').textContent, /Recibimos/);
  assert.ok(result.get('quote-retry').hidden);
  assert.equal(result.events.length, 0);
  assert.equal(result.posts.length, 0);
  await p.send();
  assert.equal(p.posts.length, 1);
  assert.equal(p.events.length, 2);
});

test('Moto, registro según la firma y centavos sin redondear a pesos', async () => {
  const p = page();
  p.form.elements.vehicleType.value = 'moto';
  p.get('transfer-age').value = 'gt4';
  p.get('transfer-price').value = '1000001';
  await p.send();
  const { body } = p.posts[0];
  assert.equal(body.typeLabel, 'Moto');
  assert.equal(money(body.registryAmountFormatted), 20000.02);
  assert.equal(money(body.totalFormatted), 200000.05);
});

test('Otra provincia pide revisión, sin total ni sellado ficticios', async () => {
  const p = page();
  p.form.elements.misionesResidence.value = 'no';
  await p.send();
  assert.equal(p.posts[0].body.includeBreakdown, false);
  assert.equal(p.posts[0].body.totalFormatted, undefined);
  const result = page({ result: true, session: p.session });
  assert.ok(result.get('transferencia-breakdown').hidden);
  assert.ok(result.get('transferencia-total').hidden);
  assert.match(decodeURIComponent(result.get('transferencia-whatsapp').href), /otra provincia/);
});

test('Mora estimada al 17/12 en Misiones, vencimiento 15/12 y dos días de interés', async () => {
  const p = page();
  p.get('buyer-signature-range').value = 'gt15';
  p.get('buyer-signature-date').value = '2026-11-24';
  await p.send();
  const { body } = p.posts[0];
  assert.equal(money(body.interestFormatted), 114);
  assert.equal(money(body.penaltyFormatted), 3000);
  assert.equal(money(body.totalFormatted), 193114);
  assert.match(body.selladoNote, /feriados/);
});

test('Fechas incoherentes, precio ambiguo y teléfono sin números no salen del navegador', async () => {
  const p = page();
  p.get('buyer-signature-range').value = 'gt15';
  for (const value of ['', '2026-12-18', '2026-11-26']) {
    p.get('buyer-signature-date').value = value;
    await p.send();
  }
  p.get('buyer-signature-range').value = 'lt15';
  p.get('transfer-price').value = '1,234';
  await p.send();
  p.get('transfer-price').value = '1000000';
  p.get('client-whatsapp').value = '----------';
  await p.send();
  assert.equal(p.posts.length, 0);
  p.get('client-whatsapp').value = '3743123456';
  await p.send();
  assert.equal(p.posts[0].body.buyerSignatureDate, '');
});

test('Error 500, red y acuses inválidos preservan detalle y ofrecen WhatsApp sin contar', async () => {
  for (const reply of [500, Error('sin red'), { ok: false }, { ok: true }, null]) {
    const p = page({ responses: [reply] });
    await p.send();
    assert.equal(p.events.length, 0);
    assert.equal(p.context.location.href, '');
    assert.equal(money(p.get('breakdown-total').textContent), 190000);
    assert.match(p.get('quote-status').textContent, /No pudimos confirmar/);
    const wa = decodeURIComponent(p.get('transferencia-whatsapp').href);
    assert.match(wa, /^https:\/\/wa.me\/543743668039\?text=/);
    assert.match(wa, /Total estimado/);
    assert.doesNotMatch(wa, /123456|Total a pagar/);
  }
});

test('Tras recarga el reintento conserva el UUID y un acuse duplicado cuenta una sola vez', async () => {
  const initial = page({ responses: [Error('respuesta perdida')] });
  await initial.send();
  const retry = page({ session: initial.session, responses: [{ ...ok, duplicate: true }] });
  const button = retry.get('quote-retry');
  const pending = button.click();
  button.click();
  await pending;
  assert.deepEqual(retry.posts, initial.posts);
  retry.back();
  assert.ok(retry.get('quote-retry').hidden);
  assert.match(retry.get('quote-status').textContent, /Recibimos/);
  assert.equal(retry.events.length, 2);
  assert.equal(retry.context.location.href, 'cotizacion-transferencia-resultado');
  const result = page({ result: true, session: retry.session });
  assert.ok(result.get('quote-retry').hidden);
  assert.match(result.get('quote-status').textContent, /Recibimos/);
});

test('Con sessionStorage bloqueado se sigue viendo el resultado', async () => {
  const p = page({ blocked: true });
  await p.send();
  assert.equal(p.context.location.href, '');
  assert.equal(money(p.get('breakdown-total').textContent), 190000);
  assert.match(p.get('quote-status').textContent, /Recibimos/);
});

test('Una sesión dañada no genera una consulta ni un recibo ficticio', () => {
  const damaged = new Map([['transferenciaQuoteResult', 'incompleto']]);
  const result = page({ result: true, session: damaged });
  assert.equal(result.events.length, 0);
  assert.equal(result.posts.length, 0);
  assert.equal(result.get('quote-retry'), undefined);
});

test('Si la medición falla, el presupuesto sigue confirmado', async () => {
  const p = page();
  p.context.gtag = () => { throw Error('bloqueado'); };
  p.context.trackLead = () => { throw Error('bloqueado'); };
  await p.send();
  assert.equal(p.context.location.href, 'cotizacion-transferencia-resultado');
  const result = page({ result: true, session: p.session });
  assert.match(result.get('quote-status').textContent, /Recibimos/);
});

test('Un conflicto o un rechazo de los datos exige volver a cotizar', async () => {
  for (const status of [400, 409, 422]) {
    const p = page({ responses: [{ status }] });
    await p.send();
    assert.match(p.get('quote-status').textContent, /hacé otra cotización/);
    assert.ok(p.get('quote-retry').hidden);
    p.get('quote-retry').click();
    assert.equal(p.posts.length, 1);
    assert.equal(p.events.length, 0);
  }
});

test('El aviso 429 respeta la espera de la API antes de habilitar el mismo envío', async () => {
  const p = page({ responses: [{ status: 429, error: 'Esperá 7 minuto(s).' }, ok] });
  let unblock;
  p.context.setTimeout = (cb, ms) => { if (ms > 400000) unblock = cb; };
  await p.send();
  assert.match(p.get('quote-status').textContent, /7 minutos/);
  const retry = p.get('quote-retry');
  assert.ok(retry.disabled);
  retry.click();
  assert.equal(p.posts.length, 1);
  p.context.Date.now = () => Date.now() + 8 * 60000;
  unblock();
  assert.equal(retry.disabled, false);
  await retry.click();
  assert.deepEqual(p.posts[0], p.posts[1]);
  assert.equal(p.events.length, 2);
});

function normalize(body) {
  return require('../private/quote')(body, {
    price: body.price, clientWhatsapp: '5493743123456', includeBreakdown: body.includeBreakdown
  }, (status, msg) => Object.assign(new Error(msg), { status }), '2026-12-20');
}

test('El servidor recalcula el precio y cada importe a la fecha original incluso al reintentar otro día', async () => {
  const p = page();
  p.get('buyer-signature-range').value = 'gt15';
  p.get('buyer-signature-date').value = '2026-11-24';
  await p.send();
  const body = p.posts[0].body;
  const quote = normalize(body);
  assert.equal(quote.totalFormatted, body.totalFormatted);
  assert.equal(money(quote.totalFormatted), 193114);
  for (const field of Object.keys(body).filter(key => key.endsWith('Formatted'))) {
    assert.throws(() => normalize({ ...body, [field]: '$ 123' }), { status: 422 });
  }
  assert.throws(() => normalize({ ...body, price: 250000 }), { status: 422 });
});

test('El servidor recalcula los formularios anteriores sin confiar en importes redondeados', () => {
  const old = {
    price: 1000001, ageLabel: 'Mas de 4 anos', typeLabel: 'Moto', includeBreakdown: true,
    buyerSignatureRange: 'lt15', totalFormatted: '$ 200.000'
  };
  assert.equal(money(normalize(old).totalFormatted), 200000.05);
  const other = normalize({ ...old, includeBreakdown: false });
  assert.equal(other.totalFormatted, null);
  assert.equal(other.misionesLabel, 'Otra provincia');
});
