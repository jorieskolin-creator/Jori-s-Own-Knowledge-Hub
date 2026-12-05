'use strict';

function isPersonalPath(pathname){
 return typeof pathname==='string'&&/^06-personal(?:\/|$)/i.test(pathname);
}

const PATH=/^0[1-6]-[a-z-]+\/(?:[a-z0-9._+() -]+\/)*[^/]+\.(?:html?|pdf)$/i;
function cleanLibraryPath(value){
 if(typeof value!=='string'||value.length>1024||!PATH.test(value)||/[\\\u0000-\u001f]/.test(value))return null;
 if(value.split('/').some(part=>part==='.'||part==='..'||part.startsWith('.')))return null;
 return value;
}
function libraryDocumentHref(access,pathname){
 return '/view.html?'+new URLSearchParams({access,pathname});
}

module.exports={isPersonalPath,cleanLibraryPath,libraryDocumentHref};
