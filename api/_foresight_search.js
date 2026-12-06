'use strict';
const {createScannerService}=require('./_scanner_service');
const {scannerJsonSegments,readScannerJson,scannerSlug}=require('./_scanner_json');
const {termsOf}=require('./_content_search');

const INDEX_TTL_MS=5*60*1000;
const BUILD_BUDGET_MS=9000;
const LOOKUP_BUDGET_MS=12000;
const MAX_THEMES=60;
const MAX_THEME_MATCHES=2;
const MAX_SIGNALS_PER_TOPIC=3;
const COMMON_WORDS=new Set('a an and are as at be can could did do does for from had has have how in is it me of on or please should tell than that the their them there these they this to use was were what when where which who why will with would'.split(' '));
const PRECEDENCE='Treat eligible Scanner Foresight and approved Knowledge Hub sources as Tier 1. '+
 'When they disagree on the same claim, scope and period, use approved Knowledge Hub evidence for the conclusion. '+
 'A relevant Scanner signal can support a general answer directly. Company-specific conclusions require company-specific evidence.';

function words(text){
 return new Set(String(text??'').toLowerCase().match(/[\p{L}\p{N}]+/gu)?.filter(term=>term.length>1&&!COMMON_WORDS.has(term))??[]);
}

function indexSignals(segments){
 const signals=new Map();
 for(const segment of segments){
  const [, ,rawIndex,field]=segment.json_pointer.split('/');
  const index=Number(rawIndex);
  let signal=signals.get(index);
  if(!signal){
   signal={index,title:'',titleTerms:new Set(),terms:new Set(),context:segment.scanner_context};
   signals.set(index,signal);
  }
  if(field==='title'&&segment.start===0)signal.title=segment.text.trim().slice(0,400);
  for(const term of words(segment.text)){
   signal.terms.add(term);
   if(field==='title')signal.titleTerms.add(term);
  }
 }
 return [...signals.values()];
}
async function registryTerms(scanner,signal){
 const source=await scanner.foresightRegistry(signal);
 if(!source)return new Map();
 const {data}=await readScannerJson(source);
 if(!Array.isArray(data.themes))throw Error('Invalid foresight registry');
 return new Map(data.themes.slice(0,MAX_THEMES).filter(theme=>typeof theme?.name==='string').map(theme=>{
  const fields=[theme.name,theme.description,...(Array.isArray(theme.query_seeds)?theme.query_seeds.slice(0,15):[])];
  const terms=words(fields.filter(field=>typeof field==='string')
   .map(field=>field.slice(0,1000).replace(/site:\S+/gi,'')).join(' '));
  return [scannerSlug(theme.name),terms];
 }));
}

function matchIndex(entries,terms,relevance){
 const matches=[];
 for(const entry of entries){
  const ranked=entry.signals.map(signal=>{
   const hits=terms.filter(term=>signal.terms.has(term));
   if(relevance&&!relevance.accepts(hits))return {signal,score:0};
   const score=hits.length*3+hits.filter(term=>signal.titleTerms.has(term)).length*2;
   return {signal,score};
  }).filter(match=>match.score>0).sort((a,b)=>b.score-a.score||a.signal.index-b.signal.index);
  const matchedTheme=!relevance&&!ranked.length&&(
   terms.every(term=>entry.themeTerms.has(term))||
   (terms.length>=2&&terms.every(term=>entry.registryTerms?.has(term))));
  if(matchedTheme){
   for(const signal of entry.signals.slice(0,MAX_SIGNALS_PER_TOPIC))ranked.push({signal,score:1});
  }
  if(ranked.length)matches.push({entry,signals:ranked.slice(0,MAX_SIGNALS_PER_TOPIC),score:ranked[0].score,matchedTheme});
 }
 return matches.sort((a,b)=>b.score-a.score||a.entry.slug.localeCompare(b.entry.slug));
}

