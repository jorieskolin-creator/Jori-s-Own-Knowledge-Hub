'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createRequire}=require('node:module');
const {Writable}=require('node:stream');
const {finished}=require('node:stream/promises');
const {sign}=require('../api/_auth');
const master=require('../api/_master_table');
const verification=require('../api/_guest_verification');
const {FIXTURE_PATH}=require('../api/_golden_standard_checks');

process.env.SESSION_SECRET='test-secret-for-library-guest-sessions-0123';
process.env.ADMIN_PASSWORD='test-admin-password';
process.env.GUEST_PASSWORD='test-guest-password';

function endpoint(file,stubs){
 const path=require.resolve('../api/'+file);
 const resolve=createRequire(path),module={exports:{}};
 new Function('require','module',readFileSync(path,'utf8'))(
  name=>Object.hasOwn(stubs,name)?stubs[name]:resolve(name),module);
 return module.exports;
}
function cookie(role){
 return '__Host-kh_'+role+'='+sign(role,1);
}
async function request(handler,{role,cookies,method='GET',query={},body,origin='https://hub.example'}={}){
 const output=[],headers={};
 const res=new Writable({write(chunk,encoding,done){output.push(chunk);done()}});
 res.status=code=>{res.statusCode=code;return res};
 res.setHeader=(key,value)=>{headers[key.toLowerCase()]=value;return res};
 res.json=value=>{res.payload=value;res.end();return res};
 const req={method,query,body,headers:{host:'hub.example',origin,cookie:cookies??(role?cookie(role):'')}};
 await handler(req,res);
 await finished(res);
 return {status:res.statusCode,payload:res.payload,headers,body:Buffer.concat(output).toString()};
}

test('Guest sign-in uses the configured password, switches the browser role and clears both library cookies on logout',async()=>{
 const login=require('../api/guest-login');
 const session=require('../api/session');
 const logout=require('../api/logout');
 const attempt=(password,origin)=>request(login,{method:'POST',body:{password},origin,role:'admin'});
 assert.equal((await attempt(process.env.ADMIN_PASSWORD)).status,401);
 assert.equal((await attempt(process.env.GUEST_PASSWORD,'https://elsewhere.example')).status,403);
 const signedIn=await attempt(process.env.GUEST_PASSWORD);
 assert.equal(signedIn.status,200);
 assert.deepEqual(signedIn.payload,{authenticated:true,role:'guest'});
 const [guest,clearAdmin]=signedIn.headers['set-cookie'];
 assert.match(clearAdmin,/^__Host-kh_admin=;.*Max-Age=0$/);
 assert.match(guest,/HttpOnly; Secure; SameSite=Lax; Max-Age=7200/);
 const cookies=guest.split(';')[0];
 assert.deepEqual((await request(session,{cookies})).payload,{authenticated:true,role:'guest'});
 assert.deepEqual((await request(session,{role:'admin'})).payload,{authenticated:true,role:'admin'});
 assert.deepEqual((await request(session)).payload,{authenticated:false,role:null});
 try{
  process.env.GUEST_PASSWORD='test-rotated-guest-password';
  assert.equal((await request(session,{cookies})).payload.authenticated,false);
 }finally{process.env.GUEST_PASSWORD='test-guest-password'}
 const signedOut=await request(logout,{method:'POST',cookies});
 assert.equal(signedOut.headers['set-cookie'].length,2);
 assert.ok(signedOut.headers['set-cookie'].every(value=>value.endsWith('Max-Age=0')));
});

