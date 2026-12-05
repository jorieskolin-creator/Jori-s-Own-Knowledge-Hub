'use strict';
const {randomUUID,createHmac}=require('node:crypto');
const {clientKey}=require('./_chat_auth');
const {ChatPolicy}=require('./_chat_privacy');

const MINUTE=60000,DAY=86400000,LEASE_MS=120000;
const RESERVATION_MICRO_EUR=500000,DEFAULT_BUDGET_MICRO_EUR=30000000;
const DAILY_QUESTION_LIMIT=30;
class ChatLimit extends Error{
  constructor(retryAt,message){super(message);this.retryAt=retryAt;}
}
function spendCap(){
  const value=Number(process.env.CHAT_DAILY_BUDGET_MICRO_EUR||process.env.CHAT_DAILY_BUDGET_MICRO_USD||DEFAULT_BUDGET_MICRO_EUR);
  if(!Number.isSafeInteger(value)||value<RESERVATION_MICRO_EUR)throw Error('Invalid Chat budget');
  return value;
}
async function acquireSlot(req,session,state,key,cap=spendCap(),reservation=RESERVATION_MICRO_EUR){
  const lease=randomUUID();
  const result=await state.transact((data,now)=>{
    if(data['session:'+session.id]?.until!==session.exp)
      return {write:false,value:{signedOut:true}};
    const activeKey='active:'+session.id;
    if(data[activeKey])return {write:false,value:{retryAt:data[activeKey].until,message:'This Chat session is already processing a request.'}};
    const minute=Math.floor(now/MINUTE),day=Math.floor(now/DAY);
    const client=clientKey(req,key,now),nextMinute=(minute+1)*MINUTE,nextDay=(day+1)*DAY;
    const checks=reservation===0?[
      ['exportminute:'+session.id+':'+minute,5,1,nextMinute,'This Chat session has reached its Word download rate limit.'],
      ['exportday:'+session.id+':'+day,30,1,nextDay,'This Chat session has reached its daily Word download limit.'],
      ['exportip:'+client+':'+minute,15,1,nextMinute,'This IP address has reached its Word download rate limit.']
    ]:[
      ['rminute:'+session.id+':'+minute,5,1,nextMinute,'This Chat session has reached its question rate limit.'],
      ['rday:'+session.id+':'+day,DAILY_QUESTION_LIMIT,1,nextDay,'This Chat session has reached its daily question limit.'],
      ['rip:'+client+':'+minute,15,1,nextMinute,'This IP address has reached its question rate limit.'],
      ['ripday:'+client,DAILY_QUESTION_LIMIT,1,nextDay,'This IP address has reached its daily question limit.'],
      ['cost:'+day,cap,reservation,nextDay,'Chat has reached its shared daily usage allowance.']
    ];
    let retry;
    for(const [counter,max,increment,until,message] of checks){
      if((data[counter]?.count||0)+increment>max&&(!retry||until>retry.retryAt))retry={retryAt:until,message};
    }
    if(retry)return {write:false,value:retry};
    for(const [counter,,increment,until] of checks)data[counter]={count:(data[counter]?.count||0)+increment,until};
    data[activeKey]={lease,until:now+LEASE_MS};
    return {value:{}};
  });
  if(result.signedOut)return null;
  if(result.retryAt)throw new ChatLimit(result.retryAt,result.message);
  return async()=>state.transact(data=>{
    const id='active:'+session.id;
    if(data[id]?.lease!==lease)return {write:false};
    delete data[id];
  });
}
async function reserveDisclosure(session,state,key,usage){
  if(!usage.length)return;
  await state.transact(data=>{
    if(data['session:'+session.id]?.until!==session.exp)throw new ChatPolicy();
    const updates=usage.map(([source,words])=>{
      const name='quoted:'+session.id+':'+createHmac('sha256',key).update(source).digest('hex');
      const count=(data[name]?.count||0)+words;
      if(count>36)throw new ChatPolicy();
      return [name,count];
    });
    for(const [name,count] of updates)data[name]={count,until:session.exp};
  });
}
module.exports={acquireSlot,reserveDisclosure,ChatLimit};
