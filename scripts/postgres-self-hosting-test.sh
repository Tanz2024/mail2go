#!/usr/bin/env bash
# A new installation from an empty database, using only what operators get: the management command,
# the API, the worker and an SMTP server (a local stand-in). Also covers CSV import. Synthetic data only.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/isolate.sh"
DB="unimail_selfhost_test_${$}_$(date +%s)"
cleanup() { local status=$?; dropdb --if-exists "$DB" >/dev/null 2>&1 || true; exit "$status"; }
trap cleanup EXIT INT TERM
createdb "$DB"
npm run api:build >/dev/null
node - "$DB" <<'NODE'
const assert=require("node:assert/strict"), {createServer}=require("node:net"), {spawn,spawnSync}=require("node:child_process"), {mkdtempSync,cpSync,appendFileSync,rmSync}=require("node:fs"), {tmpdir}=require("node:os"), {join}=require("node:path"), {Pool}=require("pg");
const url=`postgresql://localhost/${process.argv[2]}`, port=5300+(process.pid%500), children=[], web="http://parcels.riverside.example";
const waitFor=async(fn,ms=15000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,50))}throw Error("integration timeout")};
const start=(file,env)=>{const c=spawn(process.execPath,[file],{env:{...process.env,...env},stdio:["ignore","ignore","pipe"]});c.stderr.on("data",b=>process.stderr.write(b));children.push(c);return c};
let passed=0; const check=async(name,fn)=>{await fn();passed++;console.log(`  ✓ ${name}`)};

/** Just enough of an SMTP server to receive real messages. */
const mails=[]; let refuse=0;
const smtp=createServer(s=>{let data=false,buf="",mail={};s.write("220 test\r\n");s.on("error",()=>{});s.on("data",b=>{buf+=b;for(;;){if(data){const end=buf.indexOf("\r\n.\r\n");if(end<0)return;mail.raw=buf.slice(0,end);buf=buf.slice(end+5);data=false;mails.push(mail);mail={};s.write("250 ok\r\n");continue}
  const i=buf.indexOf("\r\n");if(i<0)return;const line=buf.slice(0,i);buf=buf.slice(i+2);
  if(/^EHLO/i.test(line))s.write("250 test\r\n");else if(/^RCPT/i.test(line)){if(refuse>0){refuse--;s.write("451 try later\r\n")}else{mail.to=/<(.+?)>/.exec(line)[1];s.write("250 ok\r\n")}}else if(/^DATA/i.test(line)){data=true;s.write("354 go\r\n")}else if(/^QUIT/i.test(line)){s.end("221 bye\r\n")}else s.write("250 ok\r\n")}})});
const plain=raw=>{const parts=raw.split(/\r\n\r\n/);const text=raw.includes("quoted-printable")?raw.replace(/=\r\n/g,"").replace(/=([0-9A-F]{2})/g,(_,h)=>String.fromCharCode(parseInt(h,16))):raw;return text||parts.join("\n")};

