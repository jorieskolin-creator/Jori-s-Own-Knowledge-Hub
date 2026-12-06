'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {ReadableStream}=require('node:stream/web');
const {createHash}=require('node:crypto');
const {PDFDocument}=require('pdf-lib');
process.env.SESSION_SECRET='test-unified-governed-evidence-'.repeat(3);
const OAuth=require('../api/_oauth');
const handler=require('../api/mcp-governed-unified');
const legacy=require('../api/mcp-private');
const oauthApi=require('../api/oauth');
const {sign:sessionSign}=require('../api/_auth');
const oldGoverned=require('../api/mcp-governed-private');
const {releasePackage}=require('../api/_governed_evidence');
const {createService,metadata}=require('../api/_governed_unified');
const {sourceSignature,entryFromDoc}=require('../api/_master_table');
const {SourceAccessError}=require('../api/_request_errors');
const publicStore=process.env.PUBLIC_BLOB_STORE_ID||process.env.BLOB_STORE_ID||'store_6mg9Vu2ypJJMAwV3';
const privateStore=process.env.PRIVATE_BLOB_STORE_ID||'store_YAAwH6FewcrImhA1';
const path='02-frameworks/governance.html';
const publicId='public:'+path,privateId='private:'+path;
const sources={
 public:'<h1>Governance</h1><p>Public governance guidelines require accountable platform ownership.</p>',
 private:'<h1>Governance</h1><p>Private governance exceptions require a signed decision record.</p>'
};
function fixture(scope){
 const bytes=Buffer.from(sources[scope],'utf8');
 return {size:bytes.length,stream:new ReadableStream({start(c){c.enqueue(bytes);c.close();}})};
}
const blob=scope=>({pathname:path,size:Buffer.byteLength(sources[scope]),uploadedAt:'2026-11-12T09:00:00Z',
 url:'https://raw-public.example.invalid/should-not-leak'});
function harness(config={}){
 return createService({
  publicOnly:config.publicOnly,
  list:async({storeId})=>{
   config.onList?.();
   if(config.failPrivate&&storeId===privateStore)throw Error('Private store unavailable');
   return {blobs:[blob(storeId===publicStore?'public':'private')],hasMore:false};
  },
  get:async(p,{access,storeId})=>{
   assert.equal(p,path);
   assert.equal(storeId,access==='public'?publicStore:privateStore);
   config.onOpen?.(access);
   return fixture(access);
  },
  readMaster:async()=>{
    const baseline=['public','private'].map(scope=>{
     const d=metadata(blob(scope),scope);
     return {...entryFromDoc(d),review_status:'Approved'};
    });
    const records=config.records||baseline;
    return {table:{schema_version:1,records:config.working||records,published_records:records,
     publication:{status:'Approved',approved_at:'2026-11-12T10:00:00Z'}}};
   }
 });
}
function topicFixture(entries,onOpen=()=>{}){
 const collection=entries.map(({slug,text,key_terms=[],themes=[],format='html',size=Buffer.byteLength(text)})=>{
  const blob={pathname:'02-frameworks/'+slug+'.'+format,size,uploadedAt:'2026-11-12T09:00:00Z'};
  const row={...entryFromDoc(metadata(blob,'public')),review_status:'Approved',key_terms,themes};
  return {blob,text,row};
 });
 const records=collection.map(c=>c.row);
 return createService({
  publicOnly:true,
  list:async()=>({blobs:collection.map(c=>c.blob)}),
  get:async path=>{
   onOpen(path,records);
   const doc=collection.find(c=>c.blob.pathname===path);
   return {size:doc.blob.size,stream:new Blob([doc.text]).stream()};
  },
  readMaster:async()=>({table:{records,published_records:records,publication:{status:'Approved'}}})
 });
}
function response(){
 return {statusCode:200,headers:{},text:'',
  setHeader(k,v){this.headers[k.toLowerCase()]=v;return this;},
  end(value=''){this.text=String(value);return this;}};
}
async function rpc(fn,method,params,headers={}){
 const res=response();await fn({method:'POST',headers,body:{jsonrpc:'2.0',id:42,method,...(params?{params}:{})}},res);
 return {body:JSON.parse(res.text),headers:res.headers,status:res.statusCode};
}
function bearer(aud){
 const token=OAuth.sign({kind:'access',scope:OAuth.SCOPE,iss:OAuth.BASE,aud,exp:Date.now()+120000});
 return {authorization:'Bearer '+token};
}
test('Unified inventory lists both stores, preserving access and unique source identity',async()=>{
 const h=harness();
 const results=await h.execute('list_documents');
 assert.equal(results.total,2);
 assert.equal(results.public_count,1);
 assert.equal(results.private_count,1);
 assert.deepEqual(new Set(results.documents.map(d=>d.id)),new Set([publicId,privateId]));
 assert.ok(results.documents.every(d=>!d.source_url&&!d.url));
 const metadata=await h.execute('get_document_metadata',{id:privateId});
 assert.equal(metadata.access,'private');
 assert.equal(metadata.id,privateId);
 assert.equal(metadata.source_signature,sourceSignature(metadata));
});
test('Pinned versions restrict discovery and release to the approved source and its original bytes',async()=>{
 const opened=[];
 const service=harness({onOpen:access=>opened.push(access)});
 const fn=handler.createHandler({service,foresight:{search:async()=>assert.fail('Pinned search must exclude Foresight')}});
 const pin={id:publicId,source_signature:sourceSignature(metadata(blob('public'),'public')),
  original_file_sha256:createHash('sha256').update(sources.public).digest('hex')};
 const invoke=async source_versions=>(await rpc(fn,'tools/call',{name:'retrieve_topic_evidence',
  arguments:{query:'platform ownership',source_versions}},bearer(OAuth.UNIFIED_RESOURCE))).body.result;
 const result=await invoke([pin]);
 assert.equal(result.isError,false);
 const value=result.structuredContent;
 assert.equal(value.discovery.scope,'public');
 assert.equal(value.discovery.inventory_documents,1);
 assert.deepEqual(value.discovery.candidates.map(c=>c.id),[publicId]);
 assert.ok(value.evidence.passages.length);
 assert.ok(value.evidence.passages.every(p=>p.id===publicId&&p.source_sha256===pin.original_file_sha256));
 assert.equal(value.foresight,undefined);
 assert.deepEqual(opened,['public']);
 const stale=await invoke([{...pin,source_signature:'0'.repeat(64)}]);
 assert.equal(stale.isError,true);
 assert.equal(stale.structuredContent,undefined);
 assert.deepEqual(opened,['public']);
 const wrongBytes=await invoke([{...pin,original_file_sha256:'0'.repeat(64)}]);
 assert.equal(wrongBytes.isError,true);
 assert.equal(wrongBytes.structuredContent,undefined);
 assert.deepEqual(opened,['public','public']);
 assert.equal((await invoke([pin,pin])).structuredContent.reason,'TOPIC_SOURCE_VERSION');
});

