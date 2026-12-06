'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {createScannerService}=require('../api/_scanner_service');
const {createForesightSearch}=require('../api/_foresight_search');
const {evidenceRelevance}=require('../api/_content_search');

const theme='Artificial Intelligence';
const slug='artificial_intelligence';
const original='foresight_kb/'+slug+'-original.json';
const current='foresight_kb/'+slug+'-current.json';
const replacement='foresight_kb/'+slug+'-replacement.json';
const registry='foresight_registry/strategic_themes.json';
const eligible={foresight_context_eligible:true,foresight_signal_status:'active_context',claim_support_status:'supported'};
function setup({includeWeakTheme=false}={}){
 const values=new Map();
 function put(pathname,data,uploadedAt){
  const bytes=Buffer.from(JSON.stringify(data));
  values.set(pathname,{blob:{pathname,uploadedAt:new Date(uploadedAt),size:bytes.length,
   etag:createHash('sha256').update(bytes).digest('hex')},bytes});
 }
 const record={theme,theme_slug:slug,signals:[
  {...eligible,title:'Workflow redesign follows pilots',description:'Workflow redesign increasingly shapes agentic adoption.'},
  {title:'Obsolete forecast',description:'Alchemy signals',foresight_context_eligible:false}
 ]};
 put(original,{...record,signals:[{...eligible,title:'Workflow redesign was discontinued'}]},'2026-10-01');
 put(current,record,'2026-11-01');
 if(includeWeakTheme)put('foresight_kb/health_and_wellbeing.json',{
  theme:'Health & Wellbeing',theme_slug:'health_and_wellbeing',signals:[
   {...eligible,title:'Hospital workflow changes',description:'The workflow now tracks front-desk schedules.'}
  ]
 },'2026-11-01');
 put(registry,{themes:[{name:theme,description:'Business process augmentation',
  query_seeds:['site:example.test digital copilot adoption']}]},'2026-11-01');
 const reads=[];
 const scanner=createScannerService({
  store:()=> 'scanner',
  listBlob:async({prefix})=>({blobs:[...values.values()].map(({blob})=>blob).filter(b=>b.pathname.startsWith(prefix))}),
  getBlob:async pathname=>{
   reads.push(pathname);
   const item=values.get(pathname);
   return item?{statusCode:200,blob:item.blob,stream:new Blob([item.bytes]).stream()}:null;
  }
 });
 return {search:createForesightSearch({scanner,enabled:()=>true}),reads,
  replace(){put(replacement,{...record,signals:[{...eligible,title:'Workflow redesign after rollouts'}]},'2026-12-01');}};
}

test('Shared Foresight index finds a signal by ordinary topic and reopens original evidence',async()=>{
 const fixture=setup();
 const discovered=await fixture.search.search('What is changing in workflow redesign?');
 assert.equal(discovered.status,'FOUND');
 assert.equal(discovered.matches[0].theme,theme);
 assert.equal(discovered.matches[0].matching_signals[0].json_pointer,'/signals/0');
 assert.doesNotMatch(JSON.stringify(discovered),/increasingly shapes|Obsolete forecast/);
 assert.equal((await fixture.search.search('Alchemy')).status,'NO_MATCHES');
 assert.equal((await fixture.search.search('Business process augmentation')).status,'FOUND');
 const retrieved=await fixture.search.search('workflow redesign',{withEvidence:true});
 const record=retrieved.records[0];
 assert.equal(record.signalTitles.get(0),'Workflow redesign follows pilots');
 assert.match(record.result.evidence.passages[0].json_pointer,/^\/signals\/0\//);
 assert.equal(record.result.evidence.source_coverage[0].original_file_sha256,record.version.sourceHash);
 assert.equal(record.result.evidence.source_coverage[0].pathname,'scanner/'+current);
 assert.equal(fixture.reads.filter(p=>p===current).length,2);
 assert.ok(!fixture.reads.includes(original));
 await fixture.search.assertCurrent(JSON.parse(JSON.stringify(record.version)));
});

test('Replacement invalidates a cached result and old export source identity',async()=>{
 const fixture=setup();
 const result=await fixture.search.search('workflow redesign',{withEvidence:true});
 const version=result.records[0].version;
 fixture.replace();
 const stale=await fixture.search.search('workflow redesign',{withEvidence:true});
 assert.equal(stale.status,'LIMITED');
 assert.deepEqual(stale.records,[]);
 await assert.rejects(()=>fixture.search.assertCurrent(version),/changed/);
 const refreshed=await fixture.search.search('workflow redesign',{withEvidence:true});
 assert.equal(refreshed.records[0].version.blob.pathname,replacement);
});

test('An unavailable Scanner store reports limited coverage without throwing into Hub search',async()=>{
 const search=createForesightSearch({enabled:()=>true,scanner:{
  foresightVersions:async()=>{throw Error('Storage unavailable');},
  foresightRegistry:async()=>null
 }});
 assert.deepEqual(await search.search('workflow redesign',{withEvidence:true}),
  {status:'UNAVAILABLE',matches:[],records:[],incomplete:true});
});

test('Unified relevance excludes Foresight signals with only weak overlap',async()=>{
 const fixture=setup({includeWeakTheme:true});
 const query='What signals show that generative AI is moving from pilots into workflow redesign?';
 const result=await fixture.search.search(query,{withEvidence:true,relevance:evidenceRelevance(query)});
 assert.deepEqual(result.matches.map(match=>match.theme),[theme]);
 const passages=result.records[0].result.evidence.passages;
 assert.deepEqual(passages.map(p=>p.json_pointer),['/signals/0/title']);
 assert.deepEqual(passages[0].matched_terms,['pilots','workflow','redesign']);
});
