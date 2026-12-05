'use strict';
// Select Scanner fields without flattening rejected or operational records.
const {Readable}=require('node:stream');
const {createHash}=require('node:crypto');
const {windows}=require('./_content_search');
const MAX_BYTES=12*1024*1024;

function scannerSlug(value){
 return String(value).toLowerCase().replaceAll(' & ','_and_').replaceAll('&','and')
  .replace(/[äå]/g,'a').replace(/ö/g,'o').replace(/[^a-z0-9_]/g,'_')
  .replace(/_{2,}/g,'_').replace(/^_+|_+$/g,'');
}
async function readScannerJson(file){
 if(Number.isFinite(file.size)&&file.size>MAX_BYTES)throw Error('Scanner record exceeds size limit');
 let size=0;const chunks=[];
 for await(const chunk of Readable.fromWeb(file.stream)){
  size+=chunk.byteLength;
  if(size>MAX_BYTES)throw Error('Scanner record exceeds size limit');
  chunks.push(chunk);
 }
 if(Number.isFinite(file.size)&&file.size!==size)throw Error('Scanner record size changed');
 const bytes=Buffer.concat(chunks,size);
 const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
 if(!data||typeof data!=='object'||Array.isArray(data))throw Error('Invalid Scanner record');
 return {data,original_file_sha256:createHash('sha256').update(bytes).digest('hex')};
}
async function scannerJsonSegments(file,kind,expectedSlug,signalIndexes){
 if(!['company','foresight'].includes(kind))throw Error('Unsupported Scanner record');
 const {data,original_file_sha256}=await readScannerJson(file);
 const sections=[];
 function add(pointer,text,context){
  if(typeof text==='string'&&text.trim())sections.push({pointer,text,context});
 }
 if(kind==='company'){
  if(typeof data.companyName!=='string'||!data.companyName.trim())throw Error('Missing company identity');
  if(expectedSlug&&scannerSlug(data.companyName)!==expectedSlug)throw Error('Scanner company identity mismatch');
  if(data.is_simulated===true)throw Error('Simulated company record');
  if(data.general_summary_verified===true&&['generated_verified','generated_verified_after_resolution'].includes(data.general_summary_status))
   add('/general_summary',data.general_summary,{record_type:'company_analysis',company:data.companyName,
    scan_quality:data.scan_quality??'unknown',updated_at:data.lastUpdated??null,
    verification_status:data.general_summary_status});
 }else{
  if(typeof data.theme!=='string'||!Array.isArray(data.signals))throw Error('Invalid foresight record');
  if(expectedSlug&&data.theme_slug!==expectedSlug)throw Error('Scanner theme identity mismatch');
  data.signals.forEach((signal,index)=>{
   if(!signal||signal.foresight_context_eligible!==true||
    !['active_context','context_eligible'].includes(signal.foresight_signal_status)||
    signal.company_specific===true||signal.wrong_entity===true)return;
   const context={record_type:'foresight_context',theme:data.theme,company_specific:false,
    requires_company_specific_corroboration:true,source_url:signal.source_url||signal.url||null,
    published_at:signal.published_at??null,harvested_at:data.harvested_at??null,
    verification_status:signal.claim_support_status??null,confidence:signal.confidence??null};
   for(const field of ['title','description','semantic_snippet'])add('/signals/'+index+'/'+field,signal[field],context);
  });
 }
 const selected=sections.map((section,index)=>({...section,number:index+1}))
  .filter(section=>!signalIndexes||signalIndexes.includes(Number(section.pointer.split('/')[2])));
 const heading=kind==='company'?data.companyName:data.theme;
 const segments=selected.flatMap(section=>windows(section.text).map(w=>({
  page:null,section:section.number,heading,json_pointer:section.pointer,scanner_context:section.context,...w
 })));
 return {segments,coverage:{document_type:'json',original_file_sha256,
  extraction_complete:false,indexed_sections:selected.length,indexed_segments:segments.length,
  limitations:['Only eligible Scanner fields are indexed. Scanner analysis and foresight are not independent verification.']}};
}
module.exports={scannerJsonSegments,readScannerJson,scannerSlug,MAX_BYTES};