test('A pinned version withdrawn after its read cannot be released',async()=>{
 const record={...entryFromDoc(metadata(blob('public'),'public')),review_status:'Approved'};
 const records=[record];
 const service=harness({records,onOpen:()=>{records[0]={...record,review_status:'Obsolete'};}});
 await assert.rejects(service.topic({query:'platform ownership',
  source_versions:[{id:publicId,source_signature:record.source_signature}]}),SourceAccessError);
});
test('Explicit mixed-scope evidence is packaged together and passes integrity checks',async()=>{
 const result=await harness().retrieve({query:'governance',ids:[publicId,privateId],mode:'comparative'});
 assert.equal(result.governed_mode,'EVIDENCE_ONLY');
 assert.ok(['RELEASED','RELEASED_WITH_WARNINGS'].includes(result.delivery_status));
 const pack=result.evidence;
 assert.equal(pack.schema_version,1);
 assert.equal(pack.inspected_source_count,2);
 assert.deepEqual(new Set(pack.source_coverage.map(s=>s.access)),new Set(['public','private']));
 assert.deepEqual(new Set(pack.passages.map(p=>p.id)),new Set([publicId,privateId]));
 for(const p of pack.passages){
  const source=pack.source_coverage.find(s=>s.id===p.id);
  assert.equal(source.source_signature,sourceSignature(metadata(blob(p.access),p.access)));
  assert.equal(p.source_sha256,source.original_file_sha256);
  assert.equal(source.original_file_sha256,createHash('sha256').update(sources[p.access]).digest('hex'));
  assert.match(p.passage_sha256,/^[a-f0-9]{64}$/);
 }
 assert.equal(result.retrieval_quality.status,'PASS');
});
test('Automatic discovery uses Approved Public and Private metadata and acquires mixed evidence',async()=>{
 const h=harness();
 const found=await h.execute('discover_sources',{query:'governance',limit:10});
 assert.equal(found.scope,'public+private');
 assert.equal(found.public_candidates,1);
 assert.equal(found.private_candidates,1);
 assert.equal(found.unindexed_count,0);
 assert.deepEqual(new Set(found.candidates.map(c=>c.id)),new Set([publicId,privateId]));
 const result=await h.topic({query:'governance',mode:'comparative'});
 assert.equal(result.selected_ids.length,2);
 assert.deepEqual(new Set(result.evidence.passages.map(p=>p.access)),new Set(['public','private']));
 assert.equal(result.verified_absence,false);
});
test('Unified coverage returns only diagnostics, never source passage text',async()=>{
 const r=await harness().verify({query:'governance',ids:[publicId,privateId]});
 assert.equal(r.inspected_source_count,2);
 assert.equal(r.retrieval_quality.status,'PASS');
 assert.equal(r.passages,undefined);
 assert.equal(r.evidence,undefined);
 assert.equal(JSON.stringify(r).includes('signed decision record'),false);
});
test('Missing matches do not become evidence of absence',async()=>{
 const r=await harness().retrieve({query:'plutonium resonance xylophone',ids:[publicId,privateId]});
 assert.equal(r.delivery_status,'NO_SUPPORTING_EVIDENCE');
 assert.equal(r.evidence,null);
 assert.equal(r.retrieval_quality.verified_absence,false);
});
test('Missing one inventory fails the entire unified operation, not a silent Public-only fallback',async()=>{
 const h=harness({failPrivate:true});
 await assert.rejects(()=>h.execute('list_documents'),/Private store unavailable/);
 await assert.rejects(()=>h.retrieve({query:'governance',ids:[publicId]}),/Private store unavailable/);
 await assert.rejects(()=>h.topic({query:'governance'}),/Private store unavailable/);
});
test('Invalid IDs and arbitrary paths are rejected before any source is retrieved',async()=>{
 const h=harness();
 for(const id of ['private:02-frameworks/unknown.html','public:secret/password.html',
  'private:02-frameworks/../governance.html','private:02-frameworks/.secrets.html']){
  await assert.rejects(()=>h.retrieve({query:'governance',ids:[id]}));
 }
});
test('Unified tool list exposes governed operations, including Scanner, with no raw reading',async()=>{
 const resp=await rpc(handler,'tools/list');
 assert.equal(resp.status,200);
 const names=resp.body.result.tools.map(x=>x.name);
 assert.equal(names.length,8);
 assert.ok(names.includes('retrieve_scanner_evidence'));
 assert.ok(!names.includes('get_document'));
 assert.ok(!names.includes('search_content'));
 assert.ok(!names.includes('get_document_structure'));
 assert.ok(resp.body.result.tools.every(t=>t.securitySchemes?.[0]?.type==='oauth2'));
 const discovery=resp.body.result.tools.find(t=>t.name==='discover_sources');
 assert.match(discovery.inputSchema.properties.query.description,/20 distinct searchable terms/);
 assert.deepEqual(discovery.inputSchema.properties.basis.enum,['mixed','keyword','theme']);
 const retrieval=resp.body.result.tools.find(t=>t.name==='retrieve_evidence');
 assert.equal(retrieval.inputSchema.properties.ids.maxItems,12);
 const topic=resp.body.result.tools.find(t=>t.name==='retrieve_topic_evidence');
 assert.deepEqual(topic.inputSchema.properties.search_strategy.enum,[
  'mixed','keyword_then_theme','multipart_keyword','multipart_keyword_then_theme'
 ]);
 assert.equal(topic.inputSchema.properties.query_parts.maxItems,8);
});
test('Scanner retrieval requires the Unified OAuth audience',async()=>{
 const result=await rpc(handler,'tools/call',{
  name:'retrieve_scanner_evidence',arguments:{query:'automation',kind:'foresight',subject:'automation'}
 });
 assert.equal(result.body.result.isError,true);
 assert.match(result.body.result.content[0].text,/Authorization required/);
});
test('Unified MCP topic search can return Tier 1 Foresight independently of the Hub result',async()=>{
 const hub={delivery_status:'NO_SOURCE_CANDIDATES',evidence:null};
 const pack={passages:[{passage:'Automation is changing delivery.'}]};
 const calls=[];
 const integrated=handler.createHandler({
  service:{execute:async()=>hub},
  foresight:{search:async(query,options)=>{
   calls.push(query);
   return {status:'FOUND',matches:[{theme:'Automation'}],records:options?.withEvidence?[{result:{evidence:pack}}]:[]};
  }}
 });
 const args={name:'retrieve_topic_evidence',arguments:{query:'automation'}};
 await rpc(integrated,'tools/call',args);
 assert.deepEqual(calls,[]);
 const login=bearer(OAuth.UNIFIED_RESOURCE);
 const response=await rpc(integrated,'tools/call',args,login);
 const value=response.body.result.structuredContent;
 assert.equal(value.delivery_status,hub.delivery_status);
 assert.equal(value.foresight.tier,1);
 assert.equal(value.foresight.conflict_preference,'approved_knowledge_hub');
 assert.deepEqual(value.foresight.evidence_packages,[pack]);
 const discovery=await rpc(integrated,'tools/call',{...args,name:'discover_sources'},login);
 assert.equal(discovery.body.result.structuredContent.foresight.evidence_packages,undefined);
 assert.deepEqual(calls,['automation','automation']);
});
test('Unified endpoint reports the violated input rule before accessing storage',async()=>{
 const login=bearer(OAuth.UNIFIED_RESOURCE);
 const cases=[
  ['discover_sources',{query:'a'.repeat(201)},'QUERY_LENGTH',/2–200 characters/],
  ['discover_sources',{query:'!? '},'QUERY_NO_TERMS',/at least one searchable term/],
  ['discover_sources',{query:Array.from({length:21},(_,i)=>'term'+i).join(' ')},
   'QUERY_TOO_MANY_TERMS',/20 distinct searchable terms/],
  ['discover_sources',{query:'governance',limit:31},'LIMIT_RANGE',/1 to 30/],
  ['discover_sources',{query:'governance',basis:'experimental'},'DISCOVERY_BASIS',/mixed, keyword, theme/],
  ['retrieve_evidence',{query:'governance',ids:[]},'SOURCE_ID_COUNT',/1–12 source IDs/],
  ['retrieve_evidence',{query:'governance',ids:Array.from({length:13},(_,i)=>'public:02-frameworks/guide-'+i+'.html')},'SOURCE_ID_COUNT',/1–12 source IDs/],
  ['retrieve_evidence',{query:'governance',ids:[1]},'SOURCE_ID_TYPE',/must be a string/],
  ['retrieve_evidence',{query:'governance',ids:[privateId,privateId]},'DUPLICATE_SOURCE_IDS',/Remove duplicate IDs/],
  ['retrieve_topic_evidence',{query:'governance',search_strategy:'unknown'},'TOPIC_SEARCH_STRATEGY',/mixed, keyword_then_theme/],
  ['retrieve_topic_evidence',{query:'governance',search_strategy:'multipart_keyword'},'TOPIC_PART_COUNT',/two to 8/],
  ['retrieve_topic_evidence',{query:'governance',search_strategy:'multipart_keyword_then_theme'},'TOPIC_PART_COUNT',/two to 8/],
  ['retrieve_topic_evidence',{query:'governance',search_strategy:'multipart_keyword',query_parts:['workflow redesign','redesign Workflow']},'TOPIC_PART_TERMS',/distinct/],
  ['retrieve_topic_evidence',{query:'governance',query_parts:['policy scope','decision rights']},'TOPIC_PART_STRATEGY',/multipart_keyword/],
  ['retrieve_topic_evidence',{query:'governance',mode:'secret-mode'},'RETRIEVAL_MODE',/focused, comparative, comprehensive/]
 ];
 for(const [name,args,reason,message] of cases){
  const {body}=await rpc(handler,'tools/call',{name,arguments:args},login);
  const result=body.result;
  assert.equal(result.isError,true);
  assert.equal(result.structuredContent.error_code,'INVALID_ARGUMENT');
  assert.equal(result.structuredContent.reason,reason);
  assert.match(result.content[0].text,message);
  assert.equal(result.structuredContent.message,result.content[0].text);
  assert.doesNotMatch(JSON.stringify(result),/secret-mode|private:|term20/);
 }
});
test('Unified requests require an exact audience and reject direct-reading tool calls',async()=>{
 const login=bearer(OAuth.UNIFIED_RESOURCE);
 const noToken=await rpc(handler,'tools/call',{name:'get_document',arguments:{id:privateId}});
 assert.equal(noToken.body.result.isError,true);
 assert.match(noToken.body.result.content[0].text,/Authorization required/);
 assert.match(JSON.stringify(noToken.body.result._meta),/mcp-governed-unified/);
 for(const aud of [OAuth.RESOURCE,OAuth.GOVERNED_RESOURCE,OAuth.BASE]){
  const denied=await rpc(handler,'tools/call',{name:'get_document',arguments:{id:privateId}},bearer(aud));
  assert.match(denied.body.result.content[0].text,/Authorization required/);
 }
 for(const name of ['get_document','get_document_structure','search_content']){
  const blocked=await rpc(handler,'tools/call',{name,arguments:{id:privateId}},login);
  assert.equal(blocked.body.result.isError,true);
  assert.match(blocked.body.result.content[0].text,/not available/);
 }
 const legacyDenied=await rpc(legacy,'tools/call',{name:'get_document',arguments:{id:privateId}},login);
 assert.match(legacyDenied.body.result.content[0].text,/Authorization required/);
 const otherDenied=await rpc(oldGoverned,'tools/call',{name:'get_document',arguments:{id:privateId}},login);
 assert.match(otherDenied.body.result.content[0].text,/Authorization required/);
});
test('Unified OAuth metadata advertises one exact protected resource',()=>{
 assert.equal(OAuth.resourceMetadata(OAuth.UNIFIED_RESOURCE).resource,OAuth.UNIFIED_RESOURCE);
 assert.ok(OAuth.authorized({headers:bearer(OAuth.UNIFIED_RESOURCE)},OAuth.UNIFIED_RESOURCE));
 assert.equal(OAuth.authorized({headers:bearer(OAuth.UNIFIED_RESOURCE)},OAuth.RESOURCE),null);
 assert.equal(OAuth.authorized({headers:bearer(OAuth.UNIFIED_RESOURCE)},OAuth.GOVERNED_RESOURCE),null);
});

