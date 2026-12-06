'use strict';
const {performance}=require('node:perf_hooks');
const {readApprovedIndex}=require('../api/_approved_sources');
const {MAX_UNIFIED_DOCUMENTS}=require('../api/_content_search');
const {assembleEvidence,hasAcquisitionTime}=require('../api/_evidence_package');
const {releasePackage}=require('../api/_governed_evidence');
const {catalogRevision,elapsedMs}=require('../api/_retrieval_measurements');
const {compileTopicParts,interleavePartCandidates}=require('../api/_topic_parts');

const profiles=[
 {reads:12,time_ms:45000,candidate_pool_limit:60},
 {reads:24,time_ms:45000,candidate_pool_limit:60},
 {reads:36,time_ms:45000,candidate_pool_limit:60},
 {reads:24,time_ms:24000,candidate_pool_limit:60},
 {reads:24,time_ms:90000,candidate_pool_limit:60},
 {reads:36,time_ms:45000,candidate_pool_limit:30},
 {reads:36,time_ms:45000,candidate_pool_limit:90}
];
const normalize=text=>text.replace(/\s+/gu,' ').trim().toLowerCase();

function referenceResult(ref,{approved,candidates,selected,examined,stopReason}){
 const version=approved.get(ref.source_id);
 if(!version)return {status:'OUTSIDE_APPROVED_CATALOG'};
 if(version!==ref.source_signature)return {status:'APPROVED_VERSION_MISMATCH'};
 if(!candidates.has(ref.source_id))return {status:'OUTSIDE_CANDIDATE_POOL'};
 if(!selected.has(ref.source_id))return {status:'NOT_SELECTED_FOR_READ'};
 const batch=examined.get(ref.source_id);
 if(!batch)return {status:stopReason==='ACQUISITION_BLOCKED'?'SKIPPED_AFTER_ACQUISITION_BLOCK':'NOT_ATTEMPTED_WITHIN_BUDGET'};
 if(batch.blocked)return {status:'ACQUISITION_BLOCKED'};
 const source=batch.sources.get(ref.source_id);
 if(!source)return {status:'SOURCE_NOT_EXAMINED'};
 if(source.source_signature!==ref.source_signature)return {status:'APPROVED_VERSION_MISMATCH'};
 if(source.original_file_sha256!==ref.original_file_sha256)return {status:'FILE_HASH_MISMATCH'};
 if(ref.page&&source.ocr_required_pages.includes(ref.page))return {status:'LOCATOR_REQUIRES_OCR'};
 const tagged=batch.parts.get(ref.part_id);
 const recovered=(batch.passages.get(ref.source_id)??[]).find(p=>
  p.source_sha256===ref.original_file_sha256&&tagged?.has(p.passage_id)&&
  (ref.page?p.page===ref.page:p.section===ref.section)&&normalize(p.passage).includes(normalize(ref.text))
 );
 if(!recovered)return {status:source.matching_segments?'REFERENCE_PASSAGE_NOT_RETURNED':'NO_LEXICAL_PASSAGES'};
 return {status:'RECOVERED',batch:batch.number,passage_id:recovered.passage_id,passage_sha256:recovered.passage_sha256};
}

async function replayBudgetProfiles({service,readMaster,scope,query,queryParts,references}){
 const parts=compileTopicParts(queryParts);
 const index=await readApprovedIndex(readMaster);
 const docs=await service.catalog(index);
 const approved=new Map(docs.map(doc=>[doc.id,index.get(doc.id).source_signature]));
 const discoveries=await Promise.all(parts.map(part=>
  service.locate(part.query,docs,30,part.relevance,{index,basis:'keyword'})
 ));
 const ranked=interleavePartCandidates(parts,discoveries).map(candidate=>candidate.id);
 const runs=[];
 for(const profile of profiles){
  const started=performance.now();
  const deadline=Date.now()+profile.time_ms;
  const pool=ranked.slice(0,profile.candidate_pool_limit);
  const candidates=new Set(pool);
  const selected=new Set(pool.slice(0,profile.reads));
  const examined=new Map();
  const batches=[];
  let stopReason=null;
  const selectedIds=[...selected];
  for(let offset=0;offset<selectedIds.length&&hasAcquisitionTime(deadline);offset+=MAX_UNIFIED_DOCUMENTS){
   const ids=selectedIds.slice(offset,offset+MAX_UNIFIED_DOCUMENTS);
   const pack=await assembleEvidence({query,mode:'comprehensive',ids},service.scopedDocuments(ids,docs),service.open,{
    parts,deadline,maxDocuments:MAX_UNIFIED_DOCUMENTS,concurrency:3,stopAtDeadline:true,uniqueSourceLimit:8
   });
   const result=releasePackage(pack);
   const released=result.evidence;
   const sources=new Map(pack.source_coverage.map(source=>[source.id,source]));
   const passages=new Map();
   for(const p of released?.passages??[]){
    if(!passages.has(p.id))passages.set(p.id,[]);
    passages.get(p.id).push(p);
   }
   const batch={
    number:batches.length+1,blocked:result.delivery_status==='BLOCKED',sources,passages,
    parts:new Map((released?.part_coverage??[]).map(part=>[part.part_id,new Set(part.returned_passage_ids)]))
   };
   for(const id of pack.request.requested_document_ids)examined.set(id,batch);
   batches.push({
    selected:ids.length,attempted:pack.requested_source_count,inspected:pack.inspected_source_count,
    delivery_status:result.delivery_status,passages_returned:released?.passages_returned??0,
    matching_passages_not_returned:batch.blocked?null:pack.matching_segments_found-(released?.passages_returned??0)
   });
   if(batch.blocked){
    stopReason='ACQUISITION_BLOCKED';
    break;
   }
   if(pack.requested_source_count<ids.length)break;
  }
  if(!stopReason&&examined.size<selected.size)stopReason='TIME_BUDGET';
  const results=references.map(ref=>({
   reference_id:ref.reference_id,part_id:ref.part_id,
   ...referenceResult(ref,{approved,candidates,selected,examined,stopReason})
  }));
  runs.push({...profile,ranked_candidates:pool.length,elapsed_ms:elapsedMs(started),stop_reason:stopReason,batches,results,
   references_recovered:results.filter(row=>row.status==='RECOVERED').length});
 }
 return {
  catalog_revision:catalogRevision(scope,docs,index),catalog_documents:docs.length,ranked_candidates:ranked.length,
  scope,packaging_mode:'comprehensive',
  measurement:'governed_batch_reference_recovery',
  references:references.map(({text,...tags})=>tags),runs
 };
}

if(require.main===module){
 // Keep PDF parser diagnostics separate from the machine-readable report.
 console.log=console.error;
 const {calibrationFixture}=require('./fixtures/retrieval-calibration');
 calibrationFixture().then(replayBudgetProfiles).then(report=>process.stdout.write(JSON.stringify(report,null,2)+'\n'))
  .catch(error=>{console.error(error);process.exitCode=1;});
}
module.exports={replayBudgetProfiles};
