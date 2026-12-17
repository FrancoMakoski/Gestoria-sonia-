'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { collect, socialJob } = require('../private/social');

const demo = { id:'123', token:'solo-prueba' };
const response = body => async (url, opts) => {
  assert.equal(opts.redirect,'error');
  assert.equal(url.href.includes('solo-prueba'),false);
  assert.equal(opts.headers.Authorization || opts.headers['Access-Token'],
    url.hostname === 'business-api.tiktok.com' ? demo.token : 'Bearer ' + demo.token);
  return { ok:true, json:async () => body };
};
const date = '2026-12-16';

test('Instagram y Facebook solo leen totales diarios disponibles y preservan el cero', async () => {
  const ig = await collect('instagram',date,demo,response({ data:[
    { name:'views',total_value:{ value:237 } }, { name:'reach',total_value:{ value:0 } },
    { name:'total_interactions',total_value:{ value:null } }, { name:'otro',value:'privado' }
  ] }));
  assert.deepEqual(ig,{network:'instagram', date, views:237, reach:0, interactions:null, followers:null, messages:null});
  const fb = await collect('facebook',date,demo,response({data:[
    { name:'page_media_view',values:[{value:35}] },
    { name:'page_total_media_view_unique',values:[{value:23},{value:20}] }
  ]}));
  assert.equal(fb.views,35);
  assert.equal(fb.reach,null);
  assert.equal(await collect('instagram',date,demo,response({data:[]})),null);
  await assert.rejects(collect('facebook',date,demo,response({error:'no autorizado'})));
});

test('TikTok filtra por fecha, sin mezclar totales históricos ni sumar interacciones parciales', async () => {
  const mock = response({code:0,data:{followers_count:150,metrics:[
    { date:'2026-12-15',video_views:500 }, { date,video_views:'16',unique_video_views:10,likes:4,comments:1,shares:0 }
  ]}});
  const row = await collect('tiktok',date,demo,mock);
  assert.deepEqual(row, {date, network:'tiktok', views:16, reach:10, interactions:5, followers:null, messages:null});
  assert.equal((await collect('tiktok','2026-12-15',demo,mock)).interactions,null);
  assert.equal(await collect('tiktok','2026-12-14',demo,mock),null);
  await assert.rejects(collect('tiktok',date,demo,response({code:40000})));
});

test('Sin cuenta no sale tráfico. La sincronización diaria procesa una sola vez cada red y revisa tres días', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  assert.equal(socialJob({db,env:{}}),null);
  const calls = [];
  let now = '2026-12-17T10:29:00Z';
  const options = { db, daily:{ saveSocial:(r,source) => calls.push([r.date,source]) },
    env:{GS_INSTAGRAM_ID:demo.id,GS_INSTAGRAM_TOKEN:demo.token}, clock:()=>new Date(now),
    request:response({data:[{name:'reach',total_value:{ value:123 }}]}) };
  const sync = socialJob(options);
  await sync();
  assert.equal(calls.length,0);
  now = '2026-12-17T10:30:00Z';
  await Promise.all([sync(),socialJob(options)()]);
  assert.deepEqual(calls,[[date,'api'],['2026-12-15','api'],['2026-12-14','api']]);
});
