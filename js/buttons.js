// El navegador clasifica el control y la API valida el mismo catálogo.
// Ningún rótulo, valor de formulario, parámetro de enlace o ID de cliente se envía.
(() => {
  'use strict';
  const controls = new Map([
    ['.nav-toggle', 'menu-movil'],
    ['[data-nav-section="gestoria"]', 'menu-automotor'],
    ['[data-nav-section="gestoria-inmobiliaria"]', 'menu-inmobiliaria'],
    ['[data-service-modal-trigger="gestoria"]', 'pie-menu-automotor'],
    ['[data-service-modal-trigger="gestoria-inmobiliaria"]', 'pie-menu-inmobiliaria'],
    ['[data-home-service-modal-close]', 'cerrar-servicios'],
    ['[data-payment-toggle]', 'medios-de-pago'],
    ['[data-quienes-read-more]', 'leer-mas'],
    ['[data-domain-consultation-open]', 'abrir-consulta-dominio'],
    ['[data-domain-consultation-close]', 'cerrar-consulta-dominio'],
    ['[data-domain-consultation-form] button', 'consultar-dominio'],
    ['[data-transfer-calculator-toggle]', 'mostrar-cotizador'],
    ['#transferencia-submit-btn', 'enviar-transferencia'],
    ['#quote-retry', 'reintentar-transferencia'],
    ['#seguro-consulta-submit', 'consultar-seguro'],
    ['input[name="vehicleType"]', 'elegir-vehiculo'],
    ['input[name="misionesResidence"]', 'elegir-jurisdiccion'],
    ['input[name="companies"]', 'elegir-aseguradora'],
    ['#contact-form button', 'enviar-contacto'],
    ['#withdrawal-form button', 'enviar-arrepentimiento'],
    ['[data-property-tab="venta"]', 'filtrar-venta'],
    ['[data-property-tab="alquiler"]', 'filtrar-alquiler'],
    ['[data-property-tab]', 'ver-todos-inmuebles'],
    ['[data-thumb-image]', 'foto-auto'],
    ['.quote-guide summary', 'guia-cotizador'],
    ['.home-faq details:nth-of-type(1) summary', 'pregunta-requisitos'],
    ['.home-faq details:nth-of-type(2) summary', 'pregunta-importe'],
    ['.home-faq details:nth-of-type(3) summary', 'pregunta-seguros'],
    ['.home-faq details:nth-of-type(4) summary', 'pregunta-asesoramiento'],
    ['.home-faq details:nth-of-type(5) summary', 'pregunta-ubicacion'],
    ['summary', 'desplegar-detalle']
  ]);
  const specialLinks = new Map([
    ['.home-area[data-service-modal-trigger="gestoria"]', 'abrir-tramites-automotor'],
    ['.nav-logo', 'logo-inicio'],
    ['.wa-float', 'whatsapp-flotante'],
    ['.auto-market-btn--ask', 'preguntar-auto'],
    ['#transferencia-whatsapp', 'whatsapp-cotizacion'],
    ['#seguro-consulta-status a', 'reabrir-whatsapp-seguro'],
    ['#transferencia-reset-link', 'otra-cotizacion'],
    ['.gestoria-service-backlink, [data-back-link]', 'volver'],
    ['[data-review-card]', 'ver-resena'],
    ['[data-reviews-link]', 'todas-las-resenas'],
    ['.home-review-score', 'puntaje-google'],
    ['.detail-gallery-item', 'galeria-inmueble'],
    ['.location-inline-card > a', 'mapa-imagen']
  ]);
  const zones = new Map([
    ['.navbar', 'barra'], ['.home-intro', 'portada'], ['.home-faq', 'preguntas'],
    ['.footer-grid > .footer-col:nth-child(2)', 'pie-servicios'], ['footer', 'pie'],
    ['.home-service-modal', 'menu-servicios'], ['.service-card, .home-area', 'servicios'],
    ['.contact-section', 'contacto'], ['.breadcrumb', 'ruta'], ['.page-hero', 'cabecera'],
    ['.property-card-actions', 'ficha'], ['.property-location-card', 'ubicacion'],
    ['.cta-banner', 'banda']
  ]);
  const pages = new Set([
    'gestoria', 'gestoria-inmobiliaria', 'transferencia-automotor', 'informe-de-dominio',
    'denuncia-de-venta', 'cedula-y-titulo-automotor', 'inscripcion-0km', 'prendas-y-tramites-registrales',
    'asesoramiento-automotor', 'boleto-compra-venta-inmuebles', 'contratos-de-alquiler',
    'cotizar-transferencia', 'cotizar-seguro', 'agendar-cita', 'seguros', 'mercado', 'autos',
    'inmuebles', 'terreno-lomas-de-jardin', 'titulos', 'politica-de-privacidad',
    'terminos-y-condiciones', 'defensa-del-consumidor', 'boton-arrepentimiento'
  ]);
  const anchors = new Map([
    ['#servicios', 'servicios'],
    ['#contenido', 'contenido'], ['#contacto', 'contacto'], ['#guia', 'guia'],
    ['#cotizador', 'cotizador'], ['#formulario-arrepentimiento', 'formulario-arrepentimiento']
  ]);
  const hosts = new Map([
    ['wa.me', 'whatsapp'], ['api.whatsapp.com', 'whatsapp'], ['calendly.com', 'calendly'],
    ['maps.app.goo.gl', 'mapa'], ['maps.google.com', 'mapa'], ['www.google.com', 'mapa'],
    ['www.instagram.com', 'instagram'], ['www.facebook.com', 'facebook'], ['www.tiktok.com', 'tiktok'],
    ['www.argentina.gob.ar', 'sitio-oficial']
  ]);
  const allowed = new Set([
    ...controls.values(), ...specialLinks.values(), 'otro-boton',
    'gracias-inicio', 'gracias-logo', 'gracias-agenda', 'gracias-mapa', 'gracias-whatsapp', 'gracias-detalle'
  ]);
  for (const zone of [...zones.values(), 'ir']) {
    for (const name of [...pages, ...anchors.values(), ...hosts.values(), 'inicio', 'correo', 'telefono', 'otro-enlace']) {
      allowed.add(zone + '-' + name);
    }
  }

  function destination(href) {
    let url;
    try { url = new URL(href); } catch { return 'otro-enlace'; }
    if (url.protocol === 'mailto:') return 'correo';
    if (url.protocol === 'tel:') return 'telefono';
    if (url.origin !== location.origin) return hosts.get(url.hostname) || 'otro-enlace';
    if (anchors.has(url.hash)) return anchors.get(url.hash);
    const page = url.pathname.slice(1).replace(/\.html$/, '');
    if (!page || page === 'index') return 'inicio';
    return pages.has(page) ? page : 'otro-enlace';
  }

  function match(target, rules) {
    for (const [selector, name] of rules) if (target.matches(selector)) return name;
  }

  function describe(target) {
    if (!target.matches('a[href], area[href]')) {
      return { element: match(target, controls) || 'otro-boton' };
    }
    const link = destination(target.href);
    const special = match(target, specialLinks);
    if (special) return { element: special, link };
    for (const [selector, zone] of zones) {
      if (target.closest(selector)) return { element: zone + '-' + link, link };
    }
    return { element: 'ir-' + link, link };
  }

  const catalog = { describe, isButton: slug => allowed.has(slug) };
  if (typeof module !== 'undefined' && module.exports) module.exports = catalog;
  else window.gestoriaButtons = catalog;
})();
