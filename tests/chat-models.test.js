'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createModels,PRIMARY,FALLBACK,ModelUnavailable}=require('../api/_chat_models');
const {makeAnswer}=require('../api/_chat_answer');
const {ChatPolicy}=require('../api/_chat_privacy');

const fixture={ref:'H1',source:'private:01-solutions/hidden.html',access:'private',hash:'test',section:2,
  text:'An accountable reviewer checks the catalog before granting permission to proceed with the deployment.'};
function testAnswer(models){
  return makeAnswer({question:'What does the reviewer do?',evidence:{passages:[fixture]},hub:{assertCurrent:async()=>{}},models,key:'test'});
}
test('OpenAI transport fixes the model and endpoint and uses the existing key and opts out of stored responses',async()=>{
  const sample={status:'supported',claims:[{text:'The reviewer checks the catalogue.',refs:['H1']}]};
  const model=createModels({env:{KNOWLEDGE_HUB_API_KEY:'synthetic'},
    fetcher:async(url,options)=>{
      assert.equal(url,'https://api.openai.com/v1/responses');
      assert.equal(options.headers.Authorization,'Bearer synthetic');
      const body=JSON.parse(options.body);
      assert.equal(body.model,PRIMARY);
      assert.equal(body.store,false);
      assert.deepEqual(body.tools,[]);
      assert.equal(options.redirect,'error');
      return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(sample)}]}]});
    }
  });
  assert.deepEqual(await model.ask(PRIMARY,'chat_answer','test',{question:'Synthetic'}, {},new Set(['question','public'])),sample);
  for(const excluded of ['private','attachment']){
    await assert.rejects(()=>model.ask(PRIMARY,'chat_answer','test',{}, {},new Set([excluded])),ModelUnavailable);
    await assert.rejects(()=>model.moderate(['synthetic'],new Set([excluded])),ModelUnavailable);
  }
});
test('Transient primary failure only uses an eligible fallback, with safe references on release',async()=>{
  const calls=[];
  const models={
    allowed:(id,classes)=>id===FALLBACK&&classes.has('private'),
    moderate:async texts=>texts.map(()=>false),
    ask:async (id,kind,_instructions,input)=>{
      calls.push([id,kind]);
      assert.doesNotMatch(JSON.stringify(input),/hidden\.html|private:/);
      if(id===PRIMARY)throw new ModelUnavailable();
      if(kind==='chat_verification')return {supported:true};
      return {status:'supported',claims:[{text:'The reviewer checks the catalogue.',refs:['H1']}]};
    }
  };
  const answer=await testAnswer(models);
  assert.equal(answer.status,'answer');
  assert.equal(answer.citations[0].section,2);
  assert.doesNotMatch(JSON.stringify(answer.citations),/hidden\.html|private:/);
  assert.deepEqual(calls,[[PRIMARY,'chat_answer'],[FALLBACK,'chat_answer'],[FALLBACK,'chat_verification']]);
  await assert.rejects(()=>testAnswer({...models,allowed:()=>false}),ModelUnavailable);
  await assert.rejects(()=>testAnswer({...models,ask:async()=>{throw new ChatPolicy();},
    allowed:()=>assert.fail('Policy refusal cannot trigger fallback')}),ChatPolicy);
});
test('Private moderation and generation require explicit OpenAI authorization',async()=>{
  const classes=new Set(['question','private']);
  const calls=[];
  const model=createModels({env:{KNOWLEDGE_HUB_API_KEY:'synthetic',CHAT_OPENAI_PRIVATE_ENABLED:'true'},
    fetcher:async url=>{
      calls.push(url);
      if(url.endsWith('/moderations'))return Response.json({results:[{flagged:false}]});
      return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'{"supported":true}'}]}]});
    }});
  assert.deepEqual(await model.moderate(['synthetic'],classes),[false]);
  assert.deepEqual(await model.ask(PRIMARY,'chat_verification','test',{}, {},classes),{supported:true});
  assert.equal(model.allowed(FALLBACK,classes),false);
  assert.equal(model.allowed(PRIMARY,new Set(['attachment'])),false);
  assert.deepEqual(calls,['https://api.openai.com/v1/moderations','https://api.openai.com/v1/responses']);
});
test('Unknown refs, document copying, and unverified claims do not reach release',async()=>{
  function models(text,refs=['H1']){
    return {moderate:async texts=>texts.map(()=>false),
      ask:async (_id,kind)=>kind==='chat_verification'?{supported:false}:{status:'supported',claims:[{text,refs}]}};
  }
  await assert.rejects(()=>testAnswer(models('The reviewer checks the catalogue.',['X1'])),/citation/);
  await assert.rejects(()=>testAnswer(models(fixture.text)),ChatPolicy);
  const result=await testAnswer(models('The reviewer missed the deadline.'));
  assert.equal(result.status,'unknown');
});
test('A Scanner claim rejected by precedence is retried using approved Hub evidence',async()=>{
  const scanner={ref:'H2',source:'public:scanner/foresight_kb/automation-a.json',access:'public',hash:'scanner',
    section:1,origin:'scanner_foresight',text:'Adoption remains experimental for the period under review.'};
  const hub={...fixture,text:'Adoption moved into routine operation within the period under review.'};
  let answers=0,checks=0;
  const models={moderate:async texts=>texts.map(()=>false),ask:async (_id,kind,rules,input)=>{
    if(kind==='chat_answer'){
      if(++answers===1)return {status:'supported',claims:[{text:'Use remained at the trial stage.',refs:['H2']}]};
      assert.deepEqual(input.evidence.map(p=>p.ref),['H1']);
      return {status:'supported',claims:[{text:'Use became routine within that timeframe.',refs:['H1']}]};
    }
    if(++checks===1){
      assert.deepEqual(input.claims[0].refs,['H2']);
      assert.deepEqual(input.evidence.map(p=>p.source_kind),['knowledge_hub','scanner_foresight']);
      assert.match(rules,/same claim, scope and period/);
      return {supported:false};
    }
    return {supported:true};
  }};
  const result=await makeAnswer({question:'How far did adoption progress?',evidence:{passages:[hub,scanner]},
    hub:{assertCurrent:async()=>{}},models,key:'test'});
  assert.equal(answers,2);
  assert.equal(checks,2);
  assert.deepEqual(result.claims[0].refs,['H1']);
  assert.equal(result.limited,true);
});
test('An eligible Scanner signal can support a general answer by itself',async()=>{
  const scanner={ref:'H1',source:'public:scanner/foresight_kb/automation-a.json',access:'public',hash:'scanner',
    section:1,origin:'scanner_foresight',text:'Adoption remains experimental for the period under review.'};
  const models={moderate:async texts=>texts.map(()=>false),ask:async (_id,kind,rules,input)=>{
    assert.match(rules,/support a general answer directly/);
    assert.equal(input.evidence[0].source_kind,'scanner_foresight');
    return kind==='chat_verification'?{supported:true}:
      {status:'supported',claims:[{text:'Use remained at the trial stage.',refs:['H1']}]};
  }};
  const result=await makeAnswer({question:'How far did adoption progress?',evidence:{passages:[scanner]},
    hub:{assertCurrent:async()=>{}},models,key:'test'});
  assert.equal(result.status,'answer');
  assert.match(result.citations[0].label,/^Scanner Foresight [a-f0-9]{12}$/);
});
test('Gemini Developer API is explicitly selected and rejects ineligible data before egress',async()=>{
  const config={CHAT_GEMINI_ENABLED:'true',CHAT_GEMINI_ROUTE:'developer-api',CHAT_GEMINI_CLASSES:'question,public',GEMINI_API_KEY:'synthetic'};
  let sent=0;
  const model=createModels({env:config,fetcher:async(url,options)=>{
    sent++;
    assert.equal(url,'https://generativelanguage.googleapis.com/v1beta/models/'+FALLBACK+':generateContent');
    assert.equal(options.headers['x-goog-api-key'],'synthetic');
    assert.doesNotMatch(url,/synthetic/);
    assert.ok(Buffer.byteLength(options.body)<=3500);
    return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:'{"supported":true}'}]}}]});
  }});
  await assert.rejects(()=>model.ask(FALLBACK,'chat_verification','test',{}, {},new Set(['private'])),ModelUnavailable);
  await assert.rejects(()=>model.ask(FALLBACK,'chat_verification','test',{text:'a'.repeat(4000)}, {},new Set(['public'])),ModelUnavailable);
  assert.equal(sent,0);
  assert.deepEqual(await model.ask(FALLBACK,'chat_verification','test',{}, {},new Set(['question','public'])),{supported:true});
  assert.equal(sent,1);
});

test('A blocked draft is rewritten once using only the cleared question and evidence',async()=>{
  const attempts=[];
  const model={
    allowed:()=>true,
    moderate:async texts=>texts.map(()=>false),
    ask:async (_provider,kind,instructions,input)=>{
      if(kind==='chat_verification')return {supported:true};
      attempts.push(instructions);
      assert.doesNotMatch(JSON.stringify(input),/Placeholder/);
      if(attempts.length===1)return {status:'supported',claims:[{text:'Jane Placeholder reviews the evidence.',refs:['H1']}]};
      return {status:'supported',claims:[{text:'At Generate, the reviewer checks the catalogue.',refs:['H1']}]};
    }
  };
  const answer=await testAnswer(model);
  assert.equal(answer.status,'answer');
  assert.equal(attempts.length,2);
  assert.match(attempts[1],/Rewrite using shorter sentences/);
});
