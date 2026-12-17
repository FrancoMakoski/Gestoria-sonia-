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
- Indicadores de los últimos 30 días e informe por fecha con clics, consultas, turnos del calendario integrado, contrataciones y campañas de Instagram, TikTok, Facebook y Google.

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
- `js/transferencia-calculator-core.js` — el navegador y el servidor usan `calculateWebQuote`. Desde la versión 2 el Registro se calcula desde la primera firma y Sellos desde la última, con calendarios y valuaciones independientes. Se deriva a revisión si el mínimo puede incidir o si hay incertidumbre en el tramo de la multa. Actualizar los feriados administrativos, contrastar el calendario de ATM y revisar `MODULE_REVIEW_LIMIT` con cada actualización del MRPA. Los honorarios son propios de la gestoría.
- `tests/transferencia.test.js` conserva los once ejemplos de ATM del 17/12/2026 y verifica el recálculo del servidor. El informe local del proyecto está en `../Informes/Web/2026-12-17 - Correccion del cotizador.md`.
- `media/guia-transferencia-2026-12-17.mp4` y su póster — la guía sin audio muestra los rangos anteriores. La página explica el cambio a fechas exactas.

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

## Informe diario y campañas · 17/12/2026

En `/admin#informe`, elegí **Ayer**, **Hoy** o una fecha de los últimos 90 días. En **Resultados por campaña** elegí origen y destino, y copiá el enlace para cada publicación. El generador usa el dominio principal, incluso en la vista local. **Copiar texto** copia solo el resumen. No realiza envíos.

El catálogo de `js/buttons.js` permite clasificar los controles sin registrar su texto libre. `private/campaigns.js` acepta cuatro orígenes y cinco temas. La última campaña válida de la pestaña acompaña contactos, cotizaciones e intentos de WhatsApp. Si el navegador bloquea el almacenamiento, solo se conserva durante la carga actual. Un intento de WhatsApp puede formar parte de los clics. La reserva se mide desde el evento del calendario integrado. Visitar la página de agradecimiento no confirma un turno.

El seguimiento privado sigue en **Consultas**. `private/daily-report.js` cuenta cada alta una vez y cada primera marca de contratación el día en que ocurre, aunque la consulta sea anterior. El indicador mensual de la bandeja sigue midiendo el estado actual de las altas de los últimos 30 días. Los arrepentimientos no cuentan como clientes. El texto compartible no incluye contactos, importes de compra, conversaciones ni direcciones IP.

### Cierres en el servidor

- Los cierres se guardan en `daily_reports` desde el primer día de medición. La vista del panel se calcula al consultar para reflejar las últimas correcciones. `GET /api/admin/daily-report?date=AAAA-MM-DD` y `PUT /api/admin/daily-report/social` exigen sesión. Los cambios manuales se protegen por versión y no reemplazan una fuente automática.
- El servidor revisa al arrancar y cada cinco minutos. Desde las 08:00 de Misiones prepara el día calendario anterior. Para que el cierre no dependa de que Passenger esté activo, ejecutar también `node server.js --informe-diario` desde el directorio de la aplicación con el mismo entorno privado del servidor. Horarios sugeridos para el programador del alojamiento en UTC, 10:30 y 11:00. No instalar otra copia de la base ni escribir credenciales en las tareas o en Git. La programación externa se configura por separado en el alojamiento.
- `private/social.js` solo hace lecturas cuando están configurados el identificador y el token de esa red. Revisa los tres días anteriores desde las 07:30 de Misiones. Verificar con la cuenta real el acceso, la fecha que devuelve cada plataforma, las métricas disponibles y la vigencia del token. Los errores genéricos quedan en `social_sync`. Un día sin datos puede completarse a mano. Si ya hay datos manuales se conservan.
- Para [Instagram profesional](https://developers.facebook.com/docs/graph-api/reference/shadow-ig-user/insights/) usar `GS_INSTAGRAM_ID` y `GS_INSTAGRAM_TOKEN` de Graph API con acceso a Insights por Facebook Login. Para la [página de Facebook](https://developers.facebook.com/docs/graph-api/reference/insights/) usar `GS_FACEBOOK_ID` y `GS_FACEBOOK_TOKEN`. Para [TikTok for Business](https://business-api.tiktok.com/portal/docs/get-profile-data-of-a-tiktok-account/v1.3) usar `GS_TIKTOK_ID` y `GS_TIKTOK_TOKEN` con acceso a las métricas diarias. El código consulta vistas y alcance, e interacciones para Instagram y TikTok. Los seguidores al cierre y los mensajes recibidos solo se cargan manualmente. Las tres integraciones se probaron con respuestas simuladas.
- El adaptador opcional `private/family-report.js` usa [Telegram Bot API](https://core.telegram.org/bots/api#sendmessage). Por defecto está inactivo. Solo tras confirmar el grupo, sus integrantes, la frecuencia y el contenido con Franco se configura en producción un bot exclusivo mediante `GS_FAMILY_BOT_TOKEN`, el ID negativo del grupo en `GS_FAMILY_GROUP_ID` y el mismo destino autorizado en `GS_APPROVED_DAILY_GROUP`. El bot privado de Amazon no interviene. Se reserva una única salida por fecha entre las 08:00 y el mediodía de Misiones, siempre de ayer. Nunca se envían históricos en bloque. En `family_receipts`, `accepted` con identificador acredita la aceptación por Telegram. Si hay un estado pendiente, incierto o fallido, comprobar el recibo y el chat antes de tomar otra medida. No borrar el recibo para forzar un reintento.
- `NODE_ENV=test` exige almacenamiento separado, bloquea conexiones a los proveedores y marca el texto como demostración. En Windows se puede verificar el otro transporte con `$env:GS_SOCKET_TEST='1'` antes de `npm test`.
