'use strict';
// Unified, OAuth-scoped, evidence-only MCP. No full-document operations exist here.
const OAuth=require('./_oauth');
const {createService,TOPIC_STRATEGIES,MAX_TOPIC_CONTRIBUTORS,
 validateTopicStrategy,validateTopicParts,validateSourceVersions}=require('./_governed_unified');
const {MAX_TOPIC_PARTS,MAX_EVIDENCE_PHRASES,MAX_EVIDENCE_PHRASE_LENGTH}=require('./_topic_parts');
const governed=require('./_governed_evidence');
const {MAX_QUERY_LENGTH,MAX_QUERY_TERMS,MAX_UNIFIED_DOCUMENTS,evidenceRelevance}=require('./_content_search');
const {MODES,validateMode}=require('./_evidence_package');
const {DISCOVERY_BASES}=require('./_master_discovery');
const {RequestInputError,SourceAccessError}=require('./_request_errors');
const {createScannerService}=require('./_scanner_service');
const {foresightSearch,PRECEDENCE}=require('./_foresight_search');
const VERSION='2025-03-26';
const READ_ONLY={readOnlyHint:true};
const SECURITY=[{type:'oauth2',scopes:['documents:read']}];
const ID={type:'string',minLength:8,maxLength:1150};
const QUERY_GUIDANCE=`Use a concise query of 2–${MAX_QUERY_LENGTH} characters with at most ${MAX_QUERY_TERMS} distinct searchable terms.`;
const QUERY={type:'string',minLength:2,maxLength:MAX_QUERY_LENGTH,description:QUERY_GUIDANCE};
const IDS={type:'array',items:ID,minItems:1,maxItems:MAX_UNIFIED_DOCUMENTS,uniqueItems:true};
const MODE={type:'string',enum:Object.keys(MODES)};
const SHA256={type:'string',pattern:'^[a-f0-9]{64}$'};
const STRUCTURED_PART={type:'object',additionalProperties:false,required:['query','evidence_phrases'],
 properties:{query:QUERY,evidence_phrases:{type:'array',minItems:1,maxItems:MAX_EVIDENCE_PHRASES,uniqueItems:true,
  items:{type:'string',minLength:3,maxLength:MAX_EVIDENCE_PHRASE_LENGTH},
  description:'List alternative phrases identifying the evidence this part needs. A passage must contain at least one, in addition to its query-term overlap.'}}};
const SOURCE_VERSIONS={type:'array',minItems:1,maxItems:MAX_UNIFIED_DOCUMENTS,uniqueItems:true,
 description:'Restrict discovery and evidence to these exact Approved Hub sources. Get the source signature from get_document_metadata. Supply the original file SHA-256 if known. Omit for unrestricted governed discovery. Scanner Foresight is excluded when pins are supplied.',
 items:{type:'object',additionalProperties:false,required:['id','source_signature'],
  properties:{id:ID,source_signature:SHA256,original_file_sha256:SHA256}}};
