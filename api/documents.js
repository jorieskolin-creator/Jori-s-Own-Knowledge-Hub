const {list}=require('@vercel/blob');
const {send,libraryRole}=require('./_auth');
const {isGoldenStandardPath,readMaster}=require('./_master_table');
const {approvedIndex,isApproved}=require('./_approved_sources');
const {isPersonalPath}=require('./_library_access');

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

async function scan(storeId,access,role){
  const all=[];
  let cursor;
  do{
    const opts={limit:1000,storeId,...(cursor?{cursor}:{})};
    const r=await list(opts);
    all.push(...r.blobs);
    cursor=r.hasMore?r.cursor:null;
  }while(cursor);
  return all.filter(b=>isIndexedDocument(b.pathname)&&(role==='admin'||!isPersonalPath(b.pathname))).map(b=>{
    const p=b.pathname.split('/');
    const card={
      title:cleanTitle(p[p.length-1]),
      category:CATS[p[0]],
      group:p.length>2?cleanTitle(p.slice(1,-1).join(' / ')):'General',
      access,
      golden_standard:isGoldenStandardPath(b.pathname),
      updated:b.uploadedAt||null
    };
    if(role==='guest'&&access==='private'){
      return {...card,solution_folder:p[0]==='01-solutions'&&p.length>2?p[1]:null};
    }
    return {
      ...card,
      id:access+':'+b.pathname,
      pathname:b.pathname,
      url:role==='admin'&&access==='public'?b.url:null,
      size:b.size,
      origin:'blob'
    };
  });
}

module.exports=async function(req,res){
  if(req.method!=='GET')return send(res,405,{error:'Method not allowed'});
  const role=libraryRole(req);
  if(!role)return send(res,401,{error:'Library sign-in required'});
  const warnings=[];
  const topicsRequested=req.query?.topics==='1';
  const [publicScan,privateScan,publication]=await Promise.allSettled([
    scan(process.env.PUBLIC_BLOB_STORE_ID||process.env.BLOB_STORE_ID||'store_6mg9Vu2ypJJMAwV3','public',role),
    scan(process.env.PRIVATE_BLOB_STORE_ID||'store_YAAwH6FewcrImhA1','private',role),
    topicsRequested?readMaster({fresh:true}):null
  ]);
  const publicDocs=publicScan.value??[],privateDocs=privateScan.value??[];
  if(publicScan.status==='rejected'){
    warnings.push(role==='admin'?'Public storage unavailable. Check Blob project connection and credentials.':'Public documents are temporarily unavailable.');
  }
  if(privateScan.status==='rejected'){
    warnings.push(role==='admin'?'Private storage unavailable. Check the Private Blob project connection and redeploy.':'Some locked document cards are temporarily unavailable.');
  }
  let legacy=[];
  try{
    legacy=require('../catalog/public-documents.json').documents
      .filter(d=>role==='admin'||String(d.category).toLowerCase()!=='personal').map(d=>({
      id:d.id,title:d.title,
      category:({'solutions':'Solutions','frameworks':'Frameworks & Methods','presentations':'General Presentations','shared':'Shared Knowledge','random':'Random','personal':'Personal'})[d.category]||'Random',
      group:d.group||'Existing deployment',access:'public',url:d.url,updated:d.updated,origin:'legacy'
    }));
  }catch{}
  const topics=topicsRequested?{available:false,records:[]}:null;
  if(topics&&publication.status==='fulfilled'){
    try{
      const approved=approvedIndex(publication.value.table);
      const accessible=role==='admin'?[...publicDocs,...privateDocs]:publicDocs;
      topics.records=accessible.filter(doc=>isApproved(doc,approved)).map(({id})=>{
        const {key_terms,themes}=approved.get(id);
        return {id,key_terms,themes};
      });
      topics.available=true;
    }catch{
      // The library remains usable if the published topic metadata is unavailable.
    }
  }
  return send(res,200,{
    ...(topics?{topics,inventory_complete:publicScan.status==='fulfilled'&&
      (role==='guest'||privateScan.status==='fulfilled')}:{}),
    role,
    documents:[...publicDocs,...privateDocs,...legacy],
    counts:{public:publicDocs.length,private:privateDocs.length,legacy:legacy.length},
    warnings,
    checkedAt:new Date().toISOString()
  });
};
