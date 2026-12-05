'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createChatEvidence,retrievalQuery,chatPath,sourceLabel}=require('../api/_chat_evidence');
const {metadata}=require('../api/_governed_unified');
const {entryFromDoc}=require('../api/_master_table');

const visible='01-solutions/governance.html';
const personal='06-personal/governance.html';
const fixture='05-random/golden-standard/governance.html';
const dated='2026-11-12T09:00:00.521Z';
const html='<h1>Governance</h1><p>Governance requires distinct compliance checks.</p>';
test('Personal never enters either Chat inventory or an explicit source read',async()=>{
  const current=new Map([visible,personal,fixture].map(pathname=>[pathname,{pathname,uploadedAt:new Date(dated),size:Buffer.byteLength(html)}]));
  const all=['public','private'].flatMap(access=>[...current.values()].map(blob=>
    ({...entryFromDoc(metadata(blob,access)),review_status:'Approved'})));
  let published=all;
  const accesses=[];
  const h=createChatEvidence({
    list:async()=>({blobs:[...current.values()]}),
    headBlob:async pathname=>({...current.get(pathname),etag:'fixed'}),
    readBlob:async(pathname,{access,useCache})=>{
      accesses.push([pathname,access]);assert.equal(useCache,false);
      const text=access==='public'?html:html.replace('distinct','separate');
      return {statusCode:200,blob:{etag:'fixed'},stream:new Blob([text]).stream()};
    },
    readPublication:async()=>({table:{records:all,published_records:published,publication:{status:'Approved'}}})
  });
  for(const scope of ['public','private']){
    for(const path of [personal,fixture]){
      await assert.rejects(()=>h.service.retrieve({query:'governance',ids:[scope+':'+path]}));
    }
  }
  const discovered=await h.service.locate('governance');
  assert.equal(discovered.inventory_documents,2);
  const found=await h.acquire('What does the governance require?');
  assert.deepEqual(new Set(found.passages.map(p=>p.access)),new Set(['public','private']));
  assert.ok(accesses.every(([path])=>path===visible));
  const legacyVersions=new Map(JSON.parse(JSON.stringify(h.captureVersions(found.passages))));
  for(const version of legacyVersions.values())delete version.sourceSignature;
  await h.assertCurrent(found.passages,legacyVersions);
  published=all.filter(d=>d.access==='public');
  await assert.rejects(()=>h.assertCurrent(found.passages,legacyVersions),/no longer approved/);
  assert.equal(chatPath('06-personal/test.pdf'),false);
  assert.equal(chatPath('01-solutions/../06-personal/test.pdf'),false);
  assert.doesNotMatch(sourceLabel('private:'+visible,'secret'),/private|solutions/);
});
test('Chat derives a bounded lexical query from the question',()=>{
  assert.equal(retrievalQuery('How is the governance organised?'),'governance organised');
  assert.ok(retrievalQuery('abc '.repeat(25)+'x'.repeat(110)).length<200);
});

test('Chat checks a fifth source even when the first package contains several usable passages',async()=>{
  const corpus=new Map();
  for(let i=1;i<=4;i++){
    corpus.set(`01-solutions/ai-governance-steps-controls-${i}.html`,{
      title:`AI Governance Steps Controls ${i}`,key_terms:['AI Governance Steps Controls'],
      text:`<h1>Governance</h1><p>AI Governance uses review track ${i} to identify control owners.</p>`+
        `<h2>Governance</h2><p>Each owner evaluates track ${i} against the governance control goals.</p>`
    });
  }
  const procedure='02-frameworks/governance-practice.html';
  corpus.set(procedure,{title:'AI Governance practice',key_terms:['AI Governance'],
    text:'<p>AI Governance requires explicit responsibilities. The reviewer records the evidence before approval.</p>'});
  const blobs=[...corpus].map(([pathname,{text}])=>({pathname,uploadedAt:dated,size:Buffer.byteLength(text)}));
  const records=blobs.map(blob=>{
    const {title,key_terms}=corpus.get(blob.pathname);
    return {...entryFromDoc(metadata(blob,'public')),title,key_terms,review_status:'Approved'};
  });
  const opened=[];
  const chat=createChatEvidence({
    publicOnly:true,
    list:async()=>({blobs}),
    headBlob:async pathname=>({...blobs.find(blob=>blob.pathname===pathname),etag:'version'}),
    readBlob:async pathname=>{
      opened.push(pathname);
      return {statusCode:200,blob:{etag:'version'},stream:new Blob([corpus.get(pathname).text]).stream()};
    },
    readPublication:async()=>({table:{records,published_records:records,publication:{status:'Approved'}}})
  });
  const answer=await chat.acquire('What does AI Governance require?');
  assert.equal(opened.length,5);
  assert.equal(opened.at(-1),procedure);
  assert.ok(answer.passages.length>=6);
  assert.match(answer.passages[1].text,/records the evidence/);
  assert.equal(answer.passages[1].ref,'H2');
});

