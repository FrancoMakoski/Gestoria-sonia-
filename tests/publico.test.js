'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const active = file => read(file).replace(/<!--[\s\S]*?-->/g, '');

test('Todos los enlaces y recursos internos del HTML existen y los metadatos son JSON válido', () => {
  const domain = 'https://gestoriasonia.ar';
  for (const file of fs.readdirSync(root).filter(name => name.endsWith('.html') && !name.startsWith('review_'))) {
    const source = active(file);
    for (const match of source.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi)) {
      assert.doesNotThrow(() => JSON.parse(match[1]), file);
    }
    for (const match of source.matchAll(/<(?:a|link|img|script|source|video)\b[^>]*?\s(?:href|src|poster)=["']([^"']*)["']/gi)) {
      const url = new URL(match[1], domain + '/' + file);
      if (url.origin !== domain) continue;
      const relative = decodeURIComponent(url.pathname.slice(1)) || 'index.html';
      const target = path.extname(relative) ? relative : relative + '.html';
      assert.ok(fs.existsSync(path.join(root, target)), file + ' → ' + target);
    }
  }
});

test('Las fichas distinguen los plazos de las motos y la reinscripción antes de la caducidad', () => {
  const initial = active('inscripcion-0km.html');
  assert.match(initial, /moto es de uso particular[^<]*12 meses del patentamiento/i);
  assert.match(initial, /moto es de uso comercial[^<]*6 meses del patentamiento/i);
  assert.doesNotMatch(initial, /RTO para motos[^<]*3 a/i);
  const pledge = active('prendas-y-tramites-registrales.html');
  assert.match(pledge, /vigencia máxima de 5 años desde su inscripción/i);
  assert.match(pledge, /reinscripción[^<]+antes de que venza/i);
  assert.doesNotMatch(pledge, /Luego de ese plazo, pueden reinscribirse/i);
});

test('Automotor ofrece siete trámites directos y las fichas vuelven a los servicios del inicio', () => {
  const home = active('index.html');
  assert.equal(fs.existsSync(path.join(root, 'gestoria.html')), false);
  assert.doesNotMatch(home, /Todos los trámites del automotor|href="gestoria"/i);
  assert.match(home, /id="servicios"/);
  assert.match(home, /class="home-area" data-service-modal-trigger="gestoria"/);
  const menu = home.split('data-nav-section="gestoria"')[1].split('</ul>')[0];
  const links = Array.from(menu.matchAll(/<a href="([^"]+)"/g), m => m[1]);
  assert.deepEqual(links, [
    'transferencia-automotor', 'informe-de-dominio', 'denuncia-de-venta',
    'cedula-y-titulo-automotor', 'inscripcion-0km', 'prendas-y-tramites-registrales',
    'asesoramiento-automotor'
  ]);
  for (const slug of links) {
    const page = active(slug + '.html');
    assert.match(page, /href="\/#servicios" class="gestoria-service-backlink"/, slug);
    assert.match(page, /data-service-home="\/#servicios"/, slug);
    assert.doesNotMatch(page, /gestoriasonia\.ar\/gestoria"/, slug);
  }
  for (const url of ['cotizar-transferencia', 'cotizar-seguro', 'agendar-cita', 'cotizar-transferencia#guia']) {
    assert.ok(home.includes('href="' + url + '"'), url);
  }
});

test('La portada, la reserva y la ficha distinguen la llamada gratis del asesoramiento posterior', () => {
  for (const file of ['index.html', 'agendar-cita.html', 'asesoramiento-automotor.html']) {
    const body = active(file).split(/<body\b[^>]*>/i)[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    assert.match(body, /llamada inicial.{0,50}(gratis|gratuita)/i, file);
    assert.match(body, /asesoramiento posterior.{0,20}\$20\.000/i, file);
  }
});

test('Las tarjetas de servicios siguen siendo enlaces completos, sin filas ni flechas adicionales', () => {
  const home = active('index.html');
  const services = [...home.matchAll(/<a href="([^"]+)" class="home-area"[^>]*>([\s\S]*?)<\/a>/g)];
  assert.deepEqual(services.map(match => match[1]), ['transferencia-automotor', 'gestoria-inmobiliaria', 'seguros', 'mercado']);
  for (const [, url, content] of services) {
    assert.match(content, /<h3>[^<]+<\/h3>/, url);
    assert.doesNotMatch(content, /<span|<svg|→/, url);
  }
  assert.doesNotMatch(home, /→|data-review-(next|prev)/);
  assert.doesNotMatch(read('css/styles.css'), /\.home-(?:area span|more)::after/);
});

test('Las cinco opiniones con texto tienen enlaces distintos y funcionan sin Google Places ni JavaScript', () => {
  const home = active('index.html');
  const section = home.split('<section id="opiniones"')[1].split('</section>')[0];
  const links = [...section.matchAll(/<a [^>]*href="(https:\/\/maps\.app\.goo\.gl\/\w+)"[^>]*data-review-card>([\s\S]*?)<\/a>/g)];
  assert.equal(links.length, 5);
  assert.equal(new Set(links.map(match => match[1])).size, links.length);
  for (const [markup, , content] of links) {
    assert.match(markup, /target="_blank" rel="noopener noreferrer"/);
    assert.match(content, /class="review-author">[^<]+</);
    assert.match(content, /<q>[^<]+<\/q>/);
    assert.match(content, /aria-label="[1-5] de 5 estrellas"/);
  }
  assert.match(section, /google\.com\/maps\/place\/[^"]+!9m1!1b1[^"]*"[^>]+data-reviews-link/);
  assert.match(section, /data-reviews-date>[^<]*<time datetime="\d{4}-\d{2}-\d{2}"/);
});

test('Las etiquetas de campaña se cuentan una vez por sesión y no incluyen texto del visitante', async () => {
  const analytics = read('js/site.js');
  const source = analytics.slice(analytics.indexOf('function trackCampaignEntry()'), analytics.indexOf('function initAnalyticsTracking()'));
  const store = new Map();
  const clicks = [];
  const context = vm.createContext({
    location: { pathname: '/cotizar-transferencia', search: '?utm_source=instagram&utm_campaign=transferencias&email=privado' },
    URLSearchParams, sessionStorage: {
      getItem: key => store.get(key), setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key)
    },
    fetch: async (url, opts) => { clicks.push(JSON.parse(opts.body)); return { ok: true }; }
  });
  vm.runInContext(source, context);
  context.trackCampaignEntry();
  context.trackCampaignEntry();
  context.location.search = '?utm_source=texto-libre&utm_campaign=seguros';
  context.trackCampaignEntry();
  assert.deepEqual(clicks, [{ event: 'campaign_entry', element: 'instagram_transferencias', page: '/cotizar-transferencia' }]);
});
