'use strict';
// Master Table discovery is a hint layer, never a substitute for source evidence.
const {readMaster,sourceSignature,discoveryRecords}=require('./_master_table');
const {termsOf}=require('./_content_search');
function relevance(query,entry,filter){
 const q=filter?.terms.join(' ')??query.toLocaleLowerCase('en').trim(),terms=filter?.terms??termsOf(query);
 const title=String(entry.title||'').toLocaleLowerCase('en');
 const summary=String(entry.summary||'').toLocaleLowerCase('en');
 const metadata=String(entry.pathname||'').toLocaleLowerCase('en');
 const keys=(entry.key_terms||[]).join(' ').toLocaleLowerCase('en');
 const themes=(entry.themes||[]).join(' ').toLocaleLowerCase('en');
 const fields=[title,summary,keys,themes,metadata];
 const hit=filter?filter.matches(fields.join(' ')):terms.filter(t=>fields.some(s=>s.includes(t)));
 if(!hit.length||(filter&&!filter.accepts(hit)))return null;
 const score=hit.length*2+(hit.length===terms.length?8:0)+
  (title.includes(q)?15:0)+(keys.includes(q)?14:0)+
  (themes.includes(q)?12:0)+(summary.includes(q)?10:0)+
  (metadata.includes(q)?4:0)+
  hit.reduce((n,t)=>n+(keys.includes(t)?6:0)+(themes.includes(t)?5:0)+(summary.includes(t)?2:0)+(title.includes(t)?3:0),0);
 return {score,matching_terms:hit};
}
async function discover(query,scope,docs,limit=12,indexOverride=null,filter){
 termsOf(query);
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
  const approved=true;
  const entry=r;
  const v=relevance(query,entry,filter);
  if(v)found.push({id:d.id,title:entry.title||d.title,pathname:d.pathname,
   source_kind:'approved_master_table',summary_available:!!r.summary,
   key_terms_available:approved&&!!r.key_terms?.length,
   document_type:approved?r.document_type||null:null,
   review_status:r?.review_status||null,
   text_extraction:approved?r.text_extraction||null:null,
   visual_inspection:approved?r.visual_inspection||null:null,
   review_notes:approved?r.review_notes?.slice(0,900)||null:null,
   score:v.score,matching_terms:v.matching_terms});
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
module.exports={discover,relevance};
