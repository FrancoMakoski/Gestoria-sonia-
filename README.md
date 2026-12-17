# Gestoría Sonia — sitio web con panel administrativo

Sitio web para una gestoría de Jardín América (Misiones, Argentina): gestoría del automotor e inmobiliaria, seguros y publicación de autos e inmuebles en venta.

## Stack

- **Frontend:** HTML, CSS y JavaScript (sitio estático).
- **Panel administrativo:** Node.js sin frameworks, con base de datos SQLite.
- Las páginas públicas se sirven desde el mismo origen que la API de Node.js. El panel, las consultas, las estadísticas y el mapa dinámico necesitan el servidor y almacenamiento persistente.

## Funcionalidades

- Páginas públicas de servicios, autos e inmuebles conectadas a la base de datos.
- Panel administrativo con login y manejo de sesión.
- CRUD de autos e inmuebles, con carga de portada y galería de imágenes.
- Cotizador de transferencias y formularios de contacto/reserva.
- Bandeja privada de contactos, presupuestos y solicitudes de arrepentimiento. Permite buscar por nombre, texto o teléfono, filtrar avisos y guardar el seguimiento y las notas.
- Indicadores de los últimos 30 días con páginas vistas, consultas, contrataciones, clics en WhatsApp y campañas de Instagram y Google.

## Cómo iniciar (desarrollo)

Requiere Node.js 24 o superior.

```bash
npm start
```

- Sitio: [http://localhost:3000](http://localhost:3000)
- Panel: [http://localhost:3000/admin.html](http://localhost:3000/admin.html)

La cuenta de administrador se crea en el primer arranque y la clave se define con la variable de entorno `ADMIN_PASSWORD`. Cambiá la clave desde la pestaña **Cuenta** del panel después del primer acceso.

## Archivos principales

- `server.js` — servidor HTTP, autenticación y API.
- `admin.html` + `js/admin.js` — panel administrativo.
- `js/site.js` — lógica pública del sitio.
- `private/inbox.js`, `private/requests.js` y `private/quote.js` — seguimiento privado, control de reintentos y recálculo de presupuestos.
- `js/transferencia-calculator-core.js` — la función `calculateWebQuote` se usa en el navegador y en el servidor. Las tasas del estimador y los honorarios deben revisarse antes de modificarlos. El cómputo orientativo de días hábiles excluye los fines de semana y no descuenta feriados.
- `media/guia-transferencia-2026-12-17.mp4` y su póster — guía ilustrada y sin audio, con instrucciones equivalentes en la página.

## Verificación y publicación

1. Ejecutá `npm run seo` si cambian los servicios, etiquetas o plantillas. El contenido de las nueve fichas se genera a partir de `js/site.js` y las plantillas. El servidor filtra el mapa de acuerdo con los servicios activos.
2. Ejecutá `node scripts/cache-bust.js`, `node scripts/verificar-prerender.js` y `npm test`. Las pruebas crean su propia base temporal, separada de las consultas reales, con las conexiones a proveedores desactivadas.
3. Revisá los archivos y subí la versión a `main` con `scripts/subir-cambios.bat` o mediante Git. Cada dos minutos una tarea de Hostinger consulta esa rama. Si hay cambios, repite las pruebas fuera del sitio, respalda SQLite y actualiza los archivos de código. Conservá aparte el respaldo de las fotos subidas desde el panel.
4. Verificá en el dominio publicado la portada, las siete vueltas a servicios, el acceso autenticado y las respuestas de `/sitemap.xml` y `/api/reviews`.

### Publicación automática en Hostinger

La tarea programada usa una copia fija de `scripts/publicar-hostinger.py` en la carpeta privada `sincronizacion/`, junto a `nodejs/`. Usa Git en modo lectura y Node 22 del alojamiento. No requiere una PC encendida. La publicación está separada del despliegue administrado de hPanel. Evitá activar ambos a la vez.

- La referencia publicada queda en `actual`. Revisá `estado.json`, `publicaciones.log` y, ante un error, `error.log` y `diagnostico.log` dentro de esa carpeta. Con `python3 publicar.py --comprobar` se puede ensayar sin publicar. La opción `GS_SOCKET_TEST=1` usa un socket privado para las pruebas HTTP.
- El proceso conserva los datos, las cargas, los archivos ocultos y la configuración del alojamiento. Guarda las tres últimas copias automáticas de SQLite en `copias/`. Si falla la comprobación de la API o de la portada después del reinicio, revierte el código y conserva la base en uso. Las migraciones deben ser compatibles con la versión anterior.
- Para pausar, creá el archivo `pausa` en la carpeta privada. Retiralo para reanudar. Si una revisión queda en `rechazada`, corregila con un nuevo commit en `main`. Para volver a una versión anterior usá `git revert` y subí el resultado. Evitá reescribir el historial.
- Si cambia el publicador, revisá e instalá por separado su copia privada. Las dependencias nuevas, los cambios de entorno y las modificaciones directas en archivos publicados requieren revisión en el alojamiento.

### Opiniones de clientes

En `index.html#opiniones` hay una selección consultada el 17 de diciembre de 2026 en la [pestaña de reseñas de Google Maps](https://www.google.com/maps/place/GESTOR%C3%8DA+Sonia+Altamirano/@-27.037138,-55.2350133,15z/data=!4m8!3m7!1s0x94f8111272795481:0xbfaf381b9d3beff9!8m2!3d-27.0371066!4d-55.2348587!9m1!1b1!16s%2Fg%2F11pvy5dtw_!5m1!1e1). Las cinco opiniones escritas enlazan a sus originales. El promedio de 4,9 sobre 5 considera las siete valoraciones, incluidas las dos sin texto.

La selección fechada se ve también sin JavaScript o si falla Google Places. Cuando el servidor devuelve datos válidos, `initHomeReviews` actualiza la sección. Para refrescar la copia de la portada, revisá el promedio, la cantidad, la fecha y cada comentario con su vínculo de «Compartir reseña» en Maps. Actualizá también la prueba de cantidad si cambia el número de comentarios publicados.

Para registrar las campañas, usá `utm_source=google` o `utm_source=instagram` y `utm_campaign=transferencias` o `utm_campaign=seguros`. Las aperturas de WhatsApp se cuentan aparte de los formularios recibidos. La reserva se mide desde el evento del calendario integrado. Visitar la página de agradecimiento no confirma un turno.
