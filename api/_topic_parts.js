'use strict';
const {evidenceRelevance,matchWholeWords}=require('./_content_search');
const {RequestInputError}=require('./_request_errors');

const MAX_TOPIC_PARTS=8;
const MAX_EVIDENCE_PHRASES=8;
const MAX_EVIDENCE_PHRASE_LENGTH=100;
const words=text=>text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)||[];
const phraseKey=text=>' '+words(text).join(' ')+' ';
function compilePhrases(phrases){
 if(!Array.isArray(phrases)||phrases.length<1||phrases.length>MAX_EVIDENCE_PHRASES||
    phrases.some(phrase=>typeof phrase!=='string'||phrase.length>MAX_EVIDENCE_PHRASE_LENGTH||words(phrase).length<2)||
    new Set(phrases.map(phraseKey)).size!==phrases.length)
  throw new RequestInputError('TOPIC_EVIDENCE_PHRASES','Supply one to eight distinct evidence phrases of two or more words and at most 100 characters each.');
 const keys=phrases.map(phraseKey);
 return text=>{
  const passage=phraseKey(text);
  return keys.some(key=>passage.includes(key));
 };
}
function supportsPassage(relevance,text,hits=relevance.matches(text)){
 return relevance.accepts(hits,text)&&(!relevance.acceptsPassage||relevance.acceptsPassage(text));
}
function compileTopicParts(queries){
 if(!Array.isArray(queries)||queries.length<2||queries.length>MAX_TOPIC_PARTS)
  throw new RequestInputError('TOPIC_PART_COUNT',`Supply two to ${MAX_TOPIC_PARTS} compact query parts in priority order.`);
 const seen=new Set();
 return queries.map((input,i)=>{
  const structured=input&&typeof input==='object'&&!Array.isArray(input);
  if(structured&&Object.keys(input).some(key=>key!=='query'&&key!=='evidence_phrases'))
   throw new RequestInputError('TOPIC_PART_FIELDS','A structured query part accepts query and evidence_phrases.');
  const query=structured?input.query:input;
  const relevance=evidenceRelevance(query);
  const key=[...relevance.terms].sort().join(' ');
  if(!key||seen.has(key))
   throw new RequestInputError('TOPIC_PART_TERMS','Each query part must have a distinct set of meaningful search terms.');
  seen.add(key);
  if(!structured)return {part_id:'P'+(i+1),query,relevance};
  const evidence_phrases=input.evidence_phrases;
  const acceptsPassage=compilePhrases(evidence_phrases);
  return {part_id:'P'+(i+1),query,evidence_phrases,relevance:{...relevance,acceptsPassage}};
 });
}
function partRelevance(parts){
 const terms=[...new Set(parts.flatMap(part=>part.relevance.terms))];
 function matchedParts(text,hits){
  const present=new Set(hits);
  return parts.filter(({relevance})=>supportsPassage(relevance,text,relevance.terms.filter(term=>present.has(term))));
 }
 return {
  matchedParts,
  accepts: (hits,text)=>matchedParts(text,hits).length>0,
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
   if(!candidate.matching_terms.length)continue;
   pool.get(candidate.id).part_matches.push({
    part_id:parts[i].part_id,matching_terms:candidate.matching_terms,matching_fields:candidate.matching_fields
   });
  }
 }
 return [...pool.values()];
}
function partCoverageValid(coverage,passages,matchCount){
 try{
  const parts=compileTopicParts(coverage.map(({query,evidence_phrases})=>
   evidence_phrases===undefined?query:{query,evidence_phrases}));
  const passageIds=new Set(passages.map(p=>p.passage_id));
  if(passageIds.size!==passages.length||passages.some(p=>typeof p.passage_id!=='string'||!/^E[0-9]{3,}$/.test(p.passage_id)))return false;
  if(!Number.isSafeInteger(matchCount)||matchCount<passages.length)return false;
  const tagged=new Set();
  for(const [i,part] of parts.entries()){
   const row=coverage[i];
   const matching=passages.filter(p=>supportsPassage(part.relevance,p.passage)).map(p=>p.passage_id);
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
module.exports={MAX_TOPIC_PARTS,MAX_EVIDENCE_PHRASES,MAX_EVIDENCE_PHRASE_LENGTH,
 compileTopicParts,partRelevance,supportsPassage,interleavePartCandidates,partCoverageValid};
