'use strict';
// Read-only, deterministic evidence packaging. This is retrieval, not factual verification.
const {pdfSegments,htmlSegments,searchSegments,termsOf,MAX_DOCUMENTS}=require('./_content_search');
const {evaluateRetrieval,passageHash}=require('./_quality_gate');
const {RequestInputError,EvidenceLimitError}=require('./_request_errors');
const {scannerJsonSegments}=require('./_scanner_json');
const {partRelevance,supportsPassage}=require('./_topic_parts');
const MODES=Object.freeze({
 focused:{max_passages:6,per_source:3,max_characters:10000,context:300},
 comparative:{max_passages:10,per_source:4,max_characters:18000,context:400},
 comprehensive:{max_passages:16,per_source:6,max_characters:28000,context:550}
});
const TIME_BUDGET_MS=24000;
function hasAcquisitionTime(deadline){
 return Date.now()+1000<deadline;
}
function validateMode(mode='focused'){
 if(typeof mode!=='string'||!Object.prototype.hasOwnProperty.call(MODES,mode))
  throw new RequestInputError('RETRIEVAL_MODE',`Mode must be one of: ${Object.keys(MODES).join(', ')}.`);
 return mode;
}
function validateRequest(args,maxDocuments=MAX_DOCUMENTS){
 if(!args||typeof args!=='object')throw new RequestInputError('ARGUMENTS_TYPE','Tool arguments must be a JSON object.');
 termsOf(args.query);
 const ids=args.ids;
 if(!Array.isArray(ids)||ids.length===0||ids.length>maxDocuments)
  throw new RequestInputError('SOURCE_ID_COUNT',`Supply an array of 1–${maxDocuments} source IDs.`);
 if(ids.some(id=>typeof id!=='string'))
  throw new RequestInputError('SOURCE_ID_TYPE','Each source ID must be a string.');
 if(new Set(ids).size!==ids.length)
  throw new RequestInputError('DUPLICATE_SOURCE_IDS','Supply distinct source IDs. Remove duplicate IDs and retry.');
 return {query:args.query,ids,mode:validateMode(args.mode)};
}
function orderMatches(a,b){
 return b.score-a.score||a.source_order-b.source_order||
  (a.page||0)-(b.page||0)||(a.section||0)-(b.section||0)||a.start-b.start;
}
function expand(match,segments,context){
 // Use the original segments, not a previously truncated search excerpt.
 const candidates=segments.filter(s=>s.page===match.page&&s.section===match.section&&
  s.end>=match.start&&s.start<=match.end);
 const base=candidates.find(s=>s.start<=match.start&&s.end>=match.end)||candidates[0];
 if(!base)return {passage:match.passage,start:match.start,end:match.end,context_complete:false,source_verified:false};
 const center=Math.max(0,match.start-base.start);
 const from=Math.max(0,center-context);
 const length=Math.min(base.text.length-from,900+context*2);
 const passage=base.text.slice(from,from+length);
 return {passage,start:base.start+from,end:base.start+from+passage.length,
  context_complete:from===0&&from+passage.length===base.text.length,
  source_verified:base.text.slice(from,from+passage.length)===passage&&base.start+from>=0};
}
function pick(ranked,config,budget,relevance,maxSources=Infinity){
 const selected=[],bySource=new Map(),ranges=new Map();
 for(const match of ranked){
  if(selected.length>=config.max_passages||budget<=0)break;
  const count=bySource.get(match.id)||0;
  if(count>=config.per_source||(!count&&bySource.size>=maxSources))continue;
  const pos=match.page!==null?'p:'+match.page:'s:'+match.section;
  const key=match.id+'|'+pos;
  const already=ranges.get(key)||[];
  if(already.some(r=>Math.min(r.end,match.end)-Math.max(r.start,match.start)>Math.min(120,(match.end-match.start)*0.4)))continue;
  const text=match.passage.slice(0,budget);
  if(text.length<100&&match.passage.length>=100)break;
  const matched_terms=relevance?relevance.matches(text):match.matched_terms;
  if(relevance&&!supportsPassage(relevance,text,matched_terms))continue;
  selected.push({...match,matched_terms,passage:text,end:match.start+text.length,
    passage_truncated:match.passage.length>text.length||!match.context_complete});
  budget-=text.length;
  bySource.set(match.id,count+1);
  already.push({start:match.start,end:match.start+text.length});
  ranges.set(key,already);
 }
 return {passages:selected,remaining_character_budget:budget};
}
function prioritizeParts(ranked,parts,relevance){
 const firstByPart=new Map();
 for(const match of ranked){
  for(const part of relevance.matchedParts(match.passage,match.matched_terms)){
   if(!firstByPart.has(part))firstByPart.set(part,match);
  }
  if(firstByPart.size===parts.length)break;
 }
 const preferred=new Set(parts.filter(part=>firstByPart.has(part)).map(part=>firstByPart.get(part)));
 return [...preferred,...ranked.filter(match=>!preferred.has(match))];
}
async function assembleEvidence(args,docs,openFile,{deadline=Infinity,maxDocuments=MAX_DOCUMENTS,
 relevance,concurrency=1,stopAtDeadline=false,uniqueSourceLimit=Infinity,parts}={}){
 const req=validateRequest(args,maxDocuments),config=MODES[req.mode];
 if(!Array.isArray(docs)||docs.length!==req.ids.length||typeof openFile!=='function')
  throw Error('Authorized document list required');
 if(docs.some((doc,i)=>doc.id!==req.ids[i]))throw Error('Document scope mismatch');
 if(parts)relevance=partRelevance(parts);
 const searchQueries=parts?
  parts.map(part=>part.relevance.terms.join(' ')):[relevance?.terms.join(' ')||req.query];
 const sources=[],candidates=[],failures=[];
 deadline=Math.min(deadline,Date.now()+TIME_BUDGET_MS);
 async function inspect(doc,i){
  if(!hasAcquisitionTime(deadline)){
   return {failure:{id:doc.id,code:'ACQUISITION_TIME_LIMIT',reason:'Time budget exhausted before examination'}};
  }
  const abortSignal=AbortSignal.timeout(Math.max(1,deadline-Date.now()));
  let stage='SOURCE_READ_FAILED';
  try{
   const file=await openFile(doc,{abortSignal});
   if(!file||!file.stream)throw Error('Blob unavailable');
   stage='EXTRACTION_FAILED';
   const index=doc.scanner_kind?await scannerJsonSegments(file,doc.scanner_kind,doc.scanner_slug,doc.scanner_signal_indexes):
    doc.mime_type==='application/pdf'?await pdfSegments(file,deadline-Date.now()):await htmlSegments(file);
   stage='INDEXING_FAILED';
   const coverage=index.coverage;
   const searches=searchQueries.map(query=>searchSegments(index.segments,query,1000));
   const admitted=new Map();
   for(const m of searches.flatMap(search=>search.matches)){
    const expanded=expand(m,index.segments,config.context);
    const matched_terms=relevance?relevance.matches(expanded.passage):m.matched_terms;
    if(relevance&&!supportsPassage(relevance,expanded.passage,matched_terms))continue;
    const segment=index.segments.find(s=>s.page===m.page&&s.section===m.section&&s.start<=m.start&&s.end>=m.end);
    const locator=parts?[m.page,m.section,expanded.start,expanded.end].join('|'):admitted.size;
    const prior=admitted.get(locator);
    if(prior&&prior.score>=m.score)continue;
    admitted.set(locator,{id:doc.id,title:doc.title,pathname:doc.pathname,
     access:doc.access,source_order:i,page:m.page,section:m.section,heading:m.heading,
     ...(segment?.json_pointer?{json_pointer:segment.json_pointer,scanner_context:segment.scanner_context}:{}),
     score:m.score,matched_terms,...expanded});
   }
   const source={id:doc.id,title:doc.title,pathname:doc.pathname,
    access:doc.access,document_type:coverage.document_type,
    original_file_sha256:coverage.original_file_sha256,
    ...(file.source_signature===undefined?{}:{source_signature:file.source_signature}),
    extraction_complete:coverage.extraction_complete,
    examined_pages:coverage.examined_pages??null,total_pages:coverage.total_pages??null,
    ocr_required_pages:coverage.ocr_required_pages||[],
    indexed_sections:coverage.indexed_sections??null,
    indexed_segments:coverage.indexed_segments,
    matching_segments:relevance?admitted.size:searches[0].total_matches,
    candidate_matches_capped:searches.some(search=>search.results_truncated),
    limitations:coverage.limitations||[]};
   return {source,admitted:[...admitted.values()]};
  }catch(error){
   const code=abortSignal.aborted?'ACQUISITION_TIME_LIMIT':error instanceof EvidenceLimitError?error.code:stage;
   return {failure:{id:doc.id,code,reason:'Extraction or indexing failed within the supported limits'}};
  }
 }
 let attempted=0;
 for(let i=0;i<docs.length;i+=concurrency){
  if(i&&stopAtDeadline&&!hasAcquisitionTime(deadline))break;
  const batch=docs.slice(i,i+concurrency);
  const inspected=await Promise.all(batch.map((doc,offset)=>inspect(doc,i+offset)));
  for(const item of inspected){
   if(item.failure)failures.push(item.failure);
   else{sources.push(item.source);candidates.push(...item.admitted);}
  }
  attempted+=batch.length;
 }
 candidates.sort(orderMatches);
 const sourceHashes=new Map(sources.map(s=>[s.id,s.original_file_sha256]));
 // Round one: establish fair representation of relevant sources before filling by score.
 const seed=[],remaining=[],representatives=new Map();
 let duplicateSources=false;
 for(const m of candidates){
  const identity=Number.isFinite(uniqueSourceLimit)?sourceHashes.get(m.id):m.id;
  const representative=representatives.get(identity);
  if(!representative){
   representatives.set(identity,m.id);
   seed.push(m);
  }else if(representative===m.id)remaining.push(m);
  else duplicateSources=true;
 }
 const ranked=[...seed,...remaining];
 const ordered=parts?prioritizeParts(ranked,parts,relevance):ranked;
 const packaged=pick(ordered,config,config.max_characters,relevance,uniqueSourceLimit);
 const omitted=Math.max(0,candidates.length-packaged.passages.length);
 const candidateCapReached=sources.some(s=>s.candidate_matches_capped);
 const incomplete=failures.length>0||sources.some(s=>!s.extraction_complete);
 const limitations=[
  'Selection is lexical; relevant concepts expressed using other words may be missed.',
  'Only explicitly selected documents were examined. No verified-absence conclusion is possible.',
  'Extracted PDF text does not establish visual, diagram, image or table comprehension.'
 ];
 if(incomplete)limitations.push('One or more documents or pages could not be fully examined.');
 if(attempted<docs.length)limitations.push('The time budget limited the number of candidates selected for examination.');
 if(relevance)limitations.push('Only passages with enough whole-word overlap with the query were admitted. Use only those passages as support. If they do not answer the question, report the gap.');
 if(relevance?.acceptsPassage||parts?.some(part=>part.evidence_phrases))
  limitations.push('Where evidence phrases were supplied, a passage must contain at least one of them to match that query part. This check does not establish that the passage answers the question.');
 if(duplicateSources)limitations.push('Content with the same original file hash is represented by one copy.');
 if(seed.length>uniqueSourceLimit)limitations.push('The contributing document limit excluded additional matching sources.');
 if(omitted)limitations.push('Additional matching passages were withheld by package limits.');
 if(candidateCapReached)limitations.push('Candidate match enumeration was capped within at least one source.');
 const result={
  schema_version:1,
  request:{query:req.query,mode:req.mode,requested_document_ids:req.ids.slice(0,attempted)},
  search_method:'deterministic_lexical_with_context',
  status:incomplete?'PARTIAL_EXTRACTION':candidates.length===0?'NO_LEXICAL_MATCH':'MATCHES_FOUND',
  inspected_source_count:sources.length,requested_source_count:attempted,
  selected_scope_examined:failures.length===0,
  source_extraction_complete:!incomplete,
  source_coverage:sources,failures,
  passages:packaged.passages.map(({source_order,context_complete,...p},n)=>({...p,
   passage_id:'E'+String(n+1).padStart(3,'0'),context_complete,
   source_sha256:sourceHashes.get(p.id),
   passage_sha256:passageHash(p)})),
  matching_segments_found:candidates.length,
  passages_returned:packaged.passages.length,
  relevant_passages_omitted:omitted,
  package_truncated:omitted>0||candidateCapReached||packaged.passages.some(p=>p.passage_truncated),
  remaining_character_budget:packaged.remaining_character_budget,
  evidence_sufficiency:'NOT_ASSESSED',
  limitations
 };
 if(parts){
  const rows=new Map(parts.map(part=>[part,{
   part_id:part.part_id,query:part.query,
   ...(part.evidence_phrases?{evidence_phrases:part.evidence_phrases}:{}),
   matching_passages_found:0,returned_passage_ids:[]
  }]));
  for(const match of candidates){
   for(const part of relevance.matchedParts(match.passage,match.matched_terms))rows.get(part).matching_passages_found++;
  }
  for(const passage of result.passages){
   for(const part of relevance.matchedParts(passage.passage,passage.matched_terms))rows.get(part).returned_passage_ids.push(passage.passage_id);
  }
  result.part_coverage=[...rows.values()];
 }
 result.retrieval_quality=evaluateRetrieval(result);
 return result;
}
module.exports={assembleEvidence,validateRequest,validateMode,MODES,pick,expand,TIME_BUDGET_MS,hasAcquisitionTime};