test('Unified OAuth protected-resource route and consent explicitly name both source scopes',async()=>{
 const metaRes=response();
 await oauthApi({method:'GET',query:{route:'resource-unified'},headers:{}},metaRes);
 assert.equal(metaRes.statusCode,200);
 assert.equal(JSON.parse(metaRes.text).resource,OAuth.UNIFIED_RESOURCE);
 const redirect='https://chatgpt.com/connector/oauth/unified-test';
 const client_id='khc.'+OAuth.sign({kind:'client',redirect_uris:[redirect],exp:Date.now()+60000});
 const cookie='__Host-kh_admin='+sessionSign('admin',1);
 const consent=response();
 await oauthApi({method:'GET',query:{route:'authorize',client_id,redirect_uri:redirect,
  response_type:'code',code_challenge_method:'S256',code_challenge:'a'.repeat(43),
  state:'valid_state_unified_123',scope:OAuth.SCOPE,resource:OAuth.UNIFIED_RESOURCE},
  headers:{cookie}},consent);
 assert.equal(consent.statusCode,200);
 assert.match(consent.text,/both Public and Private/);
 assert.match(consent.text,/evidence-package-only/);
 const signed=consent.text.match(/name="request" value="([^"]+)"/)?.[1];
 assert.equal(OAuth.verify(signed,'authorization').resource,OAuth.UNIFIED_RESOURCE);
});

