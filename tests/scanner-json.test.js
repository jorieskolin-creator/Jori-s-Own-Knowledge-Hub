'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {scannerJsonSegments}=require('../api/_scanner_json');
const {assembleEvidence}=require('../api/_evidence_package');
const {releasePackage}=require('../api/_governed_evidence');
const {createScannerService}=require('../api/_scanner_service');
function file(value){
 const bytes=Buffer.from(JSON.stringify(value));
 return {bytes,size:bytes.length,stream:new Blob([bytes]).stream()};
}
test('Scanner JSON selects verified company summary and retains exact source and identity',async()=>{
 const doc=file({companyName:'Example',general_summary:'The company has an established review process.',
  general_summary_verified:true,general_summary_status:'generated_verified',scan_quality:'complete',lastUpdated:'2026-12-01',
  scanner_evidence_quarantine:[{text:'Untrusted material'}]});
 const result=await scannerJsonSegments(doc,'company');
 assert.equal(result.coverage.original_file_sha256,createHash('sha256').update(doc.bytes).digest('hex'));
 assert.equal(result.segments.length,1);
 assert.equal(result.segments[0].json_pointer,'/general_summary');
 assert.equal(result.segments[0].scanner_context.company,'Example');
 assert.doesNotMatch(JSON.stringify(result),/Untrusted material/);
});
test('Scanner JSON excludes unverified, simulated and rejected foresight data',async()=>{
 const unverified=file({companyName:'Example',general_summary:'Unverified claim',general_summary_verified:false});
 assert.equal((await scannerJsonSegments(unverified,'company')).segments.length,0);
 await assert.rejects(()=>scannerJsonSegments(file({companyName:'Example',is_simulated:true}),'company'));
 const foresight=file({theme:'Automation',signals:[
  {title:'Eligible',description:'Automation is increasing.',foresight_context_eligible:true,foresight_signal_status:'active_context',source_url:'https://example.test'},
  {title:'Rejected',foresight_context_eligible:false,foresight_signal_status:'excluded'}]});
 const result=await scannerJsonSegments(foresight,'foresight');
 assert.equal(result.segments.length,2);
 assert.equal(result.segments[1].json_pointer,'/signals/0/description');
 assert.equal(result.segments[1].scanner_context.requires_company_specific_corroboration,true);
 assert.doesNotMatch(JSON.stringify(result),/Rejected/);
});
test('JSON evidence package includes pointer and blocks tampered Scanner context',async()=>{
 const data={theme:'Automation',signals:[{description:'Automation is increasing across the market.',
  foresight_context_eligible:true,foresight_signal_status:'active_context',source_url:'https://example.test'}]};
 const doc={id:'public:scanner/foresight.json',pathname:'scanner/foresight.json',title:'Automation',access:'public',scanner_kind:'foresight'};
 const pack=await assembleEvidence({query:'automation',ids:[doc.id]},[doc],async()=>file(data));
 assert.equal(releasePackage(pack).delivery_status,'RELEASED_WITH_WARNINGS');
 assert.equal(pack.source_extraction_complete,false);
 assert.equal(pack.passages[0].json_pointer,'/signals/0/description');
 pack.passages[0].scanner_context.requires_company_specific_corroboration=false;
 assert.equal(releasePackage(pack).delivery_status,'BLOCKED');
});
test('Scanner service reads the latest exact company record and releases only verified evidence',async()=>{
 const data={companyName:'Example',general_summary:'The example has an established review process.',
  general_summary_verified:true,general_summary_status:'generated_verified'};
 const size=file(data).size;
 const records=[
  {pathname:'companies/example-OLD.json',etag:'old',size,uploadedAt:'2026-01-01T00:00:00Z'},
  {pathname:'companies/example-NEW.json',etag:'new',size,uploadedAt:'2026-12-01T00:00:00Z'},
  {pathname:'companies/example_other-NEW.json',etag:'other',size,uploadedAt:'2026-12-02T00:00:00Z'}
 ];
 const opened=[];
 const service=createScannerService({store:()=> 'scanner-store',listBlob:async()=>({blobs:records}),
  getBlob:async(path,options)=>{
   assert.equal(options.storeId,'scanner-store');opened.push(path);
   return {statusCode:200,blob:{etag:'new'},...file(data)};
  }});
 const result=await service.retrieve({kind:'company',subject:'Example',query:'review'});
 assert.deepEqual(opened,['companies/example-NEW.json']);
 assert.equal(result.delivery_status,'RELEASED_WITH_WARNINGS');
 assert.equal(result.evidence.passages[0].json_pointer,'/general_summary');
 assert.equal(result.evidence.passages[0].scanner_context.record_type,'company_analysis');
 assert.equal(result.source_policy,'scanner_processed_records');
});
test('Scanner service withholds mismatched company records and detects replacement',async()=>{
 let listings=0;
 const service=createScannerService({store:()=> 'scanner-store',listBlob:async()=>({blobs:[{
  pathname:'companies/example-'+(++listings===1?'old':'new')+'.json',etag:'fixture',size:200,uploadedAt:'2026-12-01T00:00:00Z'}]}),
  getBlob:async()=>({statusCode:200,blob:{etag:'fixture'},...file({companyName:'Different',general_summary:'A review process exists.',
   general_summary_verified:true,general_summary_status:'generated_verified'})})});
 await assert.rejects(()=>service.retrieve({kind:'company',subject:'Example',query:'review'}),/changed/);
});
