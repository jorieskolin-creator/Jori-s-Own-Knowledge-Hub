'use strict';

function normalizedTerms(value){
 return new Set((Array.isArray(value)?value:[]).filter(term=>typeof term==='string')
  .map(term=>term.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase()).filter(Boolean));
}
function topicSets({themes,key_terms}){
 return {theme:normalizedTerms(themes),keyword:normalizedTerms(key_terms)};
}

function guestTopicCounts(fullRecords,guestRecords){
 const theme=new Map(),keyword=new Map(),pairs=new Map();
 for(const record of guestRecords){
  const visible=topicSets(record);
  for(const key of visible.keyword)keyword.set(key,0);
  for(const key of visible.theme){
   theme.set(key,0);
   if(!pairs.has(key))pairs.set(key,new Map());
   for(const word of visible.keyword)pairs.get(key).set(word,0);
  }
 }
 // Return site-wide numbers for terms and relationships the Guest already knows.
 // Private-only names and links stay outside the response.
 for(const record of fullRecords){
  const indexed=topicSets(record);
  for(const word of indexed.keyword)if(keyword.has(word))keyword.set(word,keyword.get(word)+1);
  for(const key of indexed.theme){
   if(!theme.has(key))continue;
   theme.set(key,theme.get(key)+1);
   const connected=pairs.get(key);
   for(const word of indexed.keyword){
    if(connected.has(word))connected.set(word,connected.get(word)+1);
   }
  }
 }
 return {
  theme:Object.fromEntries(theme),
  keyword:Object.fromEntries(keyword),
  pairs:Object.fromEntries([...pairs].map(([key,connected])=>[key,Object.fromEntries(connected)]))
 };
}

module.exports={guestTopicCounts};