test('Public test scope never lists, opens, or returns Private sources',async()=>{
  const listed=[];
  const blob={pathname:visible,uploadedAt:dated,size:Buffer.byteLength(html)};
  const records=['public','private'].map(access=>({...entryFromDoc(metadata(blob,access)),review_status:'Approved'}));
  const evidence=createChatEvidence({
    publicOnly:true,
    list:async({storeId})=>{listed.push(storeId);return {blobs:[blob]};},
    headBlob:async()=>({...blob,etag:'fixture'}),
    readBlob:async(_path,{access})=>{
      assert.equal(access,'public');
      return {statusCode:200,blob:{etag:'fixture'},stream:new Blob([html]).stream()};
    },
    readPublication:async()=>({table:{records,published_records:records,publication:{status:'Approved'}}})
  });
  const result=await evidence.acquire('What does the governance require?');
  assert.ok(result.passages.length);
  assert.ok(result.passages.every(p=>p.access==='public'));
  await assert.rejects(()=>evidence.service.retrieve({query:'governance',ids:['private:'+visible]}),/authorized catalog/);
  assert.ok(listed.length>0);
  assert.equal(new Set(listed).size,1);
  assert.equal(listed[0],process.env.PUBLIC_BLOB_STORE_ID||process.env.BLOB_STORE_ID||'store_6mg9Vu2ypJJMAwV3');
});

test('Chat source verification normalizes quoted strong ETags and rejects weak validators',()=>{
  const {strongTag}=require('../api/_chat_evidence');
  assert.equal(strongTag('"canonical"'),strongTag('canonical'));
  assert.equal(strongTag('W/"canonical"'),null);
  assert.equal(strongTag(''),null);
});

test('Chat admits screened Foresight without a Master Table entry and rechecks the same version on export',async()=>{
  const blob={pathname:'foresight_kb/automation-version.json'};
  const prefix='public:scanner/'+blob.pathname;
  const version={slug:'automation',blob,sourceHash:'scanner-source-hash'};
  const checked=[];
  const chat=createChatEvidence({
    publicOnly:true,
    list:async()=>({blobs:[]}),
    readPublication:async()=>({table:{records:[],published_records:[],publication:{status:'Approved'}}}),
    foresight:{
      search:async()=>({records:[{version,signalTitles:new Map([[4,'Delivery is changing']]),result:{evidence:{passages:[
        {id:prefix,access:'public',source_sha256:version.sourceHash,section:1,start:0,json_pointer:'/signals/4/description',
         scanner_context:{record_type:'foresight_context',theme:'Automation'},passage:'Automation is changing delivery.'},
        {id:prefix,access:'public',source_sha256:version.sourceHash,section:2,start:0,
         scanner_context:{record_type:'foresight_context'},passage:'Contact Jane Example at jane@example.com.'}
      ]}}}],incomplete:false}),
      assertCurrent:async source=>{checked.push(source);if(checked.length>1)throw Error('Scanner source changed');}
    }
  });
  const evidence=await chat.acquire('What is changing with automation?');
  assert.equal(evidence.passages.length,1);
  assert.equal(evidence.passages[0].origin,'scanner_foresight');
  assert.deepEqual(evidence.passages[0].signal,{theme:'Automation',number:5,title:'Delivery is changing'});
  assert.equal(evidence.limited,true);
  const receiptVersions=new Map(JSON.parse(JSON.stringify(chat.captureVersions(evidence.passages))));
  const {citeSources}=require('../api/_chat_citations');
  const [source]=citeSources([{ref:evidence.passages[0].ref}],
    [{ref:evidence.passages[0].ref,id:prefix,signal:evidence.passages[0].signal}],receiptVersions,null,'guest');
  assert.equal(source.signalNumber,5);
  assert.equal(source.signalTitle,'Delivery is changing');
  assert.match(source.href,/^\/knowledge-base-view.html\?base=scanner&pathname=.+&signal=5$/);
  await assert.rejects(()=>chat.assertCurrent(evidence.passages,receiptVersions),/Scanner source changed/);
  assert.deepEqual(checked,[version,version]);
});
