(function(root){
 'use strict';
const uiText=(source,english)=>root.DMateI18n?.t?.(source,english)??source;
 const clone=v=>JSON.parse(JSON.stringify(v));
 const blank=(name='我的图形')=>({body_text:'',graphs:[{id:'G1',name,directed:false,weighted:false,vertices:[],edges:[]}]});
 const emptyDocument=()=>({body_text:'',graphs:[]});
 const id=()=>root.crypto?.randomUUID?.()||'drawing-'+Date.now()+'-'+Math.random().toString(36).slice(2);
 const goodDocument=v=>v&&typeof v==='object'&&Array.isArray(v.graphs)&&v.graphs.length>0&&v.graphs.every(g=>g&&typeof g==='object'&&Array.isArray(g.vertices)&&Array.isArray(g.edges));
 const meaningfulDocument=v=>goodDocument(v)&&(String(v.body_text||'').trim()||v.graphs.some(g=>g.vertices.length||g.edges.length||String(g.name||'').trim()&&!['我的图形','图 1','图1'].includes(String(g.name).trim())));
 const caption=v=>String(v||'未命名绘图').trim().slice(0,80)||'未命名绘图';
 const nameTokens={'¬':'NOT','∧':'AND','∨':'OR','→':'IMPLIES','↔':'IFF','⊕':'XOR','−':'NEG','-':'NEG','+':'PLUS','∞':'INF','∅':'EMPTY','∈':'IN','∉':'NOTIN','×':'X','⊗':'TIMES','·':''};
 const asciiName=(value,fallback)=>{
  const source=String(value??'').normalize('NFKC');let output='';
  for(const character of source){
   if(Object.prototype.hasOwnProperty.call(nameTokens,character)){output+=nameTokens[character];continue;}
   if(/[A-Za-z0-9]/.test(character))output+=character;
  }
  return output.slice(0,80)||fallback;
 };
 const uniqueAsciiName=(value,fallback,used)=>{
  const base=asciiName(value,fallback);let candidate=base,suffix=2;
  while(used.has(candidate))candidate=base+suffix++;
  used.add(candidate);return candidate;
 };
 const fingerprint=v=>JSON.stringify(v);
 function mount(host,options={}){
  const doc=host.ownerDocument,win=doc.defaultView;
  if(!root.DMateGraphEditor?.mount)throw new Error(uiText('绘图模块未加载，请刷新后重试。'));
  const key=String(options.storageKey||'dmate:graph-gallery:v1:guest');
  const persistence=options.persistence;
  if(persistence&&typeof persistence.save!=='function')throw new Error('Drawing persistence requires a save function');
  const persistent=!persistence&&options.persistent===true,sessionState=persistence?{}:options.sessionState||{};
  // Online callers retain every feature. Embedded offline owners can omit
  // remote actions entirely, including their controls and event handlers.
  const features={ai:options.features?.ai!==false,upload:options.features?.upload!==false};
  let pages=[],activeId='',editor=null,timer=null,destroyed=false,persistError='',aiAbort=null,aiEpoch=0,exportBusy=false,panelMode='',uploadBusy=false;
  let editorVersion=0;
  let savedRaw='',restoredGallery=false,exportPreview=null,exportPreviewUrl='',chromeFrame=0,observedView=null,observedViewport=null,observedPalette=null,toolsExpanded=false,deletePending=null;
  let noticeFrame=0,noticeCurrent='',noticeQueue=[],persistNoticeShown='';
  let galleryMetadata={};
  let saveQueue=Promise.resolve(true),pendingSaves=0,queuedRaw='';
  const el=(tag,className,text)=>{const n=doc.createElement(tag);if(className)n.className=className;if(text!==undefined)n.textContent=text;return n;};
  const button=(text,fn,className)=>{const b=el('button',className,text);b.type='button';b.addEventListener('click',event=>{event.stopPropagation();if(!destroyed)void fn();});return b;};
  const imageIcon=()=>{const svg=doc.createElementNS('http://www.w3.org/2000/svg','svg');
   for(const [key,value] of Object.entries({class:'dmate-lucide-icon',width:20,height:20,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':1.8,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true',focusable:'false','data-icon':'image'}))svg.setAttribute(key,String(value));
   for(const [tag,attributes] of [['rect',{width:18,height:18,x:3,y:3,rx:2,ry:2}],['circle',{cx:9,cy:9,r:2}],['path',{d:'m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21'}]]){const part=doc.createElementNS(svg.namespaceURI,tag);for(const [key,value] of Object.entries(attributes))part.setAttribute(key,String(value));svg.append(part);}return svg;};
  const shell=el('section','dmate-drawing-workspace'),top=el('div','ddw-header'),name=el('input','ddw-name');
  name.type='text';name.maxLength=80;name.setAttribute('aria-label','绘图名称');
  const actions=el('div','ddw-page-actions'),body=el('div','ddw-body'),editorHost=el('div','ddw-editor'),canvasControls=el('div','ddw-canvas-controls'),rail=el('div','ddw-side-actions'),panel=el('aside','ddw-side-panel'),noticeOwner=el('div','ddw-notice-owner');
  noticeOwner.hidden=true;
  const settingsButton=button('绘图设置',()=>toggleEditorPanel('graphs')),informationButton=button('图形信息',()=>toggleEditorPanel('results'));
  settingsButton.hidden=true;
  const historyButton=button('历史绘图',()=>togglePanel('history')),aiButton=features.ai?button(uiText('AI指导/生图','AI guidance / diagram'),()=>openAiDialog()):null;
  if(aiButton){aiButton.dataset.drawingAiAssistant='true';aiButton.setAttribute('aria-expanded','false');aiButton.setAttribute('aria-haspopup','dialog');aiButton.setAttribute('aria-busy','false');}
  rail.setAttribute('role','toolbar');rail.setAttribute('aria-label','绘图面板');
  settingsButton.setAttribute('aria-expanded','false');informationButton.setAttribute('aria-expanded','false');
  historyButton.setAttribute('aria-expanded','false');
  const newButton=button('新建空白页',()=>newPage()),exportButton=button('',()=>exportImage(),'ddw-header-export'),uploadButton=features.upload?button('上传',()=>uploadImage(),'ddw-primary ddw-upload-button'):null;
  exportButton.dataset.drawingExport='true';exportButton.title=uiText('以图片形式导出','Export as image');exportButton.setAttribute('aria-label',exportButton.title);exportButton.append(imageIcon());
  actions.append(newButton,historyButton);if(uploadButton)actions.append(uploadButton);top.append(name,actions);rail.append(settingsButton,informationButton);if(aiButton)rail.append(aiButton);body.append(editorHost);shell.append(top,body,panel,noticeOwner);host.replaceChildren(shell);host.classList.add('has-drawing-workspace');
  const exportHeader=host.closest('.graph-editor-dialog')?.querySelector(':scope > .graph-editor-dialog-head')||top;
  let requirement='',nameFollowsGraph=false,aiRequest=null,applyingAiDocument=false;
  const active=()=>pages.find(p=>p.id===activeId);
  // A canvas owns one continuous transcript. Migrate saved messages from the
  // old multi-chat format once, without dropping any of the user's messages.
  const normalizedAiPages=new WeakSet();
  function normalizeAiPage(page,recoverPending=false){
   if(!features.ai||!page||typeof page!=='object')return page;
   if(!normalizedAiPages.has(page)){
    const legacy=Array.isArray(page.aiConversations)?page.aiConversations.flatMap(row=>Array.isArray(row?.messages)?row.messages:[]):[];
    const source=Array.isArray(page.aiMessages)?page.aiMessages:legacy;
    const seen=new Set();
    page.aiMessages=source.filter(message=>message&&['user','assistant'].includes(message.role)&&typeof message.content==='string').map(message=>{
     let messageId=typeof message.id==='string'&&message.id&&!seen.has(message.id)?message.id:id();seen.add(messageId);
     return {id:messageId,role:message.role,content:message.content,createdAt:Number(message.createdAt)||Date.now(),kind:typeof message.kind==='string'?message.kind:'text',status:typeof message.status==='string'?message.status:'complete',...(typeof message.graphId==='string'?{graphId:message.graphId.slice(0,128)}:{}),...(typeof message.graphName==='string'?{graphName:message.graphName.slice(0,128)}:{})};
    });
    delete page.aiConversations;
    delete page.activeAiConversationId;
    if(recoverPending)for(const message of page.aiMessages)if(message.status==='pending'){
     message.status='cancelled';message.kind='cancelled';message.content=uiText('已取消。','Cancelled.');
    }
    normalizedAiPages.add(page);
   }
   return page;
  }
  const aiDialog=features.ai?el('dialog','modal-card ddw-ai-dialog'):null;
  let aiTranscript=null,aiInput=null,aiSend=null,aiInputBox=null;
  const aiDrafts=new Map();
  function conversationHistory(messages,selectedGraphId){
   const history=(Array.isArray(messages)?messages:[]).filter((message,i,rows)=>
    !(message.role==='user'&&rows[i+1]?.role==='assistant'&&rows[i+1].status!=='complete')&&
    message?.status==='complete'&&['user','assistant'].includes(message.role)&&
    typeof message.content==='string'&&message.content.trim());
   const classifier=root.DMateExerciseIntent;
   const selected=new Map();let bytes=0;
   const add=index=>{
    if(index<0||selected.has(index)||selected.size>=192)return;
    const message=history[index];if(!message)return;
    const item={role:message.role,content:message.content.trim()};
    if(message.graphId)item.graph_id=message.graphId;
    if(message.graphName)item.graph_name=message.graphName;
    if(['generated','edited','guidance','clarification'].includes(message.kind))item.action=message.kind;
    const size=new TextEncoder().encode(JSON.stringify(item)).length+1;
    if(bytes+size>160000)return;
    bytes+=size;selected.set(index,item);
   };
   // Keep the latest change and the question that led to it for each graph.
   const changes=new Set();
   for(let i=history.length-1;i>0&&changes.size<12;i--){
    const m=history[i];
    if(m.kind!=='edited'||!m.graphId||changes.has(m.graphId))continue;
    changes.add(m.graphId);add(i);if(history[i-1].role==='user')add(i-1);
   }
   // The browser only bounds the transport; the server selects task context.
   // Do not throw away history just because a follow-up contains no keywords.
   for(let i=history.length-1;i>=Math.max(0,history.length-16);i--)add(i);
   for(const predicate of ['isPersistentContext','isContextCorrection']){
    const candidates=history.map((m,i)=>m.role==='user'&&classifier?.[predicate]?.(m.content)?i:-1).filter(i=>i>=0);
    for(const i of candidates.slice(-8).reverse())add(i);
   }
   const seen=new Set();
   if(selectedGraphId){
    for(let i=history.length-1;i>=0;i--){
     const m=history[i];if(m.kind!=='generated'||m.graphId!==selectedGraphId)continue;
     seen.add(m.graphId);add(i);
     for(let j=i-1;j>=0;j--)if(history[j].role==='user'){add(j);break;}
     break;
    }
   }
   for(let i=history.length-1;i>=0;i--){
    const m=history[i];if(m.kind!=='generated'||!m.graphId||seen.has(m.graphId))continue;
    seen.add(m.graphId);add(i);
    for(let j=i-1;j>=0;j--)if(history[j].role==='user'){add(j);break;}
    if(seen.size>=16)break;
   }
   for(let i=history.length-1;i>=0;i--)add(i);
   return [...selected.entries()].sort((a,b)=>a[0]-b[0]).map(([,item])=>item);
  }
  function showNextNotice(){
   if(destroyed||noticeFrame||noticeCurrent||!noticeQueue.length)return;
   // Mount runs before the outer drawing dialog opens. Defer its first notice
   // and recheck ownership/lifetime before entering the native top layer.
   noticeFrame=win.requestAnimationFrame(()=>{
    noticeFrame=0;const parent=noticeOwner.closest('dialog');
    if(destroyed||!noticeOwner.isConnected||(parent&&!parent.open)){noticeQueue=[];return;}
    const next=noticeQueue.shift();
    if(next.isCurrent&&!next.isCurrent()){showNextNotice();return;}
    if(next.persistent&&next.message!==persistError){showNextNotice();return;}
    if(typeof root.DMateDeleteConfirm?.request!=='function')return;
    noticeCurrent=next.message;if(next.persistent)persistNoticeShown=next.message;
    void root.DMateDeleteConfirm.request(noticeOwner,{title:'绘图提示',body:next.message,noticeOnly:true})
     .finally(()=>{noticeCurrent='';showNextNotice();});
   });
  }
  function setStatus(message,isCurrent){
   if(destroyed)return;
   const value=String(message||persistError||'').trim();if(!value)return;
   const persistent=Boolean(persistError&&value===persistError);
   if((persistent&&persistNoticeShown===value)||noticeCurrent===value||noticeQueue.some(item=>item.message===value&&(!item.isCurrent||item.isCurrent())))return;
   noticeQueue.push({message:value,persistent,isCurrent});showNextNotice();
  }
  function abortAiRequest(){
   const request=aiRequest;aiEpoch++;aiAbort?.abort();aiAbort=null;aiRequest=null;
   if(request){
    const page=pages.find(row=>row.id===request.pageId);
    const message=page?.aiMessages?.find(row=>row.id===request.pendingMessageId);
    if(message?.status==='pending'){message.status='cancelled';message.kind='cancelled';message.content=uiText('已取消。','Cancelled.');}
    if(page){page.updatedAt=Date.now();if(!destroyed)persist();}
   }
  }
  function invalidateAnswer(){if(aiAbort){abortAiRequest();if(aiDialog?.open&&!destroyed)renderAiTranscript();}syncChrome();}
  function editorPanel(key){return editorHost.querySelector('.dge-float-panel[data-panel-key="'+key+'"]');}
  function closeEditorPanels(){for(const item of editorHost.querySelectorAll('.dge-floating-actions > details[open]'))item.querySelector(':scope > summary')?.click();}
  function closeTools(){toolsExpanded=false;const palette=editorHost.querySelector('.dge-tool-palette');if(palette)palette.open=false;}
  function dismissPanels(){closeTools();closeEditorPanels();panelMode='';renderPanel();syncChrome();}
  function toggleTools(){if(!active()){newPage();if(!active())return;}const next=!toolsExpanded;editorHost.querySelector('.dge-selection-panel .dge-panel-close')?.click();closeEditorPanels();panelMode='';renderPanel();toolsExpanded=next;syncChrome();}
  function toggleEditorPanel(key){
   if(!active())return;
   closeTools();editorHost.querySelector('.dge-selection-panel .dge-panel-close')?.click();panelMode='';renderPanel();
   editorPanel(key)?.querySelector(':scope > summary')?.click();syncChrome();
  }
  function positionPopover(content,trigger,alignLeft=false){
   if(!content||!trigger)return;
   content.style.visibility='hidden';
   const viewport=win.visualViewport,margin=8,gap=8,viewportLeft=viewport?.offsetLeft||0,viewportTop=viewport?.offsetTop||0;
   let leftEdge=viewportLeft+margin,topEdge=viewportTop+margin;
   let rightEdge=viewportLeft+(viewport?.width||win.innerWidth)-margin,bottomEdge=viewportTop+(viewport?.height||win.innerHeight)-margin;
   // Embedded editors have their own border inside the viewport. Keep every
   // popover inset from that frame instead of letting their edges coincide.
   const hostBox=host.closest('.graph-editor-dialog')?.getBoundingClientRect();
   if(hostBox?.width&&hostBox.height){
    leftEdge=Math.max(leftEdge,hostBox.left+margin);topEdge=Math.max(topEdge,hostBox.top+margin);
    rightEdge=Math.min(rightEdge,hostBox.right-margin);bottomEdge=Math.min(bottomEdge,hostBox.bottom-margin);
   }
   const anchor=trigger.getBoundingClientRect();
   const canvasBox=content.matches('.dge-float-content,.dge-overlay-tools')
    ?editorHost.querySelector('.ddw-canvas-frame')?.getBoundingClientRect():null;
   if(canvasBox?.width&&canvasBox.height){
    const canvasLeft=Math.max(leftEdge,canvasBox.left+margin),canvasRight=Math.min(rightEdge,canvasBox.right-margin);
    if(canvasRight>canvasLeft){leftEdge=canvasLeft;rightEdge=canvasRight;}
    const canvasTop=Math.max(topEdge,canvasBox.top+margin),canvasBottom=Math.min(bottomEdge,canvasBox.bottom-margin);
    const aboveBottom=Math.min(bottomEdge,canvasBox.top-margin),belowTop=Math.max(topEdge,canvasBox.bottom+margin);
    const aboveSpace=Math.max(0,aboveBottom-topEdge),belowSpace=Math.max(0,bottomEdge-belowTop);
    const insideSpace=Math.max(0,Math.min(canvasBottom,anchor.top-gap)-canvasTop,
     canvasBottom-Math.max(canvasTop,anchor.bottom+gap));
    // Prefer the white canvas interior. Short screens can instead use a
    // separate area above/below it, with a gap rather than a crossing border.
    if(insideSpace<120&&aboveSpace>insideSpace&&aboveSpace>=belowSpace)bottomEdge=aboveBottom;
    else if(insideSpace<120&&belowSpace>insideSpace)topEdge=belowTop;
    else if(canvasBottom>canvasTop){topEdge=canvasTop;bottomEdge=canvasBottom;}
   }
   const availableWidth=Math.max(1,rightEdge-leftEdge),availableHeight=Math.max(1,bottomEdge-topEdge);
   const below=bottomEdge-anchor.bottom-gap,above=anchor.top-gap-topEdge;
   const upwards=below<120&&above>below,space=Math.min(availableHeight,Math.max(40,upwards?above:below));
   content.style.maxHeight=space+'px';content.style.maxWidth=availableWidth+'px';
   // A host can create a fixed containing block (for example will-change:
   // transform on the offline main). Measure its origin instead of assuming
   // that fixed left/top are viewport coordinates.
   content.style.left='0px';content.style.right='auto';content.style.top='0px';
   const box=content.getBoundingClientRect(),left=Math.max(leftEdge,Math.min(alignLeft?anchor.left:anchor.right-box.width,rightEdge-box.width));
   const top=Math.max(topEdge,Math.min(upwards?anchor.top-gap-box.height:anchor.bottom+gap,bottomEdge-box.height));
   content.style.left=(left-box.left)+'px';content.style.top=(top-box.top)+'px';content.style.visibility='visible';
  }
  const documentScrolled=event=>{
   if(event.target===observedViewport||event.target?.closest?.('.ddw-side-panel,.dge-float-content,.dge-overlay-tools'))return;
   queueChrome();
  };
  function syncChrome(){
   if(destroyed)return;
   const viewport=editorHost.querySelector('.dge-overlay-viewport'),palette=editorHost.querySelector('.dge-tool-palette');
   // The editor rebuilds its action row while retaining the canvas. Reattach
   // that canvas's existing zoom controls instead of replacing their handlers.
   const view=editorHost.querySelector('.dge-view-controls')||(viewport===observedViewport?observedView:null);
   const topLine=editorHost.querySelector(':scope > .dge-topline');
   if(view&&topLine&&view.parentElement!==topLine)topLine.append(view);
   if(resizeObserver&&observedView!==view){if(observedView)resizeObserver.unobserve(observedView);observedView=view;if(view)resizeObserver.observe(view);}
   if(observedViewport!==viewport){
    if(observedViewport)resizeObserver?.unobserve(observedViewport);
    observedViewport=viewport;
    if(viewport){
     if(!viewport.parentElement.classList.contains('ddw-canvas-frame')){const frame=el('div','ddw-canvas-frame');viewport.before(frame);frame.append(viewport);}
     viewport.style.removeProperty('clip-path');
     resizeObserver?.observe(viewport);
    }
   }
   if(palette&&observedPalette!==palette){
    observedPalette=palette;const trigger=palette.querySelector(':scope > summary');
    trigger?.setAttribute('aria-label','绘图工具');trigger?.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();toggleTools();});
   }
   const empty=!active(),disabled=exportBusy||Boolean(exportPreview);name.disabled=empty||disabled;editorHost.inert=disabled;rail.inert=disabled;
   exportButton.disabled=empty||disabled||!currentDocument().graphs.some(graph=>graph.vertices.length);exportButton.setAttribute('aria-busy',String(exportBusy));
   if(viewport)viewport.inert=empty;
   settingsButton.disabled=empty||disabled;informationButton.disabled=empty||disabled;
   if(aiButton){aiButton.disabled=empty||disabled;aiButton.setAttribute('aria-busy',String(Boolean(aiAbort)));}
   if(aiSend){aiSend.disabled=disabled||(!aiAbort&&(!aiInput?.value.trim()||!active()));aiSend.classList.toggle('ai-stop-button',Boolean(aiAbort));aiSend.setAttribute('aria-label',aiAbort?uiText('停止','Stop'):uiText('发送','Send'));aiSend.title=aiSend.getAttribute('aria-label');}
   shell.classList.toggle('is-empty',empty);
   if(palette){palette.open=toolsExpanded&&!empty;const trigger=palette.querySelector(':scope > summary');trigger?.setAttribute('aria-expanded',String(palette.open));trigger?.setAttribute('aria-disabled',String(disabled));}
   const editorOpen=Boolean(editorHost.querySelector('.dge-floating-actions > details[open]'));
   const properties=editorHost.querySelector('.dge-selection-panel');
   const propertyOpen=Boolean(properties?.childElementCount);
   settingsButton.setAttribute('aria-expanded',String(Boolean(editorPanel('graphs')?.open)));
   informationButton.setAttribute('aria-expanded',String(Boolean(editorPanel('results')?.open)));
   shell.dataset.panelOpen=String(Boolean(panelMode||editorOpen||propertyOpen||toolsExpanded));
   // The frame never pans. Own these positions through scoped CSS variables
   // so the overlay's standalone inline palette placement cannot compete.
   const origin=body.getBoundingClientRect(),frame=viewport?.parentElement;
   if(frame&&palette){
    if(canvasControls.parentElement!==frame.parentElement)frame.after(canvasControls);
    if(palette.parentElement!==canvasControls)canvasControls.replaceChildren(palette,rail);
    const canvasBox=frame.getBoundingClientRect(),anchor=canvasControls.offsetParent?.getBoundingClientRect()||origin;
    const inset=canvasBox.width<=600?8:18;
    canvasControls.style.left=(canvasBox.left-anchor.left+inset)+'px';
    canvasControls.style.right=(anchor.right-canvasBox.right+inset)+'px';
    canvasControls.style.top=(canvasBox.top-anchor.top+inset)+'px';
   }
   const top=canvasControls.isConnected?canvasControls.getBoundingClientRect().bottom-origin.top+8:8;
   body.style.setProperty('--ddw-panel-top',top+'px');
   const propertyOrigin=editorHost.querySelector('.dge-workspace')?.getBoundingClientRect()||origin;
   body.style.setProperty('--ddw-property-top',Math.max(0,origin.top+top-propertyOrigin.top)+'px');
   const visibleBottom=(win.visualViewport?.offsetTop||0)+(win.visualViewport?.height||win.innerHeight);
   body.style.setProperty('--ddw-property-bottom',Math.max(12,propertyOrigin.bottom-visibleBottom+8)+'px');
   body.style.setProperty('--ddw-panel-space',Math.max(90,origin.height-top-10)+'px');
   if(panelMode==='history')positionPopover(panel,historyButton);
   for(const [key,trigger] of [['graphs',settingsButton],['results',informationButton]]){const item=editorPanel(key);if(item?.open)positionPopover(item.querySelector(':scope > .dge-float-content'),trigger,key==='graphs'&&win.innerWidth<=900);}
   if(palette?.open)positionPopover(palette.querySelector(':scope > .dge-overlay-tools'),palette.querySelector(':scope > summary'),true);
  }
  function queueChrome(){if(!chromeFrame&&!destroyed)chromeFrame=win.requestAnimationFrame(()=>{chromeFrame=0;syncChrome();});}
  const chromeObserver=new win.MutationObserver(queueChrome);chromeObserver.observe(editorHost,{childList:true,subtree:true});
  const resizeObserver=typeof win.ResizeObserver==='function'?new win.ResizeObserver(queueChrome):null;resizeObserver?.observe(body);
  editorHost.addEventListener('toggle',queueChrome,true);
  editorHost.addEventListener('pointerdown',event=>{if(panelMode&&event.target.closest('.dge-overlay-node,.dge-overlay-edge,.dge-overlay-handle'))dismissPanels();},true);
  const outsidePointer=event=>{
   if(destroyed||aiDialog?.open||exportPreview||deletePending||noticeCurrent||!event.target?.closest)return;
   if(!panelMode&&!toolsExpanded&&!editorHost.querySelector('.dge-floating-actions > details[open]'))return;
   if(event.target.closest('.ddw-side-actions,.ddw-side-panel,.dge-float-content,.dge-tool-palette')||historyButton.contains(event.target))return;
   dismissPanels();
  };
  const escapeKey=event=>{
   if(event.key!=='Escape'||aiDialog?.open||exportPreview||deletePending||noticeCurrent||(!panelMode&&!toolsExpanded&&!editorHost.querySelector('.dge-floating-actions > details[open]')))return;
   event.preventDefault();event.stopPropagation();const focus=panelMode==='history'?historyButton:editorPanel('graphs')?.open?settingsButton:editorPanel('results')?.open?informationButton:editorHost.querySelector('.dge-tool-palette > summary');
   dismissPanels();focus?.focus({preventScroll:true});
  };
  doc.addEventListener('pointerdown',outsidePointer,true);doc.addEventListener('keydown',escapeKey,true);
  win.addEventListener('resize',queueChrome);doc.addEventListener('scroll',documentScrolled,true);win.visualViewport?.addEventListener('resize',queueChrome);win.visualViewport?.addEventListener('scroll',queueChrome);
  function currentDocument(){return editor?.getDocument?.()||active()?.document||emptyDocument();}
  function collect(){const p=active();if(!p)return;const value=clone(currentDocument()),title=caption(name.value);
   const changed=!persistence||fingerprint(p.document)!==fingerprint(value)||p.name!==title;
   p.document=value;p.name=title;if(changed)p.updatedAt=Date.now();}
  function saveFailure(error){
   if(error?.code==='CONFLICT')return uiText('此绘图库已在另一个页面修改，当前绘图仍保留，请重新打开后重试。','This gallery changed in another page. Your current drawing is retained; reopen it and retry.');
   const reason={
    QUOTA_EXCEEDED:uiText('此设备存储空间不足。','This device has insufficient storage space.'),
    TOO_LARGE:uiText('绘图库超过保存大小限制。','The gallery exceeds the storage size limit.'),
    CLOSED:uiText('账号状态已变化，请重新打开离线页面。','The account state changed; reopen the offline page.'),
    STORAGE_BLOCKED:uiText('请关闭旧版离线页面后重试。','Close older offline pages and retry.'),
    KEYSTORE_UNAVAILABLE:uiText('系统密钥库暂时无法使用或已锁定。','The system key store is unavailable or locked.')
   }[error?.code];
   return reason?uiText('绘图未能保存：','The drawing could not be saved: ')+reason+' '+uiText('当前内容仍在本页保留，请重试后再关闭页面。','It remains on this page; retry before closing.')
    :uiText('绘图未能保存，当前内容仍在本页保留，请重试后再关闭页面。','The drawing could not be saved. It remains on this page; retry before closing.');
  }
  function persist(notify=true){
   clearTimeout(timer);timer=null;if(destroyed)return false;
   const payload=JSON.stringify({...galleryMetadata,version:2,activeId,pages});
   // Keep the complete gallery in this owner's page memory even when storage
   // is full. Closing the drawing dialog must not discard that newer draft.
   sessionState.gallery=payload;
   if(persistence){
    if(!pendingSaves&&payload===savedRaw&&!sessionState.galleryDirty)return true;
    if(pendingSaves&&payload===queuedRaw)return false;
    sessionState.galleryDirty=true;queuedRaw=payload;pendingSaves++;
    const snapshot=JSON.parse(payload);
    saveQueue=saveQueue.then(async()=>{
     try{
      if(destroyed)return false;
      const result=await persistence.save(snapshot);
      if(result===false)throw new Error('Drawing save did not commit');
      savedRaw=payload;
      // An older completed write must not acknowledge a newer drawing draft.
      if(sessionState.gallery===payload&&!timer){sessionState.galleryDirty=false;persistError='';persistNoticeShown='';}
      return true;
     }catch(error){
      sessionState.galleryDirty=true;
      persistError=saveFailure(error);
      if(notify&&!destroyed)setStatus();
      return false;
     }finally{pendingSaves--;if(!pendingSaves)queuedRaw='';}
    });
    return false;
   }
   if(payload===savedRaw&&!sessionState.galleryDirty)return true;
   try{if(sessionState.gallerySaveFailed)throw new Error('Guest gallery checkpoint failed');if(persistent)win.localStorage.setItem(key,payload);sessionState.galleryDirty=false;savedRaw=payload;persistError='';persistNoticeShown='';return true;}
   catch(_){sessionState.galleryDirty=true;persistError='此设备存储不足，当前绘图仍在本页保留；请导出图片后再关闭页面。';if(notify)setStatus();return false;}
  }
  async function flush(){
   if(destroyed)return false;
   collect();persist();
   let observed,result;
   do{observed=saveQueue;result=await observed;}while(!destroyed&&observed!==saveQueue);
   return persistence?Boolean(result&&!sessionState.galleryDirty):!sessionState.galleryDirty;
  }
  function schedule(){if(persistence)sessionState.galleryDirty=true;clearTimeout(timer);timer=win.setTimeout(()=>persist(),350);}
  function mountPage(){
   let previousSelection=null;
   const version=++editorVersion,current=()=>!destroyed&&version===editorVersion;
   editor?.destroy();editor=null;const p=active(),documentValue=p?.document||emptyDocument();
   if(p)normalizeAiPage(p,true);
   name.value=p?.name||'';nameFollowsGraph=false;requirement=p?.requirement||'';
   const initial=p?blank(p.name):emptyDocument();
   if(p&&(!p.viewState||typeof p.viewState!=='object'||Array.isArray(p.viewState)))p.viewState={};
   editor=root.DMateGraphEditor.mount(editorHost,{document:clone(documentValue),initialDocument:initial,blankCanvas:true,drawingOnly:true,viewState:p?.viewState,
    onViewChange:()=>{if(current())schedule();},
    onSelectionChange:state=>{
     const visible=Boolean(state?.hasSelection&&state.graphId);
     const selection=visible?(state.selectionKey||state.graphId):null;
     if(visible&&current()&&p&&!applyingAiDocument&&selection!==previousSelection)p.aiFocusGraphId=state.graphId;
     previousSelection=selection;
     settingsButton.hidden=!visible;
     if(!visible){const settings=editorPanel('graphs');if(settings?.open)settings.querySelector(':scope > summary')?.click();}
     queueChrome();
    },
    onChange:value=>{if(!current()||!p)return;p.document=clone(value);p.updatedAt=Date.now();
     if(nameFollowsGraph&&doc.activeElement!==name&&value.graphs[0]){p.name=caption(value.graphs[0].name);name.value=p.name;}
     options.onChange?.(clone(value));if(!applyingAiDocument)invalidateAnswer();schedule();},
    onConfirm:async value=>{if(!current()||!p)return;p.document=clone(value);p.name=caption(name.value);p.updatedAt=Date.now();const saved=persistence?await flush():persist();if(!saved)throw new Error(persistError);if(current()&&panelMode==='history')renderPanel();}
   });
   const mountedDocument=currentDocument();if(p)p.document=clone(mountedDocument);
   options.onChange?.(clone(mountedDocument));renderPanel();syncChrome();
  }
  function switchPage(pageId){
   const index=pages.findIndex(p=>p.id===pageId);
   if(index<0||pageId===activeId)return;
   const offset=index>pages.findIndex(p=>p.id===activeId)?14:-14;
   cancelDelete();collect();abortAiRequest();activeId=pageId;mountPage();persist();setStatus('');
   if(!win.matchMedia('(prefers-reduced-motion: reduce)').matches){
    const viewport=editorHost.querySelector('.dge-overlay[data-geometry-ready="true"] .dge-overlay-viewport');
    viewport?.animate?.([
     {transform:`translateX(${offset}px)`,opacity:.75},
     {transform:'translateX(0)',opacity:1}
    ],{duration:180,easing:'cubic-bezier(.2,.7,.3,1)'});
   }
  }
  function newPage(){
   if(pages.length>=50){setStatus('最多保留 50 张绘图，请先导出并删除不再需要的历史绘图。');return;}
   cancelDelete();collect();persist();abortAiRequest();const pageName=uiText('绘图 '+(pages.length+1),'Drawing '+(pages.length+1)),p={id:id(),name:pageName,document:blank(pageName),requirement:'',...(features.ai?{aiMessages:[]}:{}),createdAt:Date.now(),updatedAt:Date.now()};pages.push(p);activeId=p.id;persist();mountPage();setStatus('');
  }
  function togglePanel(mode){
   closeTools();editorHost.querySelector('.dge-selection-panel .dge-panel-close')?.click();closeEditorPanels();
   const next=panelMode===mode?'':mode;
   panelMode=next;renderPanel();syncChrome();
  }
  function renderPanel(){
   panel.style.visibility='hidden';panel.hidden=!panelMode;panel.replaceChildren();
   historyButton.setAttribute('aria-expanded',String(panelMode==='history'));
   if(!panelMode){syncChrome();return;}
   panel.setAttribute('aria-label',uiText('历史绘图','Drawing history'));
   if(panelMode==='history'){
    const list=el('div','ddw-history-list');
    // The persisted array is the creation order; visiting or editing a page
    // must not move any of the history controls under the user's pointer.
    pages.forEach(p=>{
     const row=el('div','ddw-history-item'+(p.id===activeId?' is-current':'')),open=button(p.name,()=>switchPage(p.id),'ddw-history-open');
     open.setAttribute('data-i18n-content','');
     open.setAttribute('aria-current',String(p.id===activeId));
     const remove=button('',()=>requestRemovePage(p.id,remove),'ddw-history-delete');remove.setAttribute('aria-label',uiText('删除绘图：'+p.name+'（'+p.id+'）','Delete drawing: '+p.name+'（'+p.id+'）'));remove.title=uiText('删除绘图','Delete drawing');remove.disabled=Boolean(deletePending);
     row.append(open,remove);list.append(row);
    });if(!pages.length)list.append(el('p','ddw-history-empty','无'));panel.append(list);
   }
   syncChrome();
  }
  function resizeAiInput(){
   if(!aiInput)return;
   const base=win.matchMedia('(max-width:680px)').matches?36:38;
   aiInput.style.setProperty('height',base+'px','important');
   const height=Math.min(162,Math.max(base,aiInput.scrollHeight));
   aiInput.style.setProperty('height',height+'px','important');
   aiInput.style.overflowY=aiInput.scrollHeight>height?'auto':'hidden';
   aiInputBox.classList.toggle('composer-expanded',height>base);
  }
  function submitAi(){
   if(aiAbort){abortAiRequest();renderAiTranscript();return;}
   if(!aiInput||aiSend.disabled||!active()||!aiInput.value.trim())return;
   const value=aiInput.value;aiInput.value='';aiDrafts.delete(activeId);resizeAiInput();
   void sendAiMessage(value);
  }
  function openAiDialog(){
   if(!aiDialog||destroyed||!active())return;
   dismissPanels();
   if(!aiTranscript){
    aiDialog.setAttribute('aria-label',uiText('AI指导/生图','AI guidance / diagram'));
    const header=el('div','modal-head'),title=el('div','',uiText('AI指导/生图','AI guidance / diagram'));
    const close=button('',()=>aiDialog.close(),'modal-close-dot');close.setAttribute('aria-label',uiText('关闭','Close'));close.title=uiText('关闭','Close');close.autofocus=true;
    header.append(title,close);
    aiTranscript=el('div','chat ddw-ai-transcript');aiTranscript.setAttribute('role','log');aiTranscript.setAttribute('aria-live','polite');
    const composer=el('div','input-wrap ddw-ai-composer'),field=el('div','manual-question-composer');
    aiInputBox=el('div','input');aiInput=el('textarea','ddw-ai-input');aiInput.rows=1;aiInput.maxLength=2000;
    aiInput.setAttribute('aria-label',uiText('消息输入','Message input'));aiInput.setAttribute('enterkeyhint','send');aiInput.autocomplete='off';aiInput.removeAttribute('placeholder');
    aiSend=button('',submitAi,'ddw-ai-send');aiSend.dataset.drawingAiSend='true';
    aiInput.addEventListener('input',()=>{aiDrafts.set(activeId,aiInput.value);resizeAiInput();syncChrome();});
    aiInput.addEventListener('keydown',event=>{
     if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&!aiAbort){event.preventDefault();submitAi();}
    });
    field.append(aiInput);aiInputBox.append(field,aiSend);composer.append(aiInputBox);aiDialog.append(header,aiTranscript,composer);
    // Mount outside the canvas so the main chat controls do not inherit drawing-panel styles.
    doc.body.append(aiDialog);
    aiDialog.addEventListener('close',()=>{aiButton?.setAttribute('aria-expanded','false');if(!destroyed&&aiButton?.isConnected)aiButton.focus({preventScroll:true});});
    aiTranscript.addEventListener('click',event=>{
     if(!win.matchMedia('(max-width:680px)').matches||event.target.closest('button,a'))return;
     const row=event.target.closest('.msg.user');if(row)row.classList.toggle('dmate-message-actions-open');
    });
   }
   aiInput.value=aiDrafts.get(activeId)||'';
   if(!aiDialog.open)aiDialog.showModal();
   aiButton?.setAttribute('aria-expanded','true');renderAiTranscript(true);resizeAiInput();syncChrome();
  }
  function removeAiMessage(page,message){
   if(destroyed||page!==active()||aiAbort)return;
   const index=page.aiMessages.indexOf(message);
   const partner=page.aiMessages[index+(message.role==='user'?1:-1)];
   if(partner&&partner.role!==message.role&&partner.status==='complete')partner.status='detached';
   if(message.graphId===page.aiFocusGraphId)delete page.aiFocusGraphId;
   page.aiMessages=page.aiMessages.filter(row=>row.id!==message.id);page.updatedAt=Date.now();
   persist();renderAiTranscript();
  }
  function renderAiTranscript(forceBottom=false){
   if(!aiDialog?.open||!aiTranscript)return;
   const page=active();if(!page)return;
   normalizeAiPage(page,true);
   const previousTop=aiTranscript.scrollTop,atBottom=aiTranscript.scrollHeight-aiTranscript.clientHeight-previousTop<48;
   aiTranscript.replaceChildren();
   for(const message of page.aiMessages){
    const row=el('div','msg '+(message.role==='user'?'user':'ai')+(message.status==='error'?' is-error':''));
    aiTranscript.append(row);
    const target=el('div','msg-content');
    if(message.role==='user'){
     const bubble=el('div','msg-bubble');target.textContent=message.content;target.style.whiteSpace='pre-wrap';bubble.append(target);row.append(bubble);
    }else{
     row.append(target);
     const isCurrent=()=>!destroyed&&row.isConnected&&aiDialog.open&&activeId===page.id;
     if(root.DMateAIAnswer?.render){
      try{Promise.resolve(root.DMateAIAnswer.render(target,message.content,{typography:'chat',isCurrent})).catch(()=>{if(isCurrent())target.textContent=message.content;});}
      catch(_){target.textContent=message.content;}
     }else target.textContent=message.content;
    }
    if(message.status!=='pending'){
     const actions=el('div','msg-actions');
     const remove=button('',()=>removeAiMessage(page,message),'chat-message-delete danger');
     remove.setAttribute('aria-label',uiText('删除消息','Delete message'));remove.title=remove.getAttribute('aria-label');remove.disabled=Boolean(aiAbort);
     const svg=doc.createElementNS('http://www.w3.org/2000/svg','svg');
     for(const [k,v] of Object.entries({width:'18',height:'18',viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.8','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))svg.setAttribute(k,v);
     for(const d of ['M3 6h18','M8 6V4h8v2','M19 6l-1 14H6L5 6','M10 10v6','M14 10v6']){const p=doc.createElementNS(svg.namespaceURI,'path');p.setAttribute('d',d);svg.append(p);}
     remove.append(svg);actions.append(remove);row.append(actions);
    }
   }
   aiTranscript.scrollTop=forceBottom||atBottom?aiTranscript.scrollHeight:previousTop;
   syncChrome();
  }
  function syncDeleteButtons(){for(const control of panel.querySelectorAll('.ddw-history-delete'))control.disabled=Boolean(deletePending);}
  function cancelDelete(){deletePending=null;root.DMateDeleteConfirm?.cancel(shell);syncDeleteButtons();}
  function deletionSnapshot(page){return fingerprint({...page,document:page.id===activeId?currentDocument():page.document});}
  async function requestRemovePage(pageId,trigger){
   const page=pages.find(item=>item.id===pageId);if(!page||deletePending||destroyed)return;
   const op={id:pageId,page,activeId,snapshot:deletionSnapshot(page),trigger};deletePending=op;
   const settings={title:'删除这个绘图？',body:options.deleteConfirmationBody??'删除后，绘画内容将不可恢复',confirmText:'删除绘图',confirmTone:'danger'};
   try{
    if(typeof options.confirmDelete!=='function'&&typeof root.DMateDeleteConfirm?.request!=='function')throw new Error(uiText('删除确认界面未加载，请刷新后重试。'));
    const confirmation=typeof options.confirmDelete==='function'?options.confirmDelete(settings):root.DMateDeleteConfirm?.request(shell,settings);
    syncDeleteButtons();const confirmed=await confirmation;
    const current=pages.find(item=>item.id===op.id);
    if(!confirmed||destroyed||deletePending!==op||activeId!==op.activeId||current!==op.page||deletionSnapshot(current)!==op.snapshot)return;
    removePage(op.id);
   }catch(error){if(!destroyed&&deletePending===op)setStatus(error?.message||'无法确认删除，请重试。');}
   finally{if(deletePending===op){deletePending=null;if(!destroyed){syncDeleteButtons();(trigger?.isConnected?trigger:historyButton).focus({preventScroll:true});}}}
  }
  function removePage(pageId){
   const index=pages.findIndex(p=>p.id===pageId);if(index<0)return;
   // Keep a deletion tombstone so another device cannot resurrect this page
   // when its gallery is merged with an older cloud snapshot.
   const deletedPageIds=galleryMetadata.deletedPageIds&&typeof galleryMetadata.deletedPageIds==='object'&&!Array.isArray(galleryMetadata.deletedPageIds)
    ?{...galleryMetadata.deletedPageIds}:{};
   deletedPageIds[pageId]=Date.now();galleryMetadata.deletedPageIds=deletedPageIds;
   if(pageId===activeId){abortAiRequest();editor?.destroy();editor=null;pages.splice(index,1);activeId=pages[Math.min(index,pages.length-1)]?.id||'';persist();mountPage();}
   else{collect();pages.splice(index,1);persist();renderPanel();}
   setStatus('');
  }
  function applyGeneratedDocument(documentValue,pageName,requestText=''){
   if(!goodDocument(documentValue)||documentValue.graphs.length!==1||!documentValue.graphs[0].vertices.length)throw new Error('生成的数学图结构无效，未修改当前画板。');
   const page=active();if(!page)throw new Error('当前画板已关闭，未应用生成结果。');
   collect();
   const current=clone(currentDocument()),incoming=root.DMateGraphEditor.importDocument(documentValue).graphs[0];
   const emptyInitial=current.graphs.length===1&&!current.graphs[0].vertices.length&&!current.graphs[0].edges.length
    &&!current.graphs[0].bbox&&!current.graphs[0].region_polygon;
   const existing=emptyInitial?[]:current.graphs;
   const identifiers=new Set([...existing.map(graph=>graph.id),...page.aiMessages.map(m=>m.graphId)]);let index=1;
   while(identifiers.has('G'+index))index++;
   incoming.id=emptyInitial?current.graphs[0].id:'G'+index;
   incoming.name=asciiName(incoming.name,'Graph'+(existing.length+1));
   const vertexNames=new Set();
   incoming.vertices.forEach((vertex,index)=>{
    vertex.label=uniqueAsciiName(vertex.label??vertex.display_label,'V'+(index+1),vertexNames);
    delete vertex.display_label;
   });
   const edgeNames=new Set();
   incoming.edges.forEach((edge,index)=>{
    edge.edge_label=uniqueAsciiName(edge.edge_label,'e'+(index+1),edgeNames);
    edge.edge_label_is_explicit=true;
   });
   if(typeof editor?.placeDrawingGraph!=='function')throw new Error(uiText('画板尚未准备完成，请稍后重试。'));
   const positioned=editor.placeDrawingGraph(incoming);
   const merged={...current,graphs:[...existing,positioned]};
   const issues=root.DMateGraphEditor.validateDocument(merged);
   if(issues.length)throw new Error(issues[0]);
   nameFollowsGraph=false;
   applyingAiDocument=true;
   try{editor.replaceDocument(merged,{currentGraphId:positioned.id});}
   finally{applyingAiDocument=false;}
   page.document=clone(currentDocument());
   page.requirement=String(requestText||'').slice(0,2000);page.updatedAt=Date.now();
   name.value=page.name;nameFollowsGraph=false;requirement=page.requirement;
   persist();syncChrome();editor.fitView?.();
   return page.id;
  }
  function applyEditedDocument(documentValue,requestText=''){
   if(!goodDocument(documentValue))throw new Error('AI 修改结果无效，当前画板未改变。');
   const page=active();if(!page)throw new Error('当前画板已关闭，未应用修改。');
   collect();
   const current=clone(currentDocument());
   const normalized=root.DMateGraphEditor.importDocument(documentValue);
   const issues=root.DMateGraphEditor.validateDocument(normalized);
   if(issues.length)throw new Error(issues[0]||'AI 修改结果未通过画板验证，当前画板未改变。');
   if(typeof editor?.replaceDocument!=='function')throw new Error(uiText('画板尚未准备完成，请稍后重试。'));
   applyingAiDocument=true;
   // Keep the editor's selected graph and viewport. replaceDocument records an
   // undo snapshot, while omitting currentGraphId preserves the active graph.
   try{editor.replaceDocument(normalized);}
   finally{applyingAiDocument=false;}
   page.document=clone(currentDocument());
   page.requirement=String(requestText||'').slice(0,2000);page.updatedAt=Date.now();
   requirement=page.requirement;
   persist();syncChrome();
   return page.id;
  }
  async function sendAiMessage(value){
   const text=String(value||'').trim();
   if(!features.ai||aiAbort||destroyed||!host.isConnected||!aiDialog?.open||!active()||!text)return;
   collect();const page=active();normalizeAiPage(page,true);
   const selectedPage=activeId;
   const snapshot=clone(currentDocument()),snapshotKey=fingerprint(snapshot);
   const editorGraphId=editor?.getCurrentGraphId?.()||null;
   const oldFocus=page.aiFocusGraphId;
   const lastFocus=[...page.aiMessages].reverse().find(m=>m.role==='assistant'&&m.status==='complete'&&m.graphId)?.graphId;
   const selectedGraphId=snapshot.graphs.find(g=>g.id===(oldFocus===undefined?lastFocus:oldFocus))?.id||
    (snapshot.graphs.length===1?snapshot.graphs[0].id:null);
   const selectedGraph=snapshot.graphs.find(graph=>graph.id===selectedGraphId);
   const graphRef=selectedGraph?{graphId:selectedGraph.id,graphName:selectedGraph.name||''}:{};
   const now=Date.now(),userMessage={id:id(),role:'user',content:text,createdAt:now,kind:'text',status:'complete',...graphRef};
   page.aiMessages.push(userMessage);
   const pendingMessage={id:id(),role:'assistant',content:uiText('正在思考中','Thinking'),
    createdAt:Date.now(),kind:'pending',status:'pending',...graphRef};
   page.aiMessages.push(pendingMessage);page.updatedAt=Date.now();
   page.requirement=text.slice(0,2000);page.updatedAt=Date.now();requirement=page.requirement;
   const history=conversationHistory(page.aiMessages.slice(0,-2),selectedGraphId);
   const epoch=++aiEpoch,controller=new win.AbortController();aiAbort=controller;
   aiRequest={pageId:selectedPage,pendingMessageId:pendingMessage.id};
   persist();renderAiTranscript(true);
   const isCurrent=()=>!destroyed&&host.isConnected&&epoch===aiEpoch&&activeId===selectedPage
    &&fingerprint(currentDocument())===snapshotKey;
   try{
    const language=root.DMateI18n?.getLanguage?.()||doc.documentElement.lang||'zh-CN';
    if(!root.DMateMathDiagram?.assist)throw new Error(uiText('数学图助手未加载，请刷新后重试。','The diagram assistant is not loaded. Refresh and try again.'));
    const result=await root.DMateMathDiagram.assist(text,language,controller.signal,{history,currentDocument:snapshot,currentGraphId:selectedGraphId});
    if(!isCurrent())return;
    if(result.action==='generate'){
     applyGeneratedDocument(result.document,result.title,text);
     pendingMessage.content=result.answer||uiText('已在当前画板生成「'+result.title+'」。','Generated “'+result.title+'” on the current canvas.');
     pendingMessage.kind='generated';
     const generatedGraph=currentDocument().graphs.find(graph=>graph.id===editor?.getCurrentGraphId?.());
     if(generatedGraph){pendingMessage.graphId=generatedGraph.id;pendingMessage.graphName=generatedGraph.name||'';userMessage.graphId=generatedGraph.id;userMessage.graphName=generatedGraph.name||'';}
    }else if(result.action==='edit'){
     if((editor?.getCurrentGraphId?.()||null)!==editorGraphId||page.aiFocusGraphId!==oldFocus){
      pendingMessage.content=uiText('处理期间当前选中的图形发生了变化，未应用修改。请重新发送本次要求。',
       'The selected graph changed while the request was running. Nothing was changed; please send the request again.');
      pendingMessage.kind='error';pendingMessage.status='error';page.updatedAt=Date.now();persist();return;
     }
     applyEditedDocument(result.document,text);
     pendingMessage.content=result.answer||uiText('已按要求修改当前画板。','The current drawing has been updated as requested.');
     pendingMessage.kind='edited';
    }else{
     pendingMessage.content=result.answer;pendingMessage.kind=result.action;
    }
    const resolved=result.action==='generate'?pendingMessage.graphId:
     Object.hasOwn(result,'target_graph_id')?result.target_graph_id:
     result.action==='clarification'?null:selectedGraphId;
    const target=currentDocument().graphs.find(g=>g.id===resolved);
    for(const row of [userMessage,pendingMessage]){
     if(target){row.graphId=target.id;row.graphName=target.name||'';}
     else{delete row.graphId;delete row.graphName;}
    }
    if(target&&(result.action==='generate'||page.aiFocusGraphId===oldFocus))page.aiFocusGraphId=target.id;
    if(!target&&Object.hasOwn(result,'target_graph_id')&&page.aiFocusGraphId===oldFocus)page.aiFocusGraphId=null;
    pendingMessage.status='complete';page.updatedAt=Date.now();persist();
   }catch(error){
    if(isCurrent()&&error?.name!=='AbortError'){
     pendingMessage.content=error?.message||uiText('AI 请求失败，请重试。');pendingMessage.kind='error';pendingMessage.status='error';
     page.updatedAt=Date.now();persist();
    }
   }finally{
    if(epoch===aiEpoch){aiAbort=null;aiRequest=null;if(!destroyed){persist();renderAiTranscript();syncChrome();}}
   }
  }
  async function makeImage(){
   if(!active())throw new Error(uiText('请先新建空白页。'));
   if(!root.DMateDrawingExport?.pngBlob)throw new Error(uiText('导出模块未加载，请刷新后重试。'));
   if(!currentDocument().graphs.some(g=>g.vertices.length))throw new Error(uiText('请先在空白页添加顶点和边'));
   const svg=editor?.getDrawingSvg?.(),document=root.DMateDrawingExport.documentForImage(currentDocument(),svg);
   return {blob:await root.DMateDrawingExport.pngBlob(svg),document};
  }
  function busy(value){exportBusy=value;const disabled=value||Boolean(exportPreview);exportButton.disabled=disabled;if(uploadButton)uploadButton.disabled=disabled;newButton.disabled=disabled;historyButton.disabled=disabled;panel.inert=disabled;syncChrome();}
  function closeExportPreview(){
   exportPreview?.remove();exportPreview=null;
   if(exportPreviewUrl){win.URL.revokeObjectURL(exportPreviewUrl);exportPreviewUrl='';}
   if(!destroyed){busy(exportBusy);exportButton.focus({preventScroll:true});}
  }
  function showExportPreview(blob,pageName){
   closeExportPreview();exportPreviewUrl=win.URL.createObjectURL(blob);
   exportPreview=el('section','ddw-export-preview');exportPreview.setAttribute('role','dialog');exportPreview.setAttribute('aria-modal','true');exportPreview.setAttribute('aria-label','导出绘图');
   const header=el('div','ddw-export-header'),close=button('',closeExportPreview,'ddw-export-close');close.setAttribute('aria-label','关闭图片预览');
   header.append(el('h3','','导出绘图'),close);
   const tip=el('p','ddw-export-tip',uiText('网页无法直接写入手机相册。请长按图片保存，或选择系统分享/保存。','A website cannot write directly to Photos. Touch and hold the image to save it, or choose system share/save.'));
   tip.style.cssText='margin:0;font-size:13px;line-height:1.5;color:var(--text-secondary)';
   const image=el('img','ddw-export-image');image.src=exportPreviewUrl;image.alt=uiText(pageName+'，绘图导出图片','Exported drawing: '+pageName);
   const link=el('a','ddw-export-download','下载图片');link.href=exportPreviewUrl;link.download=root.DMateDrawingExport.pngFilename(pageName);
   link.addEventListener('click',()=>{tip.textContent=uiText('已发起图片下载','Image download started');});
   exportPreview.append(header,tip,image,link);
   if(typeof win.File==='function'&&typeof win.navigator.share==='function'){
    const file=new win.File([blob],root.DMateDrawingExport.pngFilename(pageName),{type:'image/png'});
    let supported=true;try{supported=typeof win.navigator.canShare!=='function'||win.navigator.canShare({files:[file]});}catch(_){supported=false;}
    if(supported)exportPreview.append(button('系统分享/保存',async()=>{
     try{await win.navigator.share({files:[file]});tip.textContent=uiText('请在系统操作中选择保存位置','Choose a save location in the system options.');}
     catch(error){if(error?.name!=='AbortError')tip.textContent=uiText('系统分享不可用，请长按图片保存','System sharing is unavailable. Touch and hold the image to save it.');}
    },'ddw-export-share'));
   }
   shell.append(exportPreview);
   exportPreview.addEventListener('keydown',event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeExportPreview();}
    if(event.key==='Tab'){
     const controls=[close,link,...exportPreview.querySelectorAll('.ddw-export-share')],index=controls.indexOf(doc.activeElement),direction=event.shiftKey?-1:1;
     event.preventDefault();controls[(index+direction+controls.length)%controls.length].focus();
    }
   });busy(exportBusy);close.focus({preventScroll:true});
  }
  async function exportImage(){if(exportBusy)return;busy(true);try{collect();persist();const metadata={name:caption(name.value)},{blob}=await makeImage();if(destroyed)return;if(typeof options.onExport==='function')await options.onExport(blob,metadata);else await root.DMateDrawingExport.save(blob,metadata.name,{document:doc,mobilePreview:showExportPreview});if(!destroyed)setStatus('');}catch(error){if(!destroyed)setStatus(error?.message||'图片导出失败。');}finally{if(!destroyed)busy(false);}}
  async function uploadImage(){
   if(!features.upload||exportBusy)return;busy(true);uploadBusy=true;
   try{if(typeof options.onUpload!=='function')throw new Error(uiText('上传功能未就绪，请刷新后重试。'));collect();if(persistence){if(!await flush())throw new Error(persistError);}else persist();const pageName=caption(name.value),requirements=requirement,{blob,document}=await makeImage();if(destroyed)return;await options.onUpload(blob,{name:pageName,document,requirements});if(!destroyed){setStatus('');options.onClose?.();}}
   catch(error){if(!destroyed)setStatus(error?.message||'绘图上传失败，请重试。');}
   finally{uploadBusy=false;if(!destroyed)busy(false);}
  }
  name.addEventListener('input',()=>{const p=active();if(p){nameFollowsGraph=true;p.name=caption(name.value);p.updatedAt=Date.now();
   const graph=editor?.getDocument?.().graphs[0];
   if(graph&&graph.name!==p.name){editor.model?.renameGraph(graph.id,p.name);editor.refresh?.();}
   schedule();}});
  try{
   const draft=persistent&&sessionState.galleryDirty?sessionState.gallery:null;
   const initial=persistence?.initialGallery;
   const raw=persistence?(typeof initial==='string'?initial:initial?JSON.stringify(initial):sessionState.gallery)
    :draft||(persistent?win.localStorage.getItem(key):sessionState.gallery),value=raw?JSON.parse(raw):null;
   if((value?.version===1||value?.version===2)&&Array.isArray(value.pages)){
    restoredGallery=true;
    galleryMetadata={...value};
    for(const field of ['version','activeId','pages'])delete galleryMetadata[field];
    const deletedPageIds=Object.create(null);
    if(value.deletedPageIds&&typeof value.deletedPageIds==='object'&&!Array.isArray(value.deletedPageIds)){
     for(const [pageId,deletedAt] of Object.entries(value.deletedPageIds)){
      const timestamp=Number(deletedAt);if(pageId&&Number.isFinite(timestamp)&&timestamp>0)deletedPageIds[pageId]=timestamp;
     }
    }
    galleryMetadata.deletedPageIds=deletedPageIds;
    pages=value.pages.filter(p=>p&&typeof p.id==='string'&&goodDocument(p.document)
     &&!deletedPageIds[p.id])
     .slice(0,50).map(p=>({...p,name:caption(p.name),requirement:String(p.requirement||'').slice(0,2000),updatedAt:Number(p.updatedAt)||0}));
    const ids=new Set();pages=pages.filter(p=>{if(ids.has(p.id))return false;ids.add(p.id);return true;});activeId=pages.some(p=>p.id===value.activeId)?value.activeId:pages[0]?.id||'';savedRaw=JSON.stringify({...galleryMetadata,version:value.version,activeId,pages});
   }
  }catch(_){persistError='历史绘图暂时无法读取，当前绘图仍可编辑和导出。';}
  if(!restoredGallery){
   const legacy=meaningfulDocument(options.legacyDocument)?clone(options.legacyDocument):null;
   if(legacy){pages=[{id:'legacy-local',name:'我的图形',document:legacy,requirement:'',createdAt:Date.now(),updatedAt:Date.now()}];activeId=pages[0].id;}
  }
  // Older blank pages kept the generic graph title after receiving a page number.
  if(restoredGallery)for(const p of pages)if(/^绘图\s*\d+$/.test(p.name)&&p.document.graphs.length===1&&p.document.graphs[0].name==='我的图形')p.document.graphs[0].name=p.name;
  if(!pages.length&&options.createBlankIfEmpty===true)newPage();
  else{mountPage();persist();}
  // Attach external chrome only after the editor mounted successfully, so a
  // failed mount cannot leave a drawing action in the shared image dialog.
  exportHeader.classList.add('has-drawing-header-export');exportHeader.insertBefore(exportButton,exportHeader.querySelector(':scope > .graph-editor-close-dot'));
  const pageHide=()=>{collect();persist(false);};win.addEventListener('pagehide',pageHide);
  return{getDocument:()=>clone(currentDocument()),getPages:()=>clone(pages),isBusy:()=>uploadBusy,flush,
   hasUnsavedChanges:()=>Boolean(sessionState.galleryDirty||pendingSaves),
   fitView:()=>editor?.fitView?.(),
   destroy(){if(destroyed)return;if(aiDialog?.open)aiDialog.close();aiDialog?.remove();abortAiRequest();collect();persist(false);destroyed=true;noticeQueue=[];if(noticeFrame)win.cancelAnimationFrame(noticeFrame);root.DMateDeleteConfirm?.cancel(noticeOwner);cancelDelete();closeExportPreview();clearTimeout(timer);if(chromeFrame)win.cancelAnimationFrame(chromeFrame);chromeObserver.disconnect();resizeObserver?.disconnect();doc.removeEventListener('pointerdown',outsidePointer,true);doc.removeEventListener('keydown',escapeKey,true);doc.removeEventListener('scroll',documentScrolled,true);win.removeEventListener('resize',queueChrome);win.visualViewport?.removeEventListener('resize',queueChrome);win.visualViewport?.removeEventListener('scroll',queueChrome);win.removeEventListener('pagehide',pageHide);editor?.destroy();exportButton.remove();if(!exportHeader.querySelector(':scope > .ddw-header-export'))exportHeader.classList.remove('has-drawing-header-export');host.replaceChildren();host.classList.remove('has-drawing-workspace');}};
 }
 root.DMateDrawingWorkspace={mount,blankDocument:blank};
})(typeof window!=='undefined'?window:globalThis);
