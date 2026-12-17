const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { URL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');
const { campaignOf } = require('./private/campaigns');
const { isButton } = require('./js/buttons');
const publicPages = new Set(fs.readdirSync(__dirname)
  .filter(name => /^[a-z0-9-]+\.html$/.test(name) && name !== 'admin.html')
  .map(name => '/' + name.slice(0, -5)));
function analyticsPage(value) {
  const page = readString(value).split(/[?#]/)[0].replace(/\/$|\.html$/, '');
  if (!page || page === '/index') return '/';
  return publicPages.has(page) ? page : '/otra';
}

// Carga .env local si existe (solo en desarrollo, Hostinger usa sus propias env vars)
try {
  const envFile = path.join(__dirname, '.env');
  if (process.env.NODE_ENV !== 'test' && fs.existsSync(envFile)) {
    const lines = fs.readFileSync(envFile, 'utf8').split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim();
      if (key && !(key in process.env)) process.env[key] = val;
    }
  }
} catch {}

const ROOT_DIR = __dirname;
const TEST_MODE = process.env.NODE_ENV === 'test';
const DATA_DIR = TEST_MODE && process.env.GS_TEST_DIR ? path.resolve(process.env.GS_TEST_DIR) : path.join(ROOT_DIR, 'data');
if (TEST_MODE && DATA_DIR === path.join(ROOT_DIR, 'data')) throw new Error('Las pruebas requieren almacenamiento aislado.');
const DB_PATH = path.join(DATA_DIR, 'gestoria-sonia.db');
const UPLOADS_DIR = TEST_MODE ? path.join(DATA_DIR, 'uploads') : path.join(ROOT_DIR, 'uploads');
const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const COOKIE_NAME = 'gs_admin_session';
const GOOGLE_PLACES_API_KEY = process.env.GOOGLE_PLACES_API_KEY || '';
const GOOGLE_PLACE_ID = process.env.GOOGLE_PLACE_ID || '';
const GOOGLE_REVIEWS_URL = process.env.GOOGLE_REVIEWS_URL || 'https://maps.app.goo.gl/nKTV4h44HSK61qzRA';

const GMAIL_CLIENT_ID = process.env.GMAIL_CLIENT_ID || '';
const GMAIL_CLIENT_SECRET = process.env.GMAIL_CLIENT_SECRET || '';
const GMAIL_REFRESH_TOKEN = process.env.GMAIL_REFRESH_TOKEN || '';
const GMAIL_FROM_EMAIL = process.env.GMAIL_FROM_EMAIL || 'francomakoski4@gmail.com';
const GMAIL_TO_EMAIL = process.env.GMAIL_TO_EMAIL || 'francomakoski4@gmail.com';

// Cache de prepared statements (se usa desde el arranque, por eso va declarado arriba).
const statementCache = new Map();
// Retencion de datos de analytics (dias).
const RETENTION_DAYS_ANALYTICS = 90;

// Cache de reseñas en memoria (se renueva cada 24 horas)
const reviewsCache = { data: null, expiresAt: 0 };
const REVIEWS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

// Cache de geolocalización por IP (evita llamadas repetidas a ip-api.com)
const geoCache = new Map(); // ip -> datos de ubicacion y proveedor
const GEO_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 días
const SESSION_DAYS = 30;
const MAX_BODY_SIZE = 30 * 1024 * 1024;
const DEFAULT_ADMIN_USER = process.env.ADMIN_USERNAME || 'admin';

// Rate limiting — protección contra fuerza bruta en el login
const loginAttempts = new Map(); // ip -> { count, resetAt }
const LOGIN_MAX_ATTEMPTS = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 minutos

// Rate limiting genérico para endpoints públicos de escritura (anti-spam/abuso).
const publicWriteAttempts = new Map(); // "ruta:ip" -> { count, resetAt }

function checkRateLimit(key, maxAttempts, windowMs) {
  const now = Date.now();
  const record = publicWriteAttempts.get(key) || { count: 0, resetAt: now + windowMs };
  if (now > record.resetAt) { record.count = 0; record.resetAt = now + windowMs; }
  record.count++;
  publicWriteAttempts.set(key, record);
  if (record.count > maxAttempts) {
    const waitMin = Math.ceil((record.resetAt - now) / 60000);
    throw createHttpError(429, `Demasiadas solicitudes. Esperá ${waitMin} minuto(s).`, true);
  }
}

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.mp4': 'video/mp4',
  '.vtt': 'text/vtt; charset=utf-8'
};

const AUTO_SEEDS = [
  {
    title: 'Volkswagen Saveiro 1.9 SD',
    brand: 'Volkswagen',
    model: 'Saveiro',
    version: '1.9 SD',
    year: 2007,
    km: null,
    price: '$ 9.000.000',
    currency: 'ARS',
    vehicleType: 'pickup',
    fuel: 'Diesel',
    transmission: 'Manual',
    color: 'Plata',
    doors: 2,
    engine: '1.9',
    steering: 'Hidraulica',
    traction: 'Delantera',
    cabin: 'Simple',
    status: 'venta',
    location: 'Jardin America, Misiones',
    description:
      'Saveiro diesel 1.9 modelo 2007. Motor funcionando, papeles al dia y detalles visibles en chapa. El precio es charlable y la publicacion corresponde a una unidad real disponible hoy.',
    coverImage: 'img/autos/saveiro/saveiro-06.jpg',
    galleryImages: [
      'img/autos/saveiro/saveiro-06.jpg',
      'img/autos/saveiro/saveiro-04.jpg',
      'img/autos/saveiro/saveiro-02.jpg',
      'img/autos/saveiro/saveiro-03.jpg',
      'img/autos/saveiro/saveiro-05.jpg',
      'img/autos/saveiro/saveiro-01.jpg'
    ],
    highlights: ['Papeles al dia', 'Vende el titular', 'Motor funcionando', 'Detalles en chapa'],
    featured: true
  }
];

const PROPERTY_SEEDS = [
  {
    title: 'Terreno en esquina en Lomas de Jardin',
    location: 'Barrio Lomas de Jardin, Jardin America',
    propertyType: 'lote',
    operation: 'venta',
    status: 'venta',
    price: 'USD 20.000',
    currency: 'USD',
    bedrooms: null,
    bathrooms: null,
    areaM2: null,
    landAreaM2: 603.5,
    dimensions: '17 x 35,5 m',
    corner: true,
    access: 'Empedrado',
    infrastructure: 'Cordon cuneta en ambos lados',
    mapUrl:
      'https://www.google.com/maps/place/27%C2%B002%2742.3%22S+55%C2%B013%2709.5%22W/@-27.0451687,-55.2213766,17.25z/data=!4m4!3m3!8m2!3d-27.0450821!4d-55.2192993!5m1!1e1?hl=es&entry=ttu&g_ep=EgoyMDI2MDQwNi4wIKXMDSoASAFQAw%3D%3D',
    description:
      'Terreno en esquina ubicado en Barrio Lomas de Jardin. Tiene 17 x 35,5 metros, acceso por calle empedrada, cordon cuneta en ambos frentes y una ubicacion muy comoda dentro de Jardin America.',
    coverImage: 'img/inmuebles/lomas-de-jardin/terreno-01.jpeg',
    galleryImages: [
      'img/inmuebles/lomas-de-jardin/terreno-01.jpeg',
      'img/inmuebles/lomas-de-jardin/terreno-medidas.jpeg',
      'img/inmuebles/lomas-de-jardin/ubicacion-mapa.jpeg'
    ],
    highlights: [
      'Esquina',
      '17 x 35,5 m',
      'A 6 cuadras del Hospital Nuevo',
      'A 6 cuadras de Plaza Colon'
    ],
    featured: true
  }
];

const SERVICE_SETTINGS_SEEDS = [
  { id: 'transferencias', category: 'automotor', title: 'Transferencia del automotor', sortOrder: 10 },
  { id: 'informe-dominio', category: 'automotor', title: 'Informe de dominio del automotor', sortOrder: 20 },
  { id: 'denuncia-venta', category: 'automotor', title: 'Denuncia de venta', sortOrder: 30 },
  { id: 'cedula-titulo', category: 'automotor', title: 'Cedula, titulo y duplicados', sortOrder: 40 },
  { id: 'inscripcion-0km', category: 'automotor', title: 'Inscripcion 0 km', sortOrder: 50 },
  { id: 'prendas-registrales', category: 'automotor', title: 'Prendas y tramites registrales', sortOrder: 60 },
  { id: 'asesoramiento', category: 'automotor', title: 'Asesoramiento personalizado', sortOrder: 70 },
  { id: 'boleto-compra-venta', category: 'inmobiliaria', title: 'Boleto de compra venta de inmuebles', sortOrder: 10 },
  { id: 'contratos-alquiler', category: 'inmobiliaria', title: 'Contratos de alquiler', sortOrder: 20 },
  { id: 'seguros-page', category: 'paginas', title: 'Pagina completa de seguros', sortOrder: 10 },
  { id: 'mercado-page', category: 'paginas', title: 'Pagina completa de mercado', sortOrder: 20 }
];

ensureDir(DATA_DIR);
ensureDir(UPLOADS_DIR);
ensureDir(path.join(UPLOADS_DIR, 'autos'));
ensureDir(path.join(UPLOADS_DIR, 'inmuebles'));

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA busy_timeout = 3000');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');
// Con WAL, NORMAL es seguro (solo se arriesga el ultimo commit ante un crash del SO,
// no ante un crash de la app) y elimina un fsync bloqueante por cada escritura.
db.exec('PRAGMA synchronous = NORMAL;');

initDatabase();
migrateDatabase();
const requests = require('./private/requests')(db, createHttpError);
const handleInbox = require('./private/inbox')({ db, requireAuth, readJsonBody, sendJson, createHttpError });
const daily = require('./private/daily-report')({ db, createHttpError, analyticsPage, preview: TEST_MODE });
createIndexes();
ensureDefaultAdmin();
seedListings();
seedServiceSettings();
cleanupOldData();
// Limpieza periodica: retencion de analytics y purga de sesiones/caches vencidas.
setInterval(cleanupOldData, 24 * 60 * 60 * 1000).unref();
const syncSocial = !TEST_MODE && require('./private/social').socialJob({ db, daily });
const deliver = !TEST_MODE && require('./private/family-report')({ db });
function withDelivery(report) {
  const saved = getRow('SELECT generated_at FROM daily_reports WHERE date=?', report.date);
  const receipt = deliver && getRow('SELECT state FROM family_receipts WHERE date=?', report.date);
  return {
    ...report, generatedAt: saved?.generated_at || null,
    delivery: deliver ? (receipt?.state || 'unsent') : 'disabled'
  };
}
// Recuperar los cierres pendientes si Passenger suspendió el proceso entre visitas.
let updating = false;
async function closeDays() {
  if (updating) return;
  updating = true;
  try {
    if (syncSocial) await syncSocial().catch(() => console.warn('[informe] Revisar conexión de redes'));
    daily.closeDays();
    if (deliver) await deliver();
  } catch (error) {
    console.error('[informe diario]', error.code || 'error');
    process.exitCode = 1;
  } finally { updating = false; }
}
if (process.argv[2] === '--informe-diario') {
  closeDays().finally(() => db.close());
  return;
}
closeDays();
setInterval(closeDays, 5 * 60 * 1000).unref();

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${PORT}`}`);
    const pathname = url.pathname;

    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }

    await serveStatic(req, res, pathname);
  } catch (error) {
    console.error(error);
    // Si ya se enviaron headers (ej. error a mitad de un stream) no podemos mandar otra respuesta.
    if (res.headersSent) {
      res.end();
      return;
    }
    sendJson(res, error.statusCode || 500, {
      error: error.expose ? error.message : 'Ocurrio un error interno en el servidor.'
    });
  }
});

