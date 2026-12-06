'use strict';
const {MODES}=require('./_evidence_package');
const {evaluateRetrieval}=require('./_quality_gate');

function restrictPackage(pack,selected,config){
 const passages=pack.passages.filter(p=>selected.has(p.passage_id));
 if(passages.length===pack.passages.length)return pack;
 const result={...pack,passages,passages_returned:passages.length,package_truncated:true,
  relevant_passages_omitted:pack.matching_segments_found-passages.length,
  remaining_character_budget:config.max_characters-passages.reduce((used,p)=>used+p.passage.length,0),
  limitations:[...pack.limitations,'The shared multipart output budget limited the passages returned in this package.']};
 if(pack.part_coverage)result.part_coverage=pack.part_coverage.map(row=>({...row,
  returned_passage_ids:row.returned_passage_ids.filter(id=>selected.has(id))
 }));
 result.retrieval_quality=evaluateRetrieval(result);
 return result;
}

function allocateMultipartEvidence(keyword,theme,mode,maxSources){
 const config=MODES[mode];
 const keywordHashes=new Set(keyword?.source_coverage.map(source=>source.original_file_sha256));
 const themeCandidates=theme.passages.filter(p=>!keywordHashes.has(p.source_sha256));
 if(!themeCandidates.length)return {status:'DUPLICATE_CONTENT'};
 const selectedKeyword=new Set(),selectedTheme=new Set(),sources=new Set();
 let characters=0;
 function add(passage,selected){
  if(selected.has(passage.passage_id))return false;
  if(selectedKeyword.size+selectedTheme.size>=config.max_passages||
     characters+passage.passage.length>config.max_characters||
     (!sources.has(passage.source_sha256)&&sources.size>=maxSources))return false;
  selected.add(passage.passage_id);
  sources.add(passage.source_sha256);
  characters+=passage.passage.length;
  return true;
 }
 if(keyword){
  const byId=new Map(keyword.passages.map(p=>[p.passage_id,p]));
  // Reserve a released passage for every part the keyword pass already covers.
  for(const row of keyword.part_coverage){
   if(row.returned_passage_ids.length&&!row.returned_passage_ids.some(id=>selectedKeyword.has(id)))
    add(byId.get(row.returned_passage_ids[0]),selectedKeyword);
  }
 }
 if(!themeCandidates.some(p=>add(p,selectedTheme)))return {status:'OUTPUT_LIMIT'};
 for(const p of keyword?.passages??[])add(p,selectedKeyword);
 for(const p of themeCandidates)add(p,selectedTheme);
 return {
  status:'ADDED',
  keyword:keyword?.passages.length?restrictPackage(keyword,selectedKeyword,config):null,
  theme:restrictPackage(theme,selectedTheme,config)
 };
}
module.exports={allocateMultipartEvidence};