test('Guest receives locked cards without Private paths and cannot open Private or Personal from either viewer',async()=>{
 const publicPath='02-frameworks/public.html';
 const privatePath='01-solutions/finops-engine/locked.pdf';
 const personalPath='06-personal/private-marker.html';
 const publicStore=process.env.PUBLIC_BLOB_STORE_ID||process.env.BLOB_STORE_ID||'store_6mg9Vu2ypJJMAwV3';
 const listed=endpoint('documents',{'@vercel/blob':{list:async({storeId})=>({
  blobs:(storeId===publicStore?[publicPath,personalPath]:[privatePath,personalPath]).map(pathname=>({
   pathname,size:123,uploadedAt:'2026-11-01',url:'https://storage.example/'+pathname
  }))
 })}});
 assert.equal((await request(listed)).status,401);
 const guest=(await request(listed,{role:'guest'})).payload;
 assert.equal(guest.role,'guest');
 assert.equal(guest.counts.public,1);
 assert.equal(guest.counts.private,1);
 assert.ok(guest.documents.some(row=>row.pathname===publicPath));
 const locked=guest.documents.find(row=>row.access==='private');
 assert.equal(locked.title,'locked');
 assert.equal(locked.solution_folder,'finops-engine');
 for(const field of ['id','pathname','url','size'])assert.equal(field in locked,false);
 assert.doesNotMatch(JSON.stringify(guest),/private-marker|06-personal|storage.example/);
 const admin=(await request(listed,{role:'admin'})).payload;
 assert.equal(admin.counts.private,2);
 assert.ok(admin.documents.some(row=>row.access==='private'&&row.pathname===personalPath));
 const opens=[];
 const storage={get:async(pathname,{access})=>{
  opens.push([pathname,access]);
  return {statusCode:200,stream:new Blob(['fixture contents']).stream()};
 }};
 const view=endpoint('view',{'@vercel/blob':storage});
 const legacy=endpoint('private-document',{'@vercel/blob':storage});
 for(const method of ['GET','HEAD']){
  assert.equal((await request(view,{role:'guest',method,query:{access:'private',pathname:privatePath}})).status,403);
  for(const access of ['public','private']){
   assert.equal((await request(view,{role:'guest',method,query:{access,pathname:personalPath}})).status,404);
  }
 }
 assert.equal((await request(legacy,{role:'guest',query:{pathname:personalPath}})).status,403);
 assert.equal(opens.length,0);
 assert.equal((await request(view,{role:'guest',query:{access:'public',pathname:publicPath}})).body,'fixture contents');
 assert.equal((await request(view,{role:'admin',query:{access:'private',pathname:privatePath}})).body,'fixture contents');
 assert.match((await request(view,{role:'admin',query:{access:'public',pathname:personalPath}})).headers['cache-control'],/no-store/);
 assert.equal((await request(require('../api/initialize-folders'),{role:'guest',method:'POST'})).status,401);
});

test('Guest Master Table reads only the published Public metadata and cannot run any mutations',async()=>{
 const doc=(pathname,access,title,review_status='Approved')=>({
  ...master.entryFromDoc({pathname,access,id:access+':'+pathname,title}),
  review_status,summary:'Published '+title,review_notes:'internal review marker',related_documents:['internal relation marker']
 });
 const publicDoc=doc('02-frameworks/public.html','public','Public reference');
 const published=master.approveTable({records:[
  publicDoc,doc('02-frameworks/private.html','private','Private marker'),
  doc('06-personal/public.html','public','Personal marker'),
  doc('02-frameworks/draft.html','public','Draft marker','Draft')
 ]},'2026-11-01');
 const table=master.stageTable(published);
 table.records[0].summary='Unpublished edit marker';
 let reads=0;
 const handler=endpoint('master-table',{'./_master_table':{...master,readMaster:async({fresh})=>{
  assert.equal(fresh,true);
  reads++;
  return {table,etag:'admin-revision'};
 }}});
 for(const action of ['save','approve','delete','sync','import','enrich']){
  assert.equal((await request(handler,{role:'guest',method:'POST',body:{action}})).status,403);
 }
 assert.equal(reads,0);
 assert.equal((await request(handler)).status,401);
 const guest=await request(handler,{role:'guest'});
 assert.equal(guest.status,200);
 assert.equal(guest.payload.read_only,true);
 assert.equal(guest.payload.count,1);
 assert.equal(guest.payload.records[0].summary,publicDoc.summary);
 assert.doesNotMatch(JSON.stringify(guest.payload),/marker|etag|admin-revision/);
});