// Red de seguridad: un error no capturado no debe tumbar todo el sitio.
process.on('uncaughtException', err => console.error('[uncaughtException]', err));
process.on('unhandledRejection', err => console.error('[unhandledRejection]', err));

server.listen(PORT, TEST_MODE ? '127.0.0.1' : undefined, () => {
  if (process.send) process.send({ port: server.address().port });
  console.log(`Gestoria Sonia lista en http://localhost:${PORT}`);
  console.log(`Panel administrativo: http://localhost:${PORT}/admin`);
});

function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS autos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      brand TEXT,
      model TEXT,
      version TEXT,
      year INTEGER,
      km INTEGER,
      price TEXT NOT NULL,
      currency TEXT NOT NULL,
      vehicle_type TEXT,
      fuel TEXT,
      transmission TEXT,
      color TEXT,
      doors INTEGER,
      engine TEXT,
      steering TEXT,
      traction TEXT,
      cabin TEXT,
      status TEXT NOT NULL,
      location TEXT,
      description TEXT NOT NULL,
      cover_image TEXT,
      gallery_json TEXT NOT NULL DEFAULT '[]',
      highlights_json TEXT NOT NULL DEFAULT '[]',
      featured INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS properties (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      location TEXT,
      property_type TEXT,
      operation TEXT NOT NULL,
      status TEXT NOT NULL,
      price TEXT NOT NULL,
      currency TEXT NOT NULL,
      bedrooms INTEGER,
      bathrooms INTEGER,
      area_m2 REAL,
      land_area_m2 REAL,
      dimensions TEXT,
      corner INTEGER NOT NULL DEFAULT 0,
      access TEXT,
      infrastructure TEXT,
      map_url TEXT,
      description TEXT NOT NULL,
      cover_image TEXT,
      gallery_json TEXT NOT NULL DEFAULT '[]',
      highlights_json TEXT NOT NULL DEFAULT '[]',
      featured INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS page_views (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      page TEXT NOT NULL,
      ip TEXT,
      country TEXT,
      city TEXT,
      region TEXT,
      lat REAL,
      lon REAL,
      user_agent TEXT,
      referrer TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS analytics_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_name TEXT NOT NULL,
      element TEXT,
      page TEXT,
      ip TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS email_recipients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      label TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS contact_email_recipients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      label TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS contact_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL,
      message TEXT NOT NULL,
      page_url TEXT,
      ip TEXT,
      email_delivery_status TEXT,
      email_delivery_message TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS transferencia_quotes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_whatsapp TEXT NOT NULL,
      type_label TEXT NOT NULL,
      misiones_label TEXT NOT NULL,
      price REAL NOT NULL,
      price_formatted TEXT NOT NULL,
      age_label TEXT NOT NULL,
      buyer_signature_label TEXT NOT NULL,
      include_breakdown INTEGER NOT NULL DEFAULT 0,
      service_fee_formatted TEXT,
      registry_amount_formatted TEXT,
      stamped_total_formatted TEXT,
      stamps_formatted TEXT,
      interest_formatted TEXT,
      penalty_formatted TEXT,
      total_formatted TEXT,
      registry_note TEXT,
      sellado_note TEXT,
      disclaimer TEXT,
      whatsapp_delivery_status TEXT,
      whatsapp_delivery_message TEXT,
      ip TEXT,
      raw_payload_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS consumer_withdrawal_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      contact_email TEXT,
      contact_phone TEXT,
      service_name TEXT NOT NULL,
      contract_date TEXT NOT NULL,
      details TEXT,
      origin_channel TEXT NOT NULL,
      page_url TEXT,
      status TEXT NOT NULL DEFAULT 'received',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS service_settings (
      service_id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
}

function migrateDatabase() {
  try { runStatement('ALTER TABLE page_views ADD COLUMN lat REAL'); } catch {}
  try { runStatement('ALTER TABLE page_views ADD COLUMN lon REAL'); } catch {}
}

function createIndexes() {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_page_views_created_at ON page_views(created_at);
    CREATE INDEX IF NOT EXISTS idx_page_views_page        ON page_views(page);
    CREATE INDEX IF NOT EXISTS idx_page_views_ip          ON page_views(ip);
    CREATE INDEX IF NOT EXISTS idx_page_views_country
      ON page_views(country) WHERE country IS NOT NULL AND country != '';
    CREATE INDEX IF NOT EXISTS idx_page_views_geo_round
      ON page_views(ROUND(lat, 2), ROUND(lon, 2)) WHERE lat IS NOT NULL AND lon IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_analytics_events_name_element ON analytics_events(event_name, element);
    CREATE INDEX IF NOT EXISTS idx_analytics_events_created_at   ON analytics_events(created_at);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_sessions_user_id    ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_autos_list      ON autos(featured DESC, updated_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_properties_list ON properties(featured DESC, updated_at DESC, id DESC);
  `);
}

// Retencion de datos: analytics viejos y sesiones vencidas no crecen sin limite.
function cleanupOldData() {
  try {
    const cutoff = new Date(Date.now() - RETENTION_DAYS_ANALYTICS * 24 * 60 * 60 * 1000).toISOString();
    const nowStr = nowIso();
    const rViews = runStatement('DELETE FROM page_views WHERE created_at < ?', cutoff).changes;
    const rEvents = runStatement('DELETE FROM analytics_events WHERE created_at < ?', cutoff).changes;
    const rSessions = runStatement('DELETE FROM sessions WHERE expires_at <= ?', nowStr).changes;

    // Purga de caches en memoria (evita fuga de memoria en procesos de larga duracion).
    const nowMs = Date.now();
    for (const [key, record] of loginAttempts) {
      if (nowMs > record.resetAt) loginAttempts.delete(key);
    }
    for (const [key, record] of publicWriteAttempts) {
      if (nowMs > record.resetAt) publicWriteAttempts.delete(key);
    }
    for (const [ip, geo] of geoCache) {
      if (nowMs - geo.cachedAt > GEO_CACHE_TTL_MS) geoCache.delete(ip);
    }

    if (rViews || rEvents || rSessions) {
      console.log(`[cleanup] page_views:-${rViews} analytics_events:-${rEvents} sessions:-${rSessions}`);
    }
  } catch (err) {
    console.error('[cleanup] Error:', err.message);
  }
}

function ensureDefaultAdmin() {
  const existing = getRow('SELECT id FROM users LIMIT 1');
  if (existing) return;

  // En produccion nunca arrancamos con la clave por defecto conocida: exige ADMIN_PASSWORD.
  if (IS_PRODUCTION && !process.env.ADMIN_PASSWORD) {
    throw new Error(
      'ADMIN_PASSWORD no esta definida. Configurala como variable de entorno antes de arrancar en produccion.'
    );
  }

  // Si no hay ADMIN_PASSWORD, se genera una clave aleatoria (no un literal publico adivinable).
  const generatedPassword = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
  const now = nowIso();
  const password = createPasswordHash(generatedPassword);

  runStatement(
    `
      INSERT INTO users (username, password_hash, password_salt, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `,
    DEFAULT_ADMIN_USER,
    password.hash,
    password.salt,
    now,
    now
  );

  console.log('Usuario administrador inicial creado.');
  console.log(`Usuario: ${DEFAULT_ADMIN_USER}`);
  if (process.env.ADMIN_PASSWORD) {
    console.log('Clave: definida por variable de entorno ADMIN_PASSWORD.');
  } else {
    console.log(`Clave inicial generada (guardala y cambiala desde el panel): ${generatedPassword}`);
  }
  console.log('Cambia la clave desde el panel despues del primer acceso.');
}

function seedListings() {
  const autosCount = getRow('SELECT COUNT(*) AS total FROM autos').total;
  if (!autosCount) {
    AUTO_SEEDS.forEach(seed => insertAuto(seed));
  }

  const propertiesCount = getRow('SELECT COUNT(*) AS total FROM properties').total;
  if (!propertiesCount) {
    PROPERTY_SEEDS.forEach(seed => insertProperty(seed));
  }
}

function seedServiceSettings() {
  const now = nowIso();
  SERVICE_SETTINGS_SEEDS.forEach(service => {
    const existing = getRow('SELECT service_id FROM service_settings WHERE service_id = ?', service.id);
    if (existing) {
      runStatement(
        `
          UPDATE service_settings
          SET category = ?, title = ?, sort_order = ?
          WHERE service_id = ?
        `,
        service.category,
        service.title,
        service.sortOrder,
        service.id
      );
      return;
    }

    runStatement(
      `
        INSERT INTO service_settings (
          service_id, category, title, enabled, sort_order, created_at, updated_at
        )
        VALUES (?, ?, ?, 1, ?, ?, ?)
      `,
      service.id,
      service.category,
      service.title,
      service.sortOrder,
      now,
      now
    );
  });
}
async function handleApi(req, res, url) {
  const pathname = url.pathname;

  if (pathname.startsWith('/api/admin/') || pathname.startsWith('/api/auth/')) res.setHeader('Cache-Control', 'private, no-store');
  if (pathname === '/api/admin/inbox' || pathname.startsWith('/api/admin/inbox/')) return handleInbox(req, res, url);
  if (pathname === '/api/admin/daily-report' || pathname === '/api/admin/daily-report/social') {
    requireAuth(req);
    if (req.method === 'GET' && pathname === '/api/admin/daily-report') {
      return sendJson(res, 200, withDelivery(daily.report(url.searchParams.get('date') ?? undefined)));
    }
    if (req.method === 'PUT' && pathname === '/api/admin/daily-report/social') {
      return sendJson(res, 200, withDelivery(daily.saveSocial(await readJsonBody(req))));
    }
    throw createHttpError(405, 'Método no permitido.', true);
  }

  if (req.method === 'GET' && pathname === '/api/health') {
    sendJson(res, 200, TEST_MODE ? { ok: true, preview: true } : { ok: true });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/auth/login') {
    // Rate limiting por IP
    const ip = req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const record = loginAttempts.get(ip) || { count: 0, resetAt: now + LOGIN_WINDOW_MS };
    if (now > record.resetAt) { record.count = 0; record.resetAt = now + LOGIN_WINDOW_MS; }
    if (record.count >= LOGIN_MAX_ATTEMPTS) {
      const waitMin = Math.ceil((record.resetAt - now) / 60000);
      throw createHttpError(429, `Demasiados intentos. Esperá ${waitMin} minuto(s).`, true);
    }
    record.count++;
    loginAttempts.set(ip, record);

    const body = await readJsonBody(req);
    const username = readString(body.username);
    const password = readString(body.password);

    if (!username || !password) {
      throw createHttpError(400, 'Completa usuario y contrasena.', true);
    }

    const user = getRow('SELECT * FROM users WHERE username = ?', username);
    const isValid =
      user && verifyPassword(password, user.password_salt, user.password_hash);

    if (!isValid) {
      throw createHttpError(401, 'Usuario o contrasena incorrectos.', true);
    }

    // Login exitoso: limpiar contador de la IP
    loginAttempts.delete(ip);

    const session = createSession(user.id);
    setCookie(res, COOKIE_NAME, session.token, {
      httpOnly: true,
      maxAge: SESSION_DAYS * 24 * 60 * 60,
      path: '/',
      sameSite: 'Lax',
      secure: IS_PRODUCTION  // HTTPS en producción
    });

    sendJson(res, 200, { user: { id: user.id, username: user.username } });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/auth/logout') {
    const session = getSession(req);
    if (session) {
      runStatement('DELETE FROM sessions WHERE id = ?', session.sessionId);
    }
    clearCookie(res, COOKIE_NAME);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/auth/me') {
    const session = getSession(req);
    if (!session) {
      sendJson(res, 200, { authenticated: false });
      return;
    }

    sendJson(res, 200, {
      authenticated: true,
      user: { id: session.userId, username: session.username }
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/auth/change-password') {
    const session = requireAuth(req);
    const body = await readJsonBody(req);
    const currentPassword = readString(body.currentPassword);
    const nextPassword = readString(body.nextPassword);

    if (!currentPassword || !nextPassword) {
      throw createHttpError(400, 'Completa la clave actual y la nueva.', true);
    }

    if (nextPassword.length < 8) {
      throw createHttpError(400, 'La nueva clave debe tener al menos 8 caracteres.', true);
    }

    const user = getRow('SELECT * FROM users WHERE id = ?', session.userId);
    if (!user || !verifyPassword(currentPassword, user.password_salt, user.password_hash)) {
      throw createHttpError(401, 'La clave actual no coincide.', true);
    }

    const updatedPassword = createPasswordHash(nextPassword);
    runStatement(
      `
        UPDATE users
        SET password_hash = ?, password_salt = ?, updated_at = ?
        WHERE id = ?
      `,
      updatedPassword.hash,
      updatedPassword.salt,
      nowIso(),
      session.userId
    );

    runStatement(
      'DELETE FROM sessions WHERE user_id = ? AND id <> ?',
      session.userId,
      session.sessionId
    );

    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/admin/dashboard') {
    requireAuth(req);

    const stats = {
      autos: getRow('SELECT COUNT(*) AS total FROM autos').total,
      inmuebles: getRow('SELECT COUNT(*) AS total FROM properties').total,
      destacados:
        getRow('SELECT COUNT(*) AS total FROM autos WHERE featured = 1').total +
        getRow('SELECT COUNT(*) AS total FROM properties WHERE featured = 1').total
    };

    sendJson(res, 200, stats);
    return;
  }

  if (req.method === 'GET' && pathname === '/api/services') {
    sendJson(res, 200, { items: listServiceSettings() });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/admin/services') {
    requireAuth(req);
    sendJson(res, 200, { items: listServiceSettings() });
    return;
  }

  if (req.method === 'PUT' && pathname === '/api/admin/services') {
    requireAuth(req);
    const body = await readJsonBody(req);
    const items = Array.isArray(body.items) ? body.items : [];
    updateServiceSettings(items);
    sendJson(res, 200, { items: listServiceSettings() });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/admin/consumer-withdrawals') {
    requireAuth(req);
    sendJson(res, 200, { items: listConsumerWithdrawalRequests() });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/consumer/withdrawals') {
    checkRateLimit(`withdrawal:${getClientIp(req)}`, 5, 15 * 60 * 1000);
    const body = await readJsonBody(req);
    const input = normalizeConsumerWithdrawalInput(body);
    const { id, duplicate } = requests.save('consumer_withdrawal_requests', body.requestId, input,
      () => createConsumerWithdrawalRequest(input));
    const request = getRow('SELECT code, service_name AS serviceName, created_at AS createdAt FROM consumer_withdrawal_requests WHERE id = ?', id);
    sendJson(res, duplicate ? 200 : 201, { request, duplicate });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/admin/email-recipients') {
    requireAuth(req);
    sendJson(res, 200, { items: allRows('SELECT * FROM email_recipients ORDER BY created_at ASC') });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/admin/email-recipients') {
    requireAuth(req);
    const body = await readJsonBody(req);
    const email = readString(body.email).toLowerCase();
    const label = readNullableString(body.label);
    if (!email || !isValidEmail(email)) throw createHttpError(400, 'Email invalido.', true);
    try {
      runStatement('INSERT INTO email_recipients (email, label, created_at) VALUES (?, ?, ?)', email, label, nowIso());
    } catch {
      throw createHttpError(409, 'Este email ya esta agregado.', true);
    }
    sendJson(res, 201, { ok: true });
    return;
  }

  const recipientMatch = pathname.match(/^\/api\/admin\/email-recipients\/(\d+)$/);
  if (recipientMatch && req.method === 'DELETE') {
    requireAuth(req);
    const id = Number.parseInt(recipientMatch[1], 10);
    runStatement('DELETE FROM email_recipients WHERE id = ?', id);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/admin/contact-email-recipients') {
    requireAuth(req);
    sendJson(res, 200, { items: allRows('SELECT * FROM contact_email_recipients ORDER BY created_at ASC') });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/admin/contact-email-recipients') {
    requireAuth(req);
    const body = await readJsonBody(req);
    const email = readString(body.email).toLowerCase();
    const label = readNullableString(body.label);
    if (!email || !isValidEmail(email)) throw createHttpError(400, 'Email invalido.', true);
    try {
      runStatement('INSERT INTO contact_email_recipients (email, label, created_at) VALUES (?, ?, ?)', email, label, nowIso());
    } catch {
      throw createHttpError(409, 'Este email ya esta agregado.', true);
    }
    sendJson(res, 201, { ok: true });
    return;
  }

  const contactRecipientMatch = pathname.match(/^\/api\/admin\/contact-email-recipients\/(\d+)$/);
  if (contactRecipientMatch && req.method === 'DELETE') {
    requireAuth(req);
    const id = Number.parseInt(contactRecipientMatch[1], 10);
    runStatement('DELETE FROM contact_email_recipients WHERE id = ?', id);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/contact/messages') {
    const ip = getClientIp(req);
    checkRateLimit(`contact:${ip}`, 5, 15 * 60 * 1000);
    const body = await readJsonBody(req);
    const contactMessage = normalizeContactMessageInput(body);
    const { id: messageId, duplicate } = requests.save('contact_messages', body.requestId, contactMessage,
      () => saveContactMessage(contactMessage, ip), body.campaign);
    sendJson(res, 200, { ok: true, id: messageId, messageId, duplicate });
    if (!duplicate) await requests.notify('contact_messages', messageId, () => sendGmailNotification(
      `Nueva consulta web #${messageId} - ${contactMessage.fullName}`,
      buildContactMessageEmailHtml(contactMessage, ip, messageId),
      { recipientType: 'contact', logLabel: 'consulta de contacto', replyTo: contactMessage.email }
    ));
    return;
  }

  if (req.method === 'POST' && pathname === '/api/transferencia/quote') {
    const ip = getClientIp(req);
    checkRateLimit(`quote:${ip}`, 8, 15 * 60 * 1000);
    const body = await readJsonBody(req);
    const quote = normalizeTransferenciaQuoteInput(body);
    const { id: quoteId, duplicate } = requests.save('transferencia_quotes', body.requestId, quote,
      () => saveTransferenciaQuote(quote, ip, { ...body, campaign: campaignOf(body.campaign) }), body.campaign);
    sendJson(res, 200, { ok: true, id: quoteId, quoteId, duplicate });
    if (!duplicate) await requests.notify('transferencia_quotes', quoteId, async () => sendGmailNotification(
      `Nueva cotizacion de transferencia #${quoteId} - ${quote.typeLabel} - ${quote.priceFormatted}`,
      buildTransferenciaQuoteEmailHtml(quote, ip, body, quoteId, await getGeoForIp(ip))
    ));
    return;
  }

  if (pathname === '/api/autos' && req.method === 'GET') {
    sendJson(res, 200, { items: listAutos() });
    return;
  }

  if (pathname === '/api/autos' && req.method === 'POST') {
    requireAuth(req);
    const body = await readJsonBody(req);
    const auto = insertAuto(normalizeAutoInput(body));
    sendJson(res, 201, { item: auto });
    return;
  }

  const autoMatch = pathname.match(/^\/api\/autos\/(\d+)$/);
  if (autoMatch) {
    const autoId = Number.parseInt(autoMatch[1], 10);

    if (req.method === 'GET') {
      const auto = getAutoById(autoId);
      if (!auto) throw createHttpError(404, 'Vehiculo no encontrado.', true);
      sendJson(res, 200, { item: auto });
      return;
    }

    if (req.method === 'PUT') {
      requireAuth(req);
      const current = getAutoRow(autoId);
      if (!current) throw createHttpError(404, 'Vehiculo no encontrado.', true);

      const body = await readJsonBody(req);
      const auto = updateAuto(autoId, normalizeAutoInput(body, current));
      sendJson(res, 200, { item: auto });
      return;
    }

    if (req.method === 'DELETE') {
      requireAuth(req);
      const current = getAutoRow(autoId);
      if (!current) throw createHttpError(404, 'Vehiculo no encontrado.', true);
      runStatement('DELETE FROM autos WHERE id = ?', autoId);
      deleteUploadedImagesForRow(current);
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  if (pathname === '/api/inmuebles' && req.method === 'GET') {
    sendJson(res, 200, { items: listProperties() });
    return;
  }

  if (pathname === '/api/inmuebles' && req.method === 'POST') {
    requireAuth(req);
    const body = await readJsonBody(req);
    const property = insertProperty(normalizePropertyInput(body));
    sendJson(res, 201, { item: property });
    return;
  }

  const propertyMatch = pathname.match(/^\/api\/inmuebles\/(\d+)$/);
  if (propertyMatch) {
    const propertyId = Number.parseInt(propertyMatch[1], 10);

    if (req.method === 'GET') {
      const property = getPropertyById(propertyId);
      if (!property) throw createHttpError(404, 'Propiedad no encontrada.', true);
      sendJson(res, 200, { item: property });
      return;
    }

    if (req.method === 'PUT') {
      requireAuth(req);
      const current = getPropertyRow(propertyId);
      if (!current) throw createHttpError(404, 'Propiedad no encontrada.', true);

      const body = await readJsonBody(req);
      const property = updateProperty(propertyId, normalizePropertyInput(body, current));
      sendJson(res, 200, { item: property });
      return;
    }

    if (req.method === 'DELETE') {
      requireAuth(req);
      const current = getPropertyRow(propertyId);
      if (!current) throw createHttpError(404, 'Propiedad no encontrada.', true);
      runStatement('DELETE FROM properties WHERE id = ?', propertyId);
      deleteUploadedImagesForRow(current);
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  if (req.method === 'POST' && pathname === '/api/analytics/pageview') {
    const ip = getClientIp(req);
    checkRateLimit(`pv:${ip}`, 120, 60 * 1000);
    const body = await readJsonBody(req);
    const page = analyticsPage(body?.page);
    let referrer = null;
    try {
      const url = new URL(body?.referrer);
      if (['https:', 'http:'].includes(url.protocol)) referrer = url.origin;
    } catch { /* Acceso sin referencia. */ }
    const userAgent = readNullableString(req.headers['user-agent']);
    const now = nowIso();
    const geo = await getGeoForIp(ip);
    runStatement(
      `INSERT INTO page_views (page, ip, country, city, region, lat, lon, user_agent, referrer, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      page, ip, geo.country, geo.city, geo.region, geo.lat, geo.lon, userAgent, referrer, now
    );
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/analytics/event') {
    const ip = getClientIp(req);
    checkRateLimit(`ev:${ip}`, 240, 60 * 1000);
    const body = await readJsonBody(req);
    const eventName = readString(body?.event);
    const element = readString(body?.element);
    const page = analyticsPage(body?.page);
    const allowed = (eventName === 'campaign_entry' && campaignOf(element)) ||
      (eventName === 'whatsapp_intent' && ['insurance', 'transfer', 'general'].includes(element)) ||
      (eventName === 'calendar_booking' && element === 'calendly' && page === '/agendar-cita') ||
      (eventName === 'button_click' && isButton(element));
    if (!allowed) {
      throw createHttpError(400, 'Identificador de evento o canal inválido.', true);
    }
    runStatement(
      `INSERT INTO analytics_events (event_name, element, page, campaign, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      eventName, element, page, eventName === 'campaign_entry' ? element : campaignOf(body.campaign), nowIso()
    );
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/admin/analytics') {
    requireAuth(req);

    const since30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    const summary = {
      totalViews: getRow('SELECT COUNT(*) AS n FROM page_views').n,
      views30Days: getRow('SELECT COUNT(*) AS n FROM page_views WHERE created_at >= ?', since30).n,
      uniqueIps: getRow('SELECT COUNT(DISTINCT ip) AS n FROM page_views').n,
      uniqueIps30Days: getRow('SELECT COUNT(DISTINCT ip) AS n FROM page_views WHERE created_at >= ?', since30).n,
    };

    const topPages = allRows(
      `SELECT page, COUNT(*) AS visits FROM page_views
       GROUP BY page ORDER BY visits DESC LIMIT 10`
    );

    const topEvents = allRows(
      `SELECT event_name, element, COUNT(*) AS total FROM analytics_events
       GROUP BY event_name, element ORDER BY total DESC LIMIT 10`
    );

    const topCountries = allRows(
      `SELECT country, COUNT(*) AS visits FROM page_views
       WHERE country IS NOT NULL AND country != ''
       GROUP BY country ORDER BY visits DESC LIMIT 10`
    );

    const recentViews = allRows(
      `SELECT page, ip, country, city, user_agent, created_at
       FROM page_views ORDER BY id DESC LIMIT 50`
    );

    sendJson(res, 200, { summary, topPages, topEvents, topCountries, recentViews });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/reviews') {
    const result = await getGoogleReviews();
    sendJson(res, 200, result);
    return;
  }

  if (req.method === 'GET' && pathname === '/api/admin/geo-points') {
    requireAuth(req);
    const points = allRows(
      `SELECT lat, lon, COUNT(*) AS weight
       FROM page_views
       WHERE lat IS NOT NULL AND lon IS NOT NULL
       GROUP BY ROUND(lat, 2), ROUND(lon, 2)`
    );
    sendJson(res, 200, { points });
    return;
  }

  throw createHttpError(404, 'Ruta no encontrada.', true);
}

const visibilityByPage = {
  mercado: 'mercado-page', autos: 'mercado-page', inmuebles: 'mercado-page',
  'terreno-lomas-de-jardin': 'mercado-page', seguros: 'seguros-page', 'cotizar-seguro': 'seguros-page',
  'transferencia-automotor': 'transferencias', 'cotizar-transferencia': 'transferencias',
  'informe-de-dominio': 'informe-dominio', 'denuncia-de-venta': 'denuncia-venta',
  'cedula-y-titulo-automotor': 'cedula-titulo', 'inscripcion-0km': 'inscripcion-0km',
  'prendas-y-tramites-registrales': 'prendas-registrales', 'asesoramiento-automotor': 'asesoramiento',
  'boleto-compra-venta-inmuebles': 'boleto-compra-venta', 'contratos-de-alquiler': 'contratos-alquiler'
};

async function serveStatic(req, res, pathname) {
  if (!['GET', 'HEAD'].includes(req.method)) {
    throw createHttpError(405, 'Metodo no permitido.');
  }

  if (['/gestoria', '/gestoria.html', '/gestoria/'].includes(pathname)) {
    redirectCleanUrl(req, res, '/', '#servicios');
    return;
  }
  if (['/liderar-seguros', '/liderar-seguros.html', '/liderar-seguros/'].includes(pathname)) {
    redirectCleanUrl(req, res, '/seguros');
    return;
  }
  if (pathname === '/index.html') {
    redirectCleanUrl(req, res, '/');
    return;
  }

  if (pathname.endsWith('.html')) {
    redirectCleanUrl(req, res, pathname.slice(0, -5));
    return;
  }

  const requestedPath = pathname === '/admin' || pathname === '/panel' ? '/admin.html' : pathname;
  const normalizedPath = requestedPath === '/' ? '/index.html' : requestedPath;
  let filePath = resolvePublicFile(normalizedPath);

  if (
    pathname !== '/' &&
    !path.extname(normalizedPath) &&
    normalizedPath.endsWith('/') &&
    !fs.existsSync(filePath)
  ) {
    redirectCleanUrl(req, res, normalizedPath.slice(0, -1));
    return;
  }

  if (filePath && !fs.existsSync(filePath) && !path.extname(normalizedPath)) {
    filePath = resolvePublicFile(`${normalizedPath}.html`);
  }

  if (!filePath || !fs.existsSync(filePath)) {
    throw createHttpError(404, 'Archivo no encontrado.', true);
  }

  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    throw createHttpError(404, 'Archivo no encontrado.', true);
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  const baseHeaders = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    ...(TEST_MODE && { 'Content-Security-Policy': "script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'none'; form-action 'self'" }),
    ...(IS_PRODUCTION && { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' })
  };

  // La configuración del panel del servidor puede diferir de la PC que generó el HTML.
  if (pathname === '/sitemap.xml' || ext === '.html') {
    const disabled = new Set(listServiceSettings().filter(s => !s.enabled).map(s => s.id));
    if (pathname === '/sitemap.xml') {
      const source = getStaticAsset(filePath, stat).raw.toString('utf8');
      const xml = source.replace(/<url>[\s\S]*?<\/url>/g, entry => {
        const slug = entry.match(/<loc>https:\/\/gestoriasonia\.ar\/([^<]*)<\/loc>/)?.[1];
        return disabled.has(visibilityByPage[slug]) ? '' : entry;
      });
      res.writeHead(200, { ...baseHeaders, 'Content-Type': contentType, 'Cache-Control': 'no-cache', 'Content-Length': Buffer.byteLength(xml) });
      return res.end(req.method === 'HEAD' ? undefined : xml);
    }
    const slug = path.basename(filePath, '.html');
    if (disabled.has(visibilityByPage[slug]) || ['admin', 'gracias-reserva', 'cotizacion-transferencia-resultado'].includes(slug)) {
      baseHeaders['X-Robots-Tag'] = 'noindex, nofollow';
    }
  }

  // Assets versionados con ?v=... (cache-bust.js) se pueden cachear indefinidamente.
  const isVersioned = /[?&]v=/.test(req.url || '');
  const isHtml = ext === '.html';
  const cacheControl = isHtml
    ? 'no-cache'
    : isVersioned
      ? 'public, max-age=31536000, immutable'
      : 'public, max-age=300, must-revalidate';

  // Los navegadores de celular piden partes del video para empezar y buscar.
  if (ext === '.mp4' && req.headers.range) {
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    let start = 0;
    let end = stat.size - 1;
    if (range?.[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(end, Number(range[2]));
    } else if (range?.[2]) {
      start = Math.max(0, stat.size - Number(range[2]));
    }
    if (!range || !(range[1] || range[2]) || start > end || !Number.isSafeInteger(start)) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      return res.end();
    }
    res.writeHead(206, { ...baseHeaders, 'Content-Type': contentType, 'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Cache-Control': cacheControl });
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(filePath, { start, end });
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
    return;
  }
  if (ext === '.mp4') baseHeaders['Accept-Ranges'] = 'bytes';

  // Archivos grandes (imagenes) se sirven en streaming, con ETag/Cache-Control baratos
  // derivados de mtime+size, sin cargarlos enteros en memoria.
  if (!COMPRESSIBLE_EXT.has(ext) || stat.size > STATIC_CACHE_MAX_BYTES) {
    const etag = `"${stat.size.toString(16)}-${Math.round(stat.mtimeMs).toString(16)}"`;
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': cacheControl });
      return res.end();
    }
    res.writeHead(200, {
      ...baseHeaders,
      'Content-Length': stat.size,
      'Content-Type': contentType,
      ETag: etag,
      'Cache-Control': cacheControl
    });
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
    return;
  }

  // Assets de texto (css/js/html/svg/json): cache en memoria + gzip precomputado + ETag por contenido.
  const asset = getStaticAsset(filePath, stat);
  if (req.headers['if-none-match'] === asset.etag) {
    res.writeHead(304, { ETag: asset.etag, 'Cache-Control': cacheControl });
    return res.end();
  }

  const acceptsGzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  const useGzip = Boolean(asset.gzip) && acceptsGzip;
  const payload = useGzip ? asset.gzip : asset.raw;

  res.writeHead(200, {
    ...baseHeaders,
    'Content-Type': contentType,
    'Content-Length': payload.length,
    ...(useGzip && { 'Content-Encoding': 'gzip' }),
    Vary: 'Accept-Encoding',
    ETag: asset.etag,
    'Cache-Control': cacheControl
  });
  if (req.method === 'HEAD') return res.end();
  res.end(payload);
}

// Cache en memoria de assets de texto comprimidos. Se invalida por mtime+size.
const COMPRESSIBLE_EXT = new Set(['.html', '.css', '.js', '.json', '.svg', '.xml', '.webmanifest', '.txt']);
const STATIC_CACHE_MAX_BYTES = 2 * 1024 * 1024; // no cachear en RAM archivos de texto enormes
const staticCache = new Map(); // filePath -> { mtimeMs, size, etag, raw, gzip }

function getStaticAsset(filePath, stat) {
  const cached = staticCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached;

  const raw = fs.readFileSync(filePath);
  const etag = `"${crypto.createHash('sha1').update(raw).digest('base64url')}"`;
  const gzip = zlib.gzipSync(raw, { level: 6 });
  const entry = { mtimeMs: stat.mtimeMs, size: stat.size, etag, raw, gzip };
  staticCache.set(filePath, entry);
  return entry;
}

function redirectCleanUrl(req, res, cleanPath, hash = '') {
  const url = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${PORT}`}`);
  url.pathname = cleanPath || '/';
  url.hash = hash;
  res.writeHead(301, { Location: `${url.pathname}${url.search}${url.hash}` });
  res.end();
}

// Carpetas y archivos que NUNCA deben servirse por HTTP aunque vivan dentro de ROOT_DIR.
const DENY_TOP_SEGMENTS = new Set([
  'data', 'node_modules', '.git', '.claude', '_pgbackup', '_pginfo', 'scripts', 'private', 'tests'
]);
const DENY_EXACT_FILES = new Set([
  'server.js', '.env', 'package.json', 'package-lock.json', '.gitignore',
  '.htaccess', '.editorconfig', 'gmail-env-hostinger.txt', 'pinegrow.json',
  'localhost-3001.err.log', 'localhost-3001.out.log', 'readme.md'
]);
// Extensiones de codigo/artefactos internos que no son assets publicos.
const DENY_EXTENSIONS = new Set(['.js', '.json', '.db', '.db-shm', '.db-wal', '.log', '.md', '.bat', '.sh']);
// Excepcion: los assets JS del sitio viven bajo /js y si deben servirse.
const ALLOWED_SCRIPT_PREFIXES = ['js/'];

function resolvePublicFile(requestPath) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(requestPath);
  } catch {
    return null; // %XX malformado
  }
  const normalizedPath = path.normalize(decodedPath).replace(/^(\.\.(\/|\\|$))+/, '');
  const candidate = path.resolve(ROOT_DIR, `.${path.sep}${normalizedPath}`);
  // Bloquea escape de ROOT_DIR (chequea separador para que /root-malicioso no matchee /root)
  if (candidate !== ROOT_DIR && !candidate.startsWith(ROOT_DIR + path.sep)) return null;

  const segments = path.relative(ROOT_DIR, candidate).split(path.sep).filter(Boolean);
  if (!segments.length) return null;

  const relPosix = segments.join('/').toLowerCase();
  // Bloquea cualquier dotfile/dotdir (.env, .git, .htaccess, etc.)
  if (segments.some(s => s.startsWith('.'))) return null;
  // Bloquea carpetas internas de primer nivel (data/, .git/, scripts/, etc.)
  if (DENY_TOP_SEGMENTS.has(segments[0].toLowerCase())) return null;
  // Bloquea archivos sensibles exactos en la raiz
  if (segments.length === 1 && DENY_EXACT_FILES.has(segments[0].toLowerCase())) return null;
  // Bloquea extensiones de codigo salvo los scripts publicos bajo /js
  const ext = path.extname(candidate).toLowerCase();
  if (DENY_EXTENSIONS.has(ext) && !ALLOWED_SCRIPT_PREFIXES.some(p => relPosix.startsWith(p))) return null;

  return candidate;
}
function listAutos() {
  return allRows(`
    SELECT *
    FROM autos
    ORDER BY featured DESC, updated_at DESC, id DESC
  `).map(mapAutoRow);
}

function listProperties() {
  return allRows(`
    SELECT *
    FROM properties
    ORDER BY featured DESC, updated_at DESC, id DESC
  `).map(mapPropertyRow);
}

function listServiceSettings() {
  return allRows(`
    SELECT *
    FROM service_settings
    ORDER BY category ASC, sort_order ASC, title ASC
  `).map(mapServiceSettingRow);
}

function updateServiceSettings(items) {
  const allowedIds = new Set(SERVICE_SETTINGS_SEEDS.map(service => service.id));
  const now = nowIso();

  items.forEach(item => {
    const serviceId = readString(item?.id || item?.serviceId);
    if (!allowedIds.has(serviceId)) return;

    runStatement(
      `
        UPDATE service_settings
        SET enabled = ?, updated_at = ?
        WHERE service_id = ?
      `,
      toBoolean(item.enabled) ? 1 : 0,
      now,
      serviceId
    );
  });
}

function listConsumerWithdrawalRequests() {
  return allRows(`
    SELECT *
    FROM consumer_withdrawal_requests
    ORDER BY created_at DESC, id DESC
    LIMIT 200
  `).map(mapConsumerWithdrawalRow);
}

function getAutoRow(id) {
  return getRow('SELECT * FROM autos WHERE id = ?', id);
}

function getAutoById(id) {
  const row = getAutoRow(id);
  return row ? mapAutoRow(row) : null;
}

function getPropertyRow(id) {
  return getRow('SELECT * FROM properties WHERE id = ?', id);
}

function getPropertyById(id) {
  const row = getPropertyRow(id);
  return row ? mapPropertyRow(row) : null;
}

function insertAuto(input) {
  const now = nowIso();
  const result = runStatement(
    `
      INSERT INTO autos (
        title, brand, model, version, year, km, price, currency, vehicle_type,
        fuel, transmission, color, doors, engine, steering, traction, cabin,
        status, location, description, cover_image, gallery_json, highlights_json,
        featured, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    input.title,
    input.brand,
    input.model,
    input.version,
    input.year,
    input.km,
    input.price,
    input.currency,
    input.vehicleType,
    input.fuel,
    input.transmission,
    input.color,
    input.doors,
    input.engine,
    input.steering,
    input.traction,
    input.cabin,
    input.status,
    input.location,
    input.description,
    input.coverImage,
    JSON.stringify(input.galleryImages),
    JSON.stringify(input.highlights),
    input.featured ? 1 : 0,
    now,
    now
  );

  return getAutoById(Number(result.lastInsertRowid));
}

function updateAuto(id, input) {
  runStatement(
    `
      UPDATE autos
      SET
        title = ?,
        brand = ?,
        model = ?,
        version = ?,
        year = ?,
        km = ?,
        price = ?,
        currency = ?,
        vehicle_type = ?,
        fuel = ?,
        transmission = ?,
        color = ?,
        doors = ?,
        engine = ?,
        steering = ?,
        traction = ?,
        cabin = ?,
        status = ?,
        location = ?,
        description = ?,
        cover_image = ?,
        gallery_json = ?,
        highlights_json = ?,
        featured = ?,
        updated_at = ?
      WHERE id = ?
    `,
    input.title,
    input.brand,
    input.model,
    input.version,
    input.year,
    input.km,
    input.price,
    input.currency,
    input.vehicleType,
    input.fuel,
    input.transmission,
    input.color,
    input.doors,
    input.engine,
    input.steering,
    input.traction,
    input.cabin,
    input.status,
    input.location,
    input.description,
    input.coverImage,
    JSON.stringify(input.galleryImages),
    JSON.stringify(input.highlights),
    input.featured ? 1 : 0,
    nowIso(),
    id
  );

  return getAutoById(id);
}

function insertProperty(input) {
  const now = nowIso();
  const result = runStatement(
    `
      INSERT INTO properties (
        title, location, property_type, operation, status, price, currency,
        bedrooms, bathrooms, area_m2, land_area_m2, dimensions, corner,
        access, infrastructure, map_url, description, cover_image,
        gallery_json, highlights_json, featured, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    input.title,
    input.location,
    input.propertyType,
    input.operation,
    input.status,
    input.price,
    input.currency,
    input.bedrooms,
    input.bathrooms,
    input.areaM2,
    input.landAreaM2,
    input.dimensions,
    input.corner ? 1 : 0,
    input.access,
    input.infrastructure,
    input.mapUrl,
    input.description,
    input.coverImage,
    JSON.stringify(input.galleryImages),
    JSON.stringify(input.highlights),
    input.featured ? 1 : 0,
    now,
    now
  );

  return getPropertyById(Number(result.lastInsertRowid));
}

function createConsumerWithdrawalRequest(input) {
  const now = nowIso();
  const code = buildConsumerWithdrawalCode();

  runStatement(
    `
      INSERT INTO consumer_withdrawal_requests (
        code,
        full_name,
        contact_email,
        contact_phone,
        service_name,
        contract_date,
        details,
        origin_channel,
        page_url,
        status,
        created_at,
        updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'received', ?, ?)
    `,
    code,
    input.fullName,
    input.contactEmail,
    input.contactPhone,
    input.serviceName,
    input.contractDate,
    input.details,
    input.originChannel,
    input.pageUrl,
    now,
    now
  );

  return getRow('SELECT id FROM consumer_withdrawal_requests WHERE code = ?', code).id;
}

function updateProperty(id, input) {
  runStatement(
    `
      UPDATE properties
      SET
        title = ?,
        location = ?,
        property_type = ?,
        operation = ?,
        status = ?,
        price = ?,
        currency = ?,
        bedrooms = ?,
        bathrooms = ?,
        area_m2 = ?,
        land_area_m2 = ?,
        dimensions = ?,
        corner = ?,
        access = ?,
        infrastructure = ?,
        map_url = ?,
        description = ?,
        cover_image = ?,
        gallery_json = ?,
        highlights_json = ?,
        featured = ?,
        updated_at = ?
      WHERE id = ?
    `,
    input.title,
    input.location,
    input.propertyType,
    input.operation,
    input.status,
    input.price,
    input.currency,
    input.bedrooms,
    input.bathrooms,
    input.areaM2,
    input.landAreaM2,
    input.dimensions,
    input.corner ? 1 : 0,
    input.access,
    input.infrastructure,
    input.mapUrl,
    input.description,
    input.coverImage,
    JSON.stringify(input.galleryImages),
    JSON.stringify(input.highlights),
    input.featured ? 1 : 0,
    nowIso(),
    id
  );

  return getPropertyById(id);
}
function normalizeAutoInput(payload, existingRow) {
  const galleryImages = resolveImageArray(
    payload.galleryImages,
    'autos',
    existingRow ? parseJsonArray(existingRow.gallery_json) : []
  );
  const currentCover = existingRow ? existingRow.cover_image : null;
  const coverImage =
    resolveImageValue(payload.coverImage, 'autos', currentCover) ||
    galleryImages[0] ||
    null;

  const auto = {
    title: readString(payload.title),
    brand: readNullableString(payload.brand),
    model: readNullableString(payload.model),
    version: readNullableString(payload.version),
    year: readNullableInteger(payload.year),
    km: readNullableInteger(payload.km),
    price: readString(payload.price),
    currency: readString(payload.currency) || 'ARS',
    vehicleType: readNullableString(payload.vehicleType),
    fuel: readNullableString(payload.fuel),
    transmission: readNullableString(payload.transmission),
    color: readNullableString(payload.color),
    doors: readNullableInteger(payload.doors),
    engine: readNullableString(payload.engine),
    steering: readNullableString(payload.steering),
    traction: readNullableString(payload.traction),
    cabin: readNullableString(payload.cabin),
    status: readString(payload.status) || 'venta',
    location: readNullableString(payload.location),
    description: readString(payload.description),
    coverImage,
    galleryImages,
    highlights: readStringArray(payload.highlights),
    featured: toBoolean(payload.featured)
  };

  if (!auto.title) {
    throw createHttpError(400, 'El nombre del vehiculo es obligatorio.', true);
  }
  if (!auto.price) {
    throw createHttpError(400, 'El precio del vehiculo es obligatorio.', true);
  }
  if (!auto.description) {
    throw createHttpError(400, 'La descripcion del vehiculo es obligatoria.', true);
  }

  return auto;
}

function normalizePropertyInput(payload, existingRow) {
  const galleryImages = resolveImageArray(
    payload.galleryImages,
    'inmuebles',
    existingRow ? parseJsonArray(existingRow.gallery_json) : []
  );
  const currentCover = existingRow ? existingRow.cover_image : null;
  const coverImage =
    resolveImageValue(payload.coverImage, 'inmuebles', currentCover) ||
    galleryImages[0] ||
    null;

  const property = {
    title: readString(payload.title),
    location: readNullableString(payload.location),
    propertyType: readNullableString(payload.propertyType),
    operation: readString(payload.operation) || 'venta',
    status: readString(payload.status) || readString(payload.operation) || 'venta',
    price: readString(payload.price),
    currency: readString(payload.currency) || 'USD',
    bedrooms: readNullableInteger(payload.bedrooms),
    bathrooms: readNullableInteger(payload.bathrooms),
    areaM2: readNullableFloat(payload.areaM2),
    landAreaM2: readNullableFloat(payload.landAreaM2),
    dimensions: readNullableString(payload.dimensions),
    corner: toBoolean(payload.corner),
    access: readNullableString(payload.access),
    infrastructure: readNullableString(payload.infrastructure),
    mapUrl: readNullableString(payload.mapUrl),
    description: readString(payload.description),
    coverImage,
    galleryImages,
    highlights: readStringArray(payload.highlights),
    featured: toBoolean(payload.featured)
  };

  if (!property.title) {
    throw createHttpError(400, 'El nombre del inmueble es obligatorio.', true);
  }
  if (!property.price) {
    throw createHttpError(400, 'El precio del inmueble es obligatorio.', true);
  }
  if (!property.description) {
    throw createHttpError(400, 'La descripcion del inmueble es obligatoria.', true);
  }

  return property;
}

function normalizeConsumerWithdrawalInput(payload) {
  const fullName = readString(payload.fullName);
  const serviceName = readString(payload.serviceName);
  const contractDate = readString(payload.contractDate);
  const details = readNullableString(payload.details);
  const originChannel = readString(payload.originChannel) || 'web';
  const pageUrl = readNullableString(payload.pageUrl);
  const acceptedPrivacy = toBoolean(payload.acceptedPrivacy);

  const contactEmailRaw = readNullableString(payload.contactEmail);
  const contactEmail = contactEmailRaw ? contactEmailRaw.toLowerCase() : null;
  const contactPhone = readNullableString(payload.contactPhone);

  if (!fullName) {
    throw createHttpError(400, 'Ingresa tu nombre y apellido.', true);
  }
  if (fullName.length > 120) {
    throw createHttpError(400, 'El nombre informado es demasiado largo.', true);
  }
  if (!serviceName) {
    throw createHttpError(400, 'Indica el servicio o contratacion que queres revocar.', true);
  }
  if (serviceName.length > 160) {
    throw createHttpError(400, 'El detalle del servicio es demasiado largo.', true);
  }
  if (!contractDate || !isValidIsoDate(contractDate)) {
    throw createHttpError(400, 'Ingresa una fecha valida de contratacion.', true);
  }
  if (!contactEmail && !contactPhone) {
    throw createHttpError(400, 'Ingresa un correo electronico o telefono de contacto.', true);
  }
  if (contactEmail && !isValidEmail(contactEmail)) {
    throw createHttpError(400, 'Ingresa un correo electronico valido.', true);
  }
  if (contactPhone && contactPhone.length > 40) {
    throw createHttpError(400, 'El telefono informado es demasiado largo.', true);
  }
  if (details && details.length > 1500) {
    throw createHttpError(400, 'La descripcion supera el limite permitido.', true);
  }
  if (!acceptedPrivacy) {
    throw createHttpError(400, 'Debes aceptar la politica de privacidad para continuar.', true);
  }

  return {
    fullName,
    contactEmail,
    contactPhone,
    serviceName,
    contractDate,
    details,
    originChannel,
    pageUrl
  };
}

function mapAutoRow(row) {
  return {
    id: row.id,
    title: row.title,
    brand: row.brand || '',
    model: row.model || '',
    version: row.version || '',
    year: row.year,
    km: row.km,
    price: row.price,
    currency: row.currency,
    vehicleType: row.vehicle_type || '',
    fuel: row.fuel || '',
    transmission: row.transmission || '',
    color: row.color || '',
    doors: row.doors,
    engine: row.engine || '',
    steering: row.steering || '',
    traction: row.traction || '',
    cabin: row.cabin || '',
    status: row.status,
    location: row.location || '',
    description: row.description,
    coverImage: row.cover_image || '',
    galleryImages: parseJsonArray(row.gallery_json),
    highlights: parseJsonArray(row.highlights_json),
    featured: Boolean(row.featured),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapPropertyRow(row) {
  return {
    id: row.id,
    title: row.title,
    location: row.location || '',
    propertyType: row.property_type || '',
    operation: row.operation,
    status: row.status,
    price: row.price,
    currency: row.currency,
    bedrooms: row.bedrooms,
    bathrooms: row.bathrooms,
    areaM2: row.area_m2,
    landAreaM2: row.land_area_m2,
    dimensions: row.dimensions || '',
    corner: Boolean(row.corner),
    access: row.access || '',
    infrastructure: row.infrastructure || '',
    mapUrl: row.map_url || '',
    description: row.description,
    coverImage: row.cover_image || '',
    galleryImages: parseJsonArray(row.gallery_json),
    highlights: parseJsonArray(row.highlights_json),
    featured: Boolean(row.featured),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapServiceSettingRow(row) {
  return {
    id: row.service_id,
    category: row.category,
    title: row.title,
    enabled: Boolean(row.enabled),
    sortOrder: row.sort_order,
    updatedAt: row.updated_at
  };
}

function mapConsumerWithdrawalRow(row) {
  return {
    id: row.id,
    code: row.code,
    fullName: row.full_name,
    contactEmail: row.contact_email,
    contactPhone: row.contact_phone,
    serviceName: row.service_name,
    contractDate: row.contract_date,
    details: row.details,
    originChannel: row.origin_channel,
    pageUrl: row.page_url,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const now = nowIso();
  const expiresAt = new Date(
    Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000
  ).toISOString();

  runStatement(
    `
      INSERT INTO sessions (user_id, token_hash, created_at, expires_at)
      VALUES (?, ?, ?, ?)
    `,
    userId,
    tokenHash,
    now,
    expiresAt
  );

  return { token, expiresAt };
}

function getSession(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const token = cookies[COOKIE_NAME];
  if (!token) return null;

  const session = getRow(
    `
      SELECT
        sessions.id AS session_id,
        sessions.user_id,
        sessions.expires_at,
        users.username
      FROM sessions
      JOIN users ON users.id = sessions.user_id
      WHERE sessions.token_hash = ?
        AND sessions.expires_at > ?
      LIMIT 1
    `,
    hashToken(token),
    nowIso()
  );

  if (!session) return null;

  return {
    sessionId: session.session_id,
    userId: session.user_id,
    username: session.username,
    expiresAt: session.expires_at
  };
}

function requireAuth(req) {
  const session = getSession(req);
  if (!session) {
    throw createHttpError(401, 'Necesitas iniciar sesion.', true);
  }
  return session;
}

function createPasswordHash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

function verifyPassword(password, salt, expectedHash) {
  const currentHash = crypto.scryptSync(password, salt, 64);
  const savedHash = Buffer.from(expectedHash, 'hex');
  return currentHash.length === savedHash.length && crypto.timingSafeEqual(currentHash, savedHash);
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function parseCookies(header) {
  return header
    .split(';')
    .map(item => item.trim())
    .filter(Boolean)
    .reduce((cookies, pair) => {
      const separatorIndex = pair.indexOf('=');
      if (separatorIndex === -1) return cookies;
      const key = pair.slice(0, separatorIndex);
      const value = pair.slice(separatorIndex + 1);
      cookies[key] = decodeURIComponent(value);
      return cookies;
    }, {});
}

function setCookie(res, name, value, options) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'HttpOnly',
    `Max-Age=${options.maxAge}`,
    `Path=${options.path || '/'}`,
    `SameSite=${options.sameSite || 'Lax'}`
  ];
  // El flag Secure faltaba: la cookie de sesion viajaba sin el aunque el handler lo pidiera.
  if (options.secure) parts.push('Secure');

  appendSetCookie(res, parts.join('; '));
}

function clearCookie(res, name) {
  appendSetCookie(res, `${name}=; HttpOnly; Max-Age=0; Path=/; SameSite=Lax`);
}

function appendSetCookie(res, cookie) {
  const current = res.getHeader('Set-Cookie');
  if (!current) {
    res.setHeader('Set-Cookie', cookie);
    return;
  }

  if (Array.isArray(current)) {
    res.setHeader('Set-Cookie', [...current, cookie]);
    return;
  }

  res.setHeader('Set-Cookie', [current, cookie]);
}
async function readJsonBody(req) {
  const rawBody = await readRawBody(req);
  if (!rawBody) return {};

  try {
    return JSON.parse(rawBody);
  } catch {
    throw createHttpError(400, 'JSON invalido.', true);
  }
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];

    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_SIZE) {
        reject(createHttpError(413, 'El contenido es demasiado grande.', true));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });

    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Length': Buffer.byteLength(body),
    'Content-Type': 'application/json; charset=utf-8'
  });
  res.end(body);
}

function createHttpError(statusCode, message, expose = false) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.expose = expose;
  return error;
}

function readString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function readNullableString(value) {
  const parsed = readString(value);
  return parsed || null;
}

function readNullableInteger(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number.parseInt(String(value), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function readNullableFloat(value) {
  if (value === null || value === undefined || value === '') return null;
  const normalized = String(value).replace(',', '.');
  const parsed = Number.parseFloat(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function readStringArray(value) {
  if (Array.isArray(value)) {
    return value.map(readString).filter(Boolean);
  }

  if (typeof value === 'string') {
    return value
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
  }

  return [];
}

function toBoolean(value) {
  return value === true || value === 1 || value === '1' || value === 'true' || value === 'on';
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isValidIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return false;

  const [year, month, day] = value.split('-').map(Number);
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() + 1 === month &&
    parsed.getUTCDate() === day
  );
}

function normalizeContactMessageInput(payload) {
  const fullName = readString(payload.nombre || payload.name);
  const email = readString(payload.correo || payload.email).toLowerCase();
  const message = readString(payload.mensaje || payload.message);
  const pageUrl = readNullableString(payload.pageUrl);

  if (!fullName) {
    throw createHttpError(400, 'Ingresa tu nombre.', true);
  }
  if (fullName.length > 120) {
    throw createHttpError(400, 'El nombre informado es demasiado largo.', true);
  }
  if (!email || !isValidEmail(email)) {
    throw createHttpError(400, 'Ingresa un correo electronico valido.', true);
  }
  if (!message || message.length < 5) {
    throw createHttpError(400, 'Escribi tu consulta para poder enviarla.', true);
  }
  if (message.length > 2500) {
    throw createHttpError(400, 'La consulta supera el limite permitido.', true);
  }

  return {
    fullName,
    email,
    message,
    pageUrl: pageUrl && pageUrl.length <= 500 ? pageUrl : null
  };
}

function saveContactMessage(input, ip) {
  const result = runStatement(
    `INSERT INTO contact_messages (
      full_name,
      email,
      message,
      page_url,
      ip,
      email_delivery_status,
      email_delivery_message,
      created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    input.fullName,
    input.email,
    input.message,
    input.pageUrl,
    ip,
    'pending',
    null,
    nowIso()
  );
  return Number(result.lastInsertRowid);
}

function normalizeTransferenciaQuoteInput(payload) {
  const clientWhatsapp = normalizeWhatsappNumber(readString(payload.clientWhatsapp));
  const price = Number(payload.price);

  if (!/^\d{10,15}$/.test(clientWhatsapp)) {
    throw createHttpError(400, 'Ingresa un numero de WhatsApp valido.', true);
  }

  if (!Number.isSafeInteger(price) || price < 1 || price > 999999999999) {
    throw createHttpError(400, 'Ingresa un precio de compra valido.', true);
  }

  return require('./private/quote')(payload, {
    price, clientWhatsapp, includeBreakdown: toBoolean(payload.includeBreakdown)
  }, createHttpError);
}

function saveTransferenciaQuote(quote, ip, rawPayload) {
  const result = runStatement(`
    INSERT INTO transferencia_quotes (
      client_whatsapp,
      type_label,
      misiones_label,
      price,
      price_formatted,
      age_label,
      buyer_signature_label,
      include_breakdown,
      service_fee_formatted,
      registry_amount_formatted,
      stamped_total_formatted,
      stamps_formatted,
      interest_formatted,
      penalty_formatted,
      total_formatted,
      registry_note,
      sellado_note,
      disclaimer,
      ip,
      raw_payload_json,
      created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `,
    quote.clientWhatsapp,
    quote.typeLabel,
    quote.misionesLabel,
    quote.price,
    quote.priceFormatted,
    quote.ageLabel,
    quote.buyerSignatureLabel,
    quote.includeBreakdown ? 1 : 0,
    quote.serviceFeeFormatted,
    quote.registryAmountFormatted,
    quote.stampedTotalFormatted,
    quote.stampsFormatted,
    quote.interestFormatted,
    quote.penaltyFormatted,
    quote.totalFormatted,
    quote.registryNote || null,
    quote.selladoNote || null,
    quote.disclaimer || null,
    ip || null,
    JSON.stringify(rawPayload || {}),
    nowIso()
  );

  return Number(result.lastInsertRowid);
}

function normalizeWhatsappNumber(value) {
  const digits = String(value || '').replace(/\D/g, '').replace(/^0+/, '');
  if (!digits) return '';
  if (String(value).trim().startsWith('+') && !digits.startsWith('54')) return digits;
  if (digits.startsWith('549')) return digits;
  if (digits.startsWith('54') && digits.length === 12) return `549${digits.slice(2)}`;
  if (digits.startsWith('9') && digits.length === 11) return `54${digits}`;
  if (digits.length === 10) return `549${digits}`;
  if (digits.startsWith('54')) return digits;
  return digits;
}

function buildTransferenciaClientContactMessage(quote, quoteId) {
  const lines = [
    'Hola, vimos que hiciste una consulta en nuestra pagina web https://gestoriasonia.ar por una cotizacion de transferencia.',
    `Total estimado: ${quote.includeBreakdown ? quote.totalFormatted : 'a confirmar con la documentacion'}.`,
    '',
    'Datos de tu consulta:',
    `Tipo: ${quote.typeLabel}`,
    `Domicilio del titular nuevo en Misiones: ${quote.misionesLabel}`,
    `Precio de compra informado: ${quote.priceFormatted}`,
    `Firma del vendedor: ${quote.ageLabel}`,
    `Firma del comprador: ${quote.buyerSignatureLabel}`
  ];

  if (quote.includeBreakdown) {
    lines.push(
      '',
      'Detalle de la cotizacion:',
      `Formulario + Escribania + Honorarios: ${quote.serviceFeeFormatted}`,
      `Registro: ${quote.registryAmountFormatted}`,
      `Sellado total: ${quote.stampedTotalFormatted}`,
      `Liquidacion de sellos: ${quote.stampsFormatted}`,
      `Intereses: ${quote.interestFormatted}`,
      `Multas: ${quote.penaltyFormatted}`,
      `Total estimado: ${quote.totalFormatted}`
    );
  } else {
    lines.push('', quote.disclaimer || 'Necesitamos revisar la documentación antes de cotizar.');
  }

  if (quote.registryNote) lines.push('', quote.registryNote);
  if (quote.selladoNote) lines.push(quote.selladoNote);
  lines.push('', 'La cotizacion es orientativa y el valor exacto se confirma al revisar la documentacion.');

  return lines.join('\n');
}

function buildWhatsappContactHref(phone, message) {
  return `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
}

function buildConsumerWithdrawalCode() {
  const date = new Date();
  const stamp = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')
  ].join('');
  const suffix = crypto.randomInt(1000, 9999);

  return `ARREP-${stamp}-${suffix}`;
}

function parseJsonArray(value) {
  if (!value) return [];

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function resolveImageArray(value, folderName, fallback) {
  if (!Array.isArray(value)) return fallback || [];

  return value
    .map(item => resolveImageValue(item, folderName, null))
    .filter(Boolean);
}

function resolveImageValue(value, folderName, fallback) {
  if (value === null || value === undefined) return fallback || null;
  if (typeof value === 'string') return value.trim() || fallback || null;

  if (value.kind === 'existing' && typeof value.url === 'string') {
    return value.url.trim() || fallback || null;
  }

  if (value.kind === 'upload' && typeof value.dataUrl === 'string') {
    return saveDataUrlImage(folderName, value.name, value.dataUrl);
  }

  return fallback || null;
}

// Solo tipos raster seguros. SVG queda excluido a proposito: puede contener <script> y
// se ejecutaria como HTML al abrirse directo en el navegador (XSS almacenado).
const ALLOWED_IMAGE_MIME_TYPES = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp'
};
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

function saveDataUrlImage(folderName, originalName, dataUrl) {
  const match = typeof dataUrl === 'string' && dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) {
    throw createHttpError(400, 'Una imagen no tiene un formato valido.', true);
  }

  const mimeType = match[1].toLowerCase();
  // La extension la decide el MIME validado, nunca el nombre que manda el cliente.
  const extension = ALLOWED_IMAGE_MIME_TYPES[mimeType];
  if (!extension) {
    throw createHttpError(400, 'Tipo de imagen no permitido. Usa JPG, PNG, GIF o WEBP.', true);
  }

  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0) {
    throw createHttpError(400, 'Una imagen esta vacia o corrupta.', true);
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw createHttpError(413, 'La imagen es demasiado grande (maximo 8 MB).', true);
  }

  const safeBaseName = slugify(path.parse(originalName || 'imagen').name || 'imagen') || 'imagen';
  const fileName = `${Date.now()}-${crypto.randomUUID()}-${safeBaseName}${extension}`;
  const targetDir = path.join(UPLOADS_DIR, folderName);
  ensureDir(targetDir);

  fs.writeFileSync(path.join(targetDir, fileName), buffer);
  return path.posix.join('uploads', folderName, fileName);
}

// Borra del disco las imagenes subidas (bajo uploads/) que referencia una fila de auto/inmueble.
// No toca imagenes semilla que viven en img/. Tolerante a errores (no rompe el flujo).
function deleteUploadedImagesForRow(row) {
  if (!row) return;
  const refs = new Set();
  if (row.cover_image) refs.add(row.cover_image);
  for (const g of parseJsonArray(row.gallery_json)) refs.add(g);

  for (const ref of refs) {
    if (typeof ref !== 'string') continue;
    const rel = ref.replace(/^\/+/, '');
    if (!rel.startsWith('uploads/')) continue; // solo archivos que subimos nosotros
    const abs = path.resolve(ROOT_DIR, rel);
    // Defensa: asegurarse de que sigue dentro de uploads/
    if (!abs.startsWith(UPLOADS_DIR + path.sep)) continue;
    try { fs.unlinkSync(abs); } catch {}
  }
}

function slugify(value) {
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}
function isValidIp(value) {
  if (typeof value !== 'string' || value.length > 45) return false;
  // IPv4 simple o IPv6 (hex + dos puntos); suficiente para no guardar basura arbitraria.
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(value) || /^[0-9a-fA-F:.]+$/.test(value);
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) {
    const first = String(forwarded).split(',')[0].trim();
    if (isValidIp(first)) return first;
  }
  return req.socket.remoteAddress || null;
}

async function getGeoForIp(ip) {
  const empty = {
    query: null,
    country: null,
    countryCode: null,
    city: null,
    region: null,
    regionCode: null,
    district: null,
    zip: null,
    lat: null,
    lon: null,
    timezone: null,
    isp: null,
    org: null,
    as: null,
    asname: null,
    mobile: null,
    proxy: null,
    hosting: null
  };
  if (TEST_MODE || !ip || ip === '::1' || ip === '127.0.0.1' || ip === '::ffff:127.0.0.1') return empty;

  const cached = geoCache.get(ip);
  if (cached && Date.now() - cached.cachedAt < GEO_CACHE_TTL_MS) {
    return { ...empty, ...cached };
  }

  try {
    const fields = [
      'status',
      'message',
      'query',
      'country',
      'countryCode',
      'region',
      'regionName',
      'city',
      'district',
      'zip',
      'lat',
      'lon',
      'timezone',
      'isp',
      'org',
      'as',
      'asname',
      'mobile',
      'proxy',
      'hosting'
    ].join(',');
    const res = await fetch(`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=${fields}&lang=es`, { signal: AbortSignal.timeout(3000) });
    const data = await res.json();
    if (data.status && data.status !== 'success') return empty;

    const geo = {
      query: data.query || null,
      country: data.country || null,
      countryCode: data.countryCode || null,
      city: data.city || null,
      region: data.regionName || null,
      regionCode: data.region || null,
      district: data.district || null,
      zip: data.zip || null,
      lat: data.lat || null,
      lon: data.lon || null,
      timezone: data.timezone || null,
      isp: data.isp || null,
      org: data.org || null,
      as: data.as || null,
      asname: data.asname || null,
      mobile: typeof data.mobile === 'boolean' ? data.mobile : null,
      proxy: typeof data.proxy === 'boolean' ? data.proxy : null,
      hosting: typeof data.hosting === 'boolean' ? data.hosting : null,
      cachedAt: Date.now()
    };
    geoCache.set(ip, geo);
    return { ...empty, ...geo };
  } catch {
    return empty;
  }
}

async function getGoogleReviews() {
  const hasPlacesConfig = !TEST_MODE && Boolean(GOOGLE_PLACES_API_KEY && GOOGLE_PLACE_ID);

  if (!hasPlacesConfig) {
    return buildGoogleReviewsFallback('missing_credentials');
  }

  if (reviewsCache.data && Date.now() < reviewsCache.expiresAt) {
    return reviewsCache.data;
  }

  if (!reviewsCache.loading) {
    reviewsCache.loading = loadGoogleReviews().finally(() => { reviewsCache.loading = null; });
  }
  return reviewsCache.loading;
}

async function loadGoogleReviews() {
  try {
    const place = GOOGLE_PLACE_ID.trim().replace(/^places\//, '');
    const url = `https://places.googleapis.com/v1/places/${encodeURIComponent(place)}?languageCode=es`;
    const placesRes = await fetch(url, {
      headers: { 'X-Goog-Api-Key': GOOGLE_PLACES_API_KEY.trim(), 'X-Goog-FieldMask': 'rating,userRatingCount,reviews' },
      signal: AbortSignal.timeout(5000)
    });
    const placesData = await placesRes.json().catch(() => ({}));

    if (!placesRes.ok) {
      const code = placesData?.error?.details?.find(d => d.reason)?.reason || placesData?.error?.status;
      throw new Error(`HTTP ${placesRes.status} ${String(code || '').replace(/[^A-Z_]/g, '').slice(0, 60)}`);
    }

    const reviews = (placesData.reviews || []).map(normalizePlacesReview).filter(r => r.author && r.text && r.rating);

    const result = {
      fallback: false,
      rating: placesData.rating ?? null,
      totalReviewCount: placesData.userRatingCount ?? null,
      reviews,
      reviewsUrl: GOOGLE_REVIEWS_URL,
      fetchedAt: new Date().toISOString()
    };

    reviewsCache.data = result;
    reviewsCache.expiresAt = Date.now() + REVIEWS_CACHE_TTL_MS;

    return result;
  } catch (err) {
    console.error('[reviews] Error al obtener reseñas de Google Places:', err.message);
    reviewsCache.data = buildGoogleReviewsFallback('google_places_error');
    reviewsCache.expiresAt = Date.now() + 15 * 60 * 1000;
    return reviewsCache.data;
  }
}

function normalizePlacesReview(review) {
  const author = review.authorAttribution || {};
  const publishTime = review.publishTime || '';
  const reviewId = (review.name || '').split('/').pop() || `${author.displayName || 'review'}-${publishTime}`;

  return {
    id: reviewId,
    author: author.displayName || '',
    authorUrl: author.uri || null,
    reviewUrl: review.googleMapsUri || null,
    photoUrl: author.photoUri || null,
    rating: [1, 2, 3, 4, 5].includes(review.rating) ? review.rating : null,
    text: review.text?.text || review.originalText?.text || '',
    createTime: publishTime,
    relativeTime: review.relativePublishTimeDescription || formatReviewRelativeTime(publishTime)
  };
}

function buildGoogleReviewsFallback(reason) {
  return {
    fallback: true,
    reason,
    rating: null,
    totalReviewCount: null,
    reviews: [],
    reviewsUrl: GOOGLE_REVIEWS_URL,
    fetchedAt: new Date().toISOString()
  };
}


function formatReviewRelativeTime(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return '';

  const diffMs = Date.now() - date.getTime();
  const dayMs = 24 * 60 * 60 * 1000;
  const days = Math.max(0, Math.floor(diffMs / dayMs));
  if (days < 1) return 'hoy';
  if (days < 30) return `hace ${days} ${days === 1 ? 'd\u00eda' : 'd\u00edas'}`;

  const months = Math.floor(days / 30);
  if (months < 12) return `hace ${months} ${months === 1 ? 'mes' : 'meses'}`;

  const years = Math.floor(days / 365);
  return `hace ${years} ${years === 1 ? 'a\u00f1o' : 'a\u00f1os'}`;
}

function ensureDir(target) {
  if (!fs.existsSync(target)) {
    fs.mkdirSync(target, { recursive: true });
  }
}
async function getGmailAccessToken() {
  if (!GMAIL_CLIENT_ID || !GMAIL_CLIENT_SECRET || !GMAIL_REFRESH_TOKEN) return null;
  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: GMAIL_CLIENT_ID,
        client_secret: GMAIL_CLIENT_SECRET,
        refresh_token: GMAIL_REFRESH_TOKEN,
        grant_type: 'refresh_token'
      }),
      signal: AbortSignal.timeout(8000)
    });
    const data = await res.json();
    if (!data.access_token) {
      // Registrar la causa real (ej. invalid_grant = refresh token revocado) para diagnosticar.
      console.error('[Gmail] No se obtuvo access token:', data.error || 'desconocido', data.error_description || '');
    }
    return data.access_token || null;
  } catch (err) {
    console.error('[Gmail] Error obteniendo access token:', err.message);
    return null;
  }
}