function createForesightSearch({scanner=createScannerService(),enabled=()=>Boolean(process.env.SCANNER_KB_STORE_ID),now=Date.now}={}){
 let snapshot;
 let refresh;
 async function build(){
  const signal=AbortSignal.timeout(BUILD_BUDGET_MS);
  const [versions,registry]=await Promise.all([
   scanner.foresightVersions(signal),registryTerms(scanner,signal).catch(()=>new Map())
  ]);
  const entries=[];
  let incomplete=versions.length>MAX_THEMES;
  const previous=new Map((snapshot?.entries??[]).map(entry=>[entry.slug,entry]));
  for(let offset=0;offset<Math.min(versions.length,MAX_THEMES);offset+=6){
   const batch=versions.slice(offset,Math.min(offset+6,MAX_THEMES));
   const indexed=await Promise.allSettled(batch.map(async version=>{
    const cached=previous.get(version.slug);
    if(cached?.blob.pathname===version.blob.pathname&&cached.blob.etag===version.blob.etag&&
      cached.blob.size===version.blob.size&&String(cached.blob.uploadedAt)===String(version.blob.uploadedAt))
     return {...cached,registryTerms:registry.get(version.slug)};
    const source=await scanner.readVersion(version.blob,signal);
    const parsed=await scannerJsonSegments(source,'foresight',version.slug);
    const signals=indexSignals(parsed.segments);
    const theme=signals[0]?.context.theme??version.slug.replaceAll('_',' ');
    return {...version,theme,themeTerms:words(theme),registryTerms:registry.get(version.slug),signals,
     sourceHash:parsed.coverage.original_file_sha256};
   }));
   for(const result of indexed){
    if(result.status==='fulfilled')entries.push(result.value);
    else incomplete=true;
   }
   if(signal.aborted){incomplete=true;break;}
  }
  return {entries,incomplete,expiresAt:now()+(incomplete?30000:INDEX_TTL_MS)};
 }
 async function index(){
  if(snapshot?.expiresAt>now())return snapshot;
  refresh??=build().then(result=>(snapshot=result)).finally(()=>{refresh=undefined;});
  return refresh;
 }
 async function search(query,{withEvidence=false,signal:requestSignal,deadline=Infinity,relevance}={}){
  const terms=relevance?.terms??[...words(termsOf(query).join(' '))];
  if(!enabled())return null;
  const finishBy=Math.min(deadline,now()+LOOKUP_BUDGET_MS);
  const timeout=AbortSignal.timeout(Math.max(0,finishBy-now()));
  const signal=requestSignal?AbortSignal.any([requestSignal,timeout]):timeout;
  try{
   if(!terms.length)return {status:'NO_MATCHES',matches:[],records:[],incomplete:false};
   signal.throwIfAborted();
   const current=await index();
   signal.throwIfAborted();
   const ranked=matchIndex(current.entries,terms,relevance);
   const selected=ranked.slice(0,MAX_THEME_MATCHES);
   const matches=selected.map(({entry,signals})=>({
    theme:entry.theme,theme_slug:entry.slug,
    matching_signals:signals.map(({signal})=>({
     json_pointer:'/signals/'+signal.index,
     verification_status:signal.context.verification_status,published_at:signal.context.published_at
    }))
   }));
   const records=[];
   let incomplete=current.incomplete||ranked.length>selected.length;
   if(withEvidence){
    const results=await Promise.allSettled(selected.map(async ({entry,signals,matchedTheme})=>{
     const result=await scanner.assembleRecord({kind:'foresight',subject:entry.theme,query:matchedTheme?entry.theme:query,mode:'focused',
      slug:entry.slug,blob:entry.blob,signalIndexes:signals.map(({signal})=>signal.index),abortSignal:signal,deadline:finishBy,relevance});
     if(!result.evidence)return null;
     if(result.evidence.source_coverage[0]?.original_file_sha256!==entry.sourceHash)
      throw Error('Scanner Foresight source changed');
     return {version:{slug:entry.slug,blob:entry.blob,sourceHash:entry.sourceHash},result,
      signalTitles:new Map(signals.map(({signal})=>[signal.index,signal.title]))};
    }));
    if(results.some(result=>result.status==='rejected')&&snapshot===current)current.expiresAt=0;
    for(const result of results){
     if(result.status==='fulfilled'&&result.value)records.push(result.value);
     else incomplete=true;
    }
   }
   if(signal.aborted)return {status:'UNAVAILABLE',matches:[],records:[],incomplete:true};
   return {status:incomplete?'LIMITED':matches.length?'FOUND':'NO_MATCHES',matches,records,incomplete};
  }catch{
   return {status:'UNAVAILABLE',matches:[],records:[],incomplete:true};
  }
 }
 async function assertCurrent(version){
  await scanner.assertCurrentForesight(version,AbortSignal.timeout(3000));
 }
 return {search,assertCurrent};
}
const foresightSearch=createForesightSearch();
module.exports={createForesightSearch,foresightSearch,PRECEDENCE};