(async()=>{
 await new Promise(r=>smtp.listen(0,"127.0.0.1",r));
 const env={UNIMAIL_RUNTIME_PROVIDER:"postgres",POSTGRES_RUNTIME_URL:url,POSTGRES_MIGRATION_URL:"",UNIMAIL_WEB_URL:web,UNIMAIL_COOKIE_SECURE:"false",UNIMAIL_ORG_NAME:"Riverside Apartments",UNIMAIL_ORG_TYPE:"apartment",UNIMAIL_MEMBER_TERM:"",UNIMAIL_APP_NAME:"",UNIMAIL_MAIL_TRANSPORT:"",UNIMAIL_SMTP_HOST:"127.0.0.1",UNIMAIL_SMTP_PORT:String(smtp.address().port),UNIMAIL_SMTP_ALLOW_PLAINTEXT:"true",UNIMAIL_MAIL_FROM:"parcels@riverside.example",UNIMAIL_MAIL_ALLOW_ALL_RECIPIENTS:"true",UNIMAIL_POSTGRES_WORKER_INTERVAL_MS:"100"};
 const manage=(...args)=>{const r=spawnSync(process.execPath,["backend/dist/backend/src/postgres/manage.js",...args],{env:{...process.env,...env},encoding:"utf8"});return{code:r.status,out:r.stdout,err:r.stderr}};
 const ok=(...args)=>{const r=manage(...args);assert.equal(r.code,0,r.err);return r.out};
 const linkIn=text=>{const m=/(https?:\/\/\S+\/(activate|reset-password)\?token=([\w-]+))/.exec(text);assert.ok(m,`no link in: ${text.slice(0,200)}`);assert.ok(m[1].startsWith(web));return{path:m[2],token:m[3]}};
 const pg=new Pool({connectionString:url}); const one=async(q,p)=>(await pg.query(q,p)).rows[0];

 await check("commands refuse to run before the tables exist",()=>{const r=manage("list");assert.equal(r.code,1);assert.match(r.err,/missing tables/)});
 await check("migrate creates everything once",()=>{assert.match(ok("migrate"),/13 migration\(s\) applied/);assert.match(ok("migrate"),/up to date/)});
 await check("migrate refuses a changed migration and applies nothing after it fails",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"m2g-migrations-")); cpSync("backend/prisma/migrations-postgres",dir,{recursive:true});
  appendFileSync(join(dir,"0003_pickup_credentials/migration.sql"),"\n-- edited\n"); const r=manage("migrate","--dir",dir); assert.equal(r.code,1); assert.match(r.err,/0003_pickup_credentials changed/); rmSync(dir,{recursive:true});
  const bad=mkdtempSync(join(tmpdir(),"m2g-migrations-")); cpSync("backend/prisma/migrations-postgres",bad,{recursive:true}); const {mkdirSync,writeFileSync}=require("node:fs");
  mkdirSync(join(bad,"0098_good"));writeFileSync(join(bad,"0098_good/migration.sql"),"CREATE TABLE half_done(id int);"); mkdirSync(join(bad,"0099_bad"));writeFileSync(join(bad,"0099_bad/migration.sql"),"SELECT nonsense;");
  assert.equal(manage("migrate","--dir",bad).code,1); assert.equal((await one("SELECT to_regclass('half_done') AS t")).t,null); rmSync(bad,{recursive:true})});

 let admin;
 await check("setup asks for what is missing and changes nothing",async()=>{const r=manage("setup","--name","Riverside Apartments");assert.equal(r.code,1);assert.match(r.err,/--site is required/);assert.equal((await one("SELECT count(*)::int n FROM universities")).n,0)});
 await check("setup creates the organisation, shelves and an administrator, and prints a one-time link",async()=>{
  const out=ok("setup","--name","Riverside Apartments","--site","Building A","--centre","Front desk","--admin-name","Alex Tan","--admin-email","Alex@Example.org","--racks","A,B","--levels","3");
  admin=linkIn(out); assert.equal(admin.path,"activate"); assert.equal((await one("SELECT count(*)::int n FROM storage_locations")).n,6);
  assert.equal((await one("SELECT count(*)::int n FROM email_outbox")).n,0); assert.ok(!JSON.stringify((await pg.query("SELECT * FROM postgres_password_reset_tokens")).rows).includes(admin.token),"only a hash is stored")});
 await check("setup runs once",()=>assert.match(manage("setup","--name","B","--site","S","--centre","C","--admin-name","N","--admin-email","n@example.org").err,/already set up/));
 await check("a second building with its own collection point",()=>{assert.match(ok("add-site","--name","Building B"),/building-b/);assert.match(ok("add-centre","--site","building-b","--name","Lobby"),/building-b-lobby/);const l=ok("list");assert.match(l,/Front desk/);assert.match(l,/building-b-lobby/)});
 let sam,kim;
 await check("members and staff can be added; duplicates and unknown places are refused",()=>{
  sam=linkIn(ok("add-member","--name","Sam Lee","--email","sam@example.org","--number","B-12","--site","building-a")); kim=linkIn(ok("add-staff","--name","Kim Ong","--email","kim@example.org","--centre","building-b-lobby"));
  assert.match(manage("add-member","--name","X","--email","SAM@example.org","--number","9","--site","building-a").err,/already has an account/);
  assert.match(manage("add-member","--name","X","--email","x@example.org","--number","B-12","--site","building-a").err,/already in use/);
  assert.match(manage("add-staff","--name","X","--email","x@example.org","--centre","nowhere").err,/No collection point/)});

 start("backend/dist/backend/src/main.js",{...env,API_PORT:String(port)});
 await waitFor(async()=>{try{return(await fetch(`http://127.0.0.1:${port}/api/health`)).ok}catch{return false}},20000);
 const call=async(path,{body,token,method=body===undefined?"GET":"POST"}={})=>{const r=await fetch(`http://127.0.0.1:${port}/api${path}`,{method,headers:{...(body===undefined?{}:{"content-type":"application/json"}),...(token?{authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});return{status:r.status,j:await r.json().catch(()=>null)}};
 const activate=(l,password)=>call("/auth/password-reset/confirm",{body:{token:l.token,password}});
 const login=async(email,password)=>{const r=await call("/auth/login",{body:{email,password}});assert.equal(r.status,200,JSON.stringify(r.j));return r.j};
 await check("links work once",async()=>{assert.equal((await activate(admin,"Alex-Selfhost-1")).status,200);assert.equal((await activate(admin,"Alex-Selfhost-2")).status,401);assert.equal((await activate(sam,"Sam-Selfhost-1")).status,200);assert.equal((await activate(kim,"Kim-Selfhost-1")).status,200)});
 const a=(await login("alex@example.org","Alex-Selfhost-1")).token, s=(await login("sam@example.org","Sam-Selfhost-1")).token, k=(await login("kim@example.org","Kim-Selfhost-1")).token;
 await check("only the administrator reaches administration",async()=>{assert.equal((await call("/admin/audit",{token:a})).status,200);assert.ok([403,404].includes((await call("/admin/audit",{token:k})).status));assert.equal((await call("/admin/audit",{token:s})).status,403)});

 const csv=["tracking_number,courier,size,name,student_id,notes","IMPORT-0001,DHL Express,M,Sam Lee,B-12,",'IMPORT-0002,FedEx,S,"Lee, Sam",,"Box, dented"',"IMPORT-0001,DHL Express,M,Sam Lee,B-12,","X,UPS,M,Sam Lee,B-12,"].join("\n");
 const outcomes=r=>r.rows.map(x=>x.outcome).join();
 await check("CSV preview judges every row and saves nothing",async()=>{const r=await call("/staff/parcels/import/preview",{token:a,body:{csv}});assert.equal(r.status,200,JSON.stringify(r.j));assert.equal(outcomes(r.j.value),"imported,exception,duplicate,invalid");assert.equal((await one("SELECT count(*)::int n FROM parcels")).n,0)});
 await check("CSV import saves the good rows; a name alone is never matched to a person",async()=>{
  const r=await call("/staff/parcels/import",{token:a,body:{csv}});assert.equal(r.status,200,JSON.stringify(r.j));assert.equal(outcomes(r.j.value.report),"imported,exception,duplicate,invalid");
  const rows=(await pg.query("SELECT p.tracking_number t,u.email,p.notes FROM parcels p LEFT JOIN users u ON u.id=p.student_user_id ORDER BY 1")).rows;assert.equal(rows.length,2);assert.equal(rows[0].email,"sam@example.org");assert.equal(rows[1].email,null);assert.match(rows[1].notes,/^Box, dented · CSV import exception: name only/)});
 await check("importing the same file again adds nothing",async()=>{const r=await call("/staff/parcels/import",{token:a,body:{csv}});assert.equal(outcomes(r.j.value.report),"duplicate,duplicate,duplicate,invalid");assert.equal((await one("SELECT count(*)::int n FROM parcels")).n,2)});
 await check("a member of another building is not matched, and staff see only their own collection point",async()=>{const r=await call("/staff/parcels/import",{token:k,body:{csv:"tracking_number,courier,size,name,student_id\nIMPORT-0009,UPS,M,Sam Lee,B-12"}});assert.equal(outcomes(r.j.value.report),"exception");assert.deepEqual((await call("/staff/parcels/search?q=IMPORT",{token:k})).j.map(p=>p.trackingNumber.replace(/\W/g,"")),["IMPORT0009"])});
 await check("the largest file (500 long rows) fits and 501 are refused; members cannot import; files without a tracking column are refused",async()=>{
  const big=n=>["tracking_number,courier,size,name,notes",...Array.from({length:n},(_,i)=>`BULK-${String(i).padStart(5,"0")},UPS,M,Nobody Known,${"n".repeat(200)}`)].join("\n");
  const r=await call("/staff/parcels/import",{token:a,body:{csv:big(500)}});assert.equal(r.status,200,JSON.stringify(r.j).slice(0,300));assert.equal(r.j.value.report.summary.exception,500);
  const over=await call("/staff/parcels/import",{token:a,body:{csv:big(501)}});assert.equal(over.status,409);assert.match(over.j.error.message,/at most 500/);
  assert.equal((await call("/staff/parcels/import",{token:s,body:{csv}})).status,403);assert.equal((await call("/staff/parcels/import/preview",{token:a,body:{csv:"name\nSam"}})).status,400)});

 await check("audit search applies its filters, pages correctly and hides personal details",async()=>{
  const get=async(q,t=a)=>call(`/admin/audit?${q}`,{token:t}); const all=(await get("pageSize=5")).j.value; assert.equal(all.items.length,5); assert.ok(all.total>5); assert.equal(all.pageCount,Math.ceil(all.total/5));
  const imports=(await get("actions=parcel.bulk_imported&source=operations")).j.value; assert.ok(imports.total>=2); assert.ok(imports.items.every(i=>i.action==="parcel.bulk_imported"));
  const security=(await get("source=security&actions=staff.,site.&pageSize=200")).j.value; assert.ok(security.items.some(i=>i.action==="site.created")&&security.items.some(i=>i.action==="staff.created")); assert.ok(security.items.every(i=>/^(staff|site)\./.test(i.action)));
  assert.equal((await get(`to=${encodeURIComponent("2001-01-01T00:00:00.000Z")}`)).j.value.total,0); assert.equal((await get("from=nonsense")).status,400); assert.equal((await get("centreId=nowhere")).status,403);
  assert.doesNotMatch(JSON.stringify((await get("pageSize=200")).j),/example\.org|Sam Lee|Building B/)});
 await check("audit export is bounded, recorded and needs its own permission",async()=>{
  const r=await fetch(`http://127.0.0.1:${port}/api/admin/audit/export?actions=site.`,{headers:{authorization:`Bearer ${a}`}}); assert.equal(r.status,200); assert.match(r.headers.get("content-type"),/text\/csv/); const text=await r.text(); assert.match(text,/^# .*rows 2; redacted/); assert.match(text,/"site\.created"/);
  assert.equal((await call("/admin/audit/export?format=json",{token:a})).j.metadata.redacted,true); assert.ok((await call("/admin/audit?actions=audit.exported",{token:a})).j.value.total>=2); assert.equal((await call("/admin/audit/export",{token:k})).status,403)});
 await check("staff can move to another collection point and must sign in again",async()=>{
  assert.match(manage("move-staff","--email","sam@example.org","--centre","building-b-lobby").err,/No member of staff/); ok("move-staff","--email","kim@example.org","--centre","building-a-front-desk"); assert.equal((await call("/staff/parcels/search?q=IMPORT",{token:k})).status,401);
  const again=(await login("kim@example.org","Kim-Selfhost-1")).token; assert.ok((await call("/staff/parcels/search?q=IMPORT",{token:again})).j.some(p=>p.trackingNumber.replace(/\W/g,"")==="IMPORT0001"))});
 await check("the worker sends over SMTP in the organisation's name, and retries when the server is busy",async()=>{
  refuse=1; start("backend/dist/backend/src/postgres-worker.js",env);
  await waitFor(async()=>(await one("SELECT count(*)::int n FROM email_outbox WHERE attempts>0")).n>0);
  await pg.query("UPDATE email_outbox SET next_attempt_at=now() WHERE status<>'sent'");
  await waitFor(()=>mails.some(m=>m.to==="sam@example.org"));
  const raw=mails.find(m=>m.to==="sam@example.org").raw; assert.match(raw,/^From: .*parcels@riverside\.example/m); assert.match(raw,/^Message-ID: <.+@riverside\.example>/mi); assert.match(plain(raw),/IMPORT/);
  assert.equal(mails.filter(m=>!["sam@example.org"].includes(m.to)).length,0,"unmatched parcels email nobody")});
 await check("an emailed reset link works, in neutral wording",async()=>{
  const before=mails.length; assert.match(ok("link","--email","sam@example.org","--send"),/queued/); await waitFor(()=>mails.slice(before).some(m=>/reset-password/.test(plain(m.raw))));
  const text=plain(mails.slice(before).find(m=>/reset-password/.test(plain(m.raw))).raw); assert.doesNotMatch(text,/university|student|Outlook/i); assert.match(text,/separate from your email password/);
  assert.equal((await activate(linkIn(text),"Sam-Selfhost-2")).status,200); assert.equal((await call("/student/parcels",{token:s})).status,401,"earlier sessions end")});
 console.log(`self-hosting: ${passed} checks passed`);
 await pg.end();
})().then(()=>0,e=>{console.error(e);return 1}).then(code=>{for(const c of children)c.kill("SIGKILL");smtp.close();process.exit(code)});
NODE
