'use strict';

function createLibraryTopicMap(root,onFilter){
 const $=id=>root.querySelector('#'+id);
 const columns={theme:$('themes'),keyword:$('keywords')};
 const headings={theme:$('theme-heading'),keyword:$('keyword-heading')};
 const canvas=$('connections'),network=$('network'),disclosure=$('map-disclosure');
 const browser=matchMedia('(max-width:740px)');
 let records=[],ranked={theme:[],keyword:[]},selection,applied=false,available,fullCounts;
 let animation;
 const other=type=>type==='theme'?'keyword':'theme';
 const labels={theme:'Themes',keyword:'Keywords'};
 const fields={theme:'themes',keyword:'key_terms'};
 function terms(value){
  const found=new Map();
  if(Array.isArray(value))for(const raw of value){
   if(typeof raw!=='string')continue;
   const label=raw.normalize('NFKC').trim().replace(/\s+/gu,' ');
   const key=label.toLowerCase();
   if(key&&!found.has(key))found.set(key,label);
  }
  return found;
 }
 function rank(items,type,scopeCounts){
  const counts=new Map();
  for(const record of items)for(const [key,label] of record[type]){
   if(!counts.has(key))counts.set(key,{type,key,label,count:0});
   counts.get(key).count++;
  }
  for(const item of counts.values()){
   if(scopeCounts&&Object.hasOwn(scopeCounts,item.key))item.count=scopeCounts[item.key];
  }
  return [...counts.values()].sort((a,b)=>b.count-a.count||a.label.localeCompare(b.label));
 }
 function matches(){
  return selection?records.filter(record=>record[selection.type].has(selection.key)):[];
 }
 function filterIds(){
  return applied?new Set(matches().map(record=>record.id)):null;
 }
 function node(topic,selected){
  const button=document.createElement('button');
  button.type='button';button.className=topic.type+' node';
  button.title=topic.label;button.dataset.count=topic.count;
  button.setAttribute('aria-label',topic.label+', '+topic.count+' document'+(topic.count===1?'':'s'));
  button.setAttribute('aria-pressed',String(selected));
  const label=document.createElement('span'),count=document.createElement('span');
  label.className='node-text';label.textContent=topic.label;
  count.className='node-count';count.textContent=topic.count;
  button.append(label,count);
  button.onclick=()=>{
   selection=topic;applied=true;
   onFilter(filterIds(),topic.label);render(true);
  };
  return button;
 }
 function render(focusSelected=false){
  const type=selection?.type,relatedType=type&&other(type);
  let connectionCounts;
  if(fullCounts&&selection){
   const links=fullCounts.pairs;
   connectionCounts=type==='theme'?(Object.hasOwn(links,selection.key)?links[selection.key]:null):
    Object.fromEntries(Object.entries(links).filter(([,words])=>Object.hasOwn(words,selection.key))
     .map(([theme,words])=>[theme,words[selection.key]]));
  }
  const related=relatedType?rank(matches(),relatedType,connectionCounts).slice(0,5):[];
  for(const [kind,list] of Object.entries(columns)){
   const connected=kind===relatedType;
   headings[kind].textContent=(connected?'Connected ':'')+(connected?labels[kind].toLowerCase():labels[kind]);
   const options=connected?related:ranked[kind];
   list.replaceChildren(...options.map(topic=>node(topic,kind===type&&topic.key===selection.key)));
   list.scrollTop=0;
   if(focusSelected&&kind===type){
    const button=list.querySelector('[aria-pressed=true]');
    if(button){
     const overflow=button.getBoundingClientRect().bottom-list.getBoundingClientRect().bottom;
     if(overflow>0)list.scrollTop+=overflow;
     button.focus({preventScroll:true});
    }
   }
  }
  disclosure.hidden=!(ranked.theme.length||ranked.keyword.length);
  $('clean-map').disabled=available!==true;
  $('topicStatus').textContent=available===undefined?'Loading published topics…':
   !available?'Published topics are temporarily unavailable.':
   disclosure.hidden?'No published topics are available for the documents you can open.':'';
  $('map-note').textContent=fullCounts?
   'Counts cover published Tier 1 documents across the Hub. Topics and connections reflect your access.':
   'Line thickness shows how many documents share the theme and keyword. Topics come from published Tier 1 metadata.';
  scheduleDrawing();
 }
 function draw(){
  if(!network.offsetWidth)return;
  const rect=network.getBoundingClientRect(),ratio=window.devicePixelRatio||1;
  canvas.width=rect.width*ratio;canvas.height=rect.height*ratio;
  if(!selection)return;
  const fromThemes=selection.type==='theme';
  const rankedList=columns[selection.type],related=columns[other(selection.type)];
  const selectedNode=rankedList.querySelector('[aria-pressed=true]');
  if(!selectedNode)return;
  const ctx=canvas.getContext('2d');ctx.scale(ratio,ratio);
  const anchor=selectedNode.getBoundingClientRect(),viewport=rankedList.getBoundingClientRect();
  const center=anchor.top+anchor.height/2;
  if(center<viewport.top||center>viewport.bottom)return;
  const x1=(fromThemes?anchor.right:anchor.left)-rect.left,y1=center-rect.top;
  for(const button of related.children){
   const next=button.getBoundingClientRect(),weight=Number(button.dataset.count);
   const x2=(fromThemes?next.left:next.right)-rect.left,y2=next.top+next.height/2-rect.top;
   const mid=(x1+x2)/2;
   ctx.strokeStyle='#458f79a6';
   ctx.lineWidth=1+Math.min(weight,8)*.55;ctx.beginPath();ctx.moveTo(x1,y1);
   ctx.bezierCurveTo(mid,y1,mid,y2,x2,y2);ctx.stroke();
  }
 }
 function scheduleDrawing(){
  cancelAnimationFrame(animation);
  animation=requestAnimationFrame(draw);
 }
 function adapt(){disclosure.open=!browser.matches;scheduleDrawing()}
 $('clean-map').onclick=()=>{
  selection=null;applied=false;
  onFilter(null);render();
 };
 for(const list of Object.values(columns))list.addEventListener('scroll',scheduleDrawing,{passive:true});
 disclosure.addEventListener('toggle',scheduleDrawing);
 browser.addEventListener('change',adapt);
 new ResizeObserver(scheduleDrawing).observe(network);
 const guide=document.getElementById('guide'),smallLayout=matchMedia('(max-width:1180px)');
 const adaptGuide=()=>{guide.open=!smallLayout.matches};
 smallLayout.addEventListener('change',adaptGuide);
 adapt();adaptGuide();render();
 return {
  update(data){
   available=data?.available===true;
   records=available?(data.records||[]).map(row=>({id:row.id,
    theme:terms(row[fields.theme]),keyword:terms(row[fields.keyword])})):[];
   fullCounts=data?.full_counts;
   ranked={theme:rank(records,'theme',fullCounts?.theme),keyword:rank(records,'keyword',fullCounts?.keyword)};
   if(selection===undefined)selection=ranked.theme[0];
   else if(selection&&!ranked[selection.type].some(topic=>topic.key===selection.key)){
    selection=null;applied=false;
   }
   render();return filterIds();
  },
  stopFiltering(){
   if(applied){selection=null;applied=false;render()}
  },
  reset(){
   records=[];ranked={theme:[],keyword:[]};selection=undefined;applied=false;available=undefined;fullCounts=undefined;
   render();
  }
 };
}
