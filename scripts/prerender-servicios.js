/**
 * Prerender de las paginas de servicio.
 *
 * POR QUE EXISTE
 * --------------
 * Las paginas de servicio (transferencia-automotor, informe-de-dominio, etc.) se
 * enviaban como un cascaron vacio: todo el contenido -incluido el <h1>- lo inyectaba
 * js/site.js en el navegador (initGestoriaServicePage -> mount.innerHTML). Google
 * renderiza JS, pero lo hace en una segunda pasada y con retraso; Bing, los previews
 * de WhatsApp/Facebook y los crawlers sin JS ven una pagina en blanco. Como son las
 * paginas de mayor intencion comercial del sitio, el contenido tiene que viajar ya
 * en el HTML.
 *
 * COMO FUNCIONA
 * -------------
 * En vez de duplicar los textos (que se desincronizarian), se carga js/site.js dentro
 * de un sandbox de node:vm con stubs minimos de DOM y se llaman sus MISMAS funciones
 * de render en build-time. La unica fuente de verdad sigue siendo GESTORIA_SERVICE_DETAILS.
 * Cero dependencias npm: solo modulos core (fs, path, vm, node:sqlite).
 *
 * DOS TRAMPAS QUE ESTE MODULO RESUELVE
 * ------------------------------------
 * 1. site.js decodifica entidades HTML con document.createElement('textarea').
 *    Con un stub ingenuo eso devuelve undefined EN SILENCIO (no lanza error) y genera
 *    <title>/meta description corruptos. Por eso el textarea falso de aca abajo
 *    implementa una decodificacion real de entidades.
 * 2. El contenido depende del backend: /api/services marca servicios como enabled=0
 *    desde el panel admin, y el JS borra el contenido si esta desactivado. Si se
 *    prerenderizara sin mirar ese estado, un servicio dado de baja quedaria publicado
 *    en el HTML estatico. Por eso se consulta la base en build-time y los servicios
 *    desactivados NO se prerenderizan.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT_DIR = path.resolve(__dirname, '..');
const SITE_JS_PATH = path.join(ROOT_DIR, 'js', 'site.js');
const DB_PATH = path.join(ROOT_DIR, 'data', 'gestoria-sonia.db');

// Marcadores que delimitan el contenido generado, para que sync-seo.js pueda
// regenerarlo sin destruirlo y para que quede obvio que no se edita a mano.
const CONTENT_START = '<!-- SERVICE-CONTENT:START (generado por scripts/prerender-servicios.js - no editar a mano) -->';
const CONTENT_END = '<!-- SERVICE-CONTENT:END -->';

// ---------------------------------------------------------------------------
// Decodificacion real de entidades HTML
// ---------------------------------------------------------------------------

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  iexcl: '¡', cent: '¢', pound: '£', curren: '¤', yen: '¥', sect: '§',
  copy: '©', ordf: 'ª', laquo: '«', reg: '®', deg: '°', plusmn: '±',
  sup2: '²', sup3: '³', micro: 'µ', para: '¶', middot: '·', ordm: 'º',
  raquo: '»', frac14: '¼', frac12: '½', frac34: '¾', iquest: '¿',
  Agrave: 'À', Aacute: 'Á', Acirc: 'Â', Atilde: 'Ã', Auml: 'Ä', Aring: 'Å',
  AElig: 'Æ', Ccedil: 'Ç', Egrave: 'È', Eacute: 'É', Ecirc: 'Ê', Euml: 'Ë',
  Igrave: 'Ì', Iacute: 'Í', Icirc: 'Î', Iuml: 'Ï', Ntilde: 'Ñ',
  Ograve: 'Ò', Oacute: 'Ó', Ocirc: 'Ô', Otilde: 'Õ', Ouml: 'Ö',
  Ugrave: 'Ù', Uacute: 'Ú', Ucirc: 'Û', Uuml: 'Ü', Yacute: 'Ý',
  agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä', aring: 'å',
  aelig: 'æ', ccedil: 'ç', egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë',
  igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï', ntilde: 'ñ',
  ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ', ouml: 'ö',
  ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü', yacute: 'ý', yuml: 'ÿ',
  euro: '€', hellip: '…', ndash: '–', mdash: '—',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  bull: '•', trade: '™', times: '×', divide: '÷',
};

function decodeEntities(value) {
  if (value == null) return '';
  return String(value).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body) => {
    if (body[0] === '#') {
      const codePoint = body[1] === 'x' || body[1] === 'X'
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return match;
      try {
        return String.fromCodePoint(codePoint);
      } catch {
        return match;
      }
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, body)
      ? NAMED_ENTITIES[body]
      : match;
  });
}

// ---------------------------------------------------------------------------
// Sandbox: se carga js/site.js con stubs de DOM, sin disparar DOMContentLoaded
// ---------------------------------------------------------------------------

function crearElementoFalso(tagName) {
  const el = {
    tagName: String(tagName || '').toUpperCase(),
    dataset: {},
    style: {},
    children: [],
    hidden: false,
    _innerHTML: '',
    value: '',
    textContent: '',
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, removeEventListener() {},
    setAttribute() {}, getAttribute() { return null; }, removeAttribute() {},
    appendChild(child) { return child; }, append() {}, prepend() {}, remove() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    closest() { return null; },
  };

  // Clave: replicar el comportamiento real del navegador para
  // `textarea.innerHTML = x; textarea.value` -> decodifica entidades.
  // Sin esto, decodeHtmlEntities() devuelve undefined en silencio.
  Object.defineProperty(el, 'innerHTML', {
    get() { return el._innerHTML; },
    set(v) {
      el._innerHTML = String(v ?? '');
      el.value = decodeEntities(el._innerHTML);
      el.textContent = el.value;
    },
  });

  return el;
}

function crearDocumentoFalso() {
  const doc = {
    listeners: [],
    // Se registra pero NUNCA se dispara: asi el codigo de init*() no corre
    // y solo quedan disponibles las funciones puras de render.
    addEventListener(evento, cb) { doc.listeners.push({ evento, cb }); },
    removeEventListener() {},
    createElement(tag) { return crearElementoFalso(tag); },
    createTextNode() { return crearElementoFalso('#text'); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getElementById() { return null; },
    getElementsByTagName() { return []; },
    body: crearElementoFalso('body'),
    head: crearElementoFalso('head'),
    documentElement: crearElementoFalso('html'),
    title: '',
    referrer: '',
    readyState: 'loading',
  };
  return doc;
}

function crearVentanaFalsa() {
  return {
    location: {
      pathname: '/', search: '', hash: '',
      href: 'https://gestoriasonia.ar/', origin: 'https://gestoriasonia.ar',
      replace() {}, assign() {}, reload() {},
    },
    addEventListener() {}, removeEventListener() {},
    matchMedia() { return { matches: false, addEventListener() {}, addListener() {} }; },
    requestAnimationFrame() { return 0; },
    cancelAnimationFrame() {},
    setTimeout, clearTimeout, setInterval, clearInterval,
    innerHeight: 900, innerWidth: 1280, scrollY: 0, devicePixelRatio: 1,
    open() {}, scrollTo() {},
    history: { length: 1, back() {}, pushState() {}, replaceState() {} },
    sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
  };
}

// Simbolos que necesitamos sacar del scope lexico de site.js.
// Los `const`/`function` de nivel superior no quedan en el objeto global del
// sandbox, asi que se appendea una linea que los expone explicitamente.
const SIMBOLOS_EXPORTADOS = [
  'GESTORIA_SERVICE_DETAILS',
  'SERVICE_PAGE_METADATA',
  'getResolvedService',
  'renderGestoriaServiceDetail',
  'decodeHtmlEntities',
];

let sandboxCache = null;

function cargarSandbox() {
  if (sandboxCache) return sandboxCache;

  const codigoOriginal = fs.readFileSync(SITE_JS_PATH, 'utf8');
  const lineaExport = `\n;globalThis.__PRERENDER_EXPORTS__ = { ${SIMBOLOS_EXPORTADOS.join(', ')} };\n`;

  const documento = crearDocumentoFalso();
  const ventana = crearVentanaFalsa();

  const contexto = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    document: documento,
    window: ventana,
    navigator: { userAgent: 'prerender-build', language: 'es-AR' },
    location: ventana.location,
    localStorage: ventana.localStorage,
    sessionStorage: ventana.sessionStorage,
    URLSearchParams,
    URL,
    setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: ventana.requestAnimationFrame,
    // fetch queda indefinido a proposito: si algun render intentara pegarle al
    // backend en build-time, queremos que falle ruidosamente y no en silencio.
    fetch: undefined,
  };
  contexto.globalThis = contexto;
  contexto.self = contexto;

  vm.createContext(contexto);
  try {
    vm.runInContext(codigoOriginal + lineaExport, contexto, {
      filename: 'site.js',
      timeout: 15000,
    });
  } catch (error) {
    // Sin esto, un error de tipeo en site.js sale como un stack trace de node:vm
    // que no le dice nada a quien mantiene el sitio.
    const linea = error?.stack?.match(/site\.js:(\d+)/)?.[1];
    throw new Error(
      `No se pudo leer js/site.js${linea ? ` (problema cerca de la linea ${linea})` : ''}.\n` +
      `  Detalle: ${error.message}\n` +
      `  Suele ser un error de tipeo. Para ubicarlo: node --check js/site.js`
    );
  }

  const exportados = contexto.__PRERENDER_EXPORTS__;
  if (!exportados || typeof exportados.renderGestoriaServiceDetail !== 'function') {
    throw new Error(
      'prerender: no se pudieron extraer las funciones de render de js/site.js. ' +
      'Es probable que hayan cambiado de nombre; revisa SIMBOLOS_EXPORTADOS.'
    );
  }

  // Comprobacion de humo: si la decodificacion de entidades se rompe, el <title>
  // y la meta description se generan corruptos SIN lanzar error. Mejor abortar aca.
  const prueba = exportados.decodeHtmlEntities('tr&aacute;mite &amp; gesti&oacute;n');
  if (prueba !== 'trámite & gestión') {
    throw new Error(
      `prerender: la decodificacion de entidades no funciona en el sandbox ` +
      `(devolvio ${JSON.stringify(prueba)}). Abortando para no generar metadatos corruptos.`
    );
  }

  if (documento.listeners.length === 0) {
    throw new Error('prerender: site.js no registro DOMContentLoaded; el archivo cambio de forma inesperada.');
  }

  sandboxCache = exportados;
  return exportados;
}

// ---------------------------------------------------------------------------
// Estado activo/inactivo de cada servicio (viene del panel admin)
// ---------------------------------------------------------------------------

function obtenerServiciosDesactivados() {
  if (!fs.existsSync(DB_PATH)) {
    // Sin base local (por ejemplo en un clon limpio) no se puede saber el estado.
    // Se prerenderiza todo: es el comportamiento previo y el JS corrige en runtime.
    return { desactivados: new Set(), disponible: false };
  }

  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(DB_PATH, { readOnly: true });
    try {
      const filas = db.prepare('SELECT service_id, enabled FROM service_settings').all();
      const desactivados = new Set(
        filas.filter(f => !f.enabled).map(f => f.service_id)
      );
      return { desactivados, disponible: true };
    } finally {
      db.close();
    }
  } catch (error) {
    return { desactivados: new Set(), disponible: false, error: error.message };
  }
}

// ---------------------------------------------------------------------------
// API publica
// ---------------------------------------------------------------------------

/**
 * Devuelve el HTML del detalle de un servicio, o null si no se puede/debe generar.
 */
