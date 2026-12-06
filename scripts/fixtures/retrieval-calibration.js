'use strict';
const {createHash}=require('node:crypto');
const {PDFDocument}=require('pdf-lib');
const {createService,metadata}=require('../../api/_governed_unified');
const {entryFromDoc}=require('../../api/_master_table');

const publishedAt='2026-12-01T10:00:00Z';
const scope='public';
const caseParts=[
 {
  query:'decision rights',ordinal:2,reference_id:'DECISIONS',
  text:'Decision rights moved from a central board to service owners.'
 },
 {
  query:'measured outcomes',ordinal:5,reference_id:'OUTCOMES',page:12,
  text:'Measured outcomes showed that review time fell from nine days to five.'
 },
 {
  query:'licensing cost',ordinal:11,reference_id:'LICENSING',
  text:'Licensing cost grew after the separate review environment was introduced.'
 }
];

async function pdfBytes(text,pageNumber){
 const pdf=await PDFDocument.create();
 pdf.setCreationDate(new Date(publishedAt));
 pdf.setModificationDate(new Date(publishedAt));
 for(let number=1;number<=pageNumber;number++){
  const page=pdf.addPage();
  page.drawText(number===pageNumber?text:'Background notes and project contacts.');
 }
 return Buffer.from(await pdf.save());
}

async function calibrationFixture(){
 const files=new Map(),references=[],records=[];
 for(const [partIndex,part] of caseParts.entries()){
  for(let ordinal=1;ordinal<=12;ordinal++){
   const expected=ordinal===part.ordinal;
   const sourceText=expected?part.text:'Office contact information for unit '+partIndex+'-'+ordinal+'.';
   const pdf=expected&&part.page;
   const pathname='02-frameworks/calibration-'+partIndex+'-'+String(ordinal).padStart(2,'0')+'.'+(pdf?'pdf':'html');
   const bytes=pdf?await pdfBytes(sourceText,part.page):Buffer.from('<h1>Case record</h1><p>'+sourceText+'</p>');
   const blob={pathname,uploadedAt:publishedAt,size:bytes.length};
   files.set(pathname,{blob,bytes});
   const record={...entryFromDoc(metadata(blob,scope)),review_status:'Approved',key_terms:[part.query]};
   records.push(record);
   if(expected)references.push({
    reference_id:part.reference_id,part_id:'P'+(partIndex+1),source_id:record.id,
    source_signature:record.source_signature,original_file_sha256:createHash('sha256').update(bytes).digest('hex'),
    ...(pdf?{page:part.page}:{section:1}),text:part.text
   });
  }
 }
 const readMaster=async()=>({table:{records,published_records:records,publication:{status:'Approved',approved_at:publishedAt}}});
 const service=createService({
  publicOnly:true,readMaster,list:async()=>({blobs:[...files.values()].map(file=>file.blob)}),
  get:async pathname=>{
   const file=files.get(pathname);
   return file&&{size:file.bytes.length,stream:new Blob([file.bytes]).stream()};
  }
 });
 return {service,readMaster,scope,query:'Decision rights, measured outcomes and licensing cost',
  queryParts:caseParts.map(part=>part.query),references};
}
module.exports={calibrationFixture};
