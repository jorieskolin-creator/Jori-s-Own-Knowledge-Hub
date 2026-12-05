'use strict';
const {list,get}=require('@vercel/blob');
const {pipeline}=require('node:stream/promises');
const {Readable}=require('node:stream');
const {libraryRole,send}=require('./_auth');

const bases={
 'landing-zone':{name:'Landing Zone',key:'LZ_KB_STORE_ID',access:'private',
  description:'Assessment criteria, capabilities and guidance for cloud landing zones.'},
 'ai-governance':{name:'AI Governance',key:'SAE_KB_STORE_ID',access:'private',
  description:'Knowledge for assessing AI governance and assuring solution design and implementation.'},
 'ai-assessment':{name:'AI Assessment',key:'AI_ASSESSMENT_KB_STORE_ID',access:'public',
  description:'Knowledge for assessing organizational readiness for AI transformation.'},
 'finops':{name:'FinOps',key:'FINOPS_ENGINE_KB_STORE_ID',access:'private',
  description:'Assessment criteria, capabilities and guidance for FinOps practices and maturity.'},
 'adaptability':{name:'Adaptability',key:'ADAPTABILITY_KB_STORE_ID',access:'public',
  description:'Knowledge for understanding organizational adaptability and responses to change.'},
 'scanner':{name:'The Scanner',key:'SCANNER_KB_STORE_ID',access:'public',
  description:'Company analysis, market intelligence and foresight information produced by The Scanner.'}
};
const excludedFolders=new Set(['_knowledge-system','personal','06-personal','draft','drafts','archive','archives','obsolete','fixture','fixtures','test','tests','golden-standard','golden-standards']);
const types={pdf:'application/pdf',html:'text/html; charset=utf-8',json:'application/json; charset=utf-8'};
function documentFormat(path){
 if(typeof path!=='string'||path.length>1024||/[:\\\u0000-\u001f\u007f]/u.test(path))return null;
 const parts=path.split('/');
 if(parts.some(part=>!part||part.startsWith('.'))||parts.slice(0,-1).some(part=>excludedFolders.has(part.toLowerCase())))return null;
 const ext=/\.(pdf|html?|json)$/i.exec(parts.at(-1))?.[1].toLowerCase();
 return ext==='htm'?'html':ext??null;
}
function documentRecord(blob,format){
 const parts=blob.pathname.split('/');
 const filename=parts.pop();
 return {pathname:blob.pathname,title:filename.replace(/\.[^.]+$/,'').replace(/[-_]+/g,' ').trim()||filename,
  folder:parts.join('/'),format,updated:blob.uploadedAt??null};
}
async function catalog(storeId,countOnly=false){
 let count=0;
 const documents=[];
 const cursors=new Set();
 let cursor;
 do{
  const page=await list({storeId,limit:1000,...(cursor?{cursor}:{})});
  for(const blob of page.blobs){
   const format=documentFormat(blob.pathname);
   if(format){
    count++;
    if(!countOnly)documents.push(documentRecord(blob,format));
   }
  }
  cursor=page.hasMore?page.cursor:null;
  if(page.hasMore&&(!cursor||cursors.has(cursor)))throw Error('Storage listing is incomplete');
  if(cursor)cursors.add(cursor);
 }while(cursor);
 return countOnly?count:documents.sort((a,b)=>a.title.localeCompare(b.title)||a.pathname.localeCompare(b.pathname));
}

module.exports=async function(req,res){
 if(req.method!=='GET'&&req.method!=='HEAD')return send(res,405,{error:'Method not allowed'});
 if(!libraryRole(req))return send(res,401,{error:'Knowledge Hub sign-in required'});
 const {base,pathname,summary}=req.query;
 if(req.method==='HEAD'&&pathname===undefined)return send(res,405,{error:'Method not allowed'});
 if(base===undefined&&pathname===undefined&&summary==='1'){
  const inventory=await Promise.allSettled(Object.values(bases).map(({key})=>{
   const storeId=process.env[key];
   return storeId?catalog(storeId,true):Promise.reject(Error('Store unavailable'));
  }));
  const counts=inventory.filter(entry=>entry.status==='fulfilled').map(entry=>entry.value);
  const complete=counts.length===inventory.length;
  return send(res,200,{complete,collections:inventory.length,document_count:complete?counts.reduce((sum,count)=>sum+count,0):null});
 }
 if(base===undefined&&pathname===undefined){
  return send(res,200,{bases:Object.entries(bases).map(([id,{name,description}])=>({id,name,...(description?{description}:{})}))});
 }
 if(typeof base!=='string'||!Object.hasOwn(bases,base))return send(res,404,{error:'Knowledge base not found'});
 const {name,key,access}=bases[base];
 const storeId=process.env[key];
 if(!storeId)return send(res,503,{error:'Knowledge base is temporarily unavailable'});
 try{
  if(pathname===undefined)return send(res,200,{name,documents:await catalog(storeId)});
  const format=documentFormat(pathname);
  if(!format)return send(res,404,{error:'Document not found'});
  const file=await get(pathname,{storeId,access});
  if(!file?.stream)return send(res,404,{error:'Document not found'});
  res.status(200);
  res.setHeader('Content-Type',types[format]);
  res.setHeader('Content-Disposition','inline');
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  if(format==='html')res.setHeader('Content-Security-Policy',"sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-ancestors 'self'");
  if(req.method==='HEAD'){await file.stream.cancel();return res.end()}
  await pipeline(Readable.fromWeb(file.stream),res);
 }catch{
  if(!res.headersSent&&!res.destroyed)return send(res,503,{error:'Knowledge base is temporarily unavailable'});
 }
};
