'use strict';
const {evidenceRelevance,matchWholeWords}=require('./_content_search');
const {RequestInputError}=require('./_request_errors');

const MAX_TOPIC_PARTS=8;
function compileTopicParts(queries){
 if(!Array.isArray(queries)||queries.length<2||queries.length>MAX_TOPIC_PARTS)
  throw new RequestInputError('TOPIC_PART_COUNT',`Supply two to ${MAX_TOPIC_PARTS} compact query parts in priority order.`);
 const seen=new Set();
 return queries.map((query,i)=>{
  const relevance=evidenceRelevance(query);
  const key=[...relevance.terms].sort().join(' ');
  if(!key||seen.has(key))
   throw new RequestInputError('TOPIC_PART_TERMS','Each query part must have a distinct set of meaningful search terms.');
  seen.add(key);
  return {part_id:'P'+(i+1),query,relevance};
 });
}
function partRelevance(parts){
 const terms=[...new Set(parts.flatMap(part=>part.relevance.terms))];
 function matchedParts(hits){
  const present=new Set(hits);
  return parts.filter(({relevance})=>relevance.accepts(relevance.terms.filter(term=>present.has(term))));
 }
 return {
  matchedParts,
  accepts:hits=>matchedParts(hits).length>0,
  matches:text=>matchWholeWords(text,terms)
 };
}
function interleavePartCandidates(parts,reports){
 const pool=new Map();
 const depth=Math.max(...reports.map(report=>report.candidates.length));
 for(let rank=0;rank<depth;rank++){
  for(const [i,report] of reports.entries()){
   const candidate=report.candidates[rank];
   if(!candidate)continue;
   if(!pool.has(candidate.id))pool.set(candidate.id,{...candidate,part_matches:[]});
   pool.get(candidate.id).part_matches.push({
    part_id:parts[i].part_id,matching_terms:candidate.matching_terms,matching_fields:candidate.matching_fields
   });
  }
 }
 return [...pool.values()];
}
function partCoverageValid(coverage,passages,matchCount){
 try{
  const parts=compileTopicParts(coverage.map(part=>part.query));
  const passageIds=new Set(passages.map(p=>p.passage_id));
  if(passageIds.size!==passages.length||passages.some(p=>typeof p.passage_id!=='string'||!/^E[0-9]{3,}$/.test(p.passage_id)))return false;
  if(!Number.isSafeInteger(matchCount)||matchCount<passages.length)return false;
  const tagged=new Set();
  for(const [i,part] of parts.entries()){
   const row=coverage[i];
   const matching=passages.filter(p=>part.relevance.accepts(part.relevance.matches(p.passage))).map(p=>p.passage_id);
   if(row.part_id!==part.part_id||!Number.isSafeInteger(row.matching_passages_found)||
      row.matching_passages_found<matching.length||row.matching_passages_found>matchCount||
      !Array.isArray(row.returned_passage_ids)||
      matching.length!==row.returned_passage_ids.length||
      matching.some((id,j)=>id!==row.returned_passage_ids[j]))return false;
   for(const id of matching)tagged.add(id);
  }
  return tagged.size===passageIds.size;
 }catch(_err){return false;}
}
module.exports={MAX_TOPIC_PARTS,compileTopicParts,partRelevance,interleavePartCandidates,partCoverageValid};
