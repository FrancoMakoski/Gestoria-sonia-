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
    get('transfer-price').value = '15.000.000';
    get('client-whatsapp').value = '+54 9 3743 123456';
    get('registry-mode').value = 'ordinary';
    get('seller-signature').value = 'pending';
    get('buyer-signature').value = 'pending';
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

function setSignatures(p, seller, buyer = seller) {
  for (const [party, date] of [['seller', seller], ['buyer', buyer]]) {
    p.get(party + '-signature').value = 'signed';
    p.get(party + '-signature-date').value = date;
  }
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
  assert.equal(money(body.totalFormatted), 750000);
  assert.equal(p.events.length, 2);
  assert.equal(p.events[0][2].transaction_id, body.requestId);
  assert.equal(p.events[1][0], 'cotizador_transferencia');
  assert.ok(!JSON.stringify(p.events).includes('123456'));
  assert.equal(p.context.location.href, 'cotizacion-transferencia-resultado');
  const result = page({ result: true, session: p.session });
  assert.equal(money(result.get('breakdown-total').textContent), 750000);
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
  setSignatures(p, '2026-03-01', '2026-12-17');
  p.get('transfer-price').value = '15000001';
  await p.send();
  const { body } = p.posts[0];
  assert.equal(body.typeLabel, 'Moto');
  assert.equal(money(body.registryAmountFormatted), 180000.01);
  assert.equal(money(body.totalFormatted), 780000.04);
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
  setSignatures(p, '2026-11-24');
  await p.send();
  const { body } = p.posts[0];
  assert.equal(money(body.interestFormatted), 1710);
  assert.equal(money(body.penaltyFormatted), 45000);
  assert.equal(money(body.totalFormatted), 796710);
  assert.match(body.selladoNote, /feriados/);
});

test('Fechas incoherentes, precio ambiguo y teléfono sin números no salen del navegador', async () => {
  const p = page();
  p.get('buyer-signature').value = 'signed';
  for (const value of ['', '2026-12-18', '2026-02-29']) {
    p.get('buyer-signature-date').value = value;
    await p.send();
  }
  p.get('buyer-signature').value = 'pending';
  p.get('transfer-price').value = '1,234';
  await p.send();
  p.get('transfer-price').value = '15000000';
  p.get('client-whatsapp').value = '----------';
  await p.send();
  assert.equal(p.posts.length, 0);
  p.get('client-whatsapp').value = '3743123456';
  await p.send();
  assert.equal(p.posts[0].body.buyerSignatureDate, 'pending');
});

