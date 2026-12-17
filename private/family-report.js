'use strict';

const { createHash } = require('node:crypto');

// Exclusivo del bot de Gestoría. No hay destinatario predeterminado ni se consulta
// la agenda. La confirmación del grupo exacto se configura fuera del repositorio.
module.exports = function familyReport({ db, env = process.env, request = fetch, clock = () => new Date() }) {
  const token = env.GS_FAMILY_BOT_TOKEN;
  const group = env.GS_FAMILY_GROUP_ID;
  if (env.NODE_ENV !== 'production' || !/^-[1-9]\d{1,15}$/.test(group || '') ||
      !/^\d+:[\w-]+$/.test(token || '') || env.GS_APPROVED_DAILY_GROUP !== group) return null;
  db.exec(`CREATE TABLE IF NOT EXISTS family_receipts (
    date TEXT PRIMARY KEY, destination TEXT NOT NULL, sha256 TEXT NOT NULL, state TEXT NOT NULL,
    created_at TEXT NOT NULL, message_id INTEGER)`);
  const reserve = db.prepare("INSERT OR IGNORE INTO family_receipts VALUES(?,?,?,'pending',?,NULL)");
  const receipt = db.prepare('UPDATE family_receipts SET state=?,message_id=? WHERE date=?');
  const get = db.prepare('SELECT message FROM daily_reports WHERE date=?');
  return async function deliver() {
    const now = clock();
    const local = new Date(now.getTime() - 3*3600000);
    // Sin mensajes nocturnos, históricos ni acumulados al reiniciar.
    if (local.getUTCHours() < 8 || local.getUTCHours() >= 12) return;
    const date = new Date(local.getTime() - 86400000).toISOString().slice(0,10);
    const message = get.get(date)?.message;
    if (!message || !message.startsWith('Gestoría Sonia · ') || message.length > 4000) return;
    const hash = createHash('sha256').update(message).digest('hex');
    // La primera reserva gana, incluso ante ejecuciones simultáneas o respuesta incierta.
    if (!reserve.run(date,group,hash,now.toISOString()).changes) return;
    let state = 'unknown', id = null;
    try {
      const response = await request('https://api.telegram.org/bot' + token + '/sendMessage', {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(15000),
        headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ chat_id:group, text:message, protect_content:true })
      });
      const body = await response.json();
      if (response.ok && body.ok === true && String(body.result?.chat?.id) === group &&
          Number.isSafeInteger(body.result.message_id) && body.result.message_id > 0) {
        id = body.result.message_id;
        state = 'accepted';
      } else if (body.ok === false && response.status >= 400 && response.status < 500) {
        state = 'failed';
      }
    } catch { /* No registrar la URL, el token ni respuestas de terceros. */ }
    receipt.run(state,id,date);
    if (state !== 'accepted') console.warn('[informe] Revisar recibo del grupo · ' + date + ' · ' + state);
    return state;
  };
};
