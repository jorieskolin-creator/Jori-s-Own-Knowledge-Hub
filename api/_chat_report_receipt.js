'use strict';
const {createCipheriv,createDecipheriv,createHmac,randomBytes}=require('node:crypto');

const MAX_RECEIPT_LENGTH=96*1024;
const reportKey=key=>createHmac('sha256',key).update('guest-chat-word-export-v1').digest();

function sealReport(report,session,key){
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',reportKey(key),iv);
  cipher.setAAD(Buffer.from(session.id));
  const encrypted=Buffer.concat([cipher.update(JSON.stringify(report),'utf8'),cipher.final()]);
  const receipt=Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString('base64url');
  if(receipt.length>MAX_RECEIPT_LENGTH)throw Error('Chat report receipt too large');
  return receipt;
}

function openReport(receipt,session,key){
  if(typeof receipt!=='string'||receipt.length>MAX_RECEIPT_LENGTH||!/^[A-Za-z0-9_-]+$/.test(receipt))return null;
  try{
    const bytes=Buffer.from(receipt,'base64url');
    if(bytes.length<=28||bytes.toString('base64url')!==receipt)return null;
    const decipher=createDecipheriv('aes-256-gcm',reportKey(key),bytes.subarray(0,12));
    decipher.setAAD(Buffer.from(session.id));
    decipher.setAuthTag(bytes.subarray(12,28));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString('utf8'));
  }catch{return null;}
}

module.exports={openReport,sealReport};