test('Error 500, red y acuses inválidos preservan detalle y ofrecen WhatsApp sin contar', async () => {
  for (const reply of [500, Error('sin red'), { ok: false }, { ok: true }, null]) {
    const p = page({ responses: [reply] });
    await p.send();
    assert.equal(p.events.length, 0);
    assert.equal(p.context.location.href, '');
    assert.equal(money(p.get('breakdown-total').textContent), 750000);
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
  assert.equal(money(p.get('breakdown-total').textContent), 750000);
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
  setSignatures(p, '2026-11-24');
  await p.send();
  const body = p.posts[0].body;
  const quote = normalize(body);
  assert.equal(quote.totalFormatted, body.totalFormatted);
  assert.equal(money(quote.totalFormatted), 796710);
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

function estimate(fields = {}) {
  return require('../js/transferencia-calculator-core').calculateWebQuote({
    quoteVersion: 2, price: 15000000, typeLabel: 'Auto', misionesResident: true,
    registryMode: 'ordinary', registryValue: null, acaraValue: null,
    sellerSignatureDate: 'pending', buyerSignatureDate: 'pending',
    calculationDate: '2026-12-17', clientWhatsapp: '5491100000000', ...fields
  });
}

// Simulador de ATM Misiones al 17/12/2026, base de $15.000.000. Sólo sellos.
// Fecha del instrumento, vencimiento, interés, multa y total informados por ATM.
const atmCases = [
  ['2026-12-17', '2027-01-07', 0, 0, 450000],
  ['2026-11-25', '2026-12-16', 855, 45000, 495855],
  ['2026-11-20', '2026-12-11', 5130, 45000, 500130],
  ['2026-11-05', '2026-11-26', 18069, 45000, 513069],
  ['2026-10-20', '2026-11-10', 32205, 225000, 707205],
  ['2026-08-03', '2026-08-24', 100035, 450000, 1000035],
  ['2026-07-14', '2026-08-04', 117135, 450000, 1017135],
  ['2026-05-11', '2026-06-01', 172681.50, 675000, 1297681.50],
  ['2024-09-02', '2024-09-23', 709849.50, 1125000, 2284849.50],
  ['2024-08-01', '2024-08-22', 750217.68, 1125000, 2325217.68],
  ['2024-03-15', '2024-04-11', 927308.10, 1125000, 2502308.10]
];

for (const [date, due, interest, penalty, total] of atmCases) {
  test('Sellos en el formulario y en el servidor según ATM del ' + date, async () => {
    const p = page();
    setSignatures(p, date);
    await p.send();
    const quote = p.posts[0].body;
    assert.equal(quote.quoteVersion, 2);
    for (const q of [quote, normalize(quote)]) {
      assert.equal(q.stampDue, due);
      assert.equal(money(q.stampsFormatted), 450000);
      assert.equal(money(q.interestFormatted), interest);
      assert.equal(money(q.penaltyFormatted), penalty);
      assert.equal(money(q.stampedTotalFormatted), total);
    }
  });
}

test('Registro toma la primera firma y Sellos la última, incluso si firmó antes el comprador', () => {
  for (const dates of [['2026-08-05', '2026-12-17'], ['2026-12-17', '2026-08-05']]) {
    const q = estimate({ sellerSignatureDate: dates[0], buyerSignatureDate: dates[1] });
    assert.equal(q.registryDue, '2026-12-16');
    assert.equal(q.registryPeriods, 1);
    assert.equal(q.stampDue, '2027-01-07');
    assert.equal(money(q.registryAmountFormatted), 180000);
    assert.equal(money(q.stampedTotalFormatted), 450000);
  }
  const pending = estimate({ buyerSignatureDate: '2026-08-05' });
  assert.equal(pending.registryPeriods, 1);
  assert.equal(pending.stampDue, '');
  assert.equal(money(pending.interestFormatted), 0);
  assert.equal(money(pending.penaltyFormatted), 0);
});

test('El día hábil 90 aún no genera mora y el siguiente sí. El Registro descuenta feriados de 2027', () => {
  const fields = { sellerSignatureDate: '2026-08-06' };
  const last = estimate(fields);
  assert.equal(last.registryDue, '2026-12-17');
  assert.equal(last.registryPeriods, 0);
  assert.equal(estimate({ ...fields, calculationDate: '2026-12-18' }).registryPeriods, 1);
  assert.equal(estimate({ sellerSignatureDate: '2026-12-17' }).registryDue, '2027-05-04');
  const historic = estimate({ sellerSignatureDate: '2024-03-15' });
  assert.equal(historic.registryPeriods, 3);
  assert.equal(money(historic.registryAmountFormatted), 240000);
});

test('RUNA al 0,8 % y valuaciones independientes para Registro y Sellos', async () => {
  const p = page();
  p.get('registry-mode').value = 'runa';
  p.get('registry-value').value = '20.000.000';
  p.get('acara-value').value = '18.000.000';
  await p.send();
  const body = p.posts[0].body;
  const q = normalize(body);
  assert.equal(money(q.registryAmountFormatted), 160000);
  assert.equal(money(q.stampsFormatted), 540000);
  assert.equal(money(q.totalFormatted), 850000);
  assert.equal(money(estimate({ registryMode: 'runa', typeLabel: 'Moto' }).totalFormatted), 720000);
  assert.equal(money(estimate({ registryValue: 1, acaraValue: 1 }).totalFormatted), 750000);
  assert.throws(() => normalize({ ...body, registryMode: 'ordinary' }), { status: 422 });
  assert.throws(() => normalize({ ...body, acaraValue: -1 }), { status: 422 });
  assert.throws(() => normalize({ ...body, quoteVersion: undefined }), { status: 422 });
});

test('Sin total para mínimos posibles, casos especiales, fechas desconocidas o fuera de cobertura', async () => {
  for (const [typeLabel, registryMode, modules] of [
    ['Auto', 'ordinary', 32], ['Auto', 'runa', 26], ['Moto', 'ordinary', 15], ['Moto', 'runa', 12]
  ]) {
    const q = estimate({ price: 1000000, typeLabel, registryMode });
    assert.ok(q.disclaimer.includes(modules + ' módulos'));
    assert.equal(normalize(q).totalFormatted, null);
    assert.throws(() => normalize({ ...q, totalFormatted: '$ 1' }), { status: 422 });
  }
  for (const fields of [{ registryMode: 'special' }, { sellerSignatureDate: 'unknown' },
    { buyerSignatureDate: '2023-12-04' }, { calculationDate: '2026-12-01' }]) {
    assert.equal(normalize(estimate(fields)).includeBreakdown, false);
  }
  const p = page();
  p.get('seller-signature').value = 'unknown';
  await p.send();
  const result = page({ result: true, session: p.session });
  assert.ok(result.get('transferencia-total').hidden);
  assert.match(result.get('transferencia-disclaimer').textContent, /fecha/);
  assert.doesNotMatch(decodeURIComponent(result.get('transferencia-whatsapp').href), /otra provincia/);
});

test('El cambio de tramo de la multa se deriva a revisión ante diferencias con ATM', () => {
  for (const date of ['2026-08-27', '2026-08-28', '2026-05-27', '2026-02-24', '2025-11-25']) {
    const q = estimate({ sellerSignatureDate: date, buyerSignatureDate: date });
    assert.match(q.disclaimer, /cambiar de tramo/, date);
    assert.equal(normalize(q).totalFormatted, null);
  }
  assert.equal(estimate({ sellerSignatureDate: '2026-08-31', buyerSignatureDate: '2026-08-31' }).includeBreakdown, true);
});
