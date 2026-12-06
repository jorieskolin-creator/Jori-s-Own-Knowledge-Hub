'use strict';
const {list,get}=require('@vercel/blob');
const {scannerSlug}=require('./_scanner_json');
const {evidenceRelevance}=require('./_content_search');
const {assembleEvidence,validateMode}=require('./_evidence_package');
const governed=require('./_governed_evidence');
const {RequestInputError}=require('./_request_errors');
function strongTag(value){
 if(typeof value!=='string'||!value||value.startsWith('W/'))return null;
 return value.replace(/^"([^"]+)"$/,'$1');
}
function sameVersion(first,second){
 return !!first&&!!second&&first.pathname===second.pathname&&first.size===second.size&&
  new Date(first.uploadedAt).getTime()===new Date(second.uploadedAt).getTime()&&
  strongTag(first.etag)===strongTag(second.etag);
}
const versionSuffix=tail=>tail==='.json'||/^-+[A-Za-z0-9]+\.json$/.test(tail);

function createScannerService({listBlob=list,getBlob=get,store=()=>process.env.SCANNER_KB_STORE_ID}={}){
 async function listVersions(prefix,match,abortSignal){
  const storeId=store();
  if(!storeId)throw Error('Scanner store unavailable');
  let cursor,rounds=0;const blobs=[];const cursors=new Set();
  do{
   if(++rounds>100)throw Error('Scanner inventory limit exceeded');
   const page=await listBlob({storeId,prefix,limit:1000,abortSignal,...(cursor?{cursor}:{})});
   if(!page||!Array.isArray(page.blobs))throw Error('Scanner inventory unavailable');
   for(const blob of page.blobs){
    if(typeof blob.pathname==='string'&&blob.pathname.startsWith(prefix)&&match(blob.pathname.slice(prefix.length)))blobs.push(blob);
   }
   cursor=page.hasMore?page.cursor:null;
   if(page.hasMore&&(!cursor||cursors.has(cursor)))throw Error('Scanner inventory incomplete');
   if(cursor)cursors.add(cursor);
  }while(cursor);
  if(blobs.some(blob=>!strongTag(blob.etag)||!Number.isSafeInteger(blob.size)||blob.size<0||
    !Number.isFinite(new Date(blob.uploadedAt).getTime())))throw Error('Scanner source metadata incomplete');
  blobs.sort((a,b)=>new Date(b.uploadedAt).getTime()-new Date(a.uploadedAt).getTime()||a.pathname.localeCompare(b.pathname));
  return blobs;
 }
 async function latest(kind,slug,abortSignal){
  const folder=kind==='company'?'companies/':'foresight_kb/';
  const blobs=await listVersions(folder+slug,versionSuffix,abortSignal);
  return blobs[0]||null;
 }
 async function foresightRegistry(abortSignal){
  const versions=await listVersions('foresight_registry/strategic_themes',versionSuffix,abortSignal);
  return versions[0]?readVersion(versions[0],abortSignal):null;
 }
 async function foresightVersions(abortSignal){
  const pattern=/^([a-z0-9_]+)(?:-+[A-Za-z0-9]+)?\.json$/;
  const blobs=await listVersions('foresight_kb/',path=>pattern.test(path),abortSignal);
  const latestBySlug=new Map();
  for(const blob of blobs){
   const slug=pattern.exec(blob.pathname.slice('foresight_kb/'.length))[1];
   const {pathname,etag,size,uploadedAt}=blob;
   if(!latestBySlug.has(slug))latestBySlug.set(slug,{slug,blob:{pathname,etag,size,uploadedAt}});
  }
  return [...latestBySlug.values()];
 }
 async function readVersion(blob,abortSignal){
  const source=await getBlob(blob.pathname,{storeId:store(),access:'public',useCache:false,abortSignal,
   headers:{'cache-control':'no-cache','accept-encoding':'identity'}});
  if(source?.statusCode!==200||!source.stream||strongTag(source.blob?.etag)!==strongTag(blob.etag)){
   await source?.stream?.cancel();
   throw Error('Scanner source unavailable or changed');
  }
  return {stream:source.stream,size:blob.size};
 }
 async function assertCurrentForesight({slug,blob},abortSignal){
  if(!sameVersion(await latest('foresight',slug,abortSignal),blob))throw Error('Scanner source changed during retrieval');
 }
 async function assembleRecord({kind,subject,query,mode,slug,blob,signalIndexes,abortSignal,deadline,relevance}){
  const pathname='scanner/'+blob.pathname;
  const doc={id:'public:'+pathname,pathname,title:subject,access:'public',scanner_kind:kind,scanner_slug:slug,
   scanner_signal_indexes:signalIndexes};
  const pack=await assembleEvidence({query,ids:[doc.id],mode},[doc],()=>readVersion(blob,abortSignal),{deadline,relevance});
  if(!sameVersion(await latest(kind,slug,abortSignal),blob))throw Error('Scanner source changed during retrieval');
  return governed.releasePackage(pack);
 }
 async function retrieve(args){
  const relevance=evidenceRelevance(args?.query);
  const mode=validateMode(args.mode);
  if(!['company','foresight'].includes(args.kind)||typeof args.subject!=='string'||args.subject.length>200)
   throw new RequestInputError('SCANNER_SUBJECT','Provide a company name or foresight theme slug and its kind.');
  const slug=scannerSlug(args.subject);
  if(!slug)throw new RequestInputError('SCANNER_SUBJECT','Provide a company name or foresight theme slug.');
  const blob=await latest(args.kind,slug);
  if(!blob)return {governed_mode:'EVIDENCE_ONLY',delivery_status:'NO_SOURCE_CANDIDATES',evidence:null,
   verified_absence:false,limitations:['No matching Scanner record was found. This does not establish absence.']};
  const result=await assembleRecord({kind:args.kind,subject:args.subject,query:args.query,mode,slug,blob,relevance});
  result.source_policy='scanner_processed_records';
  result.source_updated_at=blob.uploadedAt??null;
  result.limitations.push('Scanner records use their processing and verification status. This route does not use Master Table document approval.');
  if(args.kind==='foresight')result.limitations.push('Foresight is company-neutral context and requires company-specific corroboration.');
  return result;
 }
 return {retrieve,latest,foresightVersions,foresightRegistry,readVersion,assembleRecord,assertCurrentForesight};
}
module.exports={createScannerService};
