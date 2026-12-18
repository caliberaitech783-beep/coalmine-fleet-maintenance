import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {DEFAULT_STATEMENT_TIMEOUT_MS,MINIMUM_STATEMENT_TIMEOUT_MS,statementLimitOptions,statementTimeoutMs,withStatementTimeout} from '../database-statement-limit.mjs';
import {describeServerError} from '../server-error-response.mjs';

const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
const migration=readFileSync(new URL('../schema-migration.mjs',import.meta.url),'utf8');

function fakePool({fail={}}={}){
  const queries=[],releases=[];
  const client={
    query:async sql=>{
      queries.push(sql);
      const error=Object.entries(fail).find(([text])=>sql.includes(text))?.[1];
      if(error)throw error;
      return {rows:[],rowCount:0};
    },
    release:destroy=>releases.push(destroy),
  };
  return {pool:{connect:async()=>client},queries,releases};
}

test('the limit defaults to one minute and reads DATABASE_STATEMENT_TIMEOUT_MS',()=>{
  assert.equal(DEFAULT_STATEMENT_TIMEOUT_MS,60000);
  for(const unset of [undefined,null,'','   '])assert.equal(statementTimeoutMs(unset),DEFAULT_STATEMENT_TIMEOUT_MS);
  for(const unreadable of ['abc','-1','NaN','Infinity'])assert.equal(statementTimeoutMs(unreadable),DEFAULT_STATEMENT_TIMEOUT_MS);
  assert.equal(statementTimeoutMs('30000'),30000);
  assert.equal(statementTimeoutMs(' 45000.4 '),45000);
  assert.equal(statementTimeoutMs('0'),0,'0 turns the limit off');
  assert.equal(statementTimeoutMs('1'),MINIMUM_STATEMENT_TIMEOUT_MS,'a slip cannot cancel ordinary work');
});

test('the limit reaches node-postgres as a connection parameter, and off means absent',()=>{
  assert.deepEqual(statementLimitOptions(60000),{statement_timeout:60000});
  assert.deepEqual(statementLimitOptions(0),{});
});

test('the shared pool carries the limit; its size and waits are unchanged',()=>{
  assert.match(server,/const databaseStatementTimeoutMs=statementTimeoutMs\(process\.env\.DATABASE_STATEMENT_TIMEOUT_MS\);/);
  assert.match(server,/const rawPool=new Pool\(\{\r?\n\s*connectionString:connectionString\|\|undefined,\r?\n\s*ssl:databaseSsl,\r?\n\s*max:10,\r?\n\s*idleTimeoutMillis:30000,\r?\n\s*connectionTimeoutMillis:10000,\r?\n\s*\.\.\.statementLimitOptions\(databaseStatementTimeoutMs\),\r?\n\}\);/);
  assert.match(server,/slowRequestThresholdMs,databaseStatementTimeoutMs\}/,'/api/health reports the limit in force');
});

test('a cancelled statement is answered as a retryable 503, not a 500',()=>{
  const described=describeServerError(Object.assign(new Error('canceling statement due to statement timeout'),{code:'57014'}));
  assert.equal(described.status,503);
  assert.equal(described.body.transient,true);
  assert.ok(described.retryAfterSeconds>0);
});

test('startup schema work is exempt from the limit',()=>{
  assert.match(migration,/SET LOCAL lock_timeout='2s'"\);[\s\S]*?SET LOCAL statement_timeout='0'"\);[\s\S]*?pg_advisory_xact_lock/,'the migration lifts the limit inside its own transaction, before any DDL');
  const builds=[...server.matchAll(/CREATE INDEX CONCURRENTLY/g)].length;
  const exempt=[...server.matchAll(/withStatementTimeout\(pool,0,client=>client\.query\([`"]CREATE INDEX CONCURRENTLY/g)].length;
  assert.ok(builds>0);
  assert.equal(exempt,builds,'every concurrent index build runs without the limit');
});

test('withStatementTimeout sets the limit, runs the work, restores the pool limit and returns the connection',async()=>{
  const {pool,queries,releases}=fakePool();
  const result=await withStatementTimeout(pool,0,async client=>{await client.query('CREATE INDEX CONCURRENTLY x ON t(c)');return 'built';});
  assert.equal(result,'built');
  assert.deepEqual(queries,['SET statement_timeout TO 0','CREATE INDEX CONCURRENTLY x ON t(c)','RESET statement_timeout']);
  assert.deepEqual(releases,[undefined],'a healthy connection goes back to the pool');
});

test('withStatementTimeout sends only a whole, non-negative number of milliseconds',async()=>{
  for(const [given,sent] of [[120000.9,120000],[-5,0],['abc',0],['90000',90000]]){
    const {pool,queries}=fakePool();
    await withStatementTimeout(pool,given,async()=>{});
    assert.equal(queries[0],`SET statement_timeout TO ${sent}`);
  }
});

test('withStatementTimeout closes a connection whose work failed or whose limit could not be restored',async()=>{
  const failed=fakePool({fail:{'CREATE INDEX':new Error('build failed')}});
  await assert.rejects(withStatementTimeout(failed.pool,0,client=>client.query('CREATE INDEX CONCURRENTLY x ON t(c)')),/build failed/);
  assert.deepEqual(failed.releases,[true]);
  assert.ok(!failed.queries.includes('RESET statement_timeout'),'no further statement is sent on a failed connection');

  const stuck=fakePool({fail:{RESET:new Error('connection lost')}});
  assert.equal(await withStatementTimeout(stuck.pool,0,async()=>'done'),'done','the finished work is still returned');
  assert.deepEqual(stuck.releases,[true],'a connection that may still carry limit 0 is never reused');

  const refused=fakePool({fail:{'SET statement_timeout':new Error('refused')}});
  let ran=false;
  await assert.rejects(withStatementTimeout(refused.pool,0,async()=>{ran=true;}),/refused/);
  assert.equal(ran,false,'the work does not run under the wrong limit');
  assert.deepEqual(refused.releases,[true]);
});
