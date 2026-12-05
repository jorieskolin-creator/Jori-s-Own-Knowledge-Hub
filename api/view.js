const {get}=require('@vercel/blob');
const {Readable}=require('node:stream');
const {brotliDecompressSync}=require('node:zlib');
const {send,valid,libraryRole}=require('./_auth');
const {isPersonalPath,cleanLibraryPath,libraryDocumentHref}=require('./_library_access');
const {protectedTokenPattern,resolveProtectedCitation}=require('./_chat_citations');
const {approvedIndex}=require('./_approved_sources');
const {readMaster}=require('./_master_table');

async function openCitation(req,res,readPublication){
  if(!valid(req,'admin'))return send(res,libraryRole(req)?403:401,{error:'Admin sign-in required'});
  const token=req.query.citation;
  if(typeof token!=='string'||!protectedTokenPattern.test(token))return send(res,404,{error:'Citation unavailable'});
  try{
    const records=approvedIndex((await readPublication()).table);
    const pathname=resolveProtectedCitation(token,records);
    if(!pathname)return send(res,404,{error:'Citation unavailable'});
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Location',libraryDocumentHref('private',pathname));
    return res.status(302).end();
  }catch{return send(res,503,{error:'Citation unavailable'});}
}
function architectureReference(req,res){
  if(!libraryRole(req))return send(res,401,{error:'Knowledge Hub sign-in required'});
  try{
    const source=process.env.KNOWLEDGE_HUB_ARCHITECTURE_BR;
    if(!source)return send(res,503,{error:'Architecture reference is unavailable'});
    const document=brotliDecompressSync(Buffer.from(source,'base64'),{maxOutputLength:512*1024});
    res.status(200);
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy',"sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; frame-ancestors 'self'");
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    return res.end(req.method==='HEAD'?undefined:document);
  }catch{
    return send(res,503,{error:'Architecture reference is unavailable'});
  }
}
function createHandler(readPublication=()=>readMaster({fresh:true})){
 return async function(req,res){
  if(req.method!=='GET'&&req.method!=='HEAD')return send(res,405,{error:'Method not allowed'});
  if(req.query.citation!==undefined)return openCitation(req,res,readPublication);
  if(req.query.reference==='architecture')return architectureReference(req,res);
  const access=req.query.access==='private'?'private':req.query.access==='public'?'public':null;
  const pathname=cleanLibraryPath(req.query.pathname);
  if(!access||!pathname)return send(res,400,{error:'Invalid document request'});
  const personal=isPersonalPath(pathname);
  const restricted=personal||access==='private';
  if(restricted&&!valid(req,'admin')){
    if(personal)return send(res,404,{error:'Document not found'});
    return send(res,valid(req,'guest')?403:401,{error:'Admin login required'});
  }
  const storeId=access==='public'
    ?(process.env.PUBLIC_BLOB_STORE_ID||process.env.BLOB_STORE_ID||'store_6mg9Vu2ypJJMAwV3')
    :(process.env.PRIVATE_BLOB_STORE_ID||'store_YAAwH6FewcrImhA1');
  try{
    const file=await get(pathname,{access,storeId});
    if(!file||file.statusCode===404||!file.stream)return send(res,404,{error:'Document not found'});
    const pdf=/\.pdf$/i.test(pathname);
    res.status(200);
    res.setHeader('Content-Type',pdf?'application/pdf':'text/html; charset=utf-8');
    res.setHeader('Content-Disposition','inline');
    res.setHeader('Cache-Control',restricted?'private, no-store, max-age=0':'public, max-age=60');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    // HTML must NOT get the parent app's origin. CSP sandbox isolates cookies and APIs.
    // Do not add allow-same-origin; interactive HTML may need asset rewriting in later versions.
    if(!pdf)res.setHeader('Content-Security-Policy',"sandbox allow-scripts allow-forms allow-popups; base-uri 'none'; frame-ancestors 'self'");
    if(req.method==='HEAD'){file.stream.cancel?.();return res.end()}
    Readable.fromWeb(file.stream).on('error',()=>res.end()).pipe(res);
  }catch(error){return send(res,503,{error:'Unable to render document from Blob storage'})}
 };
}
module.exports=createHandler();
module.exports.createHandler=createHandler;