test('Guest can run the fixed verification and read safe results while concurrent Guest runs are blocked',async()=>{
 const {BlobNotFoundError}=require('@vercel/blob');
 const table=master.approveTable({records:[]},'2026-11-01');
 let report,runs=0,continueChecks,started;
 const resumed=new Promise(resolve=>{continueChecks=resolve});
 const entered=new Promise(resolve=>{started=resolve});
 const data={};
 const runtime={transact:async action=>action(data,Date.now())?.value};
 const golden=require('../api/_golden_standard_checks');
 const handler=endpoint('golden-standards',{
  '@vercel/blob':{
   BlobNotFoundError,
   head:async path=>{if(path===FIXTURE_PATH)return {};throw new BlobNotFoundError()},
   get:async()=>report?{stream:new Blob([JSON.stringify(report)]).stream()}:null,
   put:async(_path,value)=>{report=JSON.parse(value)}
  },
  './_master_table':{STORE_ID:()=> 'test-store',readMaster:async()=>({table})},
  './_governed_unified':{createService:()=>({catalog:async()=>[]})},
  './_guest_verification':{...verification,reserveGuestRun:()=>verification.reserveGuestRun(runtime)},
  './_golden_standard_checks':{...golden,runChecks:async options=>{
   assert.deepEqual(options,{fixturePresent:true});
   runs++;
   started();
   await resumed;
   return [{
    id:'GS-003-01',title:'Private title marker',status:'Review',expected_status:'Review',passages_returned:4,
    failures:[],issues:['private issue marker'],source:'private:06-personal/private.html',
    differences:[{case_id:'GS-003-01',title:'private marker',check:'Evidence passages returned',expected:0,actual:4}]
   }];
  }}
 });
 assert.equal((await request(handler,{method:'POST'})).status,401);
 assert.equal((await request(handler,{role:'guest',method:'POST',origin:'https://elsewhere.example'})).status,403);
 const first=request(handler,{role:'guest',method:'POST',body:{query:'arbitrary query'}});
 await entered;
 const overlapping=await request(handler,{role:'guest',method:'POST'});
 assert.equal(overlapping.status,429);
 assert.ok(Number(overlapping.headers['retry-after'])>0);
 continueChecks();
 const result=await first;
 assert.equal(result.status,200);
 assert.equal(result.payload.saved,true);
 assert.equal(runs,1);
 assert.equal(data.verification,undefined);
 assert.equal(result.payload.report.cases[0].passages_returned,4);
 assert.equal(result.payload.report.comparison.differences[0].actual,4);
 assert.doesNotMatch(JSON.stringify(result.payload),/private|deployment|revision/);
 const displayed=await request(handler,{role:'guest'});
 assert.deepEqual(displayed.payload.latest,result.payload.report);
 assert.equal(displayed.payload.latest_current,true);
 assert.equal((await request(handler,{role:'admin'})).payload.latest.cases[0].title,'Private title marker');
});

test('Admin and Guest can browse and open only eligible Tier 2 documents through the Hub',async()=>{
 process.env.LZ_KB_STORE_ID='store_tier2_lz';
 process.env.AI_ASSESSMENT_KB_STORE_ID='store_tier2_ai';
 const paths=['Root.pdf','nested/A & B.html','nested/deeper/Control.JSON','drafts/Hidden.pdf','nested/.internal/Hidden.json','Office.docx'];
 const calls=[];
 const handler=endpoint('knowledge-bases',{'@vercel/blob':{
  list:async({storeId,cursor})=>{
   assert.equal(storeId,'store_tier2_lz');
   const first=cursor===undefined;
   return {blobs:(first?paths.slice(0,2):paths.slice(2)).map(pathname=>({pathname,url:'https://storage.example/file'})),hasMore:first,cursor:first?'next':null};
  },
  get:async(pathname,options)=>{
   calls.push({pathname,...options});
   if(!paths.includes(pathname))return null;
   return {stream:new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('{"active":false}'));controller.close()}})};
  }
 }});
 const byBase={base:'landing-zone'};
 const json={...byBase,pathname:'nested/deeper/Control.JSON'};
 const denied=await request(handler,{query:json});
 assert.equal(denied.status,401);
 assert.equal(calls.length,0);
 const hubs=(await request(handler,{role:'guest'})).payload.bases;
 assert.equal(hubs.length,6);
 assert.deepEqual(hubs.find(base=>base.id==='scanner'),{id:'scanner',name:'The Scanner',
  description:'Company analysis, market intelligence and foresight information produced by The Scanner.'});
 const listing=await request(handler,{role:'guest',query:byBase});
 assert.equal(listing.status,200);
 assert.deepEqual(new Set(listing.payload.documents.map(d=>d.pathname)),new Set(paths.slice(0,3)));
 assert.doesNotMatch(JSON.stringify(listing.payload),/storage\.example|store_tier2/);
 for(const role of ['guest','admin']){
  const response=await request(handler,{role,query:json});
  assert.equal(response.status,200);
  assert.equal(response.headers['content-type'],'application/json; charset=utf-8');
  assert.match(response.headers['cache-control'],/private, no-store/);
  assert.deepEqual(JSON.parse(response.body),{active:false});
 }
 assert.deepEqual(calls.at(-1),{pathname:json.pathname,storeId:'store_tier2_lz',access:'private'});
 const formatCases=[['nested/A & B.html','text/html; charset=utf-8'],['Root.pdf','application/pdf']];
 for(const [pathname,type] of formatCases){
  const response=await request(handler,{role:'guest',method:'HEAD',query:{base:'ai-assessment',pathname}});
  assert.equal(response.status,200);
  assert.equal(response.body,'');
  assert.equal(response.headers['content-type'],type);
  assert.equal(calls.at(-1).access,'public');
  if(type.startsWith('text/html'))assert.match(response.headers['content-security-policy'],/^sandbox; default-src 'none'/);
 }
 const previous=calls.length;
 for(const pathname of [...paths.slice(3),'nested/../Root.pdf','https://storage.example/Root.pdf']){
  assert.equal((await request(handler,{role:'guest',query:{...byBase,pathname}})).status,404);
 }
 assert.equal((await request(handler,{role:'guest',query:{...json,base:'__proto__'}})).status,404);
 assert.equal(calls.length,previous);
});

