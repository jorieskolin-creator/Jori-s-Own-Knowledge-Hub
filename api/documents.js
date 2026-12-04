const {list}=require('@vercel/blob');
const {send,libraryRole}=require('./_auth');
const {isGoldenStandardPath,readMaster}=require('./_master_table');
const {approvedIndex,isApproved}=require('./_approved_sources');
const {isPersonalPath}=require('./_library_access');
const {guestTopicCounts}=require('./_topic_counts');

const CATS={
  '01-solutions':'Solutions',
  '02-frameworks':'Frameworks & Methods',
  '03-general-presentations':'General Presentations',
  '04-shared-knowledge':'Shared Knowledge',
  '05-random':'Random',
  '06-personal':'Personal'
};
const cleanTitle=s=>s.replace(/\.(?:html?|pdf)$/i,'').replace(/[-_]+/g,' ').replace(/\s+/g,' ').trim();

// Only deliberately classified files are indexed. Root-level files and files
// outside the six designated category folders must remain invisible in the Hub.
function isIndexedDocument(pathname){
  if(typeof pathname!=='string'||!/\.(?:html?|pdf)$/i.test(pathname))return false;
  const parts=pathname.split('/');
  return parts.length>=2&&parts.every(Boolean)&&Object.hasOwn(CATS,parts[0]);
}

async function scan(storeId,access){
  const all=[];
  let cursor;
  do{
    const opts={limit:1000,storeId,...(cursor?{cursor}:{})};
    const r=await list(opts);
    all.push(...r.blobs);
    cursor=r.hasMore?r.cursor:null;
  }while(cursor);
  return all.filter(b=>isIndexedDocument(b.pathname)).map(b=>{
    const p=b.pathname.split('/');
    const card={
      title:cleanTitle(p[p.length-1]),
      category:CATS[p[0]],
      group:p.length>2?cleanTitle(p.slice(1,-1).join(' / ')):'General',
      access,
      golden_standard:isGoldenStandardPath(b.pathname),
      updated:b.uploadedAt||null
    };
    return {
      ...card,
      id:access+':'+b.pathname,
      pathname:b.pathname,
      url:access==='public'?b.url:null,
      size:b.size,
      origin:'blob'
    };
  });
}

function guestCards(documents){
  return documents.filter(doc=>!isPersonalPath(doc.pathname)).map(doc=>{
    if(doc.access==='public')return {...doc,url:null};
    const [,folder,filename]=doc.pathname.split('/');
    const {title,category,group,access,golden_standard,updated}=doc;
    return {title,category,group,access,golden_standard,updated,
      solution_folder:category==='Solutions'&&filename?folder:null};
  });
}
function countInventory(documents){
  return documents.filter(doc=>!doc.golden_standard).length;
}

module.exports=async function(req,res){
  if(req.method!=='GET')return send(res,405,{error:'Method not allowed'});
  const role=libraryRole(req);
  if(!role)return send(res,401,{error:'Library sign-in required'});
  const warnings=[];
  const topicsRequested=req.query?.topics==='1';
  const [publicScan,privateScan,publication]=await Promise.allSettled([
    scan(process.env.PUBLIC_BLOB_STORE_ID||process.env.BLOB_STORE_ID||'store_6mg9Vu2ypJJMAwV3','public'),
    scan(process.env.PRIVATE_BLOB_STORE_ID||'store_YAAwH6FewcrImhA1','private'),
    topicsRequested?readMaster({fresh:true}):null
  ]);
  const publicDocs=publicScan.value??[],privateDocs=privateScan.value??[];
  if(publicScan.status==='rejected'){
    warnings.push(role==='admin'?'Public storage unavailable. Check Blob project connection and credentials.':'Public documents are temporarily unavailable.');
  }
  if(privateScan.status==='rejected'){
    warnings.push(role==='admin'?'Private storage unavailable. Check the Private Blob project connection and redeploy.':'Some locked document cards are temporarily unavailable.');
  }
  let allLegacy=[];
  try{
    allLegacy=require('../catalog/public-documents.json').documents.map(d=>({
      id:d.id,title:d.title,
      category:({'solutions':'Solutions','frameworks':'Frameworks & Methods','presentations':'General Presentations','shared':'Shared Knowledge','random':'Random','personal':'Personal'})[String(d.category).toLowerCase()]||'Random',
      group:d.group||'Existing deployment',access:'public',url:d.url,updated:d.updated,origin:'legacy'
    }));
  }catch{}
  const guest=role==='guest';
  const visiblePublic=guest?guestCards(publicDocs):publicDocs;
  const visiblePrivate=guest?guestCards(privateDocs):privateDocs;
  const legacy=guest?allLegacy.filter(doc=>doc.category!=='Personal'):allLegacy;
  const complete=publicScan.status==='fulfilled'&&privateScan.status==='fulfilled';
  const inventory=complete?{public:countInventory(publicDocs)+countInventory(allLegacy),
    protected:countInventory(privateDocs)}:null;
  const topics=topicsRequested?{available:false,records:[]}:null;
  if(topics&&publication.status==='fulfilled'){
    try{
      const approved=approvedIndex(publication.value.table);
      const fullRecords=[...publicDocs,...privateDocs].filter(doc=>isApproved(doc,approved)).map(({id,access,pathname})=>{
        const {key_terms,themes}=approved.get(id);
        return {id,access,pathname,key_terms,themes};
      });
      const visible=guest?fullRecords.filter(doc=>doc.access==='public'&&!isPersonalPath(doc.pathname)):fullRecords;
      topics.records=visible.map(({id,key_terms,themes})=>({id,key_terms,themes}));
      if(guest&&complete)topics.full_counts=guestTopicCounts(fullRecords,visible);
      topics.available=true;
    }catch{
      // The library remains usable if the published topic metadata is unavailable.
    }
  }
  return send(res,200,{
    ...(topics?{topics,inventory_complete:complete,inventory_totals:inventory}:{}),
    role,
    documents:[...visiblePublic,...visiblePrivate,...legacy],
    counts:{public:visiblePublic.length,private:visiblePrivate.length,legacy:legacy.length},
    warnings,
    checkedAt:new Date().toISOString()
  });
};
