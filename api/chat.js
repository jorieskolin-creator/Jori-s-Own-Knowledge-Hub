'use strict';
const {send,libraryRole}=require('./_auth');
const auth=require('./_chat_auth');
const {createState}=require('./_chat_state');
const {acquireSlot,reserveDisclosure,ChatLimit}=require('./_chat_limits');
const {screenQuestion,ChatPolicy}=require('./_chat_privacy');
const {createChatEvidence}=require('./_chat_evidence');
const {createModels,ModelUnavailable}=require('./_chat_models');
const {makeAnswer}=require('./_chat_answer');
const {readUpload,attachmentEvidence,ChatPdfError}=require('./_chat_pdf');
const {createReport,MIME}=require('./_chat_report');
const {openReport,sealReport}=require('./_chat_report_receipt');
const {citeSources}=require('./_chat_citations');

function chatShell(res,publicOnly){
  res.setHeader('Cache-Control','private, no-store, max-age=0');
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader('Referrer-Policy','no-referrer');
  return res.status(200).end(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>Ask Knowledge Hub</title>
<link rel="stylesheet" href="/knowledge-chat.css"><script src="/knowledge-chat.js" defer></script></head>
<body><main><a class="chat-back" href="/">Back to Knowledge Hub</a><header><h1>Ask Knowledge Hub</h1><button id="chat-logout" type="button" hidden>End Chat session</button></header>
<section class="chat-intro" aria-label="About Knowledge Hub Chat">
<p>Chat searches ${publicOnly?'approved Public documents':'approved Public and Private documents outside Personal'} in Knowledge Hub and relevant Scanner Foresight signals.</p>
<details open><summary>How Chat works</summary>
<p><strong>Answers and privacy.</strong> The Hub extracts passages locally and checks questions, passages, and draft answers for identifiers and harmful content. GenAI drafts answers from screened evidence and checks claims against their citations. Original documents stay in their source stores.</p>
<p><strong>Evidence and access.</strong> Expand Evidence under a supported answer for citations and source links. Use your library sign-in to see available Master Table summaries and open Knowledge Base sources. Guests can open Public originals. Private originals require Admin sign-in. Other readers see a generic reference for protected sources.</p>
</details></section>
<form id="chat-login" hidden><label for="chat-password">Chat password</label>
<div class="login-fields"><input id="chat-password" type="password" required maxlength="1024" autocomplete="current-password"><button class="primary">Sign in</button></div></form>
<section id="chat-workspace" hidden>
<section id="chat-results" aria-label="Current conversation" aria-live="polite"></section>
<form id="chat-question-form"><label for="chat-question">Your question</label>
<textarea id="chat-question" required minlength="2" maxlength="1200" rows="4" aria-describedby="chat-input-guidance"></textarea>
<p id="chat-input-guidance" class="hint">Use roles or generic descriptions in place of names and company names.</p>
<label id="chat-follow-label" hidden><input type="checkbox" id="chat-follow" checked> Use earlier questions as context</label>
<div id="chat-pdf-fields" hidden><label for="chat-pdfs">PDF attachments (optional)</label>
<input id="chat-pdfs" type="file" accept="application/pdf" multiple aria-describedby="chat-pdf-hint">
<p id="chat-pdf-hint" class="hint">Up to two PDFs and 4 MB combined. Files are used for this request only.</p></div>
<button id="chat-submit" class="primary">Ask</button></form>
</section>
<p id="chat-status" role="status">Checking session…</p></main></body></html>`);
}
function jsonBody(req){
  if(Buffer.isBuffer(req.body))return JSON.parse(req.body.toString());
  return typeof req.body==='string'?JSON.parse(req.body):req.body;
}
function createHandler({state=createState(),guest=()=>Boolean(process.env.GUEST_CHAT_PASSWORD),
  enabled=()=>guest()||Boolean(process.env.FULL_ACCESS_CHAT_PASSWORD),
  evidenceFor=createChatEvidence,modelsFor=createModels,
  publicOnly=()=>!guest(),
  pdfEnabled=()=>false,extractAttachments=attachmentEvidence,
  wordEnabled=()=>true,reportFor=createReport}={}){
  function retry(res,at,message){
    res.setHeader('Retry-After',String(Math.max(1,Math.ceil((at-Date.now())/1000))));
    return send(res,429,{error:message});
  }
  function sendReport(res,bytes){
    res.setHeader('Content-Type',MIME);
    res.setHeader('Content-Disposition','attachment; filename="knowledge-hub-chat-report.docx"');
    res.setHeader('Cache-Control','private, no-store, max-age=0');
    res.setHeader('X-Content-Type-Options','nosniff');
    return res.status(200).end(bytes);
  }
  async function exportAnswer(req,res,config){
    const active=()=>auth.activeSession(req,state,config.key);
    const session=await active();
    if(!session)return send(res,401,{error:'Sign in to use Chat'});
    if(!wordEnabled())return send(res,415,{error:'Word reports are unavailable'});
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))
      return send(res,415,{error:'Send a JSON request'});
    const report=openReport(jsonBody(req)?.receipt,session,config.key);
    if(!report)return send(res,400,{error:'This answer is unavailable for export'});
    const release=await acquireSlot(req,session,state,config.key,undefined,0);
    if(!release)return send(res,401,{error:'Sign in to use Chat'});
    let bytes;
    let stage='source recheck';
    try{
      const hub=evidenceFor({publicOnly:publicOnly()});
      const versions=new Map(report.versions);
      const checkSources=()=>hub.assertCurrent(report.sourceChecks,versions);
      const records=await checkSources();
      stage='render';
      const citations=citeSources(report.answer.citations,report.citationSources||[],versions,records,libraryRole(req),{word:true});
      bytes=await reportFor({...report.answer,citations});
      stage='source recheck';
      await checkSources();
    }catch(error){
      if(error instanceof ChatPolicy)throw error;
      console.warn('Chat Word export failed during '+stage);
      const message=stage==='render'?'The Word file could not be prepared. Try downloading again.'
        :'Could not recheck the evidence for this answer. Try again or ask the question again.';
      return send(res,503,{error:message});
    }finally{await release().catch(()=>{});}
    if(!(await active()))return send(res,401,{error:'Sign in to use Chat'});
    return sendReport(res,bytes);
  }
  async function answer(req,res,config){
    const session=await auth.activeSession(req,state,config.key);
    if(!session)return send(res,401,{error:'Sign in to use Chat'});
    const release=await acquireSlot(req,session,state,config.key);
    if(!release)return send(res,401,{error:'Sign in to use Chat'});
    let slotReleased=false;
    const releaseSlot=async()=>{
      await release().catch(()=>{});
      slotReleased=true;
    };
    const closed=new AbortController();
    const onClose=()=>closed.abort();
    res.once?.('close',onClose);
    const signal=AbortSignal.any([closed.signal,AbortSignal.timeout(95000)]);
    const stillSignedIn=async()=>{
      if(signal.aborted)throw new ModelUnavailable();
      const active=await auth.activeSession(req,state,config.key);
      if(!active||active.id!==session.id)throw new ModelUnavailable();
    };
    try{
      const multipart=/^multipart\/form-data/i.test(req.headers['content-type']||'');
      const publicScope=publicOnly();
      if(multipart&&(publicScope||!pdfEnabled()))return send(res,415,{error:'PDF attachments are unavailable'});
      if(!multipart&&!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))
        return send(res,415,{error:'Send a JSON request'});
      const body=multipart?await readUpload(req):jsonBody(req);
      const format=body?.format??'chat';
      if(format==='word'&&guest())return send(res,400,{error:'Download Word from a completed answer'});
      if(format==='word'&&!wordEnabled())return send(res,415,{error:'Word reports are unavailable'});
      const question=screenQuestion(body?.question,format);
      const models=modelsFor({signal});
      await stillSignedIn();
      if((await models.moderate([question],new Set(['question'])))[0])throw new ChatPolicy();
      const attachments=multipart&&body.files.length?await extractAttachments(body.files,question,signal):{passages:[],incomplete:false};
      const hub=evidenceFor({publicOnly:publicScope});
      const evidence=await hub.acquire(question,{signal});
      if(publicScope&&evidence.passages.some(p=>p.access!=='public'))throw new ChatPolicy();
      const result=await makeAnswer({question,evidence:{...evidence,limited:evidence.limited||attachments.incomplete},
        hub,attachments:attachments.passages,models,
        key:config.key,beforeEgress:stillSignedIn});
      await stillSignedIn();
      const {sourceChecks=[],excerptUse=[],citationSources=[],sourceRecords,...baseAnswer}=result;
      const versions=hub.captureVersions(sourceChecks);
      if(format==='word'){
        const citations=citeSources(baseAnswer.citations,citationSources,new Map(versions),sourceRecords,libraryRole(req),{word:true});
        const bytes=await reportFor({...baseAnswer,citations});
        await stillSignedIn();
        await hub.assertCurrent(sourceChecks);
        await reserveDisclosure(session,state,config.key,excerptUse);
        await releaseSlot();
        await stillSignedIn();
        return sendReport(res,bytes);
      }
      await reserveDisclosure(session,state,config.key,excerptUse);
      const citations=citeSources(baseAnswer.citations,citationSources,new Map(versions),sourceRecords,libraryRole(req));
      const publicResult={...baseAnswer,citations};
      if(wordEnabled())publicResult.reportReceipt=sealReport({answer:baseAnswer,sourceChecks,versions,citationSources},session,config.key);
      await releaseSlot();
      await stillSignedIn();
      return send(res,200,publicResult);
    }finally{
      res.off?.('close',onClose);
      // The self-expiring lease remains effective if release is interrupted.
      if(!slotReleased)await releaseSlot();
    }
  }
  return async function(req,res){
    const action=req.query?.action||'shell';
    if(!enabled())return send(res,404,{error:'Chat unavailable'});
    if(!['shell','session','login','logout','answer','export'].includes(action))return send(res,404,{error:'Chat operation unavailable'});
    if(req.method!==(['shell','session'].includes(action)?'GET':'POST'))return send(res,405,{error:'Method not allowed'});
    if(req.method==='POST'&&!auth.isSameOrigin(req))return send(res,403,{error:'Invalid request origin'});
    try{
      const config=auth.protectedConfig(guest());
      if(action==='shell')return chatShell(res,publicOnly());
      if(action==='session'){
        const active=await auth.activeSession(req,state,config.key);
        return send(res,200,{authenticated:Boolean(active),expiresAt:active?.exp,
          pdfs:Boolean(active)&&!publicOnly()&&pdfEnabled(),word:Boolean(active)&&wordEnabled()});
      }
      if(action==='logout'){
        await auth.logout(req,state,config.key);
        res.setHeader('Set-Cookie',auth.cookie());
        return send(res,200,{authenticated:false});
      }
      if(action==='answer')return await answer(req,res,config);
      if(action==='export')return await exportAnswer(req,res,config);
      if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))
        return send(res,415,{error:'Send a JSON request'});
      const body=jsonBody(req);
      const result=await auth.login(req,body?.password,state,config);
      if(result.retryAt)return retry(res,result.retryAt,'Too many sign-in attempts');
      if(!result.token)return send(res,401,{error:'Invalid chat password'});
      res.setHeader('Set-Cookie',auth.cookie(result.token,auth.SESSION_MS/1000));
      return send(res,200,{authenticated:true,expiresAt:result.expiresAt,pdfs:!publicOnly()&&pdfEnabled(),word:wordEnabled()});
    }catch(error){
      if(error instanceof ChatLimit)return retry(res,error.retryAt,'Chat limit reached. Try again after the indicated wait.');
      if(error instanceof ChatPdfError)return send(res,400,{error:error.message});
      if(error instanceof ChatPolicy){
        const message=error.reason==='question_identifier'
          ?'Remove names, contact details, or other identifiers from the question.'
          :'The request or answer could not be released under the Chat rules.';
        return send(res,422,{error:message});
      }
      if(error instanceof SyntaxError||error instanceof RangeError)return send(res,400,{error:'Invalid request'});
      return send(res,503,{error:'Chat temporarily unavailable'});
    }
  };
}
module.exports=createHandler();
module.exports.createHandler=createHandler;
