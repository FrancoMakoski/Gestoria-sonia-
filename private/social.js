'use strict';

// Solo lectura. Cada destino es fijo y las credenciales se usan exclusivamente en headers.
// No se solicitan perfiles, comentarios, mensajes ni información de los seguidores.
function count(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  return Number.isInteger(value) && value >= 0 && value <= 2147483647 ? value : null;
}

async function collect(network, date, { id, token }, request = fetch) {
  const result = { date, network, views:null, reach:null, interactions:null, followers:null, messages:null };
  const tiktok = network === 'tiktok';
  if (!['instagram','facebook','tiktok'].includes(network) || !token ||
      !(tiktok ? /^[\w.-]{1,200}$/ : /^\d{1,40}$/).test(id)) throw new Error('config');
  let url;
  if (tiktok) {
    url = new URL('https://business-api.tiktok.com/open_api/v1.3/business/get/');
    url.search = new URLSearchParams({ business_id:id, start_date:date, end_date:date,
      fields:JSON.stringify(['video_views','unique_video_views','likes','comments','shares']) });
  } else {
    url = new URL('https://graph.facebook.com/v27.0/' + id + '/insights');
    const since = Date.parse(date + 'T03:00:00Z') / 1000;
    url.search = new URLSearchParams({ since, until:since + 86400, period:'day',
      ...(network === 'instagram'
        ? { metric:'views,reach,total_interactions', metric_type:'total_value' }
        : { metric:'page_media_view,page_total_media_view_unique' }) });
  }
  const response = await request(url, {
    headers: tiktok ? { 'Access-Token':token } : { Authorization:'Bearer ' + token },
    redirect:'error', signal:AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new Error('http');
  const body = await response.json();
  if (tiktok) {
    if (body?.code !== 0 || !Array.isArray(body.data?.metrics)) throw new Error('schema');
    const row = body.data.metrics.find(item => item.date === date);
    if (!row) return null;
    result.views = count(row.video_views);
    result.reach = count(row.unique_video_views);
    const reactions = [row.likes, row.comments, row.shares].map(count);
    if (!reactions.includes(null)) result.interactions = count(reactions.reduce((a,b) => a+b));
  } else {
    if (!Array.isArray(body?.data)) throw new Error('schema');
    const metric = name => {
      const row = body.data.find(item => item.name === name);
      if (row?.total_value != null) return count(row.total_value.value);
      // Un único día del proveedor. No sumar valores diarios de alcance.
      return row?.values?.length === 1 ? count(row.values[0].value) : null;
    };
    result.views = metric(network === 'instagram' ? 'views' : 'page_media_view');
    result.reach = metric(network === 'instagram' ? 'reach' : 'page_total_media_view_unique');
    if (network === 'instagram') result.interactions = metric('total_interactions');
  }
  return [result.views,result.reach,result.interactions].every(n => n === null) ? null : result;
}

function socialJob({ db, daily, env = process.env, request, clock = () => new Date() }) {
  const sources = ['instagram','tiktok','facebook'].flatMap(network => {
    const prefix = 'GS_' + network.toUpperCase();
    const id = env[prefix + '_ID'];
    const token = env[prefix + '_TOKEN'];
    return id && token ? [{ network, id, token }] : [];
  });
  if (!sources.length) return null;
  db.exec(`CREATE TABLE IF NOT EXISTS social_sync (
    run_date TEXT, network TEXT, state TEXT NOT NULL, PRIMARY KEY(run_date, network))`);
  const claim = db.prepare("INSERT OR IGNORE INTO social_sync VALUES(?,?,'running')");
  const finish = db.prepare('UPDATE social_sync SET state=? WHERE run_date=? AND network=?');
  return async function refresh() {
    const time = clock().getTime() - 3 * 3600000;
    const local = new Date(time).toISOString();
    if (local.slice(11,16) < '07:30') return;
    const today = local.slice(0,10);
    db.prepare('DELETE FROM social_sync WHERE run_date<?').run(new Date(time - 89*86400000).toISOString().slice(0,10));
    for (const source of sources) {
      if (!claim.run(today, source.network).changes) continue;
      let state = 'ok';
      // Varias redes completan el día con demora. La actualización no dispara mensajes.
      for (let offset=1; offset<=3; offset++) {
        const date = new Date(time - offset * 86400000).toISOString().slice(0,10);
        try {
          const values = await collect(source.network, date, source, request);
          if (values) daily.saveSocial(values, 'api');
          else if (offset === 1) state = 'missing';
        } catch (error) {
          if (error.statusCode === 409) continue; // Respetar la carga manual.
          state = 'error';
          console.warn('[informe] Revisar conexión de ' + source.network);
          break;
        }
      }
      finish.run(state, today, source.network);
    }
  };
}

module.exports = { collect, socialJob };
