import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
test('request flags match stored empty, legacy, null and large media without retrieving bodies',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 const projection=server.match(/const requestProjection=`([^`]+)`/)[1];
 const flags=[...projection.matchAll(/\((?:octet_length\(\w+\)>0|CASE WHEN pg_column_size[^\n]+? END)\)/g)].map(m=>m[0]);
 assert.equal(flags.length,6);
 await db.exec('CREATE TABLE media(complaint_media jsonb, complaint_audio text,maintenance_audio text,first_trip_card_image text,opening_meter_file text,closing_meter_file text)');
 for(const [m,v] of [[null,null],['[]',''],['{}',' '],['[1]','a'],[JSON.stringify([{blob:'abc'.repeat(400000)}]),'test'.repeat(200000)]]){
   await db.query('INSERT INTO media VALUES ($1,$2,$2,$2,$2,$2)',[m,v]);
 }
 const checks=flags.map(flag=>{
   const old=flag.startsWith('(CASE')?"complaint_media <> '[]'::jsonb":flag.match(/octet_length\((\w+)/)[1]+" <> ''";
   return flag+' IS DISTINCT FROM ('+old+')';
 });
 assert.equal((await db.query('SELECT 1 FROM media WHERE '+checks.join(' OR '))).rows.length,0);
});
