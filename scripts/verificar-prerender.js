/**
 * Avisa si el contenido de las paginas de servicio quedo desactualizado.
 *
 * EL PROBLEMA QUE EVITA
 * ---------------------
 * Los textos de los servicios viven en js/site.js (GESTORIA_SERVICE_DETAILS) y se
 * copian al HTML al correr "npm run seo". Si alguien edita un texto y NO corre ese
 * comando, el sitio se ve bien en el navegador (el JavaScript lo corrige al vuelo)
 * pero Google sigue leyendo el texto viejo. Es un error silencioso: no rompe nada
 * visible, solo perjudica el posicionamiento.
 *
 * Este script lo detecta antes de publicar. Se ejecuta solo desde subir-cambios.bat.
 */

'use strict';

const PRERENDER = require('./prerender-servicios');

// Que servicio corresponde a cada pagina.
const PAGINAS = {
  'transferencia-automotor.html': 'transferencias',
  'informe-de-dominio.html': 'informe-dominio',
  'denuncia-de-venta.html': 'denuncia-venta',
  'cedula-y-titulo-automotor.html': 'cedula-titulo',
  'inscripcion-0km.html': 'inscripcion-0km',
  'prendas-y-tramites-registrales.html': 'prendas-registrales',
  'asesoramiento-automotor.html': 'asesoramiento',
  'boleto-compra-venta-inmuebles.html': 'boleto-compra-venta',
  'contratos-de-alquiler.html': 'contratos-alquiler',
};

function main() {
  let resultado;
  try {
    resultado = PRERENDER.verificarFrescura(PAGINAS);
  } catch (error) {
    console.error('');
    console.error('  No se pudo verificar el contenido de las paginas de servicio.');
    console.error('  Motivo: ' + error.message);
    console.error('');
    process.exitCode = 1;
    return;
  }

  const { desactualizadas, revisadas } = resultado;

  if (desactualizadas.length === 0) {
    console.log(`Contenido de servicios: al dia (${revisadas} paginas revisadas).`);
    return;
  }

  console.error('');
  console.error('  ATENCION: hay paginas de servicio con el contenido desactualizado.');
  console.error('');
  desactualizadas.forEach(d => console.error(`    - ${d.archivo}  (${d.motivo})`));
  console.error('');
  console.error('  Google leeria la version vieja de estos textos.');
  console.error('  Para arreglarlo, ejecuta este comando y volve a intentar:');
  console.error('');
  console.error('      npm run seo');
  console.error('');
  process.exitCode = 1;
}

main();