test('Dashboard topics come from current, published and accessible Tier 1 documents',async()=>{
 const names=['02-frameworks/current.html','02-frameworks/stale.html','02-frameworks/draft.html','06-personal/public.html','05-random/golden-standard/fix.html'];
 const privatePath='02-frameworks/private.html';
 const updated='2026-11-01',size=123;
 const record=(pathname,access,key_terms,review_status='Approved')=>({
  ...master.entryFromDoc({id:access+':'+pathname,pathname,access,updated,size}),review_status,key_terms,themes:['Theme']
 });
 const records=[
  record(names[0],'public',['Reviewed','Public label']),
  {...record(names[1],'public',['Stale marker']),source_signature:'f'.repeat(64)},
  record(names[2],'public',['Draft marker'],'Draft'),
  {...record(names[3],'public',['Personal marker','Public label']),themes:['Personal theme']},
  record(names[4],'public',['Fixture marker']),
  {...record(privatePath,'private',['Private marker',' REVIEWED ','Reviewed']),themes:['Theme','Private theme']}
 ];
 const table=master.stageTable(master.approveTable({records},'2026-11-01'));
 table.records[0].key_terms=['Unpublished marker'];
 const publicStore=process.env.PUBLIC_BLOB_STORE_ID||process.env.BLOB_STORE_ID||'store_6mg9Vu2ypJJMAwV3';
 const handler=endpoint('documents',{'./_master_table':{...master,readMaster:async()=>({table})},'@vercel/blob':{
  list:async({storeId})=>({blobs:(storeId===publicStore?names:[privatePath]).map(pathname=>({pathname,size,uploadedAt:updated}))})
 }});
 assert.equal((await request(handler,{query:{topics:'1'}})).status,401);
 const guest=(await request(handler,{role:'guest',query:{topics:'1'}})).payload;
 assert.equal(guest.inventory_complete,true);
 assert.deepEqual(guest.topics.records,[
  {id:'public:'+names[0],key_terms:['Reviewed','Public label'],themes:['Theme']}
 ]);
 assert.deepEqual(guest.topics.full_counts,{
  theme:{theme:2},keyword:{reviewed:2,'public label':2},
  pairs:{theme:{reviewed:2,'public label':1}}
 });
 assert.doesNotMatch(JSON.stringify(guest.topics),/personal marker|personal theme|private marker|private theme|private\.html|06-personal/i);
 const admin=(await request(handler,{role:'admin',query:{topics:'1'}})).payload;
 assert.deepEqual(guest.inventory_totals,admin.inventory_totals);
 assert.equal(guest.inventory_totals.protected,1);
 assert.equal(guest.inventory_totals.public,4+guest.counts.legacy);
 assert.deepEqual(admin.topics.records.map(({id})=>id),['public:'+names[0],'public:'+names[3],'private:'+privatePath]);
 assert.doesNotMatch(JSON.stringify(admin.topics),/Unpublished marker|Stale marker|Draft marker|Fixture marker/);
 assert.equal((await request(handler,{role:'admin'})).payload.topics,undefined);
});

