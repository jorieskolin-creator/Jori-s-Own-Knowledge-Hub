'use strict';
const {createHmac}=require('node:crypto');
const {cleanLibraryPath,isPersonalPath,libraryDocumentHref}=require('./_library_access');

const protectedTokenPattern=/^[A-Za-z0-9_-]{43}$/;
function protectedToken(record){
 return createHmac('sha256',process.env.SESSION_SECRET).update('chat-protected-citation-v1\0')
  .update(record.id).update('\0').update(record.source_signature).digest('base64url');
}
function resolveProtectedCitation(token,records){
 for(const record of records.values()){
  if(record.access==='private'&&!isPersonalPath(record.pathname)&&protectedToken(record)===token)
   return cleanLibraryPath(record.pathname);
 }
 return null;
}
function displayText(value,maxLength){
 return typeof value==='string'?value.replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/gu,' ').trim().slice(0,maxLength):'';
}
function citeSources(citations,sources,versions,records,libraryRole,{word=false}={}){
 const byRef=new Map(sources.map(source=>[source.ref,source]));
 return citations.map(citation=>{
  const source=byRef.get(citation.ref);
  if(!source)return citation;
  const version=versions.get(source.id);
  if(version?.foresight){
   const {pathname}=version.foresight.blob;
   if(!/^foresight_kb\/[a-z0-9_-]+\.json$/i.test(pathname))return citation;
   const params=new URLSearchParams({base:'scanner',pathname});
   const signal=source.signal;
   if(Number.isSafeInteger(signal?.number)&&signal.number>0)params.set('signal',String(signal.number));
   return {...citation,title:displayText(signal?.theme,200)||'Scanner Foresight',
    ...(params.has('signal')?{signalNumber:signal.number,signalTitle:displayText(signal.title,400)}:{}),
    href:'/knowledge-base-view.html?'+params};
  }
  const record=records?.get(source.id);
  if(!record||!cleanLibraryPath(record.pathname)||isPersonalPath(record.pathname))return citation;
  if(record.access==='private'&&libraryRole!=='admin')return citation;
  const href=record.access==='private'?'/api/view?citation='+protectedToken(record):libraryDocumentHref('public',record.pathname);
  // Keep the protected document's name and summary inside the active Admin library session.
  if(word&&record.access==='private')return {...citation,href};
  const title=displayText(record.title,300)||displayText(version?.doc?.title,300);
  const summary=libraryRole?displayText(record.summary,2400):'';
  return {...citation,href,...(title?{title}:{}),...(summary?{summary}:{})};
 });
}

module.exports={citeSources,protectedTokenPattern,resolveProtectedCitation};
