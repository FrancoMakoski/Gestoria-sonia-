# Gestoría Sonia — sitio web con panel administrativo

Sitio web para una gestoría de Jardín América (Misiones, Argentina): gestoría del automotor e inmobiliaria, seguros y publicación de autos e inmuebles en venta.

## Stack

- **Frontend:** HTML, CSS y JavaScript (sitio estático).
- **Panel administrativo:** Node.js sin frameworks, con base de datos SQLite.
- El sitio público se hostea como estático; el panel corre en local.

## Funcionalidades

- Páginas públicas de servicios, autos e inmuebles conectadas a la base de datos.
- Panel administrativo con login y manejo de sesión.
- CRUD de autos e inmuebles, con carga de portada y galería de imágenes.
- Cotizador de transferencias y formularios de contacto/reserva.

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