test('Master Table discovery hints cannot become answer evidence without matching source passages',async()=>{
 const records=['public','private'].map(scope=>{
  const base=metadata(blob(scope),scope);
  return {...base,source_signature:sourceSignature(base),source_available:true,source_changed:false,
   review_status:'Approved',summary:'Quantum governance is documented here',key_terms:['quantum governance'],
   themes:['quantum anomaly'],review_notes:'Unverified wording is not source evidence'};
 });
 const h=harness({records});
 const search=await h.execute('discover_sources',{query:'quantum governance'});
 assert.equal(search.candidates_found,2);
 assert.ok(search.candidates.every(c=>!('review_notes' in c)));
 const r=await h.topic({query:'quantum governance'});
 assert.equal(r.delivery_status,'NO_SUPPORTING_EVIDENCE');
 assert.equal(r.evidence,null);
 assert.equal(r.retrieval_quality.verified_absence,false);
});

test('Discovery separates published keyword and theme matches and preserves the caller scope',async()=>{
 const pub={...entryFromDoc(metadata(blob('public'),'public')),review_status:'Approved',
  themes:['workflow redesign'],summary:'Internal editorial note'};
 const priv={...entryFromDoc(metadata(blob('private'),'private')),review_status:'Approved',
  key_terms:['workflow redesign']};
 const config={records:[pub,priv],working:[{...pub,key_terms:['workflow redesign']},priv]};
 const login=bearer(OAuth.UNIFIED_RESOURCE);
 const makeHandler=service=>handler.createHandler({service,foresight:{search:async()=>null}});
 const h=makeHandler(harness(config));
 const query='workflow redesign';
 async function discover(fn,basis){
  const {body}=await rpc(fn,'tools/call',{name:'discover_sources',arguments:{query,basis}},login);
  assert.equal(body.result.isError,false);
  return body.result.structuredContent;
 }
 const keyword=await discover(h,'keyword');
 assert.equal(keyword.discovery_basis,'keyword');
 assert.deepEqual(keyword.candidates.map(c=>[c.id,c.matching_fields]),[[privateId,['key_terms']]]);
 const theme=await discover(h,'theme');
 assert.equal(theme.discovery_basis,'theme');
 assert.deepEqual(theme.candidates.map(c=>[c.id,c.matching_fields]),[[publicId,['themes']]]);
 assert.doesNotMatch(JSON.stringify(theme),/Internal editorial note|"themes":\[/);
 const mixed=await discover(h,undefined);
 assert.equal(mixed.discovery_basis,'mixed');
 assert.deepEqual(new Set(mixed.candidates.map(c=>c.id)),new Set([publicId,privateId]));
 const publicOnly=await discover(makeHandler(harness({...config,publicOnly:true})),'keyword');
 assert.deepEqual(publicOnly.candidates,[]);
 assert.equal(publicOnly.scope,'public');
});

test('A source withdrawn after discovery snapshot is rejected at acquisition',async()=>{
 const records=['public','private'].map(scope=>({
  ...entryFromDoc(metadata(blob(scope),scope)),review_status:'Approved'
 }));
 const h=harness({records,onList:()=>{
  records[0]={...records[0],review_status:'Obsolete'};
 }});
 const result=await h.topic({query:'governance'});
 assert.ok(result.selected_ids.includes(publicId));
 assert.equal(result.delivery_status,'BLOCKED');
 assert.equal(result.evidence,null);
 assert.ok(result.retrieval_quality.blocking_reasons.includes('UNEXAMINED_SOURCE'));
});

const topicSearch={query:'workflow redesign',search_strategy:'keyword_then_theme'};
const gapFixture=[
 {slug:'overview',text:'<p>Customer contact instructions and office hours.</p>',
  key_terms:[topicSearch.query],themes:[topicSearch.query]},
 {slug:'operations',text:'<p>Workflow redesign assigned permanent responsibility for each handoff.</p>',
  themes:[topicSearch.query]}
];
test('A lexical gap triggers one theme pass on the same query without rereading attempted sources',async()=>{
 const opened=[],foresightQueries=[];
 const service=topicFixture(gapFixture,path=>opened.push(path));
 const fn=handler.createHandler({service,foresight:{search:async query=>{
  foresightQueries.push(query);
  return null;
 }}});
 const {body}=await rpc(fn,'tools/call',{name:'retrieve_topic_evidence',arguments:topicSearch},bearer(OAuth.UNIFIED_RESOURCE));
 assert.equal(body.result.isError,false);
 const result=body.result.structuredContent;
 assert.equal(result.search_trace.observed_lexical_gap,'NO_KEYWORD_PASSAGES');
 assert.equal(result.search_trace.keyword.inspected_documents,1);
 assert.equal(result.search_trace.keyword.returned_passages,0);
 assert.equal(result.search_trace.theme_follow_up,'ATTEMPTED');
 assert.equal(result.search_trace.theme.excluded_previously_attempted,1);
 assert.equal(result.search_trace.theme.inspected_documents,1);
 assert.deepEqual(opened,['02-frameworks/overview.html','02-frameworks/operations.html']);
 assert.deepEqual(foresightQueries,[topicSearch.query]);
 assert.equal(result.discovery.discovery_basis,'theme');
 assert.equal(result.evidence.request.mode,'comprehensive');
 assert.equal(result.evidence.passages[0].id,'public:02-frameworks/operations.html');
 assert.equal(result.verified_absence,false);
});

test('A released keyword match skips the theme pass and counts byte-identical copies once',async()=>{
 const entries=Array.from({length:11},(_,i)=>({
  slug:'operations-'+String(i).padStart(2,'0'),key_terms:[topicSearch.query],
  text:'<p>Workflow redesign assigned permanent responsibility for handoffs in unit '+Math.max(1,i)+'.</p>'
 }));
 const opened=[];
 const service=topicFixture([...entries,gapFixture[1]],path=>opened.push(path));
 const result=await service.topic(topicSearch);
 assert.equal(result.search_trace.theme_follow_up,'NOT_NEEDED');
 assert.equal(result.search_trace.theme,null);
 assert.equal(result.search_trace.observed_lexical_gap,null);
 assert.equal(result.search_trace.keyword.inspected_documents,11);
 assert.equal(opened.length,11);
 const contributors=new Set(result.evidence.passages.map(p=>p.id));
 const contentHashes=new Set(result.evidence.passages.map(p=>p.source_sha256));
 assert.equal(contributors.size,8);
 assert.equal(contentHashes.size,contributors.size);
 assert.ok(result.evidence.limitations.some(note=>note.includes('one copy')));
});

test('The strategy can examine two disjoint batches while keeping each evidence package bounded',async()=>{
 const entries=[
  ...Array.from({length:12},(_,i)=>({slug:'keyword-'+i,text:'<p>Office contact instructions.</p>',
   key_terms:[topicSearch.query],themes:[topicSearch.query]})),
  ...Array.from({length:13},(_,i)=>({slug:'theme-'+i,text:'<p>Workflow redesign assigned ownership in unit '+i+'.</p>',
   themes:[topicSearch.query]}))
 ];
 const opened=[];
 const result=await topicFixture(entries,path=>opened.push(path)).topic(topicSearch);
 assert.equal(opened.length,24);
 assert.equal(new Set(opened).size,24);
 assert.equal(result.search_trace.keyword.inspected_documents,12);
 assert.equal(result.search_trace.theme.inspected_documents,12);
 assert.equal(result.additional_candidates_not_examined,1);
 assert.equal(result.evidence.request.requested_document_ids.length,12);
 assert.equal(new Set(result.evidence.passages.map(p=>p.id)).size,8);
});

test('The theme pass shares the keyword time budget and does not recover an integrity block',async t=>{
 let now=Date.now();
 t.mock.method(Date,'now',()=>now);
 const timed=await topicFixture(gapFixture,()=>{now+=24000;}).topic(topicSearch);
 assert.equal(timed.search_trace.theme_follow_up,'TIME_BUDGET');
 assert.equal(timed.search_trace.theme,null);
 assert.equal(timed.evidence,null);
 assert.equal(timed.verified_absence,false);

 const opened=[];
 const blocked=await topicFixture(gapFixture,path=>{
  opened.push(path);
  throw Error('Source withdrawn');
 }).topic(topicSearch);
 assert.deepEqual(opened,['02-frameworks/overview.html']);
 assert.equal(blocked.delivery_status,'BLOCKED');
 assert.equal(blocked.search_trace.theme_follow_up,'BLOCKED');
 assert.equal(blocked.search_trace.observed_lexical_gap,null);
});

test('Multipart topic retrieval shares the read budget, tags released passages and locates a remaining gap',async()=>{
 const entries=[
  ...Array.from({length:12},(_,i)=>({slug:'ownership-'+i,
   text:'<p>Decision rights established review and escalation in unit '+i+'.</p>',key_terms:['decision rights']})),
  {slug:'operational-change',key_terms:['decision rights','measured outcomes','licensing cost'],
   text:'<h1>Operating model</h1><p>Decision rights were assigned to the operations team.</p>'+
    '<h2>Results</h2><p>Measured outcomes included a shorter review period.</p>'}
 ];
 const opened=[];
 const service=topicFixture(entries,path=>opened.push(path));
 const fn=handler.createHandler({service,foresight:{search:async()=>null}});
 const query='Decision rights, measured outcomes and licensing cost';
 const args={query,search_strategy:'multipart_keyword',query_parts:['decision rights','measured outcomes','licensing cost']};
 const {body}=await rpc(fn,'tools/call',{name:'retrieve_topic_evidence',arguments:args},bearer(OAuth.UNIFIED_RESOURCE));
 assert.equal(body.result.isError,false);
 const result=body.result.structuredContent;
 assert.equal(opened.length,12);
 assert.equal(new Set(opened).size,12);
 assert.ok(opened.includes('02-frameworks/operational-change.html'));
 assert.equal(new Set(result.evidence.passages.map(p=>p.source_sha256)).size,8);
 const [rights,outcomes,cost]=result.search_trace.parts;
 assert.deepEqual([rights.status,outcomes.status,cost.status],['MATCHING_PASSAGES','MATCHING_PASSAGES','NO_MATCHING_PASSAGES']);
 assert.equal(result.search_trace.first_lexical_gap_part_id,'P3');
 const byId=new Map(result.evidence.passages.map(p=>[p.passage_id,p]));
 assert.ok(outcomes.returned_passage_ids.every(id=>byId.get(id).passage.includes('Measured outcomes')));
 assert.deepEqual(result.discovery.candidates.find(d=>d.pathname.endsWith('/operational-change.html')).part_matches
  .map(match=>match.part_id).sort(),['P1','P2','P3']);
 const altered=structuredClone(result.evidence);
 altered.part_coverage[2].returned_passage_ids=outcomes.returned_passage_ids;
 assert.ok(releasePackage(altered).retrieval_quality.blocking_reasons.includes('INVALID_PART_COVERAGE'));
 assert.equal(result.verified_absence,false);
});

test('Multipart coverage separates passages omitted by the output budget from lexical gaps',async()=>{
 const topics=['decision rights','service ownership','customer outcomes','platform standards','workforce planning','operating costs','risk reporting'];
 const entries=topics.map((part,i)=>({slug:'item-'+i,key_terms:[part],text:'<p>The case report described '+part+' in practice.</p>'}));
 const result=await topicFixture(entries).topic({
  query:'Evidence on operating changes',search_strategy:'multipart_keyword_then_theme',query_parts:topics,mode:'focused'
 });
 assert.equal(result.evidence.passages.length,6);
 assert.ok(result.search_trace.parts.slice(0,6).every(part=>part.status==='MATCHING_PASSAGES'));
 assert.equal(result.search_trace.parts[6].status,'MATCHES_OMITTED');
 assert.equal(result.search_trace.parts[6].matching_passages_found,1);
 assert.deepEqual(result.search_trace.parts[6].returned_passage_ids,[]);
 assert.equal(result.search_trace.first_lexical_gap_part_id,null);
 assert.equal(result.search_trace.theme_follow_up,'NO_ELIGIBLE_GAP');
 assert.equal(result.search_trace.theme,null);
});

const themeSearch={
 query:'Decision rights, measured outcomes, licensing cost and workforce planning',
 search_strategy:'multipart_keyword_then_theme',
 query_parts:['decision rights','measured outcomes','licensing cost','workforce planning']
};
const rightsDoc={slug:'ownership',key_terms:['decision rights'],
 text:'<p>Decision rights moved from a central board to service owners.</p>'};
const licensingDoc={slug:'contract-results',themes:['licensing cost'],
 text:'<p>Licensing cost decreased after the pilot contracts were consolidated.</p>'};
test('Incidental keyword overlap leaves a gap for one theme search with the same passage requirement',async()=>{
 const opened=[];
 const request={...themeSearch,query_parts:['decision rights',
  {query:'measured outcomes',evidence_phrases:['review time fell','completed requests doubled']}]};
 const service=topicFixture([
  rightsDoc,
  {slug:'assessment-spend',key_terms:['measured outcomes'],
   text:'<h1>Review time fell</h1><p>Measured outcomes described a budget for reviewing future spend.</p>'},
  {slug:'future-ideas',themes:['measured outcomes'],text:'<p>Measured outcomes should be considered when budgeting.</p>'},
  {slug:'operating-results',themes:['measured outcomes'],
   text:'<p>Measured outcomes showed that review time fell after reassignment.</p>'}
 ],path=>opened.push(path));
 const result=await service.topic(request);
 assert.equal(result.search_trace.parts[1].keyword_status,'NO_MATCHING_PASSAGES');
 assert.equal(result.search_trace.theme.part_id,'P2');
 assert.equal(result.search_trace.theme_follow_up,'ADDED');
 assert.equal(result.search_trace.parts[1].status,'MATCHING_PASSAGES');
 assert.deepEqual(result.theme_evidence.passages.map(p=>p.id),['public:02-frameworks/operating-results.html']);
 assert.equal(new Set(opened).size,4);
 const modified=structuredClone(result.evidence);
 modified.part_coverage[0].evidence_phrases=['review time fell'];
 assert.ok(releasePackage(modified).retrieval_quality.blocking_reasons.includes('INVALID_PART_COVERAGE'));
});

test('Multipart theme follow-up targets only the first gap and preserves keyword coverage at the source cap',async()=>{
 const entries=[
  ...Array.from({length:7},(_,i)=>({...rightsDoc,slug:'ownership-'+i,
   text:rightsDoc.text+'<p>Unit '+i+' documented the transition.</p>'})),
  {slug:'case-results',key_terms:['measured outcomes'],themes:['licensing cost'],
   text:'<p>Measured outcomes included a shorter review period.</p>'},
  licensingDoc,
  {slug:'human-capital',themes:['workforce planning'],text:'<p>Workforce planning was expanded across divisions.</p>'}
 ];
 const opened=[];
 const service=topicFixture(entries,path=>opened.push(path));
 const fn=handler.createHandler({service,foresight:{search:async()=>null}});
 const {body}=await rpc(fn,'tools/call',{name:'retrieve_topic_evidence',arguments:themeSearch},bearer(OAuth.UNIFIED_RESOURCE));
 assert.equal(body.result.isError,false);
 const result=body.result.structuredContent;
 assert.equal(result.search_trace.theme_follow_up,'ADDED');
 assert.equal(result.search_trace.theme.part_id,'P3');
 assert.equal(result.search_trace.theme.query,'licensing cost');
 assert.equal(result.search_trace.theme.excluded_previously_attempted,1);
 assert.deepEqual(result.search_trace.theme.released_source_matches,[{
  id:'public:02-frameworks/contract-results.html',matching_fields:['themes'],matching_terms:['licensing','cost']
 }]);
 assert.equal(opened.length,9);
 assert.equal(new Set(opened).size,9);
 assert.ok(!opened.includes('02-frameworks/human-capital.html'));
 assert.equal(new Set(result.evidence.passages.map(p=>p.source_sha256)).size,7);
 const allPassages=[...result.evidence.passages,...result.theme_evidence.passages];
 assert.equal(new Set(allPassages.map(p=>p.source_sha256)).size,8);
 assert.ok(allPassages.length<=16);
 assert.ok(allPassages.reduce((used,p)=>used+p.passage.length,0)<=28000);
 const [rights,outcomes,cost,workforce]=result.search_trace.parts;
 assert.equal(rights.status,'MATCHING_PASSAGES');
 assert.equal(outcomes.status,'MATCHING_PASSAGES');
 assert.equal(cost.keyword_status,'NO_MATCHING_PASSAGES');
 assert.equal(cost.status,'MATCHING_PASSAGES');
 assert.deepEqual(cost.theme_passage_ids,result.theme_evidence.passages.map(p=>p.passage_id));
 assert.deepEqual(cost.returned_passage_ids,[]);
 assert.equal(workforce.status,'NO_MATCHING_PASSAGES');
 assert.ok(releasePackage(result.evidence).evidence);
 assert.ok(releasePackage(result.theme_evidence).evidence);
});

test('A theme-only match becomes the primary package when keyword retrieval has no evidence',async()=>{
 const result=await topicFixture([licensingDoc]).topic({
  ...themeSearch,query_parts:['licensing cost','decision rights']
 });
 assert.equal(result.search_trace.evidence_basis,'theme');
 assert.equal(result.search_trace.theme_follow_up,'ADDED');
 assert.equal(result.search_trace.theme.part_id,'P1');
 assert.equal(result.evidence.request.query,'licensing cost');
 assert.deepEqual(result.search_trace.parts[0].returned_passage_ids,result.evidence.passages.map(p=>p.passage_id));
 assert.equal(result.theme_evidence,undefined);
 assert.equal(result.verified_absence,false);
});

test('Multipart theme follow-up preserves unique keyword coverage when the passage budget is full',async()=>{
 const topics=['decision rights','service ownership','customer outcomes','platform standards','workforce planning','operating costs'];
 const entries=topics.map((part,i)=>({slug:'item-'+i,key_terms:[part],text:'<p>The case report described '+part+' in practice.</p>'}));
 const result=await topicFixture([...entries,licensingDoc]).topic({
  query:themeSearch.query,search_strategy:themeSearch.search_strategy,query_parts:[...topics,'licensing cost'],mode:'focused'
 });
 assert.equal(result.search_trace.theme_follow_up,'OUTPUT_LIMIT');
 assert.equal(result.search_trace.theme.inspected_documents,1);
 assert.equal(result.search_trace.theme.matching_passages_found,1);
 assert.equal(result.search_trace.theme.returned_passages,0);
 assert.equal(result.theme_evidence,undefined);
 assert.equal(result.evidence.passages.length,6);
 assert.ok(result.search_trace.parts.slice(0,6).every(part=>part.status==='MATCHING_PASSAGES'));
 assert.equal(result.search_trace.parts[6].status,'MATCHES_OMITTED');
});

test('Multipart theme follow-up rechecks the published approval of earlier keyword sources',async()=>{
 const service=topicFixture([rightsDoc,licensingDoc],(path,records)=>{
  if(path.endsWith('/contract-results.html'))records[0]={...records[0],review_status:'Obsolete'};
 });
 const args={...themeSearch,query_parts:['decision rights','licensing cost']};
 await assert.rejects(()=>service.topic(args),{message:'Source approval changed during multipart retrieval'});
});

test('A blocked theme acquisition keeps the previously supported keyword parts',async()=>{
 const service=topicFixture([rightsDoc,licensingDoc],path=>{
  if(path.endsWith('/contract-results.html'))throw Error('Source unavailable');
 });
 const result=await service.topic({...themeSearch,query_parts:['decision rights','licensing cost']});
 assert.equal(result.search_trace.theme_follow_up,'BLOCKED');
 assert.equal(result.search_trace.theme.returned_passages,0);
 assert.equal(result.search_trace.evidence_basis,'keyword');
 assert.equal(result.search_trace.parts[0].status,'MATCHING_PASSAGES');
 assert.equal(result.search_trace.parts[1].status,'NO_MATCHING_PASSAGES');
 assert.equal(result.theme_evidence,undefined);
 assert.ok(releasePackage(result.evidence).evidence);
});

test('Calibration identifies the scoped published catalogue across packaging modes',async()=>{
 const pub={...entryFromDoc(metadata(blob('public'),'public')),review_status:'Approved'};
 const priv={...entryFromDoc(metadata(blob('private'),'private')),review_status:'Approved'};
 const records=[pub,priv],working=[...records];
 const service=harness({records,working,publicOnly:true});
 const focused=await service.topic({query:'governance',mode:'focused'});
 records[1]={...priv,summary:'Private revision marker'};
 working[0]={...pub,summary:'Unpublished revision marker'};
 const comprehensive=await service.topic({query:'governance',mode:'comprehensive'});
 const first=focused.search_trace.measurement,last=comprehensive.search_trace.measurement;
 assert.match(first.catalog_revision,/^[a-f0-9]{64}$/);
 assert.equal(first.catalog_revision,last.catalog_revision);
 assert.equal(last.catalog_documents,1);
 assert.equal(first.limits.output_passages,6);
 assert.equal(last.limits.output_passages,16);
 assert.equal(last.output.released_passages,comprehensive.evidence.passages_returned);
 for(const duration of [last.catalog_elapsed_ms,last.hub_elapsed_ms,comprehensive.search_trace.mixed.discovery_elapsed_ms,
  comprehensive.search_trace.mixed.acquisition_elapsed_ms])assert.ok(Number.isInteger(duration)&&duration>=0);
 assert.doesNotMatch(JSON.stringify(last),/Private revision marker|Unpublished revision marker/);
 records[0]={...pub,summary:'New published release'};
 const changed=await service.topic({query:'governance'});
 assert.notEqual(changed.search_trace.measurement.catalog_revision,last.catalog_revision);
});

test('Calibration separates file limits, source read failures and OCR-required pages',async()=>{
 const blocked=await topicFixture([
  {...rightsDoc,slug:'large',size:6*1024*1024+1},
  {...rightsDoc,slug:'missing'}
 ],path=>{
  if(path.endsWith('/missing.html'))throw Error('Storage details must stay internal');
 }).topic({query:'decision rights'});
 assert.equal(blocked.delivery_status,'BLOCKED');
 assert.deepEqual(blocked.search_trace.mixed.acquisition_failures,{DOCUMENT_SIZE_LIMIT:1,SOURCE_READ_FAILED:1});
 assert.equal(blocked.search_trace.mixed.matching_passages_found,null);
 assert.equal(blocked.search_trace.measurement.output.released_passages,0);
 assert.doesNotMatch(JSON.stringify(blocked),/Storage details must stay internal/);

 const pdf=await PDFDocument.create();
 pdf.addPage().drawText('Decision rights moved to service owners.');
 pdf.addPage();
 const entry={...rightsDoc,format:'pdf',text:Buffer.from(await pdf.save())};
 const readable=await topicFixture([entry]).topic({query:'decision rights'});
 assert.equal(readable.delivery_status,'RELEASED_WITH_WARNINGS');
 assert.equal(readable.search_trace.mixed.pdf_pages_examined,2);
 assert.equal(readable.search_trace.mixed.pdf_pages_requiring_ocr,1);
 assert.equal(readable.search_trace.mixed.extraction_complete,false);
 assert.equal(readable.search_trace.mixed.time_budget_limited,false);
});

test('Deeper Unified topic and exact-ID retrieval read up to twelve sources and exclude weak passages',async t=>{
 const collection=Array.from({length:14},(_,i)=>{
  const access=i%2?'private':'public';
  const pathname='02-frameworks/'+(i===13?'office-automation':'workflow-redesign-'+String(i).padStart(2,'0'))+'.html';
  const text=i===0||i===13?'<p>The workflow tracks kitchen orders.</p>':
   '<p>Teams moved generative AI from pilots into workflow redesign with explicit review roles.</p>';
  const b={pathname,size:Buffer.byteLength(text),uploadedAt:'2026-11-12T09:00:00Z'};
  const row=entryFromDoc(metadata(b,access));
  return {access,b,text,row:{...row,review_status:'Approved',summary:i===13?'Kitchen workflow':'Generative AI pilots and workflow redesign'}};
 });
 const records=collection.map(c=>c.row),opened=[];
 let onRead;
 const service=createService({
  list:async({storeId})=>({blobs:collection.filter(c=>c.access===(storeId===publicStore?'public':'private')).map(c=>c.b)}),
  get:async(path,{access})=>{
   const doc=collection.find(c=>c.b.pathname===path&&c.access===access);
   opened.push(doc.row.id);
   onRead?.();
   return {size:doc.b.size,stream:new Blob([doc.text]).stream()};
  },
  readMaster:async()=>({table:{records,published_records:records,publication:{status:'Approved'}}})
 });
 const query='What signals show that generative AI is moving from pilots into workflow redesign?';
 const result=await service.topic({query,mode:'comprehensive'});
 assert.equal(result.discovery.candidates_found,13);
 assert.equal(result.additional_candidates_not_examined,1);
 assert.equal(opened.length,12);
 assert.ok(opened.includes(collection[0].row.id));
 assert.ok(!opened.includes(collection[13].row.id));
 assert.equal(result.evidence.inspected_source_count,12);
 assert.equal(result.evidence.passages_returned,11);
 assert.equal(result.search_trace.mixed.ranked_candidates_not_selected,1);
 assert.equal(result.search_trace.measurement.output.contributing_documents,11);
 assert.equal(result.search_trace.measurement.output.distinct_original_files,1);
 assert.ok(result.evidence.passages.every(p=>p.matched_terms.length>=3&&!p.passage.includes('kitchen')));
 const explicit=await service.execute('retrieve_evidence',{query,ids:result.selected_ids,mode:'comprehensive'});
 assert.equal(explicit.evidence.inspected_source_count,12);
 assert.deepEqual(explicit.evidence.passages.map(p=>p.id),result.evidence.passages.map(p=>p.id));

 let now=Date.now();
 t.mock.method(Date,'now',()=>now);
 onRead=()=>{now+=8000;};
 const limited=await service.topic({query});
 assert.equal(limited.evidence.inspected_source_count,3);
 assert.equal(limited.additional_candidates_not_examined,10);
 assert.equal(limited.discovery_coverage_status,'WARN');
 assert.ok(limited.evidence.limitations.some(note=>note.includes('time budget')));
});
