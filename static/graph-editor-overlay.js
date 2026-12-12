(function(root){
'use strict';
const uiText=(source,english)=>root.DMateI18n?.t?.(source,english)??source;
const NS='http://www.w3.org/2000/svg',clamp=x=>Math.max(0,Math.min(1,x)),unit=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1;
const E=(d,t,a={})=>{const n=d.createElementNS(NS,t);for(const [k,v] of Object.entries(a))n.setAttribute(k,String(v));return n;};
function nearestRegionBoundary(points,anchor,metric){
 let nearest=null;
 const [sx,sy]=metric,x=anchor[0]*sx,y=anchor[1]*sy;
 for(let i=0;i<points.length;i++){
  const a=points[i],b=points[(i+1)%points.length],dx=(b[0]-a[0])*sx,dy=(b[1]-a[1])*sy,length=dx*dx+dy*dy;
  const t=length?Math.max(0,Math.min(1,((x-a[0]*sx)*dx+(y-a[1]*sy)*dy)/length)):0;
  const point=[a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])],distance=Math.hypot(x-point[0]*sx,y-point[1]*sy);
  if(!nearest||distance<nearest.distance)nearest={point,distance,index:i,t};
 }
 return nearest;
}
function mount(host,o){
 const d=host.ownerDocument,s=o.state||{mode:'select',zoom:100,visible:true,start:null};
 s.polygonDraft ||= [];
 if(o.drawingOnly){s.visible=true;if(!['select','vertex','edge'].includes(s.mode))s.mode='select';}
 s.originalVisible = s.originalVisible !== false;
 s.originalOpacity = Number.isFinite(s.originalOpacity)
   ? Math.max(0,Math.min(1,s.originalOpacity)) : 1;
 let w=1000,h=o.blankCanvas?700:1000,active=null,ghost=null,base=null,scanSequence=0,resizeFrame=null;
 const paintedEdges=new Map();
 let sampleCanvas=d.createElement('canvas'),sampleCtx=null,loaded=false,autoFitted=false;
 const pointers=new Map();
 const world={left:0,top:0,right:1,bottom:1};
 // Cameras belong to each drawing page or source image and responsive layout,
 // independently from its semantic graph or recognized regions.
 const viewState=o.drawingOnly||o.scanOnly?(o.viewState&&typeof o.viewState==='object'&&!Array.isArray(o.viewState)?o.viewState:{}):null;
 const mobileView=d.defaultView.matchMedia('(max-width:760px)');
 let cameraMode=mobileView.matches?'mobile':'desktop',cameraSize=null,cameraRestoring=false,cameraFrame=0,cameraFitPending=false,pendingFitFrame=0;
 const finite=x=>typeof x==='number'&&Number.isFinite(x);
 const layoutWorld=()=>{
  if(!scroll.clientWidth)return;
  const controlsHeight=viewControls.offsetHeight;
  palette.style.top=(controlsHeight+12)+'px';
  root.closest('.dge-workspace,.dge-text-workspace')?.style.setProperty('--dge-viewbar-height',controlsHeight+'px');
  const scale=Math.max(1,scroll.clientWidth)*(s.zoom||100)/100;
  world.right=Math.max(world.right,world.left+Math.max(1,scroll.clientWidth)/scale);
  world.bottom=Math.max(world.bottom,world.top+Math.max(1,scroll.clientHeight)/(scale*h/w));
  stage.style.width=(world.right-world.left)*scale+'px';
  stage.style.height=(world.bottom-world.top)*scale*h/w+'px';
  image.style.position='absolute';image.style.width=scale+'px';
  image.style.left=-world.left*scale+'px';image.style.top=-world.top*scale*h/w+'px';
  svg.setAttribute('viewBox',[world.left*w,world.top*h,(world.right-world.left)*w,(world.bottom-world.top)*h].join(' '));
 };
 const expandWorld=(x,y)=>{
  const oldLeft=world.left,oldTop=world.top;
  if(x<world.left)world.left=Math.floor(x)-1;if(x>world.right)world.right=Math.ceil(x)+1;
  if(y<world.top)world.top=Math.floor(y)-1;if(y>world.bottom)world.bottom=Math.ceil(y)+1;
  layoutWorld();
  const scale=Math.max(1,scroll.clientWidth)*(s.zoom||100)/100;
  const shift=[(oldLeft-world.left)*scale,(oldTop-world.top)*scale*h/w];
  scroll.scrollLeft+=shift[0];scroll.scrollTop+=shift[1];
  return shift;
 };
 const regionPoint=p=>p.map(clamp);
 const previewRegion=points=>o.previewRegion?.(points);
 const root=d.createElement('section'),bar=d.createElement('div'),scroll=d.createElement('div'),stage=d.createElement('div'),image=d.createElement('img'),svg=E(d,'svg',{viewBox:'0 0 1000 1000',role:'group','aria-label':'图形原图描绘层'}),status=d.createElement('span');
 root.className='dge-overlay';root.dataset.geometryReady='false';svg.setAttribute('aria-busy','true');bar.className='dge-overlay-tools';scroll.className='dge-overlay-viewport';stage.className='dge-overlay-stage';image.className='dge-overlay-image';image.alt='原图';svg.classList.add('dge-overlay-svg');status.className='dge-overlay-status';
 if(o.scanOnly){root.classList.add('dge-scan-only');svg.setAttribute('aria-label','原图框选层');}
 const palette=d.createElement(o.drawingOnly?'details':'section');palette.className='dge-tool-palette';
 if(o.drawingOnly){palette.open=s.toolsOpen!==false;palette.addEventListener('toggle',()=>{s.toolsOpen=palette.open;});}
 if(o.textOnly)svg.setAttribute('aria-label','文字框选层');
 const paletteTitle=d.createElement(o.drawingOnly?'summary':'h3');paletteTitle.textContent=o.scanOnly?'框选':o.textOnly?'文字工具':'绘图工具';palette.append(paletteTitle,bar);
 const viewControls=d.createElement('div');viewControls.className='dge-view-controls';viewControls.setAttribute('aria-label','视图控制');
 if(!o.blankCanvas)stage.append(image);
 stage.append(svg);scroll.append(stage);root.append(viewControls,palette,scroll);host.append(root);
 const button=(label,key,fn,parent=bar)=>{const b=d.createElement('button');b.type='button';b.textContent=label;b.dataset.overlayTool=key;b.addEventListener('click',event=>{event.stopPropagation();if(!o.disabled?.()){fn();rememberCamera();}});parent.append(b);return b;};
 for(const [key,label] of (o.scanOnly?[['select','选择 / 平移'],['bounds','图形框选'],['text_rect','文字框选']]:o.textOnly?[['select','选择 / 移动'],['text_rect','框选文字']]:o.drawingOnly?[['select','选择 / 移动'],['vertex','添加顶点'],['edge','添加边']]:[['select','选择 / 移动'],['vertex','添加顶点'],['edge','添加边'],['bounds','框选图形']])){
  button(label,key,()=>{s.mode=o.scanOnly&&s.irregular?(key==='bounds'?'graph_poly':key==='text_rect'?'text_poly':key):key;s.start=null;o.clearSelection?.();draw();});
 }
 const regionMode=d.createElement('select');
 regionMode.setAttribute('aria-label','选区方式');
 for(const [key,label] of (o.scanOnly?[['','矩形框选'],['irregular','不规则框选']]:[['','框选方式'],o.textOnly?['text_poly','不规则框选']:['graph_poly','不规则框选']])){
   const item=d.createElement('option');item.value=key;item.textContent=label;regionMode.append(item);
 }
 regionMode.addEventListener('change',()=>{
   if(o.disabled?.())return;
   if(o.scanOnly){s.irregular=regionMode.value==='irregular';const text=['text_rect','text_poly'].includes(s.mode);s.mode=text?(s.irregular?'text_poly':'text_rect'):(s.irregular?'graph_poly':'bounds');}
   else s.mode=regionMode.value||'select';s.start=null;s.polygonDraft=[];o.clearSelection?.();draw();
 });
 if(!o.drawingOnly)bar.append(regionMode);
 const commitRegion=(points,polygon)=>{
   let id;
   change(()=>{id=o.createRegion?.(points,polygon);},'region');
   if(id)void scanFigureType(points,id);
 };
 // Each independently segmented graph receives its own direction and weight
 // from OCR + visual edge evidence. Do not override this with toolbar labels.
 // Edge-level corrections in the advanced editor remain available.
 const visible=o.textOnly||o.scanOnly||o.drawingOnly?null:button('隐藏描绘','visibility',()=>{s.visible=!s.visible;draw();},viewControls);
 // A drawing should remain usable at its smallest camera setting. Scanned
 // source images can be arbitrarily tall, so retain their wider fit range.
 const MIN_ZOOM=o.drawingOnly?25:.01,MAX_ZOOM=400;
 const boundedZoom=x=>Math.max(MIN_ZOOM,Math.min(MAX_ZOOM,Math.round((Number.isFinite(x)?x:100)*100)/100));
 const updateZoomControls=()=>{
  value.textContent=s.zoom+'%';
  for(const [control,atLimit]of [[zoomOut,s.zoom<=MIN_ZOOM],[zoomIn,s.zoom>=MAX_ZOOM]]){
   control.disabled=Boolean(o.disabled?.()||atLimit);
   control.setAttribute('aria-disabled',String(control.disabled));
  }
 };
 const zoom=x=>{
   const previous=Number.isFinite(s.zoom)&&s.zoom>0?s.zoom:100;
   const cx=scroll.scrollLeft+scroll.clientWidth/2,cy=scroll.scrollTop+scroll.clientHeight/2;
   s.zoom=boundedZoom(x);
   layoutWorld();updateZoomControls();
   const ratio=s.zoom/previous;
   scroll.scrollLeft=cx*ratio-scroll.clientWidth/2;
   scroll.scrollTop=cy*ratio-scroll.clientHeight/2;
 };
 // Fit keeps the complete image visible inside the viewport.
 const fitImage=(fitDrawing=o.drawingOnly)=>{
   if(!loaded||scroll.clientWidth<=0||scroll.clientHeight<=0)return;
   if(fitDrawing&&fitGraph())return;
   if(fitDrawing||o.scanOnly)Object.assign(world,{left:0,top:0,right:1,bottom:1});
   autoFitted=true;
   const viewportWidth=Math.max(1,scroll.clientWidth);
   const viewportHeight=Math.max(1,scroll.clientHeight);
   const originalHeightAt100=viewportWidth*h/Math.max(1,w);
   // Image review fills the frame width; tall images remain draggable in the clipped viewport.
   zoom(Math.min(100,(viewportHeight-4)/Math.max(1,originalHeightAt100)*100));
   const scale=viewportWidth*s.zoom/100;
   const padX=Math.max(0,(viewportWidth/scale-1)/2);
   const padY=Math.max(0,(viewportHeight/(scale*h/w)-1)/2);
   world.left=Math.min(world.left,-padX);world.top=Math.min(world.top,-padY);
   world.right=Math.max(world.right,1+padX);world.bottom=Math.max(world.bottom,1+padY);
   layoutWorld();
   scroll.scrollLeft=(.5-world.left)*scale-viewportWidth/2;
   scroll.scrollTop=(.5-world.top)*scale*h/w-viewportHeight/2;
 };
 const zoomOut=button('－','zoom-out',()=>{zoom(s.zoom/1.25);draw();},viewControls);
 zoomOut.title='缩小';zoomOut.setAttribute('aria-label',zoomOut.title);
 const value=d.createElement('span');value.className='dge-overlay-zoom';viewControls.append(value);
 const zoomIn=button('＋','zoom-in',()=>{zoom(s.zoom*1.25);draw();},viewControls);
 zoomIn.title='放大';zoomIn.setAttribute('aria-label',zoomIn.title);
 button('适应','zoom-fit',()=>fitView(),viewControls);
 // Hide the source photo independently from the drawing layer.
 // visibility:hidden preserves its dimensions and all source coordinates.
 const syncOriginal=()=>{
  image.style.visibility=s.originalVisible?'visible':'hidden';
  image.style.opacity=String(s.originalOpacity);
  originalButton.textContent=s.originalVisible?'隐藏原图':'显示原图';
 };
 const originalButton=button(s.originalVisible?'隐藏原图':'显示原图','original-visibility',()=>{
  s.originalVisible=!s.originalVisible;syncOriginal();draw();
 },viewControls);
 const opacityControl=d.createElement('label');opacityControl.className='dge-overlay-opacity-control';
 const opacityTitle=d.createElement('span');opacityTitle.textContent='原图透明度';
 const opacityRange=d.createElement('input');opacityRange.type='range';
 opacityRange.min='0';opacityRange.max='100';opacityRange.step='1';
 opacityRange.value=String(Math.round(s.originalOpacity*100));
 opacityRange.setAttribute('aria-label','原图透明度');
 const opacityValue=d.createElement('output');opacityValue.className='dge-overlay-opacity-value';
 opacityValue.textContent=opacityRange.value+'%';
 opacityRange.addEventListener('input',()=>{
  s.originalOpacity=Math.max(0,Math.min(1,Number(opacityRange.value)/100));
  opacityValue.textContent=opacityRange.value+'%';
  image.style.opacity=String(s.originalOpacity);draw();
 });
 opacityControl.append(opacityTitle,opacityRange,opacityValue);viewControls.append(opacityControl);
 if(o.drawingOnly){originalButton.remove();opacityControl.remove();image.alt='空白画板';}
 if(o.scanOnly){originalButton.remove();opacityControl.remove();s.originalVisible=true;s.originalOpacity=1;}
 syncOriginal();
 if(o.textOnly)button('清空文字框','clear-text-region',()=>{s.textRegion=null;s.polygonDraft=[];o.selectionChanged?.(null);draw();});
 bar.append(status); // Actionable feedback appears with the tools, never below the photo.
 if(o.scanOnly){status.classList.add('dgs-source-status');status.setAttribute('role','status');}
 const change=(fn,kind)=>{try{fn();o.changed?.(kind);draw();}catch(e){status.textContent=e?.message||'修改失败';}};
 async function scanFigureType(polygon,graphId){
  if(typeof o.recognizeGraphType!=='function')return;
  const sequence=++scanSequence;
  status.textContent='正在快速判断箭头与权值…';draw();
  try{
   const result=await o.recognizeGraphType(polygon.map(p=>[...p]),graphId);
   if(sequence!==scanSequence)return;
   if(result?.stale){status.textContent='图形选区已更改，忽略旧的扫描结果';return;}
   const directed=result?.directed===true?'有向':result?.directed===false?'无向':'方向待核对';
   const weighted=result?.weighted===true?'带权':result?.weighted===false?'无权':'权值待核对';
   status.textContent=(result?.recognition_status==='complete'?'识别完成：':'扫描完成：')+directed+' · '+weighted;
   if(result?.warning)status.textContent+='；'+result.warning;
  }catch(error){
   if(sequence===scanSequence)status.textContent=error?.message||'4秒内未能确定图类型，可手动核对';
  }finally{if(sequence===scanSequence)draw();}
 }
 const buildSampler=()=>{
  sampleCtx=null;
  try{
   const ratio=Math.min(1,1400/Math.max(1,w,h));
   sampleCanvas.width=Math.max(1,Math.round(w*ratio));
   sampleCanvas.height=Math.max(1,Math.round(h*ratio));
   sampleCtx=sampleCanvas.getContext('2d',{willReadFrequently:true});
   sampleCtx.drawImage(image,0,0,sampleCanvas.width,sampleCanvas.height);
   // A cross-origin source may taint the canvas. Detect once and fall back safely.
   sampleCtx.getImageData(0,0,1,1);
  }catch(_){sampleCtx=null;}
 };
 const pixelLuminance=pixel=>{
  const alpha=pixel[3]/255*s.originalOpacity;
  const channels=[0,1,2].map(i=>(pixel[i]*alpha+255*(1-alpha))/255);
  const linear=v=>v<=.04045?v/12.92:Math.pow((v+.055)/1.055,2.4);
  return .2126*linear(channels[0])+.7152*linear(channels[1])+.0722*linear(channels[2]);
 };
 const localLuminance=point=>{
  if(!s.originalVisible||!unit(point?.[0])||!unit(point?.[1]))return 1;
  if(!sampleCtx||!Array.isArray(point)||point.length!==2)return null;
  const x=Math.round(clamp(point[0])*Math.max(0,sampleCanvas.width-1));
  const y=Math.round(clamp(point[1])*Math.max(0,sampleCanvas.height-1));
  try{
   const x0=Math.max(0,x-1),y0=Math.max(0,y-1);
   const x1=Math.min(sampleCanvas.width,x+2),y1=Math.min(sampleCanvas.height,y+2);
   const data=sampleCtx.getImageData(x0,y0,x1-x0,y1-y0).data,values=[];
   for(let i=0;i<data.length;i+=4)values.push(pixelLuminance(data.subarray(i,i+4)));
   values.sort((a,b)=>a-b);
   const median=values[Math.floor(values.length/2)]??.5;
   const center=pixelLuminance(sampleCtx.getImageData(x,y,1,1).data);
   // Centre sampling catches thin strokes/shadows; median suppresses local noise.
   return Math.max(0,Math.min(1,center*.72+median*.28));
  }catch(_){return null;}
 };
 const inkAt=point=>{
  const light=localLuminance(point);
  // Choose black on light paper and white on dark ink/shadows.
  // The complementary halo keeps a stroke visible across mixed backgrounds.
  return light===null||light>.179?'#111827':'#ffffff';
 };
 const oppositeInk=ink=>ink==='#ffffff'?'#111827':'#ffffff';
 const pointsPath=points=>'M '+points.map(point=>point.join(' ')).join(' L ');
 const quadraticPoints=(a,c,b,steps=48)=>{
  const out=[];
  for(let i=0;i<=steps;i++){
   const t=i/steps,u=1-t;
   out.push([u*u*a[0]+2*u*t*c[0]+t*t*b[0],
             u*u*a[1]+2*u*t*c[1]+t*t*b[1]]);
  }
  return out;
 };
 const controlFromMidpoint=(a,m,b)=>[
  2*m[0]-(a[0]+b[0])/2,
  2*m[1]-(a[1]+b[1])/2
 ];
 const cubicPoints=(a,c1,c2,b,steps=24)=>{
  const out=[];
  for(let i=0;i<=steps;i++){
   const t=i/steps,u=1-t;
   out.push([u*u*u*a[0]+3*u*u*t*c1[0]+3*u*t*t*c2[0]+t*t*t*b[0],
             u*u*u*a[1]+3*u*u*t*c1[1]+3*u*t*t*c2[1]+t*t*t*b[1]]);
  }
  return out;
 };
 const drawingGraphs=()=>o.model.getDocument().graphs;
 const graphById=id=>drawingGraphs().find(graph=>graph.id===id);
 const pos=(v,i,g,interactive=true)=>{
  if(interactive&&active?.kind==='edge'&&(!o.drawingOnly||active.drawingGraphId===g.id)
      &&[active.from,active.to].includes(v.id)&&finite(v.x)&&finite(v.y))return [v.x+active.end[0]-active.start[0],v.y+active.end[1]-active.start[1]];
  if(interactive&&ghost?.vertex===v.id&&(!o.drawingOnly||ghost.drawingGraphId===g.id))return ghost.pos;
  if(finite(v.x)&&finite(v.y))return [v.x,v.y];
  const b=g.bbox?.length===4?g.bbox:[0,0,1,1],a=i*Math.PI*2/Math.max(1,g.vertices.length)-Math.PI/2;
  return [clamp((b[0]+b[2])/2+(b[2]-b[0])*.34*Math.cos(a)),clamp((b[1]+b[3])/2+(b[3]-b[1])*.34*Math.sin(a))];
 };
 const px=p=>[p[0]*w,p[1]*h],mouse=e=>{const r=svg.getBoundingClientRect();return [world.left+(e.clientX-r.left)/Math.max(1,r.width)*(world.right-world.left),world.top+(e.clientY-r.top)/Math.max(1,r.height)*(world.bottom-world.top)];};
 const boxOf=points=>{const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);return [Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)];};
 const insideRegion=(points,p)=>{
  let inside=false;
  for(let i=0,j=points.length-1;i<points.length;j=i++){
   const a=points[i],b=points[j];
   if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])inside=!inside;
  }
  return inside;
 };
 const regionEdgeTolerance=(points,metric,touch)=>{
  const b=boxOf(points);
  return Math.min(touch?24:12,(b[2]-b[0])*metric[0]/4,(b[3]-b[1])*metric[1]/4);
 };
 const boxPoints=b=>[[b[0],b[1]],[b[2],b[1]],[b[2],b[3]],[b[0],b[3]]];
 const graphPoints=g=>g.region_polygon?.length>=3?g.region_polygon:g.bbox?.length===4?boxPoints(g.bbox):null;
 const screenPoint=p=>{const scale=Math.max(1,scroll.clientWidth)*(s.zoom||100)/100;return [p[0]*scale,p[1]*scale*h/w];};
 const distance=(a,b)=>{const p=screenPoint(a),q=screenPoint(b);return Math.hypot(p[0]-q[0],p[1]-q[1]);};
 const area=points=>Math.abs(points.reduce((sum,p,i)=>{const q=points[(i+1)%points.length];return sum+p[0]*q[1]-q[0]*p[1];},0))/2;
 function simplifyStroke(points){
  // Simplify a continuous stroke in screen pixels, retaining the schema's
  // compact polygon representation without displaying editable vertices.
  const source=points.map(screenPoint);source.push(source[0]);
  let tolerance=1.5,result;
  do{
   const keep=new Set([0,source.length-1]),stack=[[0,source.length-1]];
   while(stack.length){
    const [a,b]=stack.pop(),p=source[a],q=source[b],dx=q[0]-p[0],dy=q[1]-p[1],len=dx*dx+dy*dy;
    let max=tolerance*tolerance,index=-1;
    for(let i=a+1;i<b;i++){
     const v=source[i],t=len?Math.max(0,Math.min(1,((v[0]-p[0])*dx+(v[1]-p[1])*dy)/len)):0;
     const dist=(v[0]-p[0]-t*dx)**2+(v[1]-p[1]-t*dy)**2;
     if(dist>max){max=dist;index=i;}
    }
    if(index>=0){keep.add(index);stack.push([a,index],[index,b]);}
   }
   result=[...keep].sort((a,b)=>a-b).filter(i=>i<points.length).map(i=>points[i]);
   tolerance*=1.5;
  }while(result.length>64);
  return result;
 }
 function resizeSides(points,p){
  const b=boxOf(points),scale=Math.max(1,scroll.clientWidth)*(s.zoom||100)/100;
  const sides=[['left',Math.abs(p[0]-b[0])*scale],['right',Math.abs(p[0]-b[2])*scale],
   ['top',Math.abs(p[1]-b[1])*scale*h/w],['bottom',Math.abs(p[1]-b[3])*scale*h/w]].sort((a,b)=>a[1]-b[1]);
  const chosen=[sides[0][0]],second=sides.find(row=>['left','right'].includes(row[0])!==['left','right'].includes(chosen[0]));
  if(second && sides[0][1]<12 && second[1]<12)chosen.push(second[0]);
  return chosen;
 }
 function resizedPoints(op){
  if(op.previewPoints&&op.previewEnd?.every((value,i)=>value===op.end[i]))return op.previewPoints;
  const b=boxOf(op.points),next=[...b],dx=op.end[0]-op.start[0],dy=op.end[1]-op.start[1],min=.012;
  if(op.sides.includes('left'))next[0]=Math.max(0,Math.min(b[2]-min,b[0]+dx));
  if(op.sides.includes('right'))next[2]=Math.min(1,Math.max(b[0]+min,b[2]+dx));
  if(op.sides.includes('top'))next[1]=Math.max(0,Math.min(b[3]-min,b[1]+dy));
  if(op.sides.includes('bottom'))next[3]=Math.min(1,Math.max(b[1]+min,b[3]+dy));
  op.previewEnd=[...op.end];
  return op.previewPoints=op.points.map(p=>[clamp(next[0]+(p[0]-b[0])/(b[2]-b[0])*(next[2]-next[0])),clamp(next[1]+(p[1]-b[1])/(b[3]-b[1])*(next[3]-next[1]))]);
 }
 function regionPreviewPoints(op){
  if(op.kind!=='move-region')return resizedPoints(op);
  if(op.previewPoints&&op.previewEnd?.every((value,i)=>value===op.end[i]))return op.previewPoints;
  const b=boxOf(op.points),dx=Math.max(-b[0],Math.min(1-b[2],op.end[0]-op.start[0])),
   dy=Math.max(-b[1],Math.min(1-b[3],op.end[1]-op.start[1]));
  op.previewEnd=[...op.end];return op.previewPoints=op.points.map(p=>[p[0]+dx,p[1]+dy]);
 }
 function startRegionGesture(event,op){
  // A layout/recognition update may move the SVG during a held pointer. Keep
  // the gesture's image-space displacement relative to its original camera.
  const box=svg.getBoundingClientRect();
  active={...op,pointer:event.pointerId,pointerOrigin:[event.clientX,event.clientY],
   dragThreshold:event.pointerType==='touch'?2:1,
   pointerUnits:[(world.right-world.left)/Math.max(1,box.width),(world.bottom-world.top)/Math.max(1,box.height)],
   labelScale:Math.max(.0001,box.width/((world.right-world.left)*w))};
 }
 const regionPointerEnd=(op,event)=>{
  const delta=[event.clientX-op.pointerOrigin[0],event.clientY-op.pointerOrigin[1]];
  if(Math.hypot(...delta)>=op.dragThreshold)op.dragging=true;
  return op.start.map((value,axis)=>value+delta[axis]*op.pointerUnits[axis]);
 };
 const cancelResizePreview=()=>{if(resizeFrame!==null){d.defaultView.cancelAnimationFrame(resizeFrame);resizeFrame=null;}};
 function paintResizePreview(){
  resizeFrame=null;const op=active;if(!op||!['resize','move-region'].includes(op.kind))return;
  const points=regionPreviewPoints(op),attribute=points.map(p=>px(p).join(',')).join(' '),id=String(op.id);
  // Keep the captured SVG and the other ranges in place while the pointer
  // moves. Replacing the entire drawing tree at input-event frequency causes
  // visible stutter and makes a grabbed edge disappear under the finger.
  if(!op.previewShapes?.[0]?.isConnected){
   op.previewShapes=[...svg.querySelectorAll('.dge-frame-hit,.dge-frame-edge-hit')].filter(shape=>(op.isText?shape.dataset.textRegionId:shape.dataset.graphId)===id);
   op.previewLabels=[...svg.querySelectorAll('[data-frame-label-id]')].filter(label=>label.dataset.frameLabelId===id&&label.dataset.frameLabelKind===(op.isText?'text':'graph'));
  }
  for(const shape of op.previewShapes)shape.setAttribute('points',attribute);
  const b=boxOf(points),scale=op.labelScale;
  for(const label of op.previewLabels){
   label.setAttribute('x',String(b[0]*w+6/scale));label.setAttribute('y',String(b[1]*h+17/scale));
  }
 }
 const queueResizePreview=()=>{if(resizeFrame===null)resizeFrame=d.defaultView.requestAnimationFrame(paintResizePreview);};
 function draw(){
  updateZoomControls();
  // A modal is mounted while hidden. Tool state must already be correct
  // before its first layout/image event, including on a cached-image reopen.
  if(visible)visible.textContent=s.visible?'隐藏描绘':'显示描绘';svg.classList.toggle('is-hidden',!s.visible);svg.dataset.mode=s.mode;
  svg.classList.toggle('is-moving',active?.kind==='move-region');
  regionMode.value=o.scanOnly?(s.irregular?'irregular':''):['graph_poly','text_poly'].includes(s.mode)?s.mode:'';
  regionMode.hidden=Boolean(o.scanOnly&&!['bounds','graph_poly','text_rect','text_poly'].includes(s.mode));
  for(const b of bar.querySelectorAll('[data-overlay-tool]')){const key=b.dataset.overlayTool,active=Boolean(key===s.mode||o.scanOnly&&(key==='bounds'&&s.mode==='graph_poly'||key==='text_rect'&&s.mode==='text_poly'));b.classList.toggle('is-active',active);if(['select','pan','vertex','edge','bounds','text_rect'].includes(key))b.setAttribute('aria-pressed',String(active));}
  if(!scroll.clientWidth)return;
  const activeGraph=o.graph?.();
  const graphs=o.textOnly||o.scanOnly?[]:o.drawingOnly?drawingGraphs().filter(graph=>graph.vertices.length):activeGraph?[activeGraph]:[];
  for(const graph of graphs){
   for(const v of graph.vertices)if(finite(v.x)&&finite(v.y)&&(v.x<world.left||v.x>world.right||v.y<world.top||v.y>world.bottom))expandWorld(v.x,v.y);
   if(o.drawingOnly)for(const edge of graph.edges)if(Array.isArray(edge.path))
    for(const [x,y] of edge.path)if(finite(x)&&finite(y)&&(x<world.left||x>world.right||y<world.top||y>world.bottom))expandWorld(x,y);
  }
  svg.replaceChildren();paintedEdges.clear();if(!s.visible)return;
  const scale=renderScale(),labelSize=labelFontSize(scale);
  if(active&&['resize','move-region'].includes(active.kind))active.labelScale=scale;
  const touch=usesTouch();
  const defs=E(d,'defs');
  for(const [name,fill,stroke] of [['dark','#111827','#ffffff'],['light','#ffffff','#111827']]){
   const mark=E(d,'marker',{id:o.instance+'-arrow-'+name,viewBox:'0 0 10 10',
      refX:8,refY:5,markerWidth:7,markerHeight:7,orient:'auto',markerUnits:'strokeWidth'});
   mark.append(E(d,'path',{d:'M0 0 L10 5 L0 10z',fill,stroke:o.drawingOnly?'none':stroke,'stroke-width':1.1,
      'stroke-linejoin':'round'}));defs.append(mark);
  }
  svg.append(defs);
  const frame=(points,css,id,isText,current,irregular)=>{
    const preview=['resize','move-region'].includes(active?.kind)&&active.id===id&&active.isText===isText?regionPreviewPoints(active):points;
    const shape=E(d,'polygon',{points:preview.map(p=>px(p).join(',')).join(' '),class:css+' dge-frame-hit'+(current?' is-current':''),'vector-effect':'non-scaling-stroke'});
    shape.dataset[isText?'textRegionId':'graphId']=id;svg.append(shape);
    // Freehand outlines are final once drawn. Their painted area remains a
    // selection target, but it must not expose resize/elastic edge hit bands.
    if(!irregular){
      const hit=E(d,'polygon',{points:preview.map(p=>px(p).join(',')).join(' '),class:'dge-frame-edge-hit','vector-effect':'non-scaling-stroke'});
      hit.dataset[isText?'textRegionId':'graphId']=id;hit.dataset.frameResize='true';
      hit.style.strokeWidth=o.scanOnly?2*regionEdgeTolerance(preview,[w*scale,h*scale],touch)+'px':touch?'24px':'14px';svg.append(hit);
    }
    return preview;
  };
  for(const region of o.textOnly||o.drawingOnly?[]:o.model.getDocument().graphs){
    const points=graphPoints(region);if(!points)continue;
    const preview=frame(points,region.region_polygon?.length>=3?'dge-overlay-polygon':'dge-overlay-bbox',region.id,false,region.id===activeGraph?.id,region.region_polygon?.length>=3);
    if(o.scanOnly){const b=boxOf(preview),label=E(d,'text',{x:b[0]*w+6/scale,y:b[1]*h+17/scale,class:'dge-text-frame-number dge-graph-frame-number','data-frame-label-id':region.id});
      label.dataset.frameLabelKind='graph';label.textContent=uiText('图形 '+String(region.id).replace(/^g/,''),'Graph '+String(region.id).replace(/^g/,''));label.style.fontSize=labelSize+'px';label.style.strokeWidth=4/scale+'px';svg.append(label);}
  }
  if(o.textOnly||o.scanOnly)for(const region of s.regions||[]){
    const points=frame(region.polygon,'dge-overlay-text-region'+(['empty','error'].includes(region.status)?' is-error':''),String(region.id),true,s.selectedId===region.id,region.irregular);
    const b=boxOf(points),label=E(d,'text',{x:b[0]*w+6/scale,y:b[1]*h+17/scale,class:'dge-text-frame-number'});
    label.dataset.frameLabelId=String(region.id);label.dataset.frameLabelKind='text';label.textContent=String(region.id);label.style.fontSize=labelSize+'px';label.style.strokeWidth=4/scale+'px';svg.append(label);
  }
  for(const graph of graphs){
   const target=o.drawingOnly?E(d,'g',{'data-drawing-graph-id':graph.id}):svg;
   if(target!==svg)svg.append(target);
   paintGraph(graph,target,scale,graph.id===activeGraph?.id);
  }
  if(o.drawingOnly&&graphs.length){
   const bounds=drawingBounds();
   if(bounds&&(bounds.x/w<world.left||bounds.y/h<world.top))expandWorld(bounds.x/w,bounds.y/h);
   if(bounds&&((bounds.x+bounds.width)/w>world.right||(bounds.y+bounds.height)/h>world.bottom))
    expandWorld((bounds.x+bounds.width)/w,(bounds.y+bounds.height)/h);
  }
  if(active?.kind==='freehand')svg.append(E(d,'polyline',{
    points:active.points.map(p=>px(p).join(',')).join(' '),class:'dge-freehand-draft','vector-effect':'non-scaling-stroke'}));
  if(active?.kind==='bounds'||active?.kind==='text_bounds'){
    const a=active.start,b=active.end;
    svg.append(E(d,'rect',{x:Math.min(a[0],b[0])*w,y:Math.min(a[1],b[1])*h,
      width:Math.abs(a[0]-b[0])*w,height:Math.abs(a[1]-b[1])*h,
      class:active.kind==='text_bounds'?'dge-overlay-text-region':'dge-overlay-selection'}));
  }
 }
 const renderScale=()=>Math.max(.0001,svg.getBoundingClientRect().width/((world.right-world.left)*w));
 const labelFontSize=scale=>Math.max(3,Math.min(80,13/scale));
 const usesTouch=()=>Boolean(d.defaultView?.navigator?.maxTouchPoints||d.defaultView?.matchMedia?.('(pointer: coarse)')?.matches);
 function paintGraph(g,target,scale,isSelectedGraph,interactive=true){
  const radius=Math.max(5,Math.min(w,h)*.008);
  const touch=usesTouch(),endpointTarget=touch?32:28;
  const hitRadius=s.mode==='edge'?endpointTarget/scale:Math.max(radius*2.6,(touch?22:12)/scale);
  const dotRadius=Math.max(1.5,4.5/scale);
  const handleRadius=Math.max(radius*1.1,(touch?15:8)/scale);
  const labelSize=labelFontSize(scale),labelOffset=Math.max(radius*1.25,11/scale);
  const drag=interactive&&(!o.drawingOnly||active?.drawingGraphId===g.id)?active:null;
  const preview=interactive&&(!o.drawingOnly||ghost?.drawingGraphId===g.id)?ghost:null;
  const coords=new Map(g.vertices.map((v,i)=>[v.id,pos(v,i,g,interactive)]));
  const edgePaths=new Map();
  if(interactive)paintedEdges.set(g.id,edgePaths);
  const editHandles=[];
  const pairs=new Map();for(const e of g.edges){const key=[e.from,e.to].sort().join('/');if(!pairs.has(key))pairs.set(key,[]);pairs.get(key).push(e);}
  for(const edges of pairs.values())for(const [i,e] of edges.entries()){
   if(!coords.has(e.from)||!coords.has(e.to))continue;
   const a=px(coords.get(e.from)),b=px(coords.get(e.to)),pts=Array.isArray(e.path)&&e.path.length>=2&&e.path.every(p=>Array.isArray(p)&&p.length===2&&p.every(finite))?e.path:null;
   let line,center,drawPoints,curvePath=null;
   if(e.from===e.to){
    const vertex=g.vertices.find(v=>v.id===e.from),shift=vertex&&finite(vertex.x)&&finite(vertex.y)?[a[0]-vertex.x*w,a[1]-vertex.y*h]:[0,0];
    const length=Math.max(radius*7.5,44/scale)+i*Math.max(radius*3,18/scale);
    let storedApex=null;
    if(pts?.length>2&&vertex&&finite(vertex.x)&&finite(vertex.y)){
     for(const candidate of pts.slice(1,-1)){
      if(!storedApex||Math.hypot(candidate[0]-vertex.x,candidate[1]-vertex.y)>Math.hypot(storedApex[0]-vertex.x,storedApex[1]-vertex.y))storedApex=candidate;
     }
    }
    center=preview?.edge===e.id?px(preview.pos):storedApex?
     [storedApex[0]*w+shift[0],storedApex[1]*h+shift[1]]:[a[0],a[1]-length];
    let dx=center[0]-a[0],dy=center[1]-a[1],distance=Math.hypot(dx,dy);
    const maxDistance=length*1.6;
    if(distance>maxDistance){dx*=maxDistance/distance;dy*=maxDistance/distance;distance=maxDistance;center=[a[0]+dx,a[1]+dy];}
    if(distance<8/scale){dx=0;dy=-8/scale;distance=-dy;center=[a[0],a[1]+dy];}
    // Self-loops use one clean closed lobe, never a sampled multi-bend spline.
    const u=[dx/distance,dy/distance],n=[-u[1],u[0]],attach=Math.min(distance*.2,3/scale),width=distance*1.25,pull=(distance-attach*.25)*4/3;
    const point=(along,across)=>[a[0]+u[0]*along+n[0]*across,a[1]+u[1]*along+n[1]*across];
    const p0=point(attach,attach),p1=point(pull,width),p2=point(pull,-width),p3=point(attach,-attach);
    drawPoints=cubicPoints(p0,p1,p2,p3,48);
    curvePath='M '+p0.join(' ')+' C '+p1.join(' ')+' '+p2.join(' ')+' '+p3.join(' ');
   }else if(preview?.edge===e.id){
    const edgeStart=coords.get(e.from),edgeEnd=coords.get(e.to);
    const route=o.model.singleBendPath([edgeStart,preview.pos,edgeEnd],edgeStart,edgeEnd);
    center=route.length===3?px(route[1]):[(a[0]+b[0])/2,(a[1]+b[1])/2];
    const control=controlFromMidpoint(a,center,b);
    drawPoints=quadraticPoints(a,control,b,48);
    curvePath=route.length===3?'M '+a.join(' ')+' Q '+control.join(' ')+' '+b.join(' '):'M '+a.join(' ')+' L '+b.join(' ');
   }else if(pts){
    const edgeStart=coords.get(e.from),edgeEnd=coords.get(e.to);
    const movedIndex=preview?.vertex?g.vertices.findIndex(v=>v.id===preview.vertex):-1;
    const movedVertex=movedIndex>=0?g.vertices[movedIndex]:null;
    const moveFrom=Boolean(movedVertex&&e.from===movedVertex.id),moveTo=Boolean(movedVertex&&e.to===movedVertex.id);
    let route;
    if((moveFrom||moveTo)&&typeof o.model.deformPathForVertexMove==='function'){
     const origin=Array.isArray(preview.origin)?preview.origin:pos(movedVertex,movedIndex,g,false);
     route=o.model.deformPathForVertexMove(pts,moveFrom,moveTo,preview.pos[0]-origin[0],preview.pos[1]-origin[1]);
    }else route=o.model.singleBendPath(pts,edgeStart,edgeEnd);
    route[0]=edgeStart;route[route.length-1]=edgeEnd;
    if(route.length===3){
     center=px(route[1]);
     const control=controlFromMidpoint(a,center,b);
     drawPoints=quadraticPoints(a,control,b,48);
     curvePath='M '+a.join(' ')+' Q '+control.join(' ')+' '+b.join(' ');
    }else{
     center=[(a[0]+b[0])/2,(a[1]+b[1])/2];
     drawPoints=[a,b];curvePath=pointsPath(drawPoints);
    }
   }else{
    const mid=[(a[0]+b[0])/2,(a[1]+b[1])/2],
          len=Math.hypot(b[0]-a[0],b[1]-a[1])||1,
          k=Math.max(-len*.56,Math.min(len*.56,(i-(edges.length-1)/2)*radius*3)),
          c=[mid[0]-(b[1]-a[1])*k/len,mid[1]+(b[0]-a[0])*k/len];
    drawPoints=quadraticPoints(a,c,b,48);
    center=drawPoints[Math.floor(drawPoints.length/2)];
    curvePath=Math.abs(k)<1e-9?'M '+a.join(' ')+' L '+b.join(' '):'M '+a.join(' ')+' Q '+c.join(' ')+' '+b.join(' ');
   }
   line=curvePath||pointsPath(drawPoints);
   edgePaths.set(e.id,drawPoints.map(point=>[point[0]/w,point[1]/h]));
   const chosen=isSelectedGraph&&o.edgeSelected?.()===e.id,
         group=E(d,'g',{'data-edge-id':e.id,class:'dge-overlay-edge'+(chosen?' is-selected':'')+(e.direction==='unknown'?' is-uncertain':'')});
   const hit=E(d,'path',{d:line,class:'dge-overlay-hit'});
   hit.style.strokeWidth=(touch?44:18)/scale+'px';group.append(hit);
   const halos=[],strokes=[],runs=[];let traversed=0;
   for(let j=0;j<drawPoints.length-1;j++){
    const from=drawPoints[j],to=drawPoints[j+1],midpoint=[(from[0]+to[0])/(2*w),(from[1]+to[1])/(2*h)],ink=inkAt(midpoint),previous=runs.at(-1);
    if(previous?.ink===ink)previous.points.push(to);else runs.push({ink,points:[from,to],offset:traversed});
    traversed+=Math.hypot(to[0]-from[0],to[1]-from[1]);
   }
   // Dash lengths are screen pixels, just like the compensated line width.
   // Unknown OCR directions keep their review hint; independent drawings
   // must obey the explicitly chosen solid/dashed/dotted style instead.
   const dash=!o.drawingOnly&&e.direction==='unknown'?[7,5]:e.style==='dashed'?[9,6]:e.style==='dotted'?[2,5]:null;
   const paintDash=(path,offset)=>{
    path.style.strokeDasharray=dash?dash.map(length=>length/scale).join(' '):'none';
    path.style.strokeDashoffset=-offset+'px';
   };
   for(const [index,run]of runs.entries()){
    const {ink}=run,segment=runs.length===1?line:pointsPath(run.points),halo=E(d,'path',{d:segment,class:'dge-overlay-contrast-halo'});
    halo.dataset.ink=oppositeInk(ink);halo.style.stroke=oppositeInk(ink);
    halo.style.strokeWidth=(chosen?6.2:4.8)/scale+'px';
    paintDash(halo,run.offset);
    halos.push(halo);
    const att={d:segment,class:'dge-overlay-stroke'};
    if(e.direction==='forward'&&index===runs.length-1)
      att['marker-end']='url(#'+o.instance+'-arrow-'+(ink==='#ffffff'?'light':'dark')+')';
    const stroke=E(d,'path',att);
    stroke.dataset.ink=ink;stroke.style.stroke=ink;
    stroke.style.strokeWidth=(chosen?3.6:2.1)/scale+'px';
    if(o.drawingOnly)stroke.style.opacity=chosen||e.direction==='unknown'?'1':'.8';
    // A uniform stretch is one joined path, rather than translucent little
    // segments whose overlapping caps leave seams and change arrow thickness.
    paintDash(stroke,run.offset);
    strokes.push(stroke);
   }
   group.append(...halos,...strokes);
   const label=[e.edge_label,e.weight==null?'':String(e.weight)].filter(Boolean).join(' · ');if(label){
     const t=E(d,'text',{x:center[0],y:center[1]-labelOffset,class:'dge-overlay-label','text-anchor':'middle'});
     t.setAttribute('data-i18n-content','');t.textContent=label;t.style.fontSize=labelSize+'px';
     const labelInk=inkAt([center[0]/w,center[1]/h]);
     t.style.fill=labelInk;t.style.stroke=oppositeInk(labelInk);t.style.strokeWidth=(4/scale)+'px';
     group.append(t);
   }
   if(chosen&&s.mode==='select'){const handle=E(d,'circle',{cx:center[0],cy:center[1],r:handleRadius,class:'dge-overlay-handle','data-handle-id':e.id});handle.style.fill='transparent';editHandles.push(handle);}target.append(group);
  }
  for(const [i,v] of g.vertices.entries()){
   const p=px(coords.get(v.id)),normalized=[p[0]/w,p[1]/h],ink=inkAt(normalized),
         haloInk=oppositeInk(ink),
         gNode=E(d,'g',{'data-vertex-id':v.id,class:'dge-overlay-node'+(!finite(v.x)||!finite(v.y)?' is-estimated':'')+(isSelectedGraph&&o.nodeSelected?.().has(v.id)?' is-selected':'')});
   if(interactive&&isSelectedGraph&&s.mode==='edge'){
    const pending=s.start===v.id,ring=E(d,'circle',{cx:p[0],cy:p[1],r:endpointTarget/scale,
      class:'dge-overlay-endpoint-target'+(pending?' is-pending':''),'data-endpoint-id':v.id});
    ring.style.fill=pending?'rgba(59,130,246,.14)':'rgba(59,130,246,.04)';
    ring.style.stroke='var(--accent,#2563eb)';ring.style.strokeWidth=(pending?2.5:1.5)/scale+'px';
    ring.style.pointerEvents='none';target.append(ring);
   }
   gNode.append(E(d,'circle',{cx:p[0],cy:p[1],r:hitRadius,class:'dge-overlay-node-hit'}));
   const halo=E(d,'circle',{cx:p[0],cy:p[1],r:dotRadius+2/scale,class:'dge-overlay-dot-halo'});
   halo.style.fill='none';halo.style.stroke=o.drawingOnly?'none':haloInk;halo.style.strokeWidth=(3/scale)+'px';gNode.append(halo);
   const dot=E(d,'circle',{cx:p[0],cy:p[1],r:dotRadius,class:'dge-overlay-dot'});
   dot.dataset.ink=ink;dot.style.fill=ink;dot.style.stroke=o.drawingOnly?'none':haloInk;
   dot.style.strokeWidth=(isSelectedGraph&&o.nodeSelected?.().has(v.id)?3:2)/scale+'px';gNode.append(dot);
   const t=E(d,'text',{x:p[0]+labelOffset,y:p[1]-labelOffset,class:'dge-overlay-label'});
   t.setAttribute('data-i18n-content','');t.textContent=v.label||v.display_label||'未命名'+(i+1);t.style.fontSize=labelSize+'px';
   t.style.fill=ink;t.style.stroke=haloInk;t.style.strokeWidth=(4/scale)+'px';
   gNode.append(t);target.append(gNode);
  }
  // Selected geometry controls must remain reachable even when a small loop
  // apex is close to its vertex's larger, invisible input target.
  target.append(...editHandles);
  if(interactive&&isSelectedGraph&&s.mode!=='edge'&&s.start&&coords.has(s.start)){const p=px(coords.get(s.start));target.append(E(d,'circle',{cx:p[0],cy:p[1],r:radius*1.8,class:'dge-overlay-pending'}));}
 }
 function drawingBounds(layer=svg,measureHidden=false){
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
  const include=(x,y,pad=0)=>{left=Math.min(left,x-pad);top=Math.min(top,y-pad);right=Math.max(right,x+pad);bottom=Math.max(bottom,y+pad);};
  // Opening dialogs hide their whole subtree while the decoded drawing is
  // fitted. Visibility does not affect SVG geometry; measure that drawing
  // before revealing it, while still excluding individually hidden shapes.
  const hiddenDrawing=measureHidden||d.defaultView.getComputedStyle(svg).visibility==='hidden';
  // Invisible hit targets and editing controls are deliberately excluded.
  // SVG getBBox already measures the true extrema of curves and text, but
  // Chromium does not include strokes or marker heads in those bounds.
  for(const shape of layer.querySelectorAll('.dge-overlay-stroke,.dge-overlay-contrast-halo,.dge-overlay-dot,.dge-overlay-dot-halo,.dge-overlay-label')){
   const style=d.defaultView.getComputedStyle(shape);
   if(style.display==='none'||style.visibility==='hidden'&&!hiddenDrawing||Number(style.opacity)===0)continue;
   const box=shape.getBBox(),stroke=style.stroke==='none'?0:parseFloat(style.strokeWidth)||0;
   if(![box.x,box.y,box.width,box.height].every(finite))continue;
   include(box.x,box.y,stroke/2);include(box.x+box.width,box.y+box.height,stroke/2);
   if(shape.hasAttribute('marker-end')){
    const length=shape.getTotalLength(),end=shape.getPointAtLength(length),before=shape.getPointAtLength(Math.max(0,length-.01)),
      angle=Math.atan2(end.y-before.y,end.x-before.x),cos=Math.cos(angle),sin=Math.sin(angle),unit=stroke*.7;
    for(const [x,y]of [[-8,-5],[2,0],[-8,5]])include(end.x+(x*cos-y*sin)*unit,end.y+(x*sin+y*cos)*unit);
   }
  }
  return [left,top,right,bottom].every(finite)?{x:left,y:top,width:right-left,height:bottom-top}:null;
 }
 function placeDrawingGraph(graph){
  const existing=drawingGraphs().filter(row=>row.vertices.length);
  if(!existing.length)return graph;
  const scale=Math.min(scroll.clientWidth||320,320)*MIN_ZOOM/100/w;
  const scratch=E(d,'g',{visibility:'hidden','pointer-events':'none','aria-hidden':'true'});
  svg.append(scratch);
  const measure=graphs=>{
   scratch.replaceChildren();
   for(const row of graphs)paintGraph(row,scratch,scale,true,false);
   return drawingBounds(scratch,true);
  };
  try{
   const previous=measure(existing),incoming=measure([graph]);
   if(!previous||!incoming)throw new Error(uiText('无法测量画板图形，请重新打开后重试。','The drawings could not be measured. Reopen the canvas and try again.'));
   const dx=(previous.x+previous.width-incoming.x+24/scale)/w;
   const dy=(previous.y+previous.height/2-incoming.y-incoming.height/2)/h;
   return {...graph,vertices:graph.vertices.map((vertex,index)=>{
    const [x,y]=pos(vertex,index,graph,false);
    return {...vertex,x:x+dx,y:y+dy};
   }),edges:graph.edges.map(edge=>Array.isArray(edge.path)?
    {...edge,path:edge.path.map(([x,y])=>[x+dx,y+dy])}:edge)};
  }finally{scratch.remove();}
 }
 function centerDrawing(bounds){
  const cx=bounds.x+bounds.width/2,cy=bounds.y+bounds.height/2;
  // Keep a viewport of white space on either side for subsequent panning.
  // Measure again after layout so classic scrollbars are accounted for too.
  for(let pass=0;pass<2;pass++){
   const width=scroll.clientWidth,height=scroll.clientHeight,scale=width*s.zoom/100/w;
   Object.assign(world,{left:(cx-width/scale)/w,right:(cx+width/scale)/w,
     top:(cy-height/scale)/h,bottom:(cy+height/scale)/h});
   layoutWorld();
   const actualScale=scroll.clientWidth*s.zoom/100/w;
   scroll.scrollLeft=(cx-world.left*w)*actualScale-scroll.clientWidth/2;
   scroll.scrollTop=(cy-world.top*h)*actualScale-scroll.clientHeight/2;
  }
 }
 function fitGraph(){
  if(!drawingGraphs().some(graph=>graph.vertices.length))return false;
  autoFitted=true;
  // A fixed starting zoom makes repeated fits independent of the previous
  // camera. Labels, dots and default loops have screen-sized components, so
  // remeasure after scaling instead of fitting only the vertex coordinates.
  zoom(100);draw();
  let bounds=drawingBounds();if(!bounds)return false;
  centerDrawing(bounds);draw();
  for(let pass=0;pass<10;pass++){
   bounds=drawingBounds();if(!bounds)return false;
   const scale=scroll.clientWidth*s.zoom/100/w,padding=28,
     factor=Math.min(Math.max(1,scroll.clientWidth-padding*2)/Math.max(1,bounds.width*scale),
       Math.max(1,scroll.clientHeight-padding*2)/Math.max(1,bounds.height*scale)),
     next=boundedZoom(s.zoom*factor);
   if(Math.abs(next-s.zoom)<.005)break;
   zoom(next);draw();
  }
  bounds=drawingBounds();if(bounds)centerDrawing(bounds);
  draw();return true;
 }
 svg.addEventListener('pointerdown',e=>{
  // A cached image can expose naturalWidth before its queued load handler.
  // Until fitting establishes the source/camera transform, a pointer would
  // otherwise be interpreted against the temporary 1000x1000 defaults.
  if(!loaded||!autoFitted||o.disabled?.()||!s.visible)return;
  if(s.mode==='vertex'&&!o.graph())o.ensureGraph?.();
  pointers.set(e.pointerId,[e.clientX,e.clientY]);
  if(pointers.size===2){e.preventDefault();svg.setPointerCapture?.(e.pointerId);cancelResizePreview();const a=[...pointers.values()];base={distance:Math.hypot(a[0][0]-a[1][0],a[0][1]-a[1][1]),zoom:s.zoom};active=null;ghost=null;draw();return;}if(pointers.size>2)return;
  let node=e.target.closest('[data-vertex-id]')?.dataset.vertexId;
  let edge=e.target.closest('[data-edge-id]')?.dataset.edgeId;
  const handle=e.target.closest('[data-handle-id]')?.dataset.handleId,p=mouse(e),current=o.graph();
  const drawingGraphId=o.drawingOnly?e.target.closest('[data-drawing-graph-id]')?.dataset.drawingGraphId:null;
  const g=(drawingGraphId?graphById(drawingGraphId):null)||current;
  if(s.mode==='select'&&edge&&!node&&!handle){
   // Wide touch strokes can overlap, especially for nested self-loops. Pick
   // the nearest painted centreline instead of the last SVG hit in DOM order.
   const at=screenPoint(p);let closest=null;
   for(const [id,points]of paintedEdges.get(g?.id)||[])for(let i=1;i<points.length;i++){
    const a=screenPoint(points[i-1]),b=screenPoint(points[i]),dx=b[0]-a[0],dy=b[1]-a[1],length=dx*dx+dy*dy,
      t=length?Math.max(0,Math.min(1,((at[0]-a[0])*dx+(at[1]-a[1])*dy)/length)):0,
      gap=Math.hypot(at[0]-a[0]-t*dx,at[1]-a[1]-t*dy);
    if(!closest||gap<closest.gap)closest={id,gap};
   }
   if(closest)edge=closest.id;
  }
  if(s.mode==='edge'&&g){
   const touch=Boolean(d.defaultView.navigator.maxTouchPoints||d.defaultView.matchMedia?.('(pointer: coarse)').matches),target=touch?32:28;
   let closest=null;
   g.vertices.forEach((vertex,index)=>{const gap=distance(p,pos(vertex,index,g));if(gap<=target&&(!closest||gap<closest.gap))closest={id:vertex.id,gap};});
   node=closest?.id;
  }
  let hit=e.target.closest('[data-frame-resize]'),graphId=e.target.closest('[data-graph-id]')?.dataset.graphId,
      textId=e.target.closest('[data-text-region-id]')?.dataset.textRegionId;
  const canResize=(o.scanOnly?s.mode==='select':['select','bounds','graph_poly','text_rect','text_poly'].includes(s.mode))&&!e.shiftKey;
  if(o.scanOnly&&canResize){
    const scale=Math.max(1,scroll.clientWidth)*(s.zoom||100)/100,metric=[scale,scale*h/w],
      touch=Boolean(d.defaultView.navigator.maxTouchPoints||d.defaultView.matchMedia?.('(pointer: coarse)').matches);
    const regions=[...o.model.getDocument().graphs.map(region=>({id:String(region.id),points:graphPoints(region),isText:false,irregular:region.region_polygon?.length>=3})),
      ...(s.regions||[]).map(region=>({id:String(region.id),points:region.polygon,isText:true,irregular:region.irregular}))];
    hit=null;graphId=null;textId=null;
    // Match the painted stacking order, including fixed freehand interiors,
    // so selecting one never grabs a rectangular frame underneath it.
    for(let index=regions.length-1;index>=0;index--){
      const region=regions[index];if(!region.points?.length)continue;
      const boundary=nearestRegionBoundary(region.points,p,metric),inside=insideRegion(region.points,p),
        near=boundary&&boundary.distance<=regionEdgeTolerance(region.points,metric,touch)&&(!inside||boundary.distance<=1.5);
      // Rectangle interiors move the whole frame; only their actual outline
      // exposes a resize gesture. Freehand outlines are selection-only.
      if(near||inside){
        hit=near&&!region.irregular;graphId=region.isText?null:region.id;textId=region.isText?region.id:null;break;
      }
    }
  }
  const fixedFrame=textId?s.regions?.find(region=>String(region.id)===String(textId))?.irregular
    :graphId?o.model.getDocument().graphs.find(region=>String(region.id)===String(graphId))?.region_polygon?.length>=3:false;
  if(!o.scanOnly&&!hit&&canResize&&!fixedFrame&&!node&&!edge&&!handle){
    const scale=Math.max(1,scroll.clientWidth)*(s.zoom||100)/100,metric=[scale,scale*h/w],touch=Boolean(d.defaultView.navigator.maxTouchPoints||d.defaultView.matchMedia?.('(pointer: coarse)').matches);
    let nearest=null;
    const consider=(points,id,isText)=>{if(!points)return;const candidate=nearestRegionBoundary(points,p,metric);if(candidate&&(!nearest||candidate.distance<nearest.distance))nearest={...candidate,id,isText};};
    if(!o.textOnly&&!o.drawingOnly)for(const region of o.model.getDocument().graphs)if(!region.region_polygon?.length)consider(graphPoints(region),region.id,false);
    if(o.textOnly||o.scanOnly)for(const region of s.regions||[])if(!region.irregular)consider(region.polygon,region.id,true);
    if(nearest&&nearest.distance<=(touch?24:12)){hit=true;graphId=nearest.isText?null:String(nearest.id);textId=nearest.isText?String(nearest.id):null;}
  }
  if(hit&&canResize){
    const isText=o.textOnly||o.scanOnly&&!!textId;
    const region=isText?s.regions?.find(r=>r.id===Number(textId)):o.model.getDocument().graphs.find(r=>r.id===graphId);
    const points=isText?region?.polygon:region&&graphPoints(region);
    if(points&&!(isText?region.irregular:region.region_polygon?.length>=3)){startRegionGesture(e,{kind:'resize',id:isText?textId:graphId,isText:!!isText,
      polygon:false,start:p,end:p,points:points.map(p=>[...p]),sides:resizeSides(points,p)});
      if(o.scanOnly){if(isText)o.selectTextRegion?.(Number(textId));else o.selectGraph?.(graphId);}
      e.preventDefault();svg.setPointerCapture?.(e.pointerId);return;}
  }
  if(o.scanOnly&&s.mode==='select'&&!e.shiftKey&&(graphId||textId)){
    const isText=Boolean(textId),region=isText?s.regions?.find(r=>r.id===Number(textId)):o.model.getDocument().graphs.find(r=>r.id===graphId);
    const points=isText?region?.polygon:region&&graphPoints(region);
    if(points&&!(isText?region.irregular:region.region_polygon?.length>=3)){
      startRegionGesture(e,{kind:'move-region',id:isText?textId:graphId,isText,
        polygon:false,start:p,end:p,points:points.map(point=>[...point])});
      if(isText)o.selectTextRegion?.(Number(textId));else o.selectGraph?.(graphId);
      e.preventDefault();svg.setPointerCapture?.(e.pointerId);draw();return;
    }
  }
  if(s.mode==='graph_poly'||s.mode==='text_poly'){
    active={kind:'freehand',pointer:e.pointerId,start:p,end:p,points:[regionPoint(p)],graphId,textId};
    e.preventDefault();svg.setPointerCapture?.(e.pointerId);draw();return;
  }
  if(s.mode==='vertex'&&g&&!node){
   e.preventDefault();
   if(o.drawingOnly&&g.id!==current?.id)o.activateDrawingGraph?.(g.id);
   change(()=>o.model.addVertex(g.id,'',...p),'vertex');return;
  }
  if(s.mode==='edge'&&g&&node){
   if(o.drawingOnly&&g.id!==current?.id){s.start=null;o.activateDrawingGraph?.(g.id);}
   if(!s.start){s.start=node;draw();}
   else{const from=s.start;s.start=null;change(()=>o.model.addEdge(g.id,{from,to:node,direction:g.directed===true?'forward':'undirected'}));}
   return;
  }
  if(s.mode==='text_rect')active={kind:'text_bounds',pointer:e.pointerId,start:p,end:p,textId};
  else if(s.mode==='pan'||(s.mode==='select'&&e.shiftKey))active={kind:'pan',pointer:e.pointerId,start:[e.clientX,e.clientY],sx:scroll.scrollLeft,sy:scroll.scrollTop};
  else if(s.mode==='bounds')active={kind:'bounds',pointer:e.pointerId,start:p,end:p,graphId};
  else if(s.mode==='select'&&handle)active={kind:'handle',pointer:e.pointerId,id:handle,drawingGraphId:g?.id,start:p,end:p};
  else if(s.mode==='select'&&node){
    const index=g?.vertices.findIndex(v=>v.id===node)??-1;
    active={kind:'node',pointer:e.pointerId,id:node,drawingGraphId:g?.id,
      origin:index>=0?pos(g.vertices[index],index,g,false):p,start:p,end:p};
   }
  else if(s.mode==='select'&&edge){
   const item=g?.edges.find(e=>e.id===edge);
   if(item){
    const renderedPath=paintedEdges.get(g.id)?.get(edge)?.map(point=>[...point])||null;
    const from=g.vertices.find(vertex=>vertex.id===item.from),to=g.vertices.find(vertex=>vertex.id===item.to);
    const fromIndex=g.vertices.findIndex(vertex=>vertex.id===item.from),toIndex=g.vertices.findIndex(vertex=>vertex.id===item.to);
    const start=from&&finite(from.x)&&finite(from.y)?[from.x,from.y]:from?pos(from,fromIndex,g,false):p;
    const end=to&&finite(to.x)&&finite(to.y)?[to.x,to.y]:to?pos(to,toIndex,g,false):p;
    const sourcePath=renderedPath||item.path;
    const route=item.from===item.to
     ? sourcePath?o.model.singleLoopPath(sourcePath,start,end):[start,[start[0],start[1]-.08],end]
     : sourcePath?o.model.singleBendPath(sourcePath,start,end):[start,end];
    const origin=route.length===3?route[1]:[(start[0]+end[0])/2,(start[1]+end[1])/2];
    active={kind:'edge',pointer:e.pointerId,id:edge,drawingGraphId:g.id,
     from:item.from,to:item.to,start:p,end:p,origin,basePath:renderedPath};
   }
  }
  else if(s.mode==='select')active={kind:'pan',pointer:e.pointerId,start:[e.clientX,e.clientY],sx:scroll.scrollLeft,sy:scroll.scrollTop,graphId,textId};
  if(active){e.preventDefault();svg.setPointerCapture?.(e.pointerId);}
 });
 svg.addEventListener('pointermove',e=>{
  if(pointers.has(e.pointerId))pointers.set(e.pointerId,[e.clientX,e.clientY]);
  if(base&&pointers.size>=2){const a=[...pointers.values()],distance=Math.hypot(a[0][0]-a[1][0],a[0][1]-a[1][1]);if(base.distance>4){zoom(base.zoom*distance/base.distance);draw();rememberCamera();}return;}
  if(!active||active.pointer!==e.pointerId)return;
  if(active.kind==='pan'){
    // A click or small finger/mouse tremor must only select. In particular,
    // it must not expand a fitted world whose left/top bounds are fractional.
    if(!active.dragging&&Math.hypot(e.clientX-active.start[0],e.clientY-active.start[1])<4)return;
    active.dragging=true;
    let x=active.sx+active.start[0]-e.clientX,y=active.sy+active.start[1]-e.clientY;
    if(x<0){const shift=expandWorld(world.left-1,world.top);active.sx+=shift[0];active.sy+=shift[1];x+=shift[0];y+=shift[1];}
    if(y<0){const shift=expandWorld(world.left,world.top-1);active.sx+=shift[0];active.sy+=shift[1];x+=shift[0];y+=shift[1];}
    if(x+scroll.clientWidth>=stage.offsetWidth)expandWorld(world.right+1,world.top);
    if(y+scroll.clientHeight>=stage.offsetHeight)expandWorld(world.left,world.bottom+1);
    scroll.scrollLeft=x;scroll.scrollTop=y;rememberCamera();
    return;
  }
  if(['resize','move-region'].includes(active.kind)){active.end=regionPointerEnd(active,e);if(active.dragging)queueResizePreview();return;}
  active.end=mouse(e);
  if(active.kind==='freehand'){
    const events=e.getCoalescedEvents?.();
    for(const event of events?.length?events:[e]){
      const point=regionPoint(mouse(event));
      if(distance(active.points[active.points.length-1],point)>=2)active.points.push(point);
    }
    if(active.points.length>2048)active.points=active.points.filter((_,i)=>i%2===0);
    draw();return;
  }
  if(active.kind==='bounds'){const a=regionPoint(active.start),b=regionPoint(active.end);previewRegion([[Math.min(a[0],b[0]),Math.min(a[1],b[1])],[Math.max(a[0],b[0]),Math.min(a[1],b[1])],[Math.max(a[0],b[0]),Math.max(a[1],b[1])],[Math.min(a[0],b[0]),Math.max(a[1],b[1])]]);}
  ghost=active.kind==='node'?{vertex:active.id,drawingGraphId:active.drawingGraphId,pos:active.end,origin:active.origin}
   :active.kind==='handle'?{edge:active.id,drawingGraphId:active.drawingGraphId,pos:active.end}
   :active.kind==='edge'?{edge:active.id,drawingGraphId:active.drawingGraphId,
     pos:[active.origin[0]+active.end[0]-active.start[0],active.origin[1]+active.end[1]-active.start[1]]}:null;draw();
 });
 function release(e,cancel=false){
  cancelResizePreview();
  pointers.delete(e.pointerId);if(pointers.size<2)base=null;
  if(!active||active.pointer!==e.pointerId)return;const op=active;
  if(!cancel&&['resize','move-region'].includes(op.kind))op.end=regionPointerEnd(op,e);
  active=null;ghost=null;const g=o.drawingOnly&&op.drawingGraphId?graphById(op.drawingGraphId):o.graph();
  if(!cancel){
   const choose=()=>{if(op.graphId)o.selectGraph?.(op.graphId);else if(op.textId)o.selectTextRegion?.(Number(op.textId));};
   if(['resize','move-region'].includes(op.kind)){
    if(op.dragging){
      const points=regionPreviewPoints(op);
      if(points.length===op.points.length&&points.every((p,i)=>p.every((value,j)=>Math.abs(value-op.points[i][j])<1e-10)))return draw();
      if(op.isText)o.resizeTextRegion?.(Number(op.id),points);
      else {change(()=>o.resizeRegion?.(op.id,points,op.polygon),'region');
        const owner=o.model.getDocument().graphs.find(r=>r.id===op.id);if(owner&&!owner.edges.length)void scanFigureType(points,op.id);}
    }else if(op.isText)o.selectTextRegion?.(Number(op.id));else o.selectGraph?.(op.id);
   }
   if(op.kind==='freehand'){
    op.points.push(regionPoint(mouse(e)));
    const points=simplifyStroke(op.points);
    if(points.length>=3 && area(points)>=.00002){
      if(o.textOnly||o.scanOnly&&s.mode==='text_poly'){o.selectionChanged?.(points,true);status.textContent='已框选文字范围';}else commitRegion(points,true);
    }else if(distance(op.start,op.end)<4)choose();
    else status.textContent='请用一笔画出有面积的闭合范围';
   }
   if(op.kind==='pan'&&Math.hypot(e.clientX-op.start[0],e.clientY-op.start[1])<4){if(op.graphId||op.textId)choose();else o.clearSelection?.();}
   if(op.kind==='edge'&&g){const dx=op.end[0]-op.start[0],dy=op.end[1]-op.start[1];
     if(Math.hypot(dx,dy)>.004)change(()=>o.model.moveEdge(g.id,op.id,dx,dy,op.basePath),'geometry');o.selectEdge?.(op.id,g.id);}
   if(op.kind==='node'&&g){if(Math.hypot(op.start[0]-op.end[0],op.start[1]-op.end[1])>.004)change(()=>o.model.moveVertex(g.id,op.id,...op.end,op.origin),'geometry');o.selectNode?.(op.id,g.id);}
   if(op.kind==='bounds'||op.kind==='text_bounds'){
     const a=regionPoint(op.start),b=regionPoint(op.end),box=[Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[0],b[0]),Math.max(a[1],b[1])];
     if(box[2]-box[0]>.01 && box[3]-box[1]>.01){
       if(op.kind==='bounds'){
         commitRegion([[box[0],box[1]],[box[2],box[1]],
             [box[2],box[3]],[box[0],box[3]]],false);
       }
       else{
         s.textRegion=[[box[0],box[1]],[box[2],box[1]],[box[2],box[3]],[box[0],box[3]]];
         o.selectionChanged?.(s.textRegion,false);status.textContent='已框选文字范围';
       }
     }else if(distance(op.start,op.end)<4)choose();
   }
   if(op.kind==='handle'&&g){const edge=g.edges.find(x=>x.id===op.id),a=g.vertices.find(x=>x.id===edge?.from),b=g.vertices.find(x=>x.id===edge?.to);if(a&&b&&finite(a.x)&&finite(a.y)&&finite(b.x)&&finite(b.y))change(()=>o.model.setEdgePath(g.id,op.id,[[a.x,a.y],op.end,[b.x,b.y]]),'geometry');else status.textContent='请先校准这条边的两个端点';}
  }draw();
 }
 svg.addEventListener('pointerup',e=>release(e));svg.addEventListener('pointercancel',e=>release(e,true));
 svg.addEventListener('lostpointercapture',e=>release(e,true));
 scroll.addEventListener('wheel',e=>{if(!e.ctrlKey&&!e.metaKey)return;e.preventDefault();zoom(s.zoom*(e.deltaY>0?0.9:1.1));draw();rememberCamera();},{passive:false});
 const syncGeometryReady=()=>{const ready=loaded&&autoFitted&&scroll.clientWidth>0&&scroll.clientHeight>0;root.dataset.geometryReady=String(ready);svg.setAttribute('aria-busy',String(!ready));};
 function validCamera(camera){
  return camera&&(!o.scanOnly||camera.fitVersion===3)&&finite(camera.zoom)&&camera.zoom>0&&camera.world&&camera.center
   &&['left','top','right','bottom'].every(key=>finite(camera.world[key]))
   &&camera.world.right>camera.world.left&&camera.world.bottom>camera.world.top
   &&finite(camera.center.x)&&finite(camera.center.y);
 }
 function rememberCamera(){
  if(!viewState||!loaded||!autoFitted||cameraRestoring||!cameraSize
   ||cameraMode!==(mobileView.matches?'mobile':'desktop')
   ||cameraSize.width!==scroll.clientWidth||cameraSize.height!==scroll.clientHeight)return;
  const scale=scroll.clientWidth*s.zoom/100;
  if(scale<=0||scroll.clientHeight<=0)return;
  const camera={zoom:s.zoom,world:{...world},center:{
   x:world.left+(scroll.scrollLeft+scroll.clientWidth/2)/scale,
   y:world.top+(scroll.scrollTop+scroll.clientHeight/2)/(scale*h/w)}};
  if(o.scanOnly)camera.fitVersion=3;
  if(JSON.stringify(camera)!==JSON.stringify(viewState[cameraMode])){
   viewState[cameraMode]=camera;o.onViewChange?.();
  }
 }
 function restoreCamera(camera){
  s.zoom=boundedZoom(camera.zoom);Object.assign(world,camera.world);
  const scale=scroll.clientWidth*s.zoom/100,halfX=scroll.clientWidth/(2*scale),halfY=scroll.clientHeight/(2*scale*h/w);
  world.left=Math.min(world.left,camera.center.x-halfX);world.right=Math.max(world.right,camera.center.x+halfX);
  world.top=Math.min(world.top,camera.center.y-halfY);world.bottom=Math.max(world.bottom,camera.center.y+halfY);
  layoutWorld();updateZoomControls();
  const actualScale=scroll.clientWidth*s.zoom/100;
  scroll.scrollLeft=(camera.center.x-world.left)*actualScale-scroll.clientWidth/2;
  scroll.scrollTop=(camera.center.y-world.top)*actualScale*h/w-scroll.clientHeight/2;
  autoFitted=true;
 }
 function syncDrawingCamera(){
  if(!viewState||!loaded)return false;
  if(scroll.clientWidth<=0||scroll.clientHeight<=0){cameraSize=null;return true;}
  const mode=mobileView.matches?'mobile':'desktop',size={width:scroll.clientWidth,height:scroll.clientHeight};
  if(autoFitted&&!cameraFitPending&&mode===cameraMode&&cameraSize?.width===size.width&&cameraSize?.height===size.height){layoutWorld();draw();syncGeometryReady();return true;}
  const requestedFit=cameraFitPending,restoring=!requestedFit&&validCamera(viewState[mode]);cameraFitPending=false;
  cameraRestoring=true;cameraMode=mode;
  if(restoring)restoreCamera(viewState[mode]);
  else{autoFitted=false;fitImage();}
  cameraSize={width:scroll.clientWidth,height:scroll.clientHeight};
  draw();syncGeometryReady();
  // An automatic fit follows the panel as it resizes. Only persist a fit
  // here when the user requested it while the drawing was hidden.
  if(requestedFit||(!restoring&&o.scanOnly)){cameraRestoring=false;rememberCamera();cameraRestoring=true;}
  d.defaultView.cancelAnimationFrame(cameraFrame);
  cameraFrame=d.defaultView.requestAnimationFrame(()=>{cameraRestoring=false;});
  return true;
 }
 scroll.addEventListener('scroll',rememberCamera,{passive:true});
 function fitView(){
  // The image or a reused page can be opened while its panel is hidden.
  // Keep the requested fit pending until the viewport has real dimensions; later
  // edits and ordinary resizes must preserve the user's chosen camera.
  autoFitted=false;fitImage();draw();syncGeometryReady();
  if(viewState){
   cameraFitPending=!autoFitted;cameraMode=mobileView.matches?'mobile':'desktop';cameraSize={width:scroll.clientWidth,height:scroll.clientHeight};cameraRestoring=false;rememberCamera();
   // Hide/reveal can happen before the next paint. ResizeObserver then sees
   // the same final size and has no change to report, so retry this explicit
   // pending Fit once after layout. A genuinely hidden panel waits for its RO.
   d.defaultView.cancelAnimationFrame(pendingFitFrame);
   if(cameraFitPending)pendingFitFrame=d.defaultView.requestAnimationFrame(()=>{pendingFitFrame=0;syncDrawingCamera();});
  }
 }
 const prepareGeometry=()=>{loaded=true;if(!syncDrawingCamera())fitView();};
 if(o.blankCanvas){
  // A drawing's dimensions are known before paint. Restore its camera without
  // waiting for a placeholder image to decode or drawing at a provisional size.
  prepareGeometry();
 }else{
  image.onload=()=>{w=image.naturalWidth||1000;h=image.naturalHeight||1000;syncOriginal();buildSampler();prepareGeometry();};
  image.onerror=()=>{status.textContent='原图未能显示，可使用下方结构编辑';};image.src=o.originalUrl;zoom(s.zoom);draw();
 }
 const observer=typeof ResizeObserver==='function'?new ResizeObserver(()=>{if(!syncDrawingCamera()){if(loaded&&!autoFitted)fitImage();else layoutWorld();draw();syncGeometryReady();}}):null;observer?.observe(scroll);observer?.observe(viewControls);
 const resetInteraction=()=>{cancelResizePreview();active=null;ghost=null;base=null;pointers.clear();s.start=null;s.polygonDraft=[];scanSequence++;draw();};
 svg.addEventListener('keydown',e=>{if(e.key==='Escape')resetInteraction();});
 function getDrawingSvg(){
  // Serialize only the drawing, independently from the source photo, camera,
  // selection hit areas and editor controls. Keep the authored drawing ink
  // on the export's white paper and inline the other computed SVG properties.
  const output=E(d,'svg',{xmlns:NS,role:'img','aria-label':'绘图','data-source-width':w,'data-source-height':h}),defs=svg.querySelector('defs');
  const graphs=(o.drawingOnly?drawingGraphs():[o.graph?.()]).filter(graph=>graph?.vertices.length);
  output.exportVertexPositions=Object.fromEntries(graphs.map(graph=>[graph.id,
   Object.fromEntries(graph.vertices.map((vertex,index)=>[vertex.id,pos(vertex,index,graph,false)]))]));
  if(o.drawingOnly){
   const boundsById=new Map([...svg.querySelectorAll('[data-drawing-graph-id]')].map(layer=>
    [layer.dataset.drawingGraphId,drawingBounds(layer)]));
   const geometry=Object.fromEntries(Object.entries(output.exportVertexPositions).map(([id,vertices])=>
    [id,{vertices,bounds:boundsById.get(id)}]));
   output.setAttribute('data-drawing-geometry',JSON.stringify({width:w,height:h,graphs:geometry}));
  }
  if(defs)output.append(defs.cloneNode(true));
  const shapes=svg.querySelectorAll('.dge-overlay-edge,.dge-overlay-node');
  const authoredPaint=['fill','stroke','opacity'];
  const properties=[...authoredPaint,'stroke-width','stroke-dasharray','stroke-linecap','stroke-linejoin','paint-order','font-family','font-size','font-weight','text-anchor'];
  for(const original of shapes){
   const clone=original.cloneNode(true),source=[original,...original.querySelectorAll('*')],copies=[clone,...clone.querySelectorAll('*')];
   copies.forEach((node,index)=>{
    const sourceNode=source[index],style=d.defaultView.getComputedStyle(sourceNode);
    for(const name of properties){
     const authored=o.drawingOnly&&authoredPaint.includes(name)?sourceNode.style.getPropertyValue(name):'';
     node.style.setProperty(name,authored||style.getPropertyValue(name));
    }
    node.removeAttribute('tabindex');node.removeAttribute('data-vertex-id');node.removeAttribute('data-edge-id');
   });
   clone.querySelectorAll('.dge-overlay-hit,.dge-overlay-node-hit,.dge-overlay-handle').forEach(node=>node.remove());
   output.append(clone);
  }
  let x=0,y=0,width=1000,height=700;
  const bounds=drawingBounds();
  if(bounds){const padding=32/renderScale();
   x=bounds.x-padding;y=bounds.y-padding;
   width=Math.max(64,bounds.width+padding*2);height=Math.max(64,bounds.height+padding*2);}
  output.setAttribute('viewBox',[x,y,width,height].join(' '));output.setAttribute('width',String(Math.ceil(width)));output.setAttribute('height',String(Math.ceil(height)));
  const background=E(d,'rect',{x,y,width,height,fill:'#ffffff'});output.insertBefore(background,output.firstChild);
  return output;
 }
 return {refresh:draw,fitView,resetInteraction,state:s,getDrawingSvg,placeDrawingGraph,destroy(){rememberCamera();d.defaultView.cancelAnimationFrame(cameraFrame);d.defaultView.cancelAnimationFrame(pendingFitFrame);cancelResizePreview();observer?.disconnect();image.onload=null;image.onerror=null;host.replaceChildren();}};
}
root.DMateGraphOverlay={mount,nearestRegionBoundary};if(typeof module!=='undefined'&&module.exports)module.exports={mount,nearestRegionBoundary};
})(typeof window!=='undefined'?window:globalThis);
