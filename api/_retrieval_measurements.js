'use strict';
const {createHash}=require('node:crypto');
const {performance}=require('node:perf_hooks');

function elapsedMs(start){
 return Math.round(performance.now()-start);
}
function catalogRevision(scope,docs,index){
 const records=docs.map(doc=>doc.id).sort().map(id=>index.get(id));
 const inputs=records.map(record=>[
  record.id,record.source_signature,record.title,record.summary,record.key_terms,record.themes
 ]);
 return createHash('sha256').update(JSON.stringify([scope,inputs])).digest('hex');
}
function passSummary(pass,result){
 const {discovery,evidence,selectedCount,excludedCount,timeLimited}=pass;
 const attempted=evidence?.requested_source_count??0;
 const sources=evidence?.source_coverage??[];
 const failures=new Map();
 for(const {code='UNCLASSIFIED'} of evidence?.failures??[])failures.set(code,(failures.get(code)??0)+1);
 const blocked=result.delivery_status==='BLOCKED';
 const matches=blocked?null:evidence?.matching_segments_found??0;
 const returned=result.evidence?.passages_returned??0;
 return {
  basis:discovery.discovery_basis,candidates_found:discovery.candidates_found,
  candidate_pool_limited:discovery.candidates_truncated,
  ranked_candidates:discovery.candidates_returned,
  excluded_previously_attempted:excludedCount,selected_documents:selectedCount,
  ranked_candidates_not_selected:discovery.candidates_returned-excludedCount-selectedCount,
  attempted_documents:attempted,inspected_documents:sources.length,
  discovery_elapsed_ms:pass.discoveryElapsedMs,acquisition_elapsed_ms:pass.acquisitionElapsedMs,
  time_budget_limited:timeLimited||attempted<selectedCount||failures.has('ACQUISITION_TIME_LIMIT'),
  acquisition_failures:Object.fromEntries(failures),
  extraction_complete:evidence?.source_extraction_complete??null,
  pdf_pages_examined:blocked?null:sources.reduce((sum,source)=>sum+(source.examined_pages??0),0),
  pdf_pages_requiring_ocr:blocked?null:sources.reduce((sum,source)=>sum+source.ocr_required_pages.length,0),
  matching_passages_found:matches,
  matching_passages_not_returned:matches===null?null:matches-returned,
  passage_output_limited:!!(evidence?.package_truncated||result.evidence?.package_truncated||
   (!blocked&&(evidence?.passages_returned??0)>returned)),
  returned_passages:returned,
  delivery_status:result.delivery_status
 };
}
function outputSummary(result){
 const passages=[...(result.evidence?.passages??[]),...(result.theme_evidence?.passages??[])];
 return {
  released_passages:passages.length,
  released_characters:passages.reduce((used,passage)=>used+passage.passage.length,0),
  contributing_documents:new Set(passages.map(p=>p.id)).size,
  distinct_original_files:new Set(passages.map(p=>p.source_sha256)).size
 };
}
module.exports={elapsedMs,catalogRevision,passSummary,outputSummary};