test('Tier 2 dashboard counts only browseable files and withholds an incomplete total',async()=>{
 const keys=['LZ_KB_STORE_ID','SAE_KB_STORE_ID','AI_ASSESSMENT_KB_STORE_ID','FINOPS_ENGINE_KB_STORE_ID','ADAPTABILITY_KB_STORE_ID','SCANNER_KB_STORE_ID'];
 const prior=keys.map(key=>process.env[key]);
 for(const [i,key] of keys.entries())process.env[key]='store_dashboard_'+i;
 let fail=false;
 const handler=endpoint('knowledge-bases',{'@vercel/blob':{
  list:async({storeId,cursor})=>{
   if(fail&&storeId==='store_dashboard_2')throw Error('Storage unavailable');
   return cursor?{blobs:[{pathname:'nested/second.json'}]}:{
    hasMore:true,cursor:'next',blobs:[{pathname:'one.pdf'},{pathname:'drafts/no.html'},{pathname:'other.docx'}]
   };
  }
 }});
 try{
  assert.equal((await request(handler,{query:{summary:'1'}})).status,401);
  assert.deepEqual((await request(handler,{role:'guest',query:{summary:'1'}})).payload,
   {complete:true,collections:6,document_count:12});
  fail=true;
  assert.deepEqual((await request(handler,{role:'admin',query:{summary:'1'}})).payload,
   {complete:false,collections:6,document_count:null});
 }finally{
  for(const [i,key] of keys.entries())if(prior[i]===undefined)delete process.env[key];else process.env[key]=prior[i];
 }
});

test('Scanner Knowledge Base lists and opens JSON for signed-in guests',async()=>{
 const previous=process.env.SCANNER_KB_STORE_ID;
 process.env.SCANNER_KB_STORE_ID='store_scanner';
 const path='foresight_kb/trends.json';
 const calls=[];
 const handler=endpoint('knowledge-bases',{'@vercel/blob':{
  list:async({storeId})=>{
   assert.equal(storeId,'store_scanner');
   return {blobs:[{pathname:path},{pathname:'drafts/hidden.json'}]};
  },
  get:async(pathname,options)=>{
   calls.push({pathname,...options});
   return {stream:new Blob(['{"signals":[{"status":"active_context"}]}']).stream()};
  }
 }});
 try{
  assert.equal((await request(handler,{query:{base:'scanner'}})).status,401);
  const listing=await request(handler,{role:'guest',query:{base:'scanner'}});
  assert.deepEqual(listing.payload.documents.map(doc=>doc.pathname),[path]);
  const opened=await request(handler,{role:'guest',query:{base:'scanner',pathname:path}});
  assert.equal(opened.status,200);
  assert.equal(JSON.parse(opened.body).signals[0].status,'active_context');
  assert.deepEqual(calls,[{pathname:path,storeId:'store_scanner',access:'public'}]);
 }finally{
  if(previous===undefined)delete process.env.SCANNER_KB_STORE_ID;
  else process.env.SCANNER_KB_STORE_ID=previous;
 }
});

test('Architecture reference requires library sign-in and delivers the isolated presentation',async()=>{
 const {brotliCompressSync}=require('node:zlib');
 const html='<!doctype html><title>Knowledge Hub reference</title>';
 const key='KNOWLEDGE_HUB_ARCHITECTURE_BR',before=process.env[key];
 process.env[key]=brotliCompressSync(Buffer.from(html)).toString('base64');
 const handler=endpoint('view',{'@vercel/blob':{get:async()=>{throw Error('Unexpected Blob lookup')}}});
 const query={reference:'architecture'};
 try{
  assert.equal((await request(handler,{query})).status,401);
  const guest=await request(handler,{role:'guest',query});
  assert.equal(guest.status,200);assert.equal(guest.body,html);
  assert.match(guest.headers['content-security-policy'],/^sandbox allow-scripts/);
  assert.match(guest.headers['cache-control'],/no-store/);
  assert.equal((await request(handler,{role:'admin',method:'HEAD',query})).body,'');
 }finally{
  if(before===undefined)delete process.env[key];else process.env[key]=before;
 }
});
