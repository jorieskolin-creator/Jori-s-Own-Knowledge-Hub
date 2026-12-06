'use strict';
// Governed unified Public + Private evidence service. All retrieval is deterministic,
// scoped to current inventory and independently gated before returned text is released.
const {list,get}=require('@vercel/blob');
const {performance}=require('node:perf_hooks');
const {termsOf,evidenceRelevance,MAX_QUERY_LENGTH,MAX_UNIFIED_DOCUMENTS}=require('./_content_search');
const {validateRequest,validateMode,assembleEvidence,MODES,TIME_BUDGET_MS,hasAcquisitionTime}=require('./_evidence_package');
const {RequestInputError,SourceAccessError}=require('./_request_errors');
const {discover,validateBasis}=require('./_master_discovery');
const {readMaster,sourceSignature}=require('./_master_table');
const {compileTopicParts,interleavePartCandidates,supportsPassage}=require('./_topic_parts');
const {allocateMultipartEvidence}=require('./_multipart_theme');
const {elapsedMs,catalogRevision,passSummary,outputSummary}=require('./_retrieval_measurements');
const governed=require('./_governed_evidence');
const approval=require('./_approved_sources');

const CATS={
 '01-solutions':'Solutions','02-frameworks':'Frameworks & Methods',
 '03-general-presentations':'General Presentations','04-shared-knowledge':'Shared Knowledge',
 '05-random':'Random','06-personal':'Personal'
};
const GROUPS={
 'solution-assurance-engine':'Solution Assurance Concept',
 'solution-assurance-documentation-support':'Solution Assurance Concept',
 'solution-assurance-concept':'Solution Assurance Concept'
};
const SCOPES=['public','private'];
const MCP_ACQUISITION={maxDocuments:MAX_UNIFIED_DOCUMENTS,concurrency:3};
const TOPIC_STRATEGIES=Object.freeze(['mixed','keyword_then_theme','multipart_keyword','multipart_keyword_then_theme']);
const MAX_TOPIC_CONTRIBUTORS=8;
const MAX_QUERY_CANDIDATES=30;
const MAX_MULTIPART_CANDIDATES=60;
const SHA256=/^[a-f0-9]{64}$/;
function validateSourceVersions(versions){
 if(versions===undefined)return;
 if(!Array.isArray(versions)||!versions.length||versions.length>MAX_UNIFIED_DOCUMENTS)
  throw new RequestInputError('TOPIC_SOURCE_VERSIONS',`Supply one to ${MAX_UNIFIED_DOCUMENTS} approved source versions.`);
 const pins=new Map();
 for(const version of versions){
  if(!version||typeof version!=='object'||Array.isArray(version)||
     Object.keys(version).some(key=>!['id','source_signature','original_file_sha256'].includes(key))||
     typeof version.id!=='string'||!/^(public|private):/.test(version.id)||
     !permitted(version.id.slice(version.id.indexOf(':')+1))||pins.has(version.id)||
     typeof version.source_signature!=='string'||!SHA256.test(version.source_signature)||
     (version.original_file_sha256!==undefined&&
      (typeof version.original_file_sha256!=='string'||!SHA256.test(version.original_file_sha256))))
   throw new RequestInputError('TOPIC_SOURCE_VERSION','Each version needs a distinct source ID and a valid approved source signature. An original file SHA-256 may also be supplied.');
  pins.set(version.id,version);
 }
 return pins;
}
function validateTopicStrategy(strategy='mixed'){
 if(!TOPIC_STRATEGIES.includes(strategy))
  throw new RequestInputError('TOPIC_SEARCH_STRATEGY',`Topic search strategy must be one of: ${TOPIC_STRATEGIES.join(', ')}.`);
 return strategy;
}
function validateTopicParts(strategy,queries){
 if(strategy==='multipart_keyword'||strategy==='multipart_keyword_then_theme')return compileTopicParts(queries);
 if(queries!==undefined)throw new RequestInputError('TOPIC_PART_STRATEGY','Query parts require multipart_keyword or multipart_keyword_then_theme.');
}
function releaseTopicPass({discovery,evidence,excludedCount,timeLimited}){
 if(!evidence){
  const empty=governed.releaseTopic({status:'NO_LEXICAL_CANDIDATES',discovery,evidence:null});
  if(timeLimited)return {...empty,delivery_status:'NO_SUPPORTING_EVIDENCE',
   limitations:['The time budget elapsed before the selected sources could be examined. No absence conclusion is supported.']};
  return empty;
 }
 const omitted=discovery.candidates_found-excludedCount-evidence.inspected_source_count;
 return governed.releaseTopic({status:'EVIDENCE_PACKAGE_CREATED',discovery,evidence,
  selected_ids:evidence.request.requested_document_ids,additional_candidates_not_examined:omitted,
  discovery_coverage_status:omitted||discovery.unindexed_count||discovery.stale_count?'WARN':'CANDIDATES_EXAMINED',
  verified_absence:false});
}
function validateLimit(limit,maximum){
 if(!Number.isInteger(limit)||limit<1||limit>maximum)
  throw new RequestInputError('LIMIT_RANGE',`Limit must be an integer from 1 to ${maximum}.`);
}
const stores={
 public:()=>process.env.PUBLIC_BLOB_STORE_ID||process.env.BLOB_STORE_ID||'store_6mg9Vu2ypJJMAwV3',
 private:()=>process.env.PRIVATE_BLOB_STORE_ID||'store_YAAwH6FewcrImhA1'
};
function permitted(path){
 if(typeof path!=='string'||path.length>1024||!/\.(?:html?|pdf)$/i.test(path))return false;
 const parts=path.split('/');
 return parts.length>1&&parts.every(p=>p&&p!=='.'&&p!=='..'&&!p.startsWith('.'))&&
  Object.prototype.hasOwnProperty.call(CATS,parts[0]);
}
function metadata(blob,scope){
 const parts=blob.pathname.split('/'),subfolder=parts.length>2?parts.slice(1,-1).join('/'):null;
 return {id:scope+':'+blob.pathname,access:scope,pathname:blob.pathname,
  title:parts.at(-1).replace(/\.(?:html?|pdf)$/i,'').replace(/[-_]+/g,' '),
  category:CATS[parts[0]],subfolder,display_group:GROUPS[parts[1]]||subfolder||'General',
  mime_type:/\.pdf$/i.test(blob.pathname)?'application/pdf':'text/html',
  updated:blob.uploadedAt||null,size:blob.size};
}
function createService(deps={}){
 const inventoryCall=deps.list||list;
 const sourceCall=deps.get||get;
 const masterCall=deps.readMaster||(()=>readMaster({fresh:true}));
 const discoverCall=deps.discover||discover;
 const assembleCall=deps.assembleEvidence||assembleEvidence;
 const scopes=deps.publicOnly?["public"]:SCOPES;
 const allowedPath=path=>permitted(path)&&(!deps.allowPath||deps.allowPath(path));

 async function enumerate(scope){
  if(!scopes.includes(scope))throw Error('Invalid source scope');
  let cursor,all=[],rounds=0;
  do{
   if(++rounds>100)throw Error('Document inventory pagination limit');
   const r=await inventoryCall({storeId:stores[scope](),limit:1000,...(cursor?{cursor}:{})});
   if(!r||!Array.isArray(r.blobs))throw Error('Document inventory unavailable');
   all.push(...r.blobs.filter(b=>allowedPath(b.pathname)).map(b=>metadata(b,scope)));
   cursor=r.hasMore?r.cursor:null;
   if(r.hasMore&&!cursor)throw Error('Document inventory cursor unavailable');
  }while(cursor);
  return all;
 }
 async function catalog(index){
  if(stores.public()===stores.private())throw Error('Public and Private stores must use distinct identifiers');
  // Each configured inventory is mandatory.
  const docs=(await Promise.all(scopes.map(enumerate))).flat();
  const unique=new Map(docs.map(d=>[d.id,d]));
  if(unique.size!==docs.length)throw Error('Duplicate source identifiers in catalog');
  return approval.approvedDocs(docs,index??await approval.readApprovedIndex(masterCall));
 }
 async function open(doc,{abortSignal}={}){
  if(!doc||!scopes.includes(doc.access)||doc.id!==doc.access+':'+doc.pathname||!allowedPath(doc.pathname))
   throw Error('Invalid source authorization');
  const approved=await approval.requireApprovedSource(doc,masterCall);
  const file=await sourceCall(doc.pathname,{access:doc.access,storeId:stores[doc.access](),...(abortSignal?{abortSignal}:{})},doc);
  return file&&{...file,source_signature:sourceSignature(approved)};
 }
 function scopedDocuments(ids,docs){
  const indexed=new Map(docs.map(d=>[d.id,d]));
  if(ids.some(id=>typeof id!=='string'||!(/^(?:public|private):/).test(id)||
     !allowedPath(id.slice(id.indexOf(':')+1))))throw new SourceAccessError('Invalid source ID or path');
  const selected=ids.map(id=>indexed.get(id));
  if(selected.some(d=>!d))throw new SourceAccessError('Source ID outside current authorized catalog');
  return selected;
 }
 async function locate(query,docs,limit=12,relevance,{basis,index,sourceScope}={}){
  termsOf(query);
  validateLimit(limit,MAX_QUERY_CANDIDATES);
  basis=validateBasis(basis);
  index=index??await approval.readApprovedIndex(masterCall);
  docs=docs??await catalog(index);
  const records=[...index.values()];
  const [pub,priv={candidates:[],candidates_found:0,unindexed_count:0,stale_count:0,limitations:[]}]=
   await Promise.all(scopes.map(scope=>discoverCall(query,scope,docs.filter(d=>d.access===scope),MAX_QUERY_CANDIDATES,records,relevance,basis)));
  const candidates=[...pub.candidates,...priv.candidates].sort((a,b)=>
    b.score-a.score||a.id.localeCompare(b.id));
  const pinned=sourceScope?docs.filter(doc=>!candidates.some(candidate=>candidate.id===doc.id)):[];
  for(const doc of pinned){
   candidates.push({id:doc.id,title:doc.title,pathname:doc.pathname,source_kind:'approved_master_table',
    review_status:'Approved',score:0,matching_terms:[],matching_fields:[]});
  }
  const totalFound=pub.candidates_found+priv.candidates_found+pinned.length;
  const returned=candidates.slice(0,limit);
  const missing=pub.unindexed_count+priv.unindexed_count;
  const stale=pub.stale_count+priv.stale_count;
  return governed.sanitizedDiscovery({
   query,scope:sourceScope??scopes.join('+'),discovery_method:'published_approved_sources_only',
   discovery_basis:basis,
   discovery_complete:false,source_eligibility:'PUBLISHED_APPROVED_ONLY',inventory_documents:docs.length,
   candidates_found:totalFound,candidates_returned:returned.length,
   candidates_truncated:totalFound>limit||pub.candidates_truncated||priv.candidates_truncated,
   public_candidates:pub.candidates_found+pinned.filter(doc=>doc.access==='public').length,
   private_candidates:priv.candidates_found+pinned.filter(doc=>doc.access==='private').length,
   unindexed_count:missing,stale_count:stale,
   candidates:returned,
   limitations:[...new Set([...pub.limitations,...priv.limitations,
    ...(pinned.length?['Explicitly pinned sources with sparse metadata can be examined for matching passages.']:[]),
    sourceScope?'Discovery was restricted to the requested approved source versions. Relevance ranking is lexical and semantic recall is not verified.':
    scopes.length===2?'Both source collections were examined for discovery. Relevance ranking is lexical and semantic recall is not verified.':
    'Discovery examined Public sources. Relevance ranking is lexical and semantic recall is not verified.'])]
  });
 }
 async function retrieve(args,{docs,deadline,requireRelevance=false}={}){
  const request=validateRequest(args,MAX_UNIFIED_DOCUMENTS);
  const relevance=requireRelevance?evidenceRelevance(request.query):undefined;
  docs??=await catalog();
  const selected=scopedDocuments(request.ids,docs);
  return governed.releasePackage(await assembleCall(request,selected,open,{deadline,maxDocuments:MAX_UNIFIED_DOCUMENTS,
   ...(relevance?{...MCP_ACQUISITION,relevance}:{})}));
 }
 async function verify(args){
  const request=validateRequest(args,MAX_UNIFIED_DOCUMENTS),docs=await catalog();
  const selected=scopedDocuments(request.ids,docs);
  const p=await assembleCall(request,selected,open,{...MCP_ACQUISITION,relevance:evidenceRelevance(request.query)});
  const release=governed.releasePackage(p);
  // Never forward supporting passages or direct source bodies in coverage reports.
  return {governed_mode:'EVIDENCE_ONLY',delivery_status:release.delivery_status,
   retrieval_quality:release.retrieval_quality,evidence_contract_version:1,
   requested_source_count:p.requested_source_count,inspected_source_count:p.inspected_source_count,
   source_coverage:p.source_coverage,failures:p.failures,passages_returned:p.passages_returned,
   matching_segments_found:p.matching_segments_found,relevant_passages_omitted:p.relevant_passages_omitted,
   package_truncated:p.package_truncated,verified_absence:false,evidence_sufficiency:'NOT_ASSESSED',
   limitations:release.limitations};
 }
 async function topicPass({query,mode,relevance,index,docs,sourceScope},
  {basis='mixed',exclude=new Set(),deadline=Infinity,uniqueSourceLimit=Infinity}={}){
  const started=performance.now();
  const discovery=await locate(query,docs,MAX_QUERY_CANDIDATES,relevance,{index,basis,sourceScope});
  return acquireTopicCandidates({query,mode,relevance,docs},discovery,{
   exclude,deadline,uniqueSourceLimit,discoveryElapsedMs:elapsedMs(started)
  });
 }
 async function acquireTopicCandidates({query,mode,relevance,docs},discovery,
  {exclude=new Set(),deadline,uniqueSourceLimit,parts,discoveryElapsedMs}){
  const eligible=discovery.candidates.filter(d=>!exclude.has(d.id));
  const ids=eligible.slice(0,MAX_UNIFIED_DOCUMENTS).map(d=>d.id);
  const timeLimited=ids.length>0&&!hasAcquisitionTime(deadline);
  const pass={discovery,evidence:null,selectedCount:ids.length,discoveryElapsedMs,acquisitionElapsedMs:null,
   excludedCount:discovery.candidates.length-eligible.length,timeLimited};
  if(!ids.length||timeLimited)return pass;
  const selected=scopedDocuments(ids,docs);
  const started=performance.now();
  pass.evidence=await assembleCall({query,mode,ids},selected,open,{
   ...MCP_ACQUISITION,relevance,deadline,uniqueSourceLimit,parts,stopAtDeadline:true
  });
  pass.acquisitionElapsedMs=elapsedMs(started);
  return pass;
 }
 async function multipartTopic(context,parts,deadline,strategy){
  const {query,docs,index,sourceScope}=context;
  const started=performance.now();
  const reports=await Promise.all(parts.map(part=>locate(part.query,docs,MAX_QUERY_CANDIDATES,part.relevance,{
   index,basis:'keyword',sourceScope
  })));
  const pool=interleavePartCandidates(parts,reports);
  const candidates=pool.slice(0,MAX_MULTIPART_CANDIDATES);
  const poolTruncated=reports.some(report=>report.candidates_truncated);
  const publicCount=pool.filter(candidate=>candidate.id.startsWith('public:')).length;
  const discovery={...reports[0],query,
   candidates,candidates_found:pool.length,candidates_returned:candidates.length,
   candidates_truncated:poolTruncated||candidates.length<pool.length,candidate_count_is_lower_bound:poolTruncated,
   public_candidates:publicCount,private_candidates:pool.length-publicCount,
   limitations:[...new Set(reports.flatMap(report=>report.limitations))]
  };
  const pass=await acquireTopicCandidates(context,discovery,{
   deadline,uniqueSourceLimit:MAX_TOPIC_CONTRIBUTORS,parts,discoveryElapsedMs:elapsedMs(started)
  });
  const result=releaseTopicPass(pass);
  const summary=passSummary(pass,result);
  const inspected=new Set(pass.evidence?.source_coverage.map(source=>source.id));
  const blocked=result.delivery_status==='BLOCKED';
  const analyzedParts=parts.map(({part_id,query,evidence_phrases},i)=>{
   const report=reports[i];
   const examined=report.candidates.filter(candidate=>inspected.has(candidate.id)).length;
   const coverage=blocked?undefined:pass.evidence?.part_coverage?.[i];
   const passageIds=result.evidence?.part_coverage?.[i]?.returned_passage_ids??[];
   const discoveryLimited=examined<report.candidates_found;
   let status='NO_MATCHING_PASSAGES';
   if(blocked)status='BLOCKED';
   else if(passageIds.length)status='MATCHING_PASSAGES';
   else if(coverage?.matching_passages_found)status='MATCHES_OMITTED';
   else if(discoveryLimited||summary.time_budget_limited||summary.extraction_complete===false||
      pass.evidence?.source_coverage.some(source=>source.candidate_matches_capped))status='RETRIEVAL_LIMITED';
   return {part_id,query,status,...(evidence_phrases?{evidence_phrases}:{}),
    candidates_found:report.candidates_found,ranked_candidates_inspected:examined,
    matching_passages_found:blocked?null:coverage?.matching_passages_found??0,returned_passage_ids:passageIds};
  });
  const gapId=analyzedParts.find(part=>part.status==='NO_MATCHING_PASSAGES')?.part_id??null;
  const trace={
   strategy,max_contributing_documents:MAX_TOPIC_CONTRIBUTORS,
   time_budget_ms:TIME_BUDGET_MS,keyword:summary,parts:analyzedParts,
   first_lexical_gap_part_id:gapId
  };
  if(strategy==='multipart_keyword')return {...result,search_trace:trace};
  if(!gapId||!hasAcquisitionTime(deadline))return {...result,search_trace:{...trace,
   evidence_basis:result.evidence?'keyword':null,
   theme_follow_up:blocked?'BLOCKED':gapId?'TIME_BUDGET':'NO_ELIGIBLE_GAP',theme:null}};
  const target=parts.find(part=>part.part_id===gapId);
  return followMultipartGap(context,parts,target,pass,result,trace,deadline);
 }
 async function followMultipartGap(context,parts,target,keywordPass,keywordResult,trace,deadline){
  const {query,relevance,part_id}=target;
  const exclude=new Set(keywordPass.evidence?.request.requested_document_ids??[]);
  const themePass=await topicPass({...context,query,relevance},{
   basis:'theme',exclude,deadline,uniqueSourceLimit:MAX_TOPIC_CONTRIBUTORS
  });
  let themeResult=releaseTopicPass(themePass);
  let followUp=themePass.timeLimited?'TIME_BUDGET':themeResult.delivery_status;
  if(themeResult.evidence){
   const allocation=allocateMultipartEvidence(keywordPass.evidence,themeResult.evidence,context.mode,MAX_TOPIC_CONTRIBUTORS);
   followUp=allocation.status;
   if(allocation.status==='ADDED'){
    const retainedKeyword=allocation.keyword&&governed.releasePackage(allocation.keyword);
    const retainedTheme=governed.releasePackage(allocation.theme);
    if((retainedKeyword&&!retainedKeyword.evidence)||!retainedTheme.evidence)followUp='BLOCKED';
    else{
     if(retainedKeyword)keywordResult={...keywordResult,...retainedKeyword};
     themeResult={...themeResult,...retainedTheme};
    }
   }
  }
  const supplemental=followUp==='ADDED'?themeResult.evidence:null;
  const themeIsPrimary=!keywordResult.evidence&&(!!supplemental||themeResult.delivery_status==='BLOCKED');
  const primary=themeIsPrimary?themeResult:keywordResult;
  const themeEvidence=themeIsPrimary?null:supplemental;
  const returned=[primary.evidence,themeEvidence].filter(Boolean);
  if(returned.length){
   // The follow-up can outlast the first approval snapshot. Check before releasing either package.
   const current=await approval.readApprovedIndex(masterCall);
   const ids=returned.flatMap(pack=>pack.request.requested_document_ids);
   if(scopedDocuments(ids,context.docs).some(doc=>!approval.isApproved(doc,current)))
    throw new SourceAccessError('Source approval changed during multipart retrieval');
  }
  const themeSources=new Set(supplemental?.passages.map(p=>p.id));
  const themeSummary={...passSummary(themePass,{
   ...themeResult,evidence:supplemental,delivery_status:followUp==='BLOCKED'?'BLOCKED':themeResult.delivery_status
  }),part_id,query,
   released_source_matches:themePass.discovery.candidates.filter(candidate=>themeSources.has(candidate.id))
    .map(({id,matching_fields,matching_terms})=>({id,matching_fields,matching_terms}))};
  const analyzedParts=trace.parts.map((row,i)=>{
   const relevance=parts[i].relevance;
   const matchingThemeIds=(supplemental?.passages??[]).filter(p=>supportsPassage(relevance,p.passage)).map(p=>p.passage_id);
   const passageIds=themeIsPrimary?matchingThemeIds:keywordResult.evidence?.part_coverage[i].returned_passage_ids??[];
   const themePassageIds=themeEvidence?matchingThemeIds:[];
   let status=row.status;
   if(passageIds.length||themePassageIds.length)status='MATCHING_PASSAGES';
   else if(row.part_id===part_id&&followUp==='OUTPUT_LIMIT')status='MATCHES_OMITTED';
   return {...row,keyword_status:row.status,status,
    returned_passage_ids:passageIds,theme_passage_ids:themePassageIds};
  });
  return {...primary,...(themeEvidence?{theme_evidence:themeEvidence}:{}),search_trace:{...trace,
   evidence_basis:primary.evidence?(themeIsPrimary?'theme':'keyword'):null,
   keyword:passSummary(keywordPass,keywordResult),
   theme_follow_up:followUp,theme:themeSummary,parts:analyzedParts}};
 }
 async function recheckSourceVersions(pins,docs,result){
  const current=await approval.readApprovedIndex(masterCall);
  if(docs.some(doc=>!approval.isApproved(doc,current)||current.get(doc.id).source_signature!==pins.get(doc.id).source_signature))
   throw new SourceAccessError('A pinned source is no longer approved at the requested version');
  for(const pack of [result.evidence,result.theme_evidence].filter(Boolean)){
   if(pack.source_coverage.some(source=>{
    const pin=pins.get(source.id);
    return !pin||source.source_signature!==pin.source_signature||
      (pin.original_file_sha256!==undefined&&pin.original_file_sha256!==source.original_file_sha256);
   }))throw new SourceAccessError('Evidence did not match the requested source versions');
  }
 }
 async function topic(args){
  const started=performance.now();
  const relevance=evidenceRelevance(args?.query);
  const strategy=validateTopicStrategy(args.search_strategy);
  const parts=validateTopicParts(strategy,args.query_parts);
  const pins=validateSourceVersions(args.source_versions);
  const mode=validateMode(args.mode??(strategy==='mixed'?'focused':'comprehensive'));
  const catalogStarted=performance.now();
  let index=await approval.readApprovedIndex(masterCall);
  let docs=await catalog(index),sourceScope;
  if(pins){
   docs=scopedDocuments([...pins.keys()],docs);
   if(docs.some(doc=>index.get(doc.id).source_signature!==pins.get(doc.id).source_signature))
    throw new SourceAccessError('A requested source version is outside the approved catalog');
   index=new Map(docs.map(doc=>[doc.id,index.get(doc.id)]));
   sourceScope=scopes.filter(scope=>docs.some(doc=>doc.access===scope)).join('+');
  }
  const revision=catalogRevision(sourceScope??scopes.join('+'),docs,index);
  const catalogElapsed=elapsedMs(catalogStarted);
  const context={query:args.query,mode,relevance,index,docs,sourceScope};
  const deadline=Date.now()+TIME_BUDGET_MS;
  let result;
  if(strategy==='mixed'){
   const pass=await topicPass(context,pins?{uniqueSourceLimit:MAX_UNIFIED_DOCUMENTS}:{});
   const released=releaseTopicPass(pass);
   result={...released,search_trace:{strategy,mixed:passSummary(pass,released)}};
  }else if(parts)result=await multipartTopic(context,parts,deadline,strategy);
  else result=await keywordThenTheme(context,deadline);
  if(pins)await recheckSourceVersions(pins,docs,result);
  return {...result,search_trace:{...result.search_trace,measurement:{
   version:1,catalog_revision:revision,catalog_documents:docs.length,
   catalog_elapsed_ms:catalogElapsed,hub_elapsed_ms:elapsedMs(started),packaging_mode:mode,
   limits:{
    candidates_per_query:MAX_QUERY_CANDIDATES,
    ranked_candidate_pool:parts?MAX_MULTIPART_CANDIDATES:MAX_QUERY_CANDIDATES,
    documents_per_pass:MAX_UNIFIED_DOCUMENTS,acquisition_ms:TIME_BUDGET_MS,
    contributing_documents:strategy==='mixed'?MAX_UNIFIED_DOCUMENTS:MAX_TOPIC_CONTRIBUTORS,
    output_passages:MODES[mode].max_passages,output_characters:MODES[mode].max_characters
   },
   output:outputSummary(result)
  }}};
 }
 async function keywordThenTheme(context,deadline){
  const limits={deadline,uniqueSourceLimit:MAX_TOPIC_CONTRIBUTORS};
  const keyword=await topicPass(context,{...limits,basis:'keyword'});
  const keywordResult=releaseTopicPass(keyword);
  let theme,themeResult,gap=null,followUp='NOT_NEEDED';
  if(keywordResult.delivery_status==='BLOCKED')followUp='BLOCKED';
  else if(keyword.timeLimited)followUp='TIME_BUDGET';
  else if(!keywordResult.evidence){
   gap=keyword.discovery.candidates_found?'NO_KEYWORD_PASSAGES':'NO_KEYWORD_CANDIDATES';
   if(!hasAcquisitionTime(deadline))followUp='TIME_BUDGET';
   else{
    const exclude=new Set(keyword.evidence?.request.requested_document_ids??[]);
    theme=await topicPass(context,{...limits,basis:'theme',exclude});
    themeResult=releaseTopicPass(theme);
    followUp=theme.timeLimited?'TIME_BUDGET':'ATTEMPTED';
   }
  }
  const result=theme?.evidence?themeResult:keywordResult;
  return {...result,search_trace:{
   strategy:'keyword_then_theme',observed_lexical_gap:gap,theme_follow_up:followUp,
   max_contributing_documents:MAX_TOPIC_CONTRIBUTORS,
   time_budget_ms:TIME_BUDGET_MS,
   keyword:passSummary(keyword,keywordResult),
   theme:theme?passSummary(theme,themeResult):null
  }};
 }
 async function execute(name,args={}){
  if(!governed.allowed(name))throw Error('Operation not available in governed evidence-only mode');
  if(name==='retrieve_evidence')return retrieve(args,{requireRelevance:true});
  if(name==='retrieve_topic_evidence')return topic(args);
  if(name==='verify_coverage')return verify(args);
  if(name==='discover_sources'){
   return locate(args.query,undefined,args.limit,evidenceRelevance(args.query),{basis:args.basis});
  }
  if(name==='list_documents'){
   const limit=args.limit===undefined?100:args.limit;
   validateLimit(limit,100);
   const docs=await catalog();
   const filtered=docs.filter(d=>(!args.category||d.category===args.category||
    d.pathname.startsWith(args.category+'/'))&&(!args.subfolder||d.subfolder===args.subfolder));
   return {documents:filtered.slice(0,limit).map(governed.catalogEntry),
    total:filtered.length,public_count:filtered.filter(d=>d.access==='public').length,
    private_count:filtered.filter(d=>d.access==='private').length,truncated:filtered.length>limit};
  }
  if(name==='search_documents'){
   const query=String(args.query||'').trim().toLowerCase();
   if(!query||query.length>MAX_QUERY_LENGTH)
    throw new RequestInputError('QUERY_LENGTH',`Metadata query must contain 1–${MAX_QUERY_LENGTH} characters.`);
   const limit=args.limit===undefined?20:args.limit;
   validateLimit(limit,50);
   const docs=await catalog();
   const hits=docs.filter(d=>[d.title,d.category,d.pathname,d.display_group].join(' ').toLowerCase().includes(query));
   return {documents:hits.slice(0,limit).map(governed.catalogEntry),
    total:hits.length,search_scope:'public+private_metadata',truncated:hits.length>limit};
  }
  if(name==='get_document_metadata'){
   const result=scopedDocuments([args.id],await catalog())[0];
   return {...governed.catalogEntry(result),source_signature:sourceSignature(result)};
  }
  throw Error('Unknown operation');
 }
 return {execute,catalog,locate,retrieve,topic,verify,open,scopedDocuments};
}
module.exports={createService,permitted,metadata,CATS,SCOPES,TOPIC_STRATEGIES,MAX_TOPIC_CONTRIBUTORS,
 validateTopicStrategy,validateTopicParts,validateSourceVersions};