function prerenderServicio(serviceId, opciones = {}) {
  const { desactivados = new Set() } = opciones;

  if (desactivados.has(serviceId)) return null;

  const { getResolvedService, renderGestoriaServiceDetail } = cargarSandbox();
  const servicio = getResolvedService(serviceId);
  if (!servicio) return null;

  const html = renderGestoriaServiceDetail(servicio);
  if (!html || !/<h1[\s>]/i.test(html)) {
    throw new Error(`prerender: el HTML generado para "${serviceId}" no contiene un <h1>.`);
  }
  return html;
}

function listarServiciosDisponibles() {
  const { GESTORIA_SERVICE_DETAILS } = cargarSandbox();
  return Object.keys(GESTORIA_SERVICE_DETAILS);
}

/**
 * Compara el HTML prerenderizado que hay en disco contra el que se generaria ahora.
 *
 * Sirve para detectar el caso silencioso: alguien edita los textos de un servicio en
 * js/site.js y se olvida de correr "npm run seo", con lo cual el HTML que ve Google
 * queda viejo aunque el sitio se vea bien en el navegador (el JS lo pisa en runtime).
 *
 * Devuelve { desactualizadas: [...], revisadas: n }.
 */
function verificarFrescura(paginasPorServicio) {
  const { desactivados } = obtenerServiciosDesactivados();
  const desactualizadas = [];
  let revisadas = 0;

  // cache-bust.js corre DESPUES de sync-seo.js y le agrega ?v=<fecha> a las
  // imagenes que estan dentro del contenido prerenderizado. Eso no es un cambio
  // de texto, asi que hay que ignorarlo o la comparacion daria siempre distinto.
  const normalizar = html => html
    .replace(/(\.(?:png|jpe?g|webp|svg|gif|ico))\?v=[0-9a-zA-Z.-]+/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  for (const [archivo, serviceId] of Object.entries(paginasPorServicio)) {
    const ruta = path.join(ROOT_DIR, archivo);
    if (!fs.existsSync(ruta)) {
      desactualizadas.push({ archivo, motivo: 'el archivo no existe' });
      continue;
    }

    const html = fs.readFileSync(ruta, 'utf8');
    const i = html.indexOf(CONTENT_START);
    const j = html.indexOf(CONTENT_END);
    const esperado = prerenderServicio(serviceId, { desactivados });

    if (i < 0 || j < 0) {
      // Sin marcadores: solo es un problema si el servicio deberia estar publicado.
      if (esperado) desactualizadas.push({ archivo, motivo: 'no tiene contenido prerenderizado' });
      revisadas += 1;
      continue;
    }

    const enDisco = html.slice(i + CONTENT_START.length, j).trim();
    revisadas += 1;

    if (!esperado) {
      desactualizadas.push({ archivo, motivo: 'el servicio esta desactivado pero su contenido sigue publicado' });
    } else if (normalizar(enDisco) !== normalizar(esperado)) {
      desactualizadas.push({ archivo, motivo: 'los textos de js/site.js cambiaron' });
    }
  }

  return { desactualizadas, revisadas };
}

module.exports = {
  prerenderServicio,
  listarServiciosDisponibles,
  obtenerServiciosDesactivados,
  verificarFrescura,
  decodeEntities,
  CONTENT_START,
  CONTENT_END,
};
