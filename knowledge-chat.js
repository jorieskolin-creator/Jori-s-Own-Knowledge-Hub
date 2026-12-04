'use strict';
const el=id=>document.getElementById(id);
const login=el('chat-login');
const workspace=el('chat-workspace');
const password=el('chat-password');
const statusMessage=el('chat-status');
const logout=el('chat-logout');
const questionForm=el('chat-question-form');
const question=el('chat-question');
const results=el('chat-results');
const followLabel=el('chat-follow-label');
const follow=el('chat-follow');
const pdfFields=el('chat-pdf-fields');
const pdfFiles=el('chat-pdfs');
let previous=[];
let pending=null;
let expiryTimer=null;
let expiresAt=null;

async function chatRequest(action,body,signal){
  const options={cache:'no-store',signal};
  if(body!==undefined){
    options.method='POST';
    if(body instanceof FormData)options.body=body;
    else{
      options.headers={'Content-Type':'application/json'};
      options.body=JSON.stringify(body);
    }
  }
  const response=await fetch('/api/chat?action='+action,options);
  if(response.ok&&response.headers.get('content-type')?.startsWith('application/vnd.openxmlformats-officedocument.wordprocessingml.document'))
    return {report:await response.blob()};
  const result=await response.json();
  if(!response.ok){
    if(response.status===401&&action!=='login')showSession({authenticated:false});
    const wait=response.headers.get('Retry-After');
    throw Error((result.error||'Chat temporarily unavailable')+(wait?' Try again in '+wait+' seconds.':''));
  }
  return result;
}
function showSession({authenticated,pdfs=false,expiresAt:expiry}){
  clearTimeout(expiryTimer);
  expiresAt=authenticated?expiry:null;
  if(expiresAt)expiryTimer=setTimeout(expireSession,Math.max(0,expiresAt-Date.now()));
  pdfFields.hidden=!pdfs;
  login.hidden=authenticated;
  workspace.hidden=!authenticated;
  logout.hidden=!authenticated;
  statusMessage.textContent='';
  if(!authenticated){
    pending?.abort();
    previous=[];
    question.value='';
    pdfFiles.value='';
    results.replaceChildren();
    follow.checked=true;
    followLabel.hidden=true;
  }
}
function expireSession(){
  showSession({authenticated:false});
  statusMessage.textContent='The Chat session ended. Sign in to start a new conversation.';
}
function sessionActive(){
  if(workspace.hidden)return false;
  if(!expiresAt||Date.now()>=expiresAt){expireSession();return false;}
  return true;
}
function insert(parent,tag,text){
  const node=document.createElement(tag);
  node.textContent=text;
  parent.append(node);
  return node;
}
function download(report){
  const url=URL.createObjectURL(report);
  const link=document.createElement('a');
  link.href=url;
  link.download='knowledge-hub-chat-report.docx';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
async function exportAnswer(receipt,button){
  if(pending||!sessionActive())return;
  const request=new AbortController();
  pending=request;
  button.disabled=true;
  statusMessage.textContent='Preparing the Word report…';
  try{
    const result=await chatRequest('export',{receipt},request.signal);
    if(!request.signal.aborted&&sessionActive()){
      download(result.report);
      statusMessage.textContent='';
    }
  }catch(error){
    if(!request.signal.aborted)statusMessage.textContent=error.message;
  }finally{pending=null;button.disabled=false;}
}
function showAnswer(asked,result){
  const article=document.createElement('article');
  insert(article,'h2',asked);
  if(result.status==='answer'){
    for(const claim of result.claims)insert(article,'p',claim.text+' ['+claim.refs.join(', ')+']');
    if(result.partial)insert(article,'p','Unknown from available evidence.');
    const details=insert(article,'details','');
    insert(details,'summary','Evidence');
    const list=insert(details,'ul','');
    for(const source of result.citations){
      const locator=source.page!==null?' · page '+source.page:source.section!==null?' · section '+source.section:'';
      insert(list,'li',source.ref+' · '+source.label+locator);
    }
  }else insert(article,'p',result.answer);
  if(result.limited)insert(article,'p','The evidence search or available passages were limited.').className='hint';
  if(result.reportReceipt){
    const button=insert(article,'button','Download Word');
    button.type='button';button.className='chat-export';
    button.addEventListener('click',()=>void exportAnswer(result.reportReceipt,button));
  }
  results.append(article);
}
login.addEventListener('submit',async event=>{
  event.preventDefault();
  const supplied=password.value;
  password.value='';
  const button=login.querySelector('button');
  button.disabled=true;
  try{showSession(await chatRequest('login',{password:supplied}));}
  catch(error){statusMessage.textContent=error.message;}
  finally{button.disabled=false;}
});
logout.addEventListener('click',async()=>{
  const button=login.querySelector('button');
  button.disabled=true;
  showSession({authenticated:false});
  try{await chatRequest('logout',{});}
  catch(error){statusMessage.textContent=error.message;}
  finally{button.disabled=false;}
});
questionForm.addEventListener('submit',async event=>{
  event.preventDefault();
  if(pending||!sessionActive())return;
  const asked=question.value.trim();
  const context=follow.checked?previous.slice(-2):[];
  while([...context,asked].join('\n').length>1200&&context.length)context.shift();
  const combined=[...context,asked].join('\n');
  const files=pdfFields.hidden?[]:[...pdfFiles.files];
  if(files.length>2||files.reduce((sum,file)=>sum+file.size,0)>=4*1024*1024){
    statusMessage.textContent='Choose up to two PDFs under 4 MB combined.';return;
  }
  let payload={question:combined};
  if(files.length){
    payload=new FormData();
    payload.set('question',combined);
    for(const file of files)payload.append('pdf',file);
  }
  const button=el('chat-submit');
  const request=new AbortController();
  pending=request;
  button.disabled=true;
  statusMessage.textContent='Checking the evidence…';
  try{
    const result=await chatRequest('answer',payload,request.signal);
    if(request.signal.aborted||!sessionActive())return;
    showAnswer(asked,result);
    previous=files.length?[]:[...previous.slice(-1),asked];
    followLabel.hidden=!previous.length;
    pdfFiles.value='';
    question.value='';
    statusMessage.textContent='';
  }catch(error){
    if(!request.signal.aborted)statusMessage.textContent=error.message;
  }finally{pending=null;button.disabled=false;}
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!workspace.hidden)sessionActive();});
window.addEventListener('pagehide',()=>showSession({authenticated:false}));
window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
chatRequest('session').then(showSession)
  .catch(error=>{statusMessage.textContent=error.message;});
