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
const wordFiles=new Map();
const wordMime='application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function retryNotice(header){
  const seconds=Number(header);
  if(!Number.isSafeInteger(seconds)||seconds<1)return '';
  if(seconds<=120)return ' Try again in '+seconds+(seconds===1?' second.':' seconds.');
  const retryAt=new Date(Date.now()+seconds*1000);
  const localTime=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(retryAt);
  return ' Try again after '+localTime+'.';
}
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
  if(action==='export'&&response.ok){
    if(response.headers.get('content-type')?.split(';')[0]!==wordMime)
      throw Error('The server did not return a Word file. Try downloading again.');
    const report=await response.blob();
    if(!report.size)throw Error('The Word file was empty. Try downloading again.');
    return {report};
  }
  const result=await response.json().catch(()=>null);
  if(!response.ok){
    if(response.status===401&&action!=='login')showSession({authenticated:false});
    const fallback=action==='export'?'The Word download is temporarily unavailable.':'Chat temporarily unavailable.';
    throw Error((result?.error||fallback)+retryNotice(response.headers.get('Retry-After')));
  }
  if(!result)throw Error('The Chat response could not be read.');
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
    for(const url of wordFiles.values())URL.revokeObjectURL(url);
    wordFiles.clear();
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
async function exportAnswer(receipt,button,status,link){
  if(!sessionActive())return;
  if(pending){status.textContent='Wait for the current Chat request to finish.';return;}
  const request=new AbortController();
  pending=request;
  button.disabled=true;
  status.textContent='Preparing the Word report…';
  try{
    const result=await chatRequest('export',{receipt},request.signal);
    if(!request.signal.aborted&&sessionActive()){
      const previousUrl=wordFiles.get(link);
      const url=URL.createObjectURL(result.report);
      if(previousUrl)URL.revokeObjectURL(previousUrl);
      wordFiles.set(link,url);
      link.href=url;
      link.hidden=false;
      status.textContent='Word file ready. Use the save link if the download did not start.';
      link.click();
    }
  }catch(error){
    if(!request.signal.aborted)status.textContent=error.message;
  }finally{if(pending===request)pending=null;button.disabled=false;}
}
function openSource(parent,href,text){
  const link=insert(parent,'a',text);
  link.href=href;
  link.target='_blank';
  link.rel='noopener noreferrer';
}
function showCitations(article,citations){
  const details=insert(article,'details','');
  insert(details,'summary','Evidence');
  const groups=new Map();
  for(const source of citations){
    if(!groups.has(source.label))groups.set(source.label,[]);
    groups.get(source.label).push(source);
  }
  for(const sources of groups.values()){
    const [document]=sources;
    const group=insert(details,'section','');
    group.className='chat-citation';
    const heading=insert(group,'h3',document.title||document.label);
    if(document.href&&!document.signalNumber){
      openSource(heading,document.href,'Open document');
    }
    const list=insert(group,'ul','');
    for(const source of sources){
      const locator=source.page!==null?' · page '+source.page:source.section!==null?' · section '+source.section:'';
      const item=insert(list,'li',source.ref+locator);
      if(source.href&&source.signalNumber){
        const name='Signal '+source.signalNumber+(source.signalTitle?' · '+source.signalTitle:'');
        item.append(' · ');
        openSource(item,source.href,name);
      }
    }
    if(document.summary){
      const summary=insert(group,'details','');
      insert(summary,'summary','Master Table Summary');
      insert(summary,'p',document.summary);
    }
  }
}
function showAnswer(asked,result){
  const article=document.createElement('article');
  insert(article,'h2',asked);
  if(result.status==='answer'){
    for(const claim of result.claims)insert(article,'p',claim.text+' ['+claim.refs.join(', ')+']');
    if(result.partial)insert(article,'p','Unknown from available evidence.');
    showCitations(article,result.citations);
  }else insert(article,'p',result.answer);
  if(result.limited)insert(article,'p','The evidence search or available passages were limited.').className='hint';
  if(result.reportReceipt){
    const controls=insert(article,'div','');
    controls.className='chat-export';
    const button=insert(controls,'button','Download Word');
    button.type='button';
    const link=insert(controls,'a','Save Word file');
    link.download='knowledge-hub-chat-report.docx';
    link.hidden=true;
    link.addEventListener('click',event=>{if(!sessionActive())event.preventDefault();});
    const status=insert(controls,'p','');
    status.className='hint';status.setAttribute('role','status');
    button.addEventListener('click',()=>void exportAnswer(result.reportReceipt,button,status,link));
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
