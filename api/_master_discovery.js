'use strict';
// Master Table discovery is a hint layer, never a substitute for source evidence.
const {readMaster,sourceSignature,discoveryRecords}=require('./_master_table');
const {termsOf}=require('./_content_search');
const {RequestInputError}=require('./_request_errors');
const DISCOVERY_BASES=Object.freeze(['mixed','keyword','theme']);
function validateBasis(basis='mixed'){
 if(!DISCOVERY_BASES.includes(basis))
  throw new RequestInputError('DISCOVERY_BASIS','Discovery basis must be one of: mixed, keyword, theme.');
 return basis;
}
function relevance(query,entry,filter,basis='mixed'){
 const q=filter?.terms.join(' ')??query.toLocaleLowerCase('en').trim(),terms=filter?.terms??termsOf(query);
 const fields=[
  {name:'title',value:entry.title,phraseWeight:15,termWeight:3},
  {name:'summary',value:entry.summary,phraseWeight:10,termWeight:2},
  {name:'key_terms',value:entry.key_terms?.join(' '),phraseWeight:14,termWeight:6},
  {name:'themes',value:entry.themes?.join(' '),phraseWeight:12,termWeight:5},
  {name:'pathname',value:entry.pathname,phraseWeight:4,termWeight:0}
 ].filter(({name})=>basis==='mixed'||(basis==='theme'?name==='themes':name!=='themes'&&name!=='pathname'));
 const matchedFields=fields.map(({value,...field})=>{
  const text=String(value||'').toLocaleLowerCase('en');
  const matches=filter?filter.matches(text):terms.filter(term=>text.includes(term));
  return {...field,text,matches};
 });
 const present=new Set(matchedFields.flatMap(field=>field.matches));
 const hit=terms.filter(term=>present.has(term));
 if(!hit.length||(filter&&!filter.accepts(hit)))return null;
 const score=hit.length*2+(hit.length===terms.length?8:0)+matchedFields.reduce((total,field)=>{
  const termCount=basis==='mixed'?hit.filter(term=>field.text.includes(term)).length:field.matches.length;
  return total+(field.text.includes(q)?field.phraseWeight:0)+termCount*field.termWeight;
 },0);
 return {score,matching_terms:hit,matching_fields:matchedFields.filter(field=>field.matches.length).map(field=>field.name)};
}
async function discover(query,scope,docs,limit=12,indexOverride=null,filter,basis='mixed'){
 termsOf(query);
 validateBasis(basis);
 if(!['public','private'].includes(scope))throw Error('Invalid discovery scope');
 if(!Number.isInteger(limit)||limit<1||limit>30)throw Error('limit must be 1–30');
 const table=indexOverride===null?(await readMaster()).table:null;
 const index=(indexOverride===null?discoveryRecords(table):indexOverride).filter(r=>r.access===scope);
 const byId=new Map(index.map(r=>[r.id,r]));
 const found=[],stale=[],noEntry=[],obsolete=[],draft=[];
 for(const d of docs){
  const r=byId.get(d.id);
  if(!r){noEntry.push(d.id);continue;}
  if(r.review_status==='Obsolete'){obsolete.push(d.id);continue;}
  if(r.review_status!=='Approved'){draft.push(d.id);continue;}
  if(r.source_changed||r.source_available!==true||
    typeof r.source_signature!=='string'||sourceSignature(d)!==r.source_signature){
   stale.push(d.id);continue;
  }
  const v=relevance(query,r,filter,basis);
  if(v)found.push({id:d.id,title:r.title||d.title,pathname:d.pathname,
   source_kind:'approved_master_table',summary_available:!!r.summary,
   key_terms_available:!!r.key_terms?.length,
   document_type:r.document_type||null,review_status:r.review_status,
   text_extraction:r.text_extraction||null,visual_inspection:r.visual_inspection||null,
   review_notes:r.review_notes?.slice(0,900)||null,...v});
 }
 found.sort((a,b)=>b.score-a.score||a.pathname.localeCompare(b.pathname));
 return {query,scope,discovery_method:'published_approved_sources_only',
  inventory_documents:docs.length,master_entries:index.length,
  master_entries_available:index.filter(r=>r.source_available!==false).length,
  unindexed_count:noEntry.length,unindexed_ids:noEntry.slice(0,30),
  draft_count:draft.length,obsolete_count:obsolete.length,
  stale_count:stale.length,stale_ids:stale.slice(0,30),
  candidates_found:found.length,candidates_returned:Math.min(limit,found.length),
  candidates_truncated:found.length>limit,
  candidates:found.slice(0,limit),
  discovery_complete:false,
  limitations:[
   'Only Approved sources in the last published Master Table may enter normal source discovery.',
   'Master Table summaries and themes are discovery hints, not primary evidence.',
   'Lexical matching cannot establish that all semantically relevant documents were discovered.',
   ...(noEntry.length?['Unindexed sources were excluded until individually Approved and the Master Table published.']:[]),
   ...(draft.length?['Draft and unreviewed documents were excluded, including title/path fallback.']:[]),
   ...(obsolete.length?['Obsolete documents were excluded from evidence discovery and retrieval; historical files remain in storage for administrator review.']:[]),
   ...(stale.length?['Stale or unavailable source entries were not used.']:[]),
   ...(found.length>limit?['Additional candidate documents were not returned due to limit.']:[])
  ]};
}
module.exports={discover,relevance,validateBasis,DISCOVERY_BASES};
