#!/usr/bin/env bash
# Delivery-status integrity: a disabled or log-only transport must never mark mail "sent".
# Real worker processes against a disposable PostgreSQL database; synthetic recipients only.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
DB="unimail_mail_integrity_${$}_$(date +%s)"
cleanup() { local s=$?; dropdb --if-exists "$DB" >/dev/null 2>&1 || true; exit "$s"; }
trap cleanup EXIT INT TERM
createdb "$DB"
for f in backend/prisma/migrations-postgres/*/migration.sql; do psql "$DB" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null; done
npm run api:build >/dev/null
node - "$DB" <<'NODE'
const assert=require("node:assert/strict"),{spawn}=require("node:child_process"),{createServer}=require("node:http"),{Pool}=require("pg");
const url=`postgresql://localhost/${process.argv[2]}`;
const waitFor=async(f,ms=15000)=>{const e=Date.now()+ms;while(Date.now()<e){if(await f())return;await new Promise(r=>setTimeout(r,50))}throw Error("timeout")};
let passed=0; const check=async(n,f)=>{await f();passed++;console.log(`  ✓ ${n}`)};
const worker=(env)=>new Promise((resolve)=>{const c=spawn(process.execPath,["backend/dist/backend/src/postgres-worker.js"],{env:{...process.env,UNIMAIL_RUNTIME_PROVIDER:"postgres",UNIMAIL_POSTGRES_STAGING:"true",POSTGRES_RUNTIME_URL:url,UNIMAIL_POSTGRES_WORKER_INTERVAL_MS:"50",...env},stdio:["ignore","pipe","pipe"]});resolve(c)});
const stop=c=>new Promise(r=>{if(c.exitCode!==null||c.signalCode!==null)return r();c.once("exit",r);c.kill("SIGTERM")});
(async()=>{
 const pg=new Pool({connectionString:url});
 const queue=async(id,body="hello")=>pg.query(`INSERT INTO email_outbox (id,notification_id,recipient,subject,body,status,attempts,next_attempt_at,idempotency_key,created_at) VALUES ($1,NULL,'tester@synthetic.invalid','Subject '||$1,$2,'pending',0,now(),$1,now())`,[id,body]);
 const row=async id=>(await pg.query("SELECT status,sent_at,last_error_code,body FROM email_outbox WHERE id=$1",[id])).rows[0];
 await check("disabled transport: recorded as not_sent (TRANSPORT_DISABLED), never sent, no sent_at",async()=>{
  await queue("m-disabled"); const w=await worker({UNIMAIL_MAIL_TRANSPORT:"disabled"});
  await waitFor(async()=>(await row("m-disabled")).status!=="pending"); await stop(w);
  const r=await row("m-disabled"); assert.equal(r.status,"not_sent"); assert.equal(r.sent_at,null); assert.equal(r.last_error_code,"TRANSPORT_DISABLED")});
 await check("log-only transport: recorded as not_sent (LOG_ONLY), never sent",async()=>{
  await queue("m-log"); const w=await worker({UNIMAIL_MAIL_TRANSPORT:"log"});
  await waitFor(async()=>(await row("m-log")).status!=="pending"); await stop(w);
  const r=await row("m-log"); assert.equal(r.status,"not_sent"); assert.equal(r.sent_at,null); assert.equal(r.last_error_code,"LOG_ONLY")});
 await check("not_sent is final: a later real transport does not send stale mail",async()=>{
  const got=[]; const relay=createServer((q,s)=>{let b="";q.on("data",c=>b+=c);q.on("end",()=>{got.push(JSON.parse(b));s.writeHead(202);s.end()})}); await new Promise(r=>relay.listen(0,"127.0.0.1",r));
  await queue("m-real"); const w=await worker({UNIMAIL_MAIL_TRANSPORT:"webhook",UNIMAIL_MAIL_WEBHOOK_URL:`http://127.0.0.1:${relay.address().port}`});
  await waitFor(async()=>(await row("m-real")).status==="sent"); await new Promise(r=>setTimeout(r,300)); await stop(w); relay.closeAllConnections(); relay.close();
  assert.deepEqual(got.map(m=>m.subject),["Subject m-real"]); assert.ok((await row("m-real")).sent_at);
  assert.equal((await row("m-disabled")).status,"not_sent"); assert.equal((await row("m-log")).status,"not_sent")});
 await check("account links are scrubbed from mail that was not sent",async()=>{
  await pg.query(`INSERT INTO email_outbox (id,notification_id,recipient,subject,body,status,attempts,next_attempt_at,idempotency_key,created_at) VALUES ('m-link',NULL,'tester@synthetic.invalid','Link','open https://x.test/activate?token=SECRET','pending',0,now(),'account-link:acct:m-link',now())`);
  const w=await worker({UNIMAIL_MAIL_TRANSPORT:"disabled"}); await waitFor(async()=>(await row("m-link")).status!=="pending"); await stop(w);
  const r=await row("m-link"); assert.equal(r.status,"not_sent"); assert.ok(!r.body.includes("SECRET"))});
 await pg.end(); console.log(`PostgreSQL mail delivery integrity passed (${passed} checks).`); process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
NODE
