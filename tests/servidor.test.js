'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');

async function start(t) {
  const project = await fs.realpath(path.join(__dirname, '../..'));
  const root = path.join(project, 'Informes', 'Web', 'pruebas');
  await fs.mkdir(root, { recursive: true });
  assert.equal(await fs.realpath(root), root);
  const prefix = 'servidor-' + new Date().toISOString().slice(0, 10) + '-';
  const dir = await fs.mkdtemp(path.join(root, prefix));
  let stop;
  t.after(async () => {
    // Cerramos el proceso antes de eliminar la base, también en Windows.
    if (stop) await stop();
    const target = await fs.realpath(dir);
    assert.equal(target, dir);
    assert.equal(path.dirname(target), root);
    assert.ok(path.basename(target).startsWith(prefix));
    await fs.rm(target, { recursive: true, maxRetries: 5, retryDelay: 100 });
  });

  const credentials = { username: 'admin-prueba', password: 'Prueba!' + randomUUID() };
  const cwd = path.join(__dirname, '..');
  const useSocket = process.env.GS_SOCKET_TEST === '1';
  // La ruta relativa mantiene el socket dentro del directorio de prueba sin superar
  // el límite de longitud de Linux en alojamientos con rutas de usuario largas.
  const socketPath = process.platform === 'win32'
    ? '\\\\.\\pipe\\gestoria-' + randomUUID()
    : path.relative(cwd, path.join(dir, 'http.sock'));
  const entry = useSocket ? './transporte-unix.cjs' : '../server.js';
  const child = fork(path.join(__dirname, entry), useSocket ? [socketPath] : [], {
    cwd,
    execArgv: [],
    silent: true,
    env: {
      NODE_ENV: 'test', GS_TEST_DIR: dir, PORT: '0',
      ADMIN_USERNAME: credentials.username, ADMIN_PASSWORD: credentials.password
    }
  });
  const closed = once(child, 'close');
  stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  };
  child.stdout.resume();
  let diagnostics = '';
  child.stderr.on('data', chunk => { diagnostics += chunk; });
  const [address] = await Promise.race([
    once(child, 'message', { signal: AbortSignal.timeout(10000) }),
    closed.then(() => { throw new Error('El servidor no inició. ' + diagnostics); })
  ]);
  if (useSocket) assert.equal(address.socketPath, socketPath);
  else assert.ok(Number.isInteger(address.port) && address.port > 0);
  const request = useSocket
    ? require('./transporte-unix.cjs').bind(null, socketPath)
    : (route, options) => fetch('http://127.0.0.1:' + address.port + route, options);
  const get = (route, headers) => request(route, { headers, redirect: 'manual', signal: AbortSignal.timeout(5000) });
  async function api(route, method = 'GET', body, cookie = '', status = 200) {
    const res = await request(route, {
      method, redirect: 'manual', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify(body)
    });
    const data = await res.json();
    assert.equal(res.status, status, method + ' ' + route + ' ' + JSON.stringify(data));
    return { data, headers: res.headers };
  }
  return { credentials, get, api };
}