async function sendGmailNotification(subject, htmlBody, options = {}) {
  if (TEST_MODE) return { sent: false, reason: 'test_mode' };
  const accessToken = await getGmailAccessToken();
  if (!accessToken) {
    console.warn('[Gmail] No se pudo obtener access token. Verificar variables de entorno GMAIL_*.');
    return { sent: false, reason: 'missing_access_token', message: 'No se pudo obtener access token.' };
  }
  let recipientList = [];
  const recipientType = options.recipientType === 'contact' ? 'contact' : 'transferencia';
  const recipientTable = recipientType === 'contact' ? 'contact_email_recipients' : 'email_recipients';
  try {
    recipientList = allRows(`SELECT email FROM ${recipientTable}`).map(r => r.email);
  } catch {}
  if (!recipientList.length) {
    recipientList = GMAIL_TO_EMAIL.split(',').map(e => e.trim()).filter(Boolean);
  }
  if (!recipientList.length) {
    console.warn('[Gmail] No hay destinatarios configurados.');
    return { sent: false, reason: 'missing_recipients', message: 'No hay destinatarios configurados.' };
  }
  const recipients = recipientList.join(', ');
  const emailLines = [
    `From: Gestoria Sonia <${GMAIL_FROM_EMAIL}>`,
    `To: ${recipients}`,
  ];
  if (options.replyTo && isValidEmail(options.replyTo)) {
    emailLines.push(`Reply-To: ${options.replyTo}`);
  }
  emailLines.push(
    `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
    '',
    htmlBody
  );
  const raw = Buffer.from(emailLines.join('\r\n')).toString('base64url');
  try {
    const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw }),
      signal: AbortSignal.timeout(10000)
    });
    if (res.ok) {
      console.log(`[Gmail] Email de ${options.logLabel || 'notificacion'} enviado OK.`);
      return { sent: true, message: `Enviado a ${recipients}` };
    } else {
      const err = await res.json().catch(() => ({}));
      console.error('[Gmail] Error al enviar:', JSON.stringify(err));
      return { sent: false, reason: 'gmail_error', message: err.error?.message || 'Error de Gmail.' };
    }
  } catch (err) {
    console.error('[Gmail] Fallo de red:', err.message);
    return { sent: false, reason: 'network_error', message: err.message };
  }
}

function buildContactMessageEmailHtml(contactMessage, ip, messageId) {
  const now = new Date().toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });
  const replyHref = `mailto:${encodeURIComponent(contactMessage.email)}?subject=${encodeURIComponent(`Respuesta a tu consulta #${messageId}`)}`;
  const rows = [
    ['ID de consulta', `#${messageId}`],
    ['Nombre', contactMessage.fullName],
    ['Correo electronico', contactMessage.email],
    ['Pagina de origen', contactMessage.pageUrl || 'No disponible'],
    ['IP del cliente', ip || 'No disponible'],
    ['Fecha y hora', now],
  ];
  const renderRows = rowsToRender => rowsToRender.map(([label, value]) =>
    `<tr><td style="padding:8px 12px;border:1px solid #ddd;background:#f5f7fa;font-weight:600;white-space:nowrap">${escapeHtml(label)}</td><td style="padding:8px 12px;border:1px solid #ddd">${escapeHtml(value || '-')}</td></tr>`
  ).join('');
  const messageHtml = escapeHtml(contactMessage.message).replace(/\r?\n/g, '<br>');

  return `<!DOCTYPE html><html><body style="font-family:Arial,sans-serif;color:#222;max-width:640px;margin:0 auto">
  <h2 style="margin:0;padding:16px 20px;background:#171311;color:#fff;border-radius:6px 6px 0 0">Nueva consulta web #${messageId}</h2>
  <table style="width:100%;border-collapse:collapse;border:1px solid #ddd;border-top:none">
    ${renderRows(rows)}
  </table>
  <h3 style="margin:18px 0 8px;font-size:15px;color:#171311">Mensaje del cliente</h3>
  <div style="padding:14px 16px;border:1px solid #ddd;border-radius:6px;background:#fffdfb;line-height:1.6">${messageHtml}</div>
  <div style="margin:22px 0 18px;text-align:center">
    <a href="${replyHref}" style="display:inline-block;padding:13px 22px;background:#b44a2f;color:#fff;text-decoration:none;border-radius:6px;font-weight:700">Responder por email</a>
  </div>
  <p style="margin-top:20px;font-size:11px;color:#999">Gestoria Sonia - Notificacion automatica del formulario de contacto</p>
</body></html>`;
}

