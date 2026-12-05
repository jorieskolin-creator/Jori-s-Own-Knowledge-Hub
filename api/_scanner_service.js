'use strict';
const {list,get}=require('@vercel/blob');
const {scannerSlug}=require('./_scanner_json');
const {termsOf}=require('./_content_search');
const {assembleEvidence,validateMode}=require('./_evidence_package');
const governed=require('./_governed_evidence');
const {RequestInputError}=require('./_request_errors');
function strongTag(value){
 if(typeof value!=='string'||!value||value.startsWith('W/'))return null;
 return value.replace(/^"([^"]+)"$/,'$1');
}

function createScannerService({listBlob=list,getBlob=get,store=()=>process.env.SCANNER_KB_STORE_ID}={}){
 async function latest(kind,slug){
  const storeId=store();
  if(!storeId)throw Error('Scanner store unavailable');
  const prefix=(kind==='company'?'companies/':'foresight_kb/')+slug;
  let cursor,rounds=0;const blobs=[];const cursors=new Set();
  do{
   if(++rounds>100)throw Error('Scanner inventory limit exceeded');
   const page=await listBlob({storeId,prefix,limit:1000,...(cursor?{cursor}:{})});
   if(!page||!Array.isArray(page.blobs))throw Error('Scanner inventory unavailable');
   for(const blob of page.blobs){
    const tail=blob.pathname?.slice(prefix.length);
    if(blob.pathname?.startsWith(prefix)&&typeof tail==='string'&&
      (tail==='.json'||/^-+[A-Za-z0-9]+\.json$/.test(tail)))blobs.push(blob);
   }
   cursor=page.hasMore?page.cursor:null;
   if(page.hasMore&&(!cursor||cursors.has(cursor)))throw Error('Scanner inventory incomplete');
   if(cursor)cursors.add(cursor);
  }while(cursor);
  if(blobs.some(blob=>!strongTag(blob.etag)||!Number.isSafeInteger(blob.size)||blob.size<0||
    !Number.isFinite(new Date(blob.uploadedAt).getTime())))throw Error('Scanner source metadata incomplete');
  blobs.sort((a,b)=>new Date(b.uploadedAt).getTime()-new Date(a.uploadedAt).getTime()||a.pathname.localeCompare(b.pathname));
  return blobs[0]||null;
 }
 async function retrieve(args){
  termsOf(args?.query);
  const mode=validateMode(args.mode);
  if(!['company','foresight'].includes(args.kind)||typeof args.subject!=='string'||args.subject.length>200)
   throw new RequestInputError('SCANNER_SUBJECT','Provide a company name or foresight theme slug and its kind.');
  const slug=scannerSlug(args.subject);
  if(!slug)throw new RequestInputError('SCANNER_SUBJECT','Provide a company name or foresight theme slug.');
  const blob=await latest(args.kind,slug);
  if(!blob)return {governed_mode:'EVIDENCE_ONLY',delivery_status:'NO_SOURCE_CANDIDATES',evidence:null,
   verified_absence:false,limitations:['No matching Scanner record was found. This does not establish absence.']};
  const id='public:scanner/'+blob.pathname;
  const doc={id,pathname:'scanner/'+blob.pathname,title:args.subject,access:'public',scanner_kind:args.kind,scanner_slug:slug};
  const read=async()=>{
   const source=await getBlob(blob.pathname,{storeId:store(),access:'public',useCache:false,
    headers:{'cache-control':'no-cache','accept-encoding':'identity'}});
   if(source?.statusCode!==200||!source.stream||strongTag(source.blob?.etag)!==strongTag(blob.etag))
    throw Error('Scanner source unavailable or changed');
   return {stream:source.stream,size:blob.size};
  };
  const pack=await assembleEvidence({query:args.query,ids:[id],mode},[doc],read);
  const current=await latest(args.kind,slug);
  if(!current||current.pathname!==blob.pathname||String(current.uploadedAt)!==String(blob.uploadedAt)||
    current.size!==blob.size||strongTag(current.etag)!==strongTag(blob.etag))
   throw Error('Scanner source changed during retrieval');
  const result=governed.releasePackage(pack);
  result.source_policy='scanner_processed_records';
  result.source_updated_at=blob.uploadedAt??null;
  result.limitations.push('Scanner records use their processing and verification status. This route does not use Master Table document approval.');
  if(args.kind==='foresight')result.limitations.push('Foresight is company-neutral context and requires company-specific corroboration.');
  return result;
 }
 return {retrieve,latest};
}
module.exports={createScannerService};