test('Servidor HTTP local con SQLite aislada y servicios externos desactivados', async t => {
  const { credentials, get, api } = await start(t);
  await t.test('La guía admite reproducción por tramos y rechaza rangos fuera del archivo', async () => {
    const url = '/media/guia-transferencia-2026-12-17.mp4';
    const part = await get(url, { Range: 'bytes=0-63' });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-type'), 'video/mp4');
    assert.match(part.headers.get('content-range'), /^bytes 0-63\/\d+$/);
    assert.equal((await part.arrayBuffer()).byteLength, 64);
    const end = await get(url, { Range: 'bytes=-128' });
    assert.equal(end.status, 206);
    assert.equal((await end.arrayBuffer()).byteLength, 128);
    assert.equal((await get(url, { Range: 'bytes=999999999-' })).status, 416);
  });
  await t.test('Al fallar Google no se publica una calificación de respaldo', async () => {
    const reviews = (await api('/api/reviews')).data;
    assert.equal(reviews.fallback, true);
    assert.equal(reviews.rating, null);
    assert.deepEqual(reviews.reviews, []);
    assert.match(reviews.reviewsUrl, /^https:\/\/maps\./);
  });
  await t.test('El mapa evita ofrecer secciones pausadas y la portada no inventa reseñas', async () => {
    const home = await (await get('/')).text();
    assert.doesNotMatch(home, /aggregateRating|Síbados|Cuatro servicios|4\.8 valoración/i);
    const login = await api('/api/auth/login', 'POST', credentials);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    for (const enabled of [false, true]) {
      await api('/api/admin/services', 'PUT', { items: [{ id: 'mercado-page', enabled }] }, cookie);
      const map = await get('/sitemap.xml');
      assert.match(map.headers.get('content-type'), /application\/xml/);
      const xml = await map.text();
      assert.equal(xml.includes('/mercado</loc>'), enabled);
      assert.doesNotMatch(xml, /\/gestoria(?:\.html|\/)?<\/loc>/);
      assert.match(xml, /\/gestoria-inmobiliaria<\/loc>/);
      assert.match(xml, /\/transferencia-automotor<\/loc>/);
      assert.doesNotMatch(xml, /\/liderar-seguros<\/loc>/);
      assert.equal((await get('/mercado')).headers.has('x-robots-tag'), !enabled);
    }
    await api('/api/auth/logout', 'POST', {}, cookie);
  });
  await t.test('Campañas y aperturas de WhatsApp aceptan etiquetas prefijadas', async () => {
    await api('/api/analytics/event', 'POST', { event: 'campaign_entry', element: 'instagram_transferencias' });
    await api('/api/analytics/event', 'POST', { event: 'whatsapp_intent', element: 'insurance' });
    for (const event of ['campaign_entry', 'whatsapp_intent']) {
      await api('/api/analytics/event', 'POST', { event, element: 'mensaje libre' }, '', 400);
    }
  });
  await t.test('El antiguo listado de automotor lleva a los servicios y las fichas siguen accesibles', async () => {
    assert.match(await (await get('/')).text(), /id="servicios"/);
    for (const route of ['/gestoria', '/gestoria.html', '/gestoria/']) {
      for (const query of ['', '?origen=prueba&campana=auto%200km']) {
        const redirect = await get(route + query);
        assert.equal(redirect.status, 301);
        assert.equal(redirect.headers.get('location'), '/' + query + '#servicios');
      }
    }
    for (const route of [
      '/transferencia-automotor', '/informe-de-dominio', '/denuncia-de-venta',
      '/cedula-y-titulo-automotor', '/inscripcion-0km', '/prendas-y-tramites-registrales',
      '/asesoramiento-automotor', '/cotizar-transferencia', '/gestoria-inmobiliaria'
    ]) {
      assert.equal((await get(route)).status, 200, route);
    }
  });
  await t.test('La dirección anterior de seguros redirige', async () => {
    for (const route of ['/liderar-seguros', '/liderar-seguros.html', '/liderar-seguros/']) {
      const redirect = await get(route + '?origen=prueba');
      assert.equal(redirect.status, 301);
      assert.equal(redirect.headers.get('location'), '/seguros?origen=prueba');
    }
    assert.equal((await get('/seguros')).status, 200);
  });

  await t.test('Sin sesión se deniega el acceso a la bandeja y al código privado', async () => {
    for (const route of ['/private/inbox.js', '/private/daily-report.js', '/private/requests.js', '/tests/servidor.test.js']) {
      assert.equal((await get(route)).status, 404);
    }
    await api('/api/admin/inbox', 'GET', undefined, '', 401);
    await api('/api/admin/daily-report', 'GET', undefined, '', 401);
    await api('/api/admin/daily-report/social', 'PUT', {}, '', 401);
    await api('/api/admin/inbox/search', 'POST', {}, '', 401);
    await api('/api/admin/inbox/contact/1', 'GET', undefined, '', 401);
    await api('/api/admin/inbox/contact/1', 'PUT', {}, '', 401);
    await api('/api/auth/login', 'POST', { ...credentials, password: 'incorrecta' }, '', 401);
  });

  for (const [route, field, contents, changed] of [
    ['/api/contact/messages', 'messageId',
      { nombre: 'Persona ficticia', correo: 'prueba@example.org', mensaje: 'Consulta ficticia' },
      { mensaje: 'Otro mensaje' }],
    ['/api/transferencia/quote', 'quoteId',
      { clientWhatsapp: '5491100000000', typeLabel: 'Auto', price: 250000 },
      { price: 350000 }]
  ]) {
    await t.test('Alta, reintento y conflicto en ' + route, async () => {
      const body = { requestId: randomUUID(), ...contents, campaign: 'tiktok_transferencias' };
      const first = await api(route, 'POST', body);
      assert.equal(first.data.ok, true);
      assert.equal(first.data.duplicate, false);
      assert.ok(first.data[field] > 0);
      const retry = await api(route, 'POST', { ...body, campaign: 'facebook_seguros' });
      assert.equal(retry.data.duplicate, true);
      assert.equal(retry.data[field], first.data[field]);
      await api(route, 'POST', { ...body, ...changed }, '', 409);
    });
  }

  await t.test('El reintento de un arrepentimiento conserva el código original', async () => {
    const body = {
      requestId: randomUUID(), fullName: 'Persona ficticia', contactEmail: 'prueba@example.org',
      serviceName: 'Servicio de prueba', contractDate: '2025-01-15', acceptedPrivacy: true
    };
    const first = await api('/api/consumer/withdrawals', 'POST', body, '', 201);
    const retry = await api('/api/consumer/withdrawals', 'POST', body);
    assert.ok(first.data.request.code);
    assert.equal(retry.data.request.code, first.data.request.code);
    assert.equal(retry.data.duplicate, true);
  });

  await t.test('Los fallos de aviso conservan el contacto y el seguimiento requiere sesión vigente', async t => {
    const login = await api('/api/auth/login', 'POST', credentials);
    assert.match(login.headers.get('set-cookie'), /HttpOnly/i);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const list = await api('/api/admin/inbox', 'GET', undefined, cookie);
    assert.match(list.headers.get('cache-control'), /no-store/);
    assert.equal(list.data.total, 3);
    assert.equal(list.data.metrics.inquiries, 2);
    const failed = await api('/api/admin/inbox/search', 'POST', { delivery: 'failed' }, cookie);
    assert.deepEqual(failed.data.items.map(row => row.source).sort(), ['contact', 'transfer']);
    const contact = failed.data.items.find(row => row.source === 'contact');
    assert.equal(contact.email, 'prueba@example.org');
    const route = '/api/admin/inbox/contact/' + contact.id;
    const { data: { item } } = await api(route, 'GET', undefined, cookie);
    const update = { notes: 'Seguimiento de prueba', status: 'hired', version: item.version };
    await api(route, 'PUT', update, cookie);
    await api(route, 'PUT', update, cookie, 409);
    const updated = await api('/api/admin/inbox', 'GET', undefined, cookie);
    assert.equal(updated.data.metrics.hired, 1);
    await t.test('Informe privado, atribución sin duplicar, fechas y carga manual', async () => {
      const endpoint = '/api/admin/daily-report';
      for (const body of [
        { event:'button_click', element:'nombre-libre' },
        { event:'otro', element:'texto' },
        { event:'calendar_booking', element:'calendly', page:'/gracias-reserva' }
      ]) await api('/api/analytics/event', 'POST', body, '', 400);
      await api('/api/analytics/event', 'POST', { event:'button_click', element:'enviar-contacto', page:'/?correo=secreto' });
      await api('/api/analytics/event', 'POST', { event:'calendar_booking', element:'calendly', page:'/agendar-cita' });
      await api('/api/analytics/event', 'POST', { event:'campaign_entry', element:'tiktok_transferencias' });
      await api('/api/analytics/event', 'POST', { event:'whatsapp_intent', element:'general', campaign:'tiktok_transferencias' });
      const yesterday = await api(endpoint, 'GET', undefined, cookie);
      assert.match(yesterday.headers.get('cache-control'), /no-store/);
      const date = yesterday.data.today;
      assert.ok(yesterday.data.date < date);
      const { data } = await api(endpoint + '?date=' + date, 'GET', undefined, cookie);
      assert.equal(data.metrics.inquiries, 2);
      assert.equal(data.metrics.hired, 1);
      assert.equal(data.metrics.pending, 1);
      assert.equal(data.metrics.bookings, 1);
      assert.equal(data.metrics.whatsapp, 2);
      assert.equal(data.partial, true);
      assert.deepEqual(data.buttons, [{ page:'/', element:'enviar-contacto', total:1 }]);
      assert.deepEqual(data.campaigns[0], { campaign:'tiktok_transferencias', entries:1, inquiries:2, whatsapp:1, hired:1 });
      assert.doesNotMatch(JSON.stringify(data), /prueba@|Persona ficticia|secreto|5491100|Seguimiento de prueba|facebook_seguros/);
      const values = { date, network:'instagram', source:'api', views:1500, reach:90, interactions:0, followers:null, messages:1 };
      const saved = await api(endpoint + '/social', 'PUT', values, cookie);
      assert.equal(saved.data.social[0].source, 'manual');
      assert.equal(saved.data.social[0].interactions, 0);
      assert.equal(saved.data.social[1].views, null);
      for (const patch of [{date:'2020-12-01'}, {network:'__proto__'}, {views:-1}, {reach:'hola'}, {messages:1.5}]) {
        await api(endpoint + '/social', 'PUT', { ...values, ...patch }, cookie, 400);
      }
      await api(endpoint + '?date=sin-fecha', 'GET', undefined, cookie, 400);
    });
    await api('/api/auth/logout', 'POST', {}, cookie);
    await api(route, 'GET', undefined, cookie, 401);
  });
});
