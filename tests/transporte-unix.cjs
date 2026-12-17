'use strict';

const http = require('node:http');
const { buffer } = require('node:stream/consumers');

// Hostinger restringe los puertos TCP incluso en localhost. Solo el proceso
// hijo de prueba escucha en este socket (o en una tubería local en Windows).
if (require.main === module) {
  const socketPath = process.argv[2];
  if (process.env.NODE_ENV !== 'test' || !process.env.GS_TEST_DIR || !socketPath || !process.send) {
    throw new Error('El transporte local requiere un proceso de prueba aislado.');
  }
  const listen = http.Server.prototype.listen;
  http.Server.prototype.listen = function () {
    http.Server.prototype.listen = listen;
    return listen.call(this, socketPath, () => process.send({ socketPath: this.address() }));
  };
  require('../server.js');
}

module.exports = function request(socketPath, path, { method, headers, signal, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, path, method, headers, signal, agent: false }, async res => {
      try {
        const bytes = await buffer(res);
        resolve(new Response(bytes.length ? bytes : null, { status: res.statusCode, headers: res.headers }));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
    req.end(body);
  });
};