const SUPPORT_GUIDANCE=' Use only relevant released passages as evidence. If they cannot support an answer, report the gap without guessing.';
function tool(name,description,properties={},required=[]){
 return {name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},
  annotations:READ_ONLY,securitySchemes:SECURITY};
}
const TOOLS=[
 tool('list_documents','List only Approved documents from the last published Master Table across Public and Private stores. No raw URLs or document bodies.',
  {category:{type:'string'},subfolder:{type:'string'},limit:{type:'integer',minimum:1,maximum:100}}),
 tool('search_documents','Search metadata for Approved documents only; metadata is not evidence.',
  {query:{type:'string',minLength:1,maxLength:MAX_QUERY_LENGTH},limit:{type:'integer',minimum:1,maximum:50}},['query']),
 tool('get_document_metadata','Retrieve metadata and the current approved source signature for an Approved Public or Private source ID.',
  {id:ID},['id']),
 tool('discover_sources','Rank Approved Hub documents and report matching Scanner Foresight signals separately. '+QUERY_GUIDANCE,
  {query:QUERY,limit:{type:'integer',minimum:1,maximum:30},
   basis:{type:'string',enum:DISCOVERY_BASES,description:'Hub metadata matching: mixed (default), keyword (title, key terms and summary), or theme (published themes only). Results are discovery hints.'}},['query']),
 tool('retrieve_evidence',`Acquire bounded Evidence Packages from 1–${MAX_UNIFIED_DOCUMENTS} Approved Public/Private IDs. `+QUERY_GUIDANCE+SUPPORT_GUIDANCE,
  {query:QUERY,ids:IDS,mode:MODE},['query','ids']),
 tool('retrieve_topic_evidence',`Examine up to ${MAX_UNIFIED_DOCUMENTS} eligible, matching Approved Hub documents per pass. Scanner Foresight evidence is returned separately in foresight.evidence_packages. Follow the reported Tier 1 source precedence. `+QUERY_GUIDANCE+SUPPORT_GUIDANCE,
  {query:QUERY,mode:MODE,search_strategy:{type:'string',enum:TOPIC_STRATEGIES,
   description:`Use keyword_then_theme for one focused query. Use multipart_keyword to measure keyword coverage of supplied parts, or multipart_keyword_then_theme to also search themes once for the first eligible lexical gap. Cite released passages in evidence and, when present, theme_evidence. Passage IDs are local to each package. At most ${MAX_TOPIC_CONTRIBUTORS} distinct Hub documents contribute across both packages. Omit for mixed discovery.`},
   query_parts:{type:'array',minItems:2,maxItems:MAX_TOPIC_PARTS,uniqueItems:true,items:{oneOf:[QUERY,STRUCTURED_PART]},
    description:'For a multipart strategy, give each material part in priority order. Use evidence_phrases for the kind of support needed, such as a measured result or a specific safeguard. A string-only part uses lexical coverage.'},
   source_versions:SOURCE_VERSIONS},['query']),
 tool('verify_coverage',`Recheck deterministic integrity for 1–${MAX_UNIFIED_DOCUMENTS} Approved Public/Private sources and return coverage diagnostics. `+QUERY_GUIDANCE,
  {query:QUERY,ids:IDS,mode:MODE},['query','ids']),
 tool('retrieve_scanner_evidence','Retrieve processed Scanner company or foresight records as governed evidence. Company requires an exact company name. Foresight requires the theme slug. Foresight is general context, not company-specific evidence. '+QUERY_GUIDANCE,
  {query:QUERY,kind:{type:'string',enum:['company','foresight']},subject:{type:'string',minLength:1,maxLength:200},mode:MODE},['query','kind','subject'])
];
function send(res,status,value){
 res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');
 res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
 res.end(JSON.stringify(value));
}
function rpc(id,value){return {jsonrpc:'2.0',id,...value};}
function result(value){return {isError:false,structuredContent:value,content:[{type:'text',text:JSON.stringify(value)}]};}
function fail(message){return {isError:true,content:[{type:'text',text:message}]};}
async function handleUnified(req,res,{service,scanner,foresight}){
 res.setHeader('Cache-Control','no-store');
 if(req.method==='OPTIONS'){res.statusCode=204;return res.end();}
 if(req.method!=='POST')return send(res,405,{error:'MCP requests must use POST'});
 if(Number(req.headers?.['content-length']||0)>65536)return send(res,413,{error:'Request too large'});
 const data=typeof req.body==='object'?req.body:(()=>{try{return JSON.parse(req.body||'{}')}catch{return null}})();
 if(!data||Array.isArray(data)||typeof data!=='object')return send(res,400,{error:'Invalid JSON-RPC payload'});
 if(data.method==='notifications/initialized'){res.statusCode=202;return res.end();}
 if(data.jsonrpc!=='2.0'||!Object.prototype.hasOwnProperty.call(data,'id'))return send(res,400,{error:'Invalid JSON-RPC envelope'});
 const id=data.id;
 if(data.method==='initialize')return send(res,200,rpc(id,{result:{protocolVersion:VERSION,
  capabilities:{tools:{listChanged:false}},
  serverInfo:{name:'jori-knowledge-hub-governed-unified',version:'1.0.0'}}}));
 if(data.method==='ping')return send(res,200,rpc(id,{result:{}}));
 if(data.method==='tools/list')return send(res,200,rpc(id,{result:{tools:TOOLS}}));
 if(data.method!=='tools/call')return send(res,200,rpc(id,{error:{code:-32601,message:'Method not found'}}));
 if(!OAuth.authorized(req,OAuth.UNIFIED_RESOURCE)){
  const url=OAuth.BASE+'/.well-known/oauth-protected-resource/api/mcp-governed-unified';
  const challenge='Bearer resource_metadata="'+url+'", error="invalid_token", error_description="Authorize unified governed Knowledge Hub evidence"';
  res.setHeader('WWW-Authenticate',challenge);
  return send(res,200,rpc(id,{result:{isError:true,content:[{type:'text',text:'Authorization required'}],
   _meta:{'mcp/www_authenticate':[challenge]}}}));
 }
 if(!data.params||typeof data.params.name!=='string')
  return send(res,200,rpc(id,{error:{code:-32602,message:'Invalid tool parameters'}}));
 const name=data.params.name;
 if(!governed.allowed(name)&&name!=='retrieve_scanner_evidence')return send(res,200,rpc(id,{result:fail('Operation not available in governed evidence-only mode')}));
 try{
  const args=data.params.arguments??{};
  if(typeof args!=='object'||Array.isArray(args))
   throw new RequestInputError('ARGUMENTS_TYPE','Tool arguments must be a JSON object.');
  let value;
  if(name==='retrieve_scanner_evidence')value=await scanner.retrieve(args);
  else if(name==='retrieve_topic_evidence'||name==='discover_sources'){
   const relevance=evidenceRelevance(args.query);
   const withEvidence=name==='retrieve_topic_evidence';
   let hub,signals;
   if(withEvidence){
    validateMode(args.mode);
    const strategy=validateTopicStrategy(args.search_strategy);
    validateTopicParts(strategy,args.query_parts);
    if(validateSourceVersions(args.source_versions))hub=await service.execute(name,args);
    else [hub,signals]=await Promise.all([service.execute(name,args),foresight.search(args.query,{withEvidence:true,relevance})]);
   }else{
    hub=await service.execute(name,args);
    signals=await foresight.search(args.query,{relevance});
   }
   value=hub;
   if(signals){
    const {status,matches,records}=signals;
    value={...hub,foresight:{status,tier:1,matches,conflict_preference:'approved_knowledge_hub',precedence:PRECEDENCE,
     ...(withEvidence?{evidence_packages:hub.delivery_status==='BLOCKED'?[]:records.map(record=>record.result.evidence)}:{})}};
   }
  }else value=await service.execute(name,args);
  return send(res,200,rpc(id,{result:result(value)}));
 }catch(e){
  if(e instanceof RequestInputError){
   const message='Invalid tool arguments: '+e.message;
   return send(res,200,rpc(id,{result:{...fail(message),
    structuredContent:{error_code:'INVALID_ARGUMENT',reason:e.reason,message}}}));
  }
  // Source access denials and unexpected errors never expose source or provider details.
  const message=e instanceof SourceAccessError?
   'Invalid or unauthorized request to governed evidence service':'Governed evidence acquisition unavailable or incomplete';
  return send(res,200,rpc(id,{result:fail(message)}));
 }
}
function createHandler({service=createService(),scanner=createScannerService(),foresight=foresightSearch}={}){
 return (req,res)=>handleUnified(req,res,{service,scanner,foresight});
}
module.exports=createHandler();
module.exports.createHandler=createHandler;
module.exports.TOOLS=TOOLS;