function buildTransferenciaQuoteEmailHtml(quote, ip, rawBody, quoteId, geo = {}) {
  const now = new Date().toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });
  const contactHref = buildWhatsappContactHref(quote.clientWhatsapp, buildTransferenciaClientContactMessage(quote, quoteId));
  const coordinates = geo.lat !== null && geo.lat !== undefined && geo.lon !== null && geo.lon !== undefined
    ? `${geo.lat}, ${geo.lon}`
    : null;
  const booleanLabel = value => {
    if (value === true) return 'Si';
    if (value === false) return 'No';
    return 'No disponible';
  };

  const mainRows = [
    ['ID de cotizacion', `#${quoteId}`],
    ['Tipo de vehiculo', quote.typeLabel],
    ['Domicilio en Misiones', quote.misionesLabel],
    ['Precio de compra', quote.priceFormatted],
    ['Firma vendedor', quote.ageLabel],
    ['Firma comprador', quote.buyerSignatureLabel],
    ['WhatsApp del cliente', quote.clientWhatsapp],
  ];

  const breakdownRows = quote.includeBreakdown ? [
    ['Formulario + Escribania + Honorarios', quote.serviceFeeFormatted],
    ['Registro', quote.registryAmountFormatted],
    ['Sellado total', quote.stampedTotalFormatted],
    ['Liquidacion de sellos', quote.stampsFormatted],
    ['Intereses', quote.interestFormatted],
    ['Multas', quote.penaltyFormatted],
    ['Total estimado', quote.totalFormatted],
  ] : [];

  const techRows = [
    ['IP del cliente', ip || 'No disponible'],
    ['IP consultada', geo.query || ip || 'No disponible'],
    ['Ciudad', geo.city || 'No disponible'],
    ['Region / provincia', geo.region || 'No disponible'],
    ['Pais', [geo.country, geo.countryCode].filter(Boolean).join(' - ') || 'No disponible'],
    ['Distrito / barrio', geo.district || 'No disponible'],
    ['Codigo postal', geo.zip || 'No disponible'],
    ['Coordenadas aproximadas', coordinates || 'No disponible'],
    ['Zona horaria', geo.timezone || 'No disponible'],
    ['Proveedor de internet', geo.isp || 'No disponible'],
    ['Organizacion / red', geo.org || 'No disponible'],
    ['ASN', [geo.as, geo.asname].filter(Boolean).join(' - ') || 'No disponible'],
    ['Conexion movil', booleanLabel(geo.mobile)],
    ['Proxy/VPN detectado', booleanLabel(geo.proxy)],
    ['Hosting/datacenter detectado', booleanLabel(geo.hosting)],
    ['Fecha y hora', now],
  ];

  const renderRows = rows => rows.map(([label, value]) =>
    `<tr><td style="padding:7px 12px;border:1px solid #ddd;background:#f5f7fa;font-weight:600;white-space:nowrap">${escapeHtml(label)}</td><td style="padding:7px 12px;border:1px solid #ddd">${value ? escapeHtml(value) : '—'}</td></tr>`
  ).join('');

  const notesHtml = [quote.registryNote, quote.selladoNote, !quote.includeBreakdown && quote.disclaimer]
    .filter(Boolean)
    .map(n => `<p style="margin:6px 0;padding:8px 12px;background:#fff3cd;border-left:4px solid #ffc107;border-radius:3px">📌 ${escapeHtml(n)}</p>`)
    .join('');

  return `<!DOCTYPE html><html><body style="font-family:Arial,sans-serif;color:#222;max-width:640px;margin:0 auto">
  <h2 style="margin:0;padding:16px 20px;background:#1a3a5c;color:#fff;border-radius:6px 6px 0 0">📋 Nueva cotizacion de transferencia #${quoteId}</h2>
  <table style="width:100%;border-collapse:collapse;border:1px solid #ddd;border-top:none">
    ${renderRows(mainRows)}
  </table>
  ${breakdownRows.length ? `
  <h3 style="margin:16px 0 4px;font-size:14px;color:#1a3a5c">Desglose de costos</h3>
  <table style="width:100%;border-collapse:collapse;border:1px solid #ddd">
    ${renderRows(breakdownRows)}
  </table>` : ''}
  ${notesHtml}
  <h3 style="margin:16px 0 4px;font-size:13px;color:#555">Datos tecnicos</h3>
  <table style="width:100%;border-collapse:collapse;border:1px solid #ddd">
    ${renderRows(techRows)}
  </table>
  <div style="margin:22px 0 18px;text-align:center">
    <a href="${contactHref}" style="display:inline-block;padding:13px 22px;background:#25d366;color:#fff;text-decoration:none;border-radius:6px;font-weight:700">Contactar con el cliente</a>
    <p style="margin:10px 0 0;font-size:12px;color:#666">
      Si el boton no abre, usa este enlace:
      <a href="${contactHref}" style="color:#1a3a5c;text-decoration:underline">abrir WhatsApp con el mensaje cargado</a>
    </p>
  </div>
  <p style="margin-top:20px;font-size:11px;color:#999">Gestoria Sonia — Notificacion automatica del cotizador de transferencias</p>
</body></html>`;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function nowIso() {
  return new Date().toISOString();
}

// Cache de prepared statements: evita re-parsear/compilar el mismo SQL en cada request
// (el conjunto de queries del archivo es fijo y acotado). Declarado arriba por uso en arranque.
function prepareCached(sql) {
  let stmt = statementCache.get(sql);
  if (!stmt) {
    stmt = db.prepare(sql);
    statementCache.set(sql, stmt);
  }
  return stmt;
}

function getRow(sql, ...params) {
  return prepareCached(sql).get(...params);
}

function allRows(sql, ...params) {
  return prepareCached(sql).all(...params);
}

function runStatement(sql, ...params) {
  return prepareCached(sql).run(...params);
}
