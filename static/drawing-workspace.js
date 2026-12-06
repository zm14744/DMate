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
  const sendIcon=()=>{const svg=doc.createElementNS('http://www.w3.org/2000/svg','svg'),path=doc.createElementNS(svg.namespaceURI,'path');
   svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');
   for(const [key,value] of Object.entries({d:'M12 20V4m-7 7 7-7 7 7',fill:'none',stroke:'currentColor','stroke-width':'2.4','stroke-linecap':'round','stroke-linejoin':'round'}))path.setAttribute(key,value);svg.append(path);return svg;};
  const imageIcon=()=>{const svg=doc.createElementNS('http://www.w3.org/2000/svg','svg');
   for(const [key,value] of Object.entries({class:'dmate-lucide-icon',width:20,height:20,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':1.8,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true',focusable:'false','data-icon':'image'}))svg.setAttribute(key,String(value));
   for(const [tag,attributes] of [['rect',{width:18,height:18,x:3,y:3,rx:2,ry:2}],['circle',{cx:9,cy:9,r:2}],['path',{d:'m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21'}]]){const part=doc.createElementNS(svg.namespaceURI,tag);for(const [key,value] of Object.entries(attributes))part.setAttribute(key,String(value));svg.append(part);}return svg;};
  const shell=el('section','dmate-drawing-workspace'),top=el('div','ddw-header'),name=el('input','ddw-name');
  name.type='text';name.maxLength=80;name.setAttribute('aria-label','绘图名称');
  const actions=el('div','ddw-page-actions'),body=el('div','ddw-body'),editorHost=el('div','ddw-editor'),canvasControls=el('div','ddw-canvas-controls'),rail=el('div','ddw-side-actions'),panel=el('aside','ddw-side-panel'),noticeOwner=el('div','ddw-notice-owner');
  noticeOwner.hidden=true;
  const settingsButton=button('绘图设置',()=>toggleEditorPanel('graphs')),informationButton=button('图形信息',()=>toggleEditorPanel('results'));
  const historyButton=button('历史绘图',()=>togglePanel('history')),aiButton=features.ai?button(uiText('AI指导/生图','AI guidance / diagram'),()=>togglePanel('ai')):null;
  if(aiButton){aiButton.dataset.drawingAiAssistant='true';aiButton.setAttribute('aria-expanded','false');aiButton.setAttribute('aria-busy','false');}
  rail.setAttribute('role','toolbar');rail.setAttribute('aria-label','绘图面板');
  settingsButton.setAttribute('aria-expanded','false');informationButton.setAttribute('aria-expanded','false');
  historyButton.setAttribute('aria-expanded','false');
  const newButton=button('新建空白页',()=>newPage()),exportButton=button('',()=>exportImage(),'ddw-header-export'),uploadButton=features.upload?button('上传',()=>uploadImage(),'ddw-primary ddw-upload-button'):null;
  exportButton.dataset.drawingExport='true';exportButton.title=uiText('以图片形式导出','Export as image');exportButton.setAttribute('aria-label',exportButton.title);exportButton.append(imageIcon());
  actions.append(newButton,historyButton);if(uploadButton)actions.append(uploadButton);top.append(name,actions);rail.append(settingsButton,informationButton);if(aiButton)rail.append(aiButton);body.append(editorHost);shell.append(top,body,panel,noticeOwner);host.replaceChildren(shell);host.classList.add('has-drawing-workspace');
  const exportHeader=host.closest('.graph-editor-dialog')?.querySelector(':scope > .graph-editor-dialog-head')||top;
  let requirement='',nameFollowsGraph=false,aiTask='',aiRequest=null,aiDeletePending=null,applyingAiDocument=false;
  const active=()=>pages.find(p=>p.id===activeId);
  const normalizedConversationPages=new WeakSet(),recoveredPendingPages=new WeakSet();
  function normalizeConversationPage(page,recoverPending=false){
   if(!page||typeof page!=='object')return page;
   if(!normalizedConversationPages.has(page)){
    const rows=Array.isArray(page.aiConversations)?page.aiConversations:[];
    const seen=new Set();
    page.aiConversations=rows.filter(row=>row&&typeof row.id==='string'&&row.id&&!seen.has(row.id)&&Array.isArray(row.messages)&&(seen.add(row.id),true)).map(row=>({
     id:row.id,name:String(row.name||'新对话').slice(0,48),createdAt:Number(row.createdAt)||Date.now(),updatedAt:Number(row.updatedAt)||Number(row.createdAt)||Date.now(),
     messages:row.messages.filter(message=>message&&['user','assistant'].includes(message.role)&&typeof message.content==='string').map(message=>({
      id:typeof message.id==='string'&&message.id?message.id:id(),role:message.role,content:message.content,
      createdAt:Number(message.createdAt)||Date.now(),kind:typeof message.kind==='string'?message.kind:'text',
      status:typeof message.status==='string'?message.status:'complete'
     }))
    }));
    if(!page.aiConversations.some(row=>row.id===page.activeAiConversationId))page.activeAiConversationId=page.aiConversations.at(-1)?.id||'';
    normalizedConversationPages.add(page);
   }
   if(recoverPending&&!recoveredPendingPages.has(page)){
    for(const conversation of page.aiConversations)for(const message of conversation.messages){
     if(message.status==='pending'){message.status='cancelled';message.kind='cancelled';message.content=uiText('上次对话未完成，此前的消息已保留。','The previous turn did not finish. Earlier messages have been retained.');}
    }
    recoveredPendingPages.add(page);
   }
   return page;
  }
  function activeConversation(page=active()){
   if(!page)return null;normalizeConversationPage(page);
   return page.aiConversations.find(row=>row.id===page.activeAiConversationId)||null;
  }
  function createConversation(page=active()){
   if(!page)return null;normalizeConversationPage(page);
   const now=Date.now(),conversation={id:id(),name:uiText('新对话','New conversation'),createdAt:now,updatedAt:now,messages:[]};
   page.aiConversations.push(conversation);page.activeAiConversationId=conversation.id;page.updatedAt=now;persist();
   return conversation;
  }
  function findConversation(pageId,conversationId){
   const page=pages.find(row=>row.id===pageId);if(!page)return null;
   normalizeConversationPage(page);return page.aiConversations.find(row=>row.id===conversationId)||null;
  }
  function conversationHistory(messages){
   const result=[];let total=0;
   for(const message of (Array.isArray(messages)?messages:[]).slice(-40).reverse()){
    if(!message||!['user','assistant'].includes(message.role)||typeof message.content!=='string'||!message.content.trim()||message.status==='pending'||message.status==='cancelled')continue;
    const content=message.content.slice(0,6000);
    if(total+content.length>50000)break;
    result.push({role:message.role,content});total+=content.length;
   }
   return result.reverse();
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
   const request=aiRequest;aiEpoch++;aiAbort?.abort();aiAbort=null;aiTask='';aiRequest=null;
   if(request){
    const conversation=findConversation(request.pageId,request.conversationId);
    const message=conversation?.messages.find(row=>row.id===request.pendingMessageId);
    if(message?.status==='pending'){message.status='cancelled';message.kind='cancelled';message.content=uiText('已取消。','Cancelled.');}
    if(conversation){conversation.updatedAt=Date.now();if(!destroyed)persist();}
   }
  }
  function invalidateAnswer(){if(aiAbort){abortAiRequest();if(panelMode==='ai'&&!destroyed)renderPanel();}syncChrome();}
  function editorPanel(key){return editorHost.querySelector('.dge-float-panel[data-panel-key="'+key+'"]');}
  function closeEditorPanels(){for(const item of editorHost.querySelectorAll('.dge-floating-actions > details[open]'))item.querySelector(':scope > summary')?.click();}
  function closeTools(){toolsExpanded=false;const palette=editorHost.querySelector('.dge-tool-palette');if(palette)palette.open=false;}
  function dismissPanels(){if(panelMode==='ai')abortAiRequest();closeTools();closeEditorPanels();panelMode='';renderPanel();syncChrome();}
  function toggleTools(){if(!active()){newPage();if(!active())return;}const next=!toolsExpanded;editorHost.querySelector('.dge-selection-panel .dge-panel-close')?.click();closeEditorPanels();if(panelMode==='ai')abortAiRequest();panelMode='';renderPanel();toolsExpanded=next;syncChrome();}
  function toggleEditorPanel(key){
   if(!active())return;
   closeTools();editorHost.querySelector('.dge-selection-panel .dge-panel-close')?.click();if(panelMode==='ai')abortAiRequest();panelMode='';renderPanel();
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
   if(aiButton){aiButton.disabled=disabled;aiButton.setAttribute('aria-busy',String(Boolean(aiAbort)));}
   const send=panel.querySelector('[data-drawing-ai-send]'),input=panel.querySelector('.ddw-ai-input');
   if(send){send.disabled=disabled||Boolean(aiAbort)||!input?.value.trim()||!active();send.setAttribute('aria-busy',String(Boolean(aiAbort)));}
   const cancel=panel.querySelector('[data-drawing-ai-cancel]');
   if(cancel){cancel.hidden=!aiAbort;cancel.disabled=disabled;}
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
   if(panelMode)positionPopover(panel,panelMode==='history'?historyButton:aiButton);
   for(const [key,trigger] of [['graphs',settingsButton],['results',informationButton]]){const item=editorPanel(key);if(item?.open)positionPopover(item.querySelector(':scope > .dge-float-content'),trigger,key==='graphs'&&win.innerWidth<=900);}
   if(palette?.open)positionPopover(palette.querySelector(':scope > .dge-overlay-tools'),palette.querySelector(':scope > summary'),true);
  }
  function queueChrome(){if(!chromeFrame&&!destroyed)chromeFrame=win.requestAnimationFrame(()=>{chromeFrame=0;syncChrome();});}
  const chromeObserver=new win.MutationObserver(queueChrome);chromeObserver.observe(editorHost,{childList:true,subtree:true});
  const resizeObserver=typeof win.ResizeObserver==='function'?new win.ResizeObserver(queueChrome):null;resizeObserver?.observe(body);
  editorHost.addEventListener('toggle',queueChrome,true);
  editorHost.addEventListener('pointerdown',event=>{if(panelMode&&event.target.closest('.dge-overlay-node,.dge-overlay-edge,.dge-overlay-handle'))dismissPanels();},true);
  const outsidePointer=event=>{
   if(destroyed||exportPreview||deletePending||aiDeletePending||noticeCurrent||!event.target?.closest)return;
   if(!panelMode&&!toolsExpanded&&!editorHost.querySelector('.dge-floating-actions > details[open]'))return;
   if(event.target.closest('.ddw-side-actions,.ddw-side-panel,.dge-float-content,.dge-tool-palette')||historyButton.contains(event.target))return;
   dismissPanels();
  };
  const escapeKey=event=>{
   if(event.key!=='Escape'||exportPreview||deletePending||aiDeletePending||noticeCurrent||(!panelMode&&!toolsExpanded&&!editorHost.querySelector('.dge-floating-actions > details[open]')))return;
   event.preventDefault();event.stopPropagation();const focus=panelMode==='history'?historyButton:panelMode==='ai'?aiButton:editorPanel('graphs')?.open?settingsButton:editorPanel('results')?.open?informationButton:editorHost.querySelector('.dge-tool-palette > summary');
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
   const version=++editorVersion,current=()=>!destroyed&&version===editorVersion;
   editor?.destroy();editor=null;const p=active(),documentValue=p?.document||emptyDocument();
   if(p)normalizeConversationPage(p,true);
   name.value=p?.name||'';nameFollowsGraph=false;requirement=p?.requirement||'';
   const initial=p?blank(p.name):emptyDocument();
   if(p&&(!p.viewState||typeof p.viewState!=='object'||Array.isArray(p.viewState)))p.viewState={};
   editor=root.DMateGraphEditor.mount(editorHost,{document:clone(documentValue),initialDocument:initial,blankCanvas:true,drawingOnly:true,viewState:p?.viewState,
    onViewChange:()=>{if(current())schedule();},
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
   cancelDelete();collect();persist();abortAiRequest();const pageName=uiText('绘图 '+(pages.length+1),'Drawing '+(pages.length+1)),p={id:id(),name:pageName,document:blank(pageName),requirement:'',aiConversations:[],activeAiConversationId:'',createdAt:Date.now(),updatedAt:Date.now()};pages.push(p);activeId=p.id;persist();mountPage();setStatus('');
  }
  function togglePanel(mode){
   if(mode==='ai'&&!features.ai)return;
   closeTools();editorHost.querySelector('.dge-selection-panel .dge-panel-close')?.click();closeEditorPanels();
   const next=panelMode===mode?'':mode;if(panelMode==='ai'&&next!=='ai')abortAiRequest();
   panelMode=next;renderPanel();syncChrome();
  }
  function renderPanel(){
   if(panelMode==='ai'&&!features.ai)panelMode='';
   panel.style.visibility='hidden';panel.hidden=!panelMode;panel.replaceChildren();
   panel.classList.toggle('ddw-ai-chat-panel',panelMode==='ai');
   historyButton.setAttribute('aria-expanded',String(panelMode==='history'));aiButton?.setAttribute('aria-expanded',String(panelMode==='ai'));
   if(!panelMode){syncChrome();return;}
   panel.setAttribute('aria-label',panelMode==='history'?uiText('历史绘图','Drawing history'):uiText('AI指导/生图','AI guidance / diagram'));
   if(panelMode==='history'){
    const list=el('div','ddw-history-list');
    // The persisted array is the creation order; visiting or editing a page
    // must not move any of the history controls under the user's pointer.
    pages.forEach(p=>{
     const row=el('div','ddw-history-item'+(p.id===activeId?' is-current':'')),open=button(p.name,()=>switchPage(p.id),'ddw-history-open');
     open.setAttribute('data-i18n-content','');
     open.setAttribute('aria-current',String(p.id===activeId));
     const remove=button('',()=>requestRemovePage(p.id,remove),'ddw-history-delete');remove.setAttribute('aria-label',uiText('删除绘图：'+p.name+'（'+p.id+'）','Delete drawing: '+p.name+'（'+p.id+'）'));remove.title=uiText('删除绘图','Delete drawing');remove.disabled=Boolean(deletePending||aiDeletePending);
     row.append(open,remove);list.append(row);
    });if(!pages.length)list.append(el('p','ddw-history-empty','无'));panel.append(list);
   }else renderAiChatPanel();
   syncChrome();
  }
  function renderAiChatPanel(){
   const page=active();if(!page){panel.append(el('p','ddw-ai-empty','请先新建一张画板。'));return;}
   normalizeConversationPage(page);
   const conversation=activeConversation(page);
   const header=el('div','ddw-ai-chat-header'),heading=el('div','ddw-ai-chat-heading');
   heading.append(el('strong','ddw-ai-chat-title',uiText('AI指导/生图','AI guidance / diagram')));
   heading.append(el('p','ddw-ai-chat-hint',uiText('直接提问，或描述需要生成的离散数学图；生成结果会写入当前画板。','Ask a question or describe a discrete-math diagram; generated results are applied to this canvas.')));
   const headerActions=el('div','ddw-ai-chat-header-actions');
   const cancel=button(uiText('停止','Stop'),()=>{abortAiRequest();renderPanel();},'ddw-ai-cancel');
   cancel.dataset.drawingAiCancel='true';cancel.hidden=!aiAbort;cancel.setAttribute('aria-label',uiText('停止当前请求','Stop current request'));
   const create=button(uiText('新对话','New chat'),()=>{if(aiAbort)abortAiRequest();createConversation(page);renderPanel();panel.querySelector('.ddw-ai-input')?.focus({preventScroll:true});},'ddw-ai-new-chat');
   const menu=el('details','ddw-ai-conversation-menu'),summary=el('summary','',uiText('对话记录','Conversations')+' · '+page.aiConversations.length);
   const list=el('div','ddw-ai-conversation-list');
   page.aiConversations.slice().reverse().forEach(item=>{
    const row=el('div','ddw-ai-conversation-item'+(item.id===conversation?.id?' is-current':''));
    const open=button(item.name||uiText('新对话','New conversation'),()=>{
     if(aiRequest&&aiRequest.conversationId!==item.id)abortAiRequest();
     page.activeAiConversationId=item.id;persist();renderPanel();
    },'ddw-ai-conversation-open');
    open.setAttribute('aria-current',String(item.id===conversation?.id));open.title=item.name||'';
    const remove=button('×',()=>requestRemoveConversation(item.id,remove),'ddw-ai-conversation-delete');
    remove.setAttribute('aria-label',uiText('删除对话：'+(item.name||'新对话'),'Delete conversation: '+(item.name||'New conversation')));
    remove.title=uiText('删除对话','Delete conversation');remove.disabled=Boolean(deletePending||aiDeletePending);
    row.append(open,remove);list.append(row);
   });
   if(!page.aiConversations.length)list.append(el('p','ddw-ai-history-empty',uiText('暂无历史对话','No saved conversations')));
   menu.append(summary,list);headerActions.append(cancel,create,menu);header.append(heading,headerActions);
   const transcript=el('div','ddw-ai-transcript');transcript.setAttribute('role','log');transcript.setAttribute('aria-live','polite');
   if(!conversation||!conversation.messages.length){
    transcript.append(el('p','ddw-ai-empty',uiText('可以直接提问当前画板，也可以描述需要生成的离散数学图。','Ask about the current canvas or describe a discrete-math diagram to generate.')));
   }else{
    conversation.messages.forEach(message=>{
     if(message.role==='user'){
      const row=el('div','msg user'),bubble=el('div','msg-bubble'),content=el('div','msg-content',message.content);
      content.style.whiteSpace='pre-wrap';bubble.append(content);row.append(bubble);transcript.append(row);
     }else{
      const row=el('div','ddw-ai-message'+(message.status==='error'?' is-error':'')+(message.status==='pending'?' is-pending':''));
      const target=el('div','ddw-ai-message-body');row.append(target);transcript.append(row);
      const isCurrent=()=>!destroyed&&row.isConnected&&panelMode==='ai'&&activeId===page.id&&activeConversation(page)?.id===conversation.id;
      if(root.DMateAIAnswer?.render){
       try{Promise.resolve(root.DMateAIAnswer.render(target,message.content,{typography:'chat',isCurrent})).catch(()=>{if(isCurrent())target.textContent=message.content;});}
       catch(_){target.textContent=message.content;}
      }else{target.classList.add('msg','ai');target.textContent=message.content;}
     }
    });
   }
   const composer=el('div','ddw-ai-composer input-wrap'),inputBox=el('div','input ddw-ai-input-box'),field=el('div','manual-question-composer');
   const input=el('textarea','ddw-ai-input');input.rows=1;input.maxLength=2000;input.placeholder=uiText('输入问题，或描述要生成的图形…','Ask a question or describe a diagram…');
   input.setAttribute('aria-label',uiText('AI指导/生图输入框','AI guidance and diagram input'));input.setAttribute('enterkeyhint','send');
   input.addEventListener('input',()=>{input.style.height='38px';input.style.height=Math.min(162,Math.max(38,input.scrollHeight))+'px';inputBox.classList.toggle('composer-expanded',input.scrollHeight>38);syncChrome();});
   const send=button('',()=>{const value=input.value;input.value='';input.style.height='38px';inputBox.classList.remove('composer-expanded');return sendAiMessage(value);},'ddw-guide-button ddw-ai-send');
   send.dataset.drawingAiSend='true';send.setAttribute('aria-label',uiText('发送','Send'));send.title=uiText('发送','Send');send.append(sendIcon());
   input.addEventListener('keydown',event=>{
    if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();if(!send.disabled){const value=input.value;input.value='';input.style.height='38px';inputBox.classList.remove('composer-expanded');void sendAiMessage(value);}}
   });
   field.append(input);inputBox.append(field,send);composer.append(inputBox);panel.append(header,transcript,composer);
   transcript.scrollTop=transcript.scrollHeight;
  }
  function syncDeleteButtons(){for(const control of panel.querySelectorAll('.ddw-history-delete,.ddw-ai-conversation-delete'))control.disabled=Boolean(deletePending||aiDeletePending);}
  function cancelDelete(){deletePending=null;aiDeletePending=null;root.DMateDeleteConfirm?.cancel(shell);syncDeleteButtons();}
  async function requestRemoveConversation(conversationId,trigger){
   const page=active(),conversation=page?.aiConversations?.find(row=>row.id===conversationId);
   if(!page||!conversation||deletePending||aiDeletePending||destroyed)return;
   if(aiRequest?.conversationId===conversationId){abortAiRequest();renderPanel();}
   const op={pageId:activeId,page,conversation,snapshot:fingerprint(conversation),trigger};aiDeletePending=op;
   const settings={title:'删除这个对话？',body:'删除后，这段对话记录将不可恢复。',confirmText:'删除对话',confirmTone:'danger'};
   try{
    if(typeof root.DMateDeleteConfirm?.request!=='function')throw new Error(uiText('删除确认界面未加载，请刷新后重试。'));
    const confirmed=await root.DMateDeleteConfirm.request(shell,settings);
    const currentPage=pages.find(row=>row.id===op.pageId),current=currentPage?.aiConversations?.find(row=>row.id===conversationId);
    if(!confirmed||destroyed||aiDeletePending!==op||currentPage!==op.page||current!==op.conversation||fingerprint(current)!==op.snapshot)return;
    page.aiConversations=page.aiConversations.filter(row=>row.id!==conversationId);
    if(page.activeAiConversationId===conversationId)page.activeAiConversationId=page.aiConversations.at(-1)?.id||'';
    page.updatedAt=Date.now();persist();renderPanel();
   }catch(error){if(!destroyed&&aiDeletePending===op)setStatus(error?.message||'无法删除对话，请重试。');}
   finally{if(aiDeletePending===op){aiDeletePending=null;if(!destroyed){syncDeleteButtons();(trigger?.isConnected?trigger:aiButton)?.focus({preventScroll:true});}}}
  }
  function deletionSnapshot(page){return fingerprint({...page,document:page.id===activeId?currentDocument():page.document});}
  async function requestRemovePage(pageId,trigger){
   const page=pages.find(item=>item.id===pageId);if(!page||deletePending||aiDeletePending||destroyed)return;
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
   if(pageId===activeId){abortAiRequest();editor?.destroy();editor=null;pages.splice(index,1);activeId=pages[Math.min(index,pages.length-1)]?.id||'';persist();mountPage();}
   else{collect();pages.splice(index,1);persist();renderPanel();}
   setStatus('');
  }
  function isDiagramGenerationRequest(value){
   const text=String(value||'').trim();
   if(!text)return false;
   const directPrefix=/^(?:(?:请|帮我|给我|直接|现在|麻烦)\s*){0,3}(?:画|绘制|生成|构造|创建|补全|重画|生图)/.test(text);
   const directEnglish=/^(?:(?:please|help me|can you|could you|now|then|also|continue)\s+)*(?:draw|generate|create|build|make|add|remove|delete|insert|connect|disconnect|modify|update|redraw|rename)\b/i.test(text);
   const directPhrase=/(?:帮我(?:画|绘制|生成|构造|创建)|画一个|画个|生成一个|生成一幅|绘制一个|构造一个|把.{0,32}(?:改成|改为|补全|改名|重命名|调整|移动)|(?:^|[，,。\s])(?:再|然后|接着|继续)?(?:添加|增加|新增|删除|删掉|移除|补充|插入|连接|断开|加上|加个|加一条|加一个).{0,32}(?:顶点|节点|边|子图|图形|图)|(?:在当前画板|在当前图|在图上|给这个图|给当前图|给它).{0,24}(?:再|然后|接着|继续)?(?:添加|增加|新增|删除|删掉|移除|补充|插入|连接|断开|加上|加个|加一条|加一个)|(?:^|[，,。\s])(?:then\s+|also\s+)?(?:add|remove|delete|insert|connect|disconnect|modify|change|move|rename|redraw).{0,36}\b(?:vertices|vertex|nodes?|edges?|subgraphs?|graphs?|diagrams?)\b)/i.test(text);
   const structured=/(?:Cayley图|凯莱图|哈斯图|子群格|零因子图|Cayley\s+graph|Hasse\s+diagram|subgroup\s+lattice|zero.divisor\s+graph)/i.test(text);
   const asksForGuidance=/(?:怎么|如何|为什么|解释|分析|检查|建议|指导|是否|有问题吗|正确吗|什么是|是什么|能否|可以吗|能不能|\bhow\b|\bwhy\b|\bexplain\b|\banaly[sz]e\b|\bcheck\b|\bsuggest\b|\bwhat is\b|\bwhat are\b|\bshould\b|\bis it\b|\bdoes it\b)/i.test(text);
   if(asksForGuidance&&!directPrefix&&!directEnglish&&!/(?:帮我(?:画|绘制|生成|构造|创建)|把.{0,32}(?:改成|改为|补全|改名|重命名|调整|移动)|(?:再|然后|接着|继续)?(?:添加|增加|新增|删除|删掉|移除|补充|插入|连接|加上|加个|加一条|加一个).{0,32}(?:顶点|节点|边|子图|图形|图))/.test(text))return false;
   return directPrefix||directEnglish||directPhrase||structured;
  }
  function applyGeneratedDocument(documentValue,pageName,requestText=''){
   if(!goodDocument(documentValue)||documentValue.graphs.length!==1||!documentValue.graphs[0].vertices.length)throw new Error('生成的数学图结构无效，未修改当前画板。');
   const normalized=root.DMateGraphEditor.importDocument(documentValue);
   const existingGraphId=currentDocument().graphs[0]?.id;
   if(existingGraphId)normalized.graphs[0].id=existingGraphId;
   const issues=root.DMateGraphEditor.validateDocument(normalized);
   if(issues.length)throw new Error(issues[0]);
   const page=active();if(!page)throw new Error('当前画板已关闭，未应用生成结果。');
   collect();
   const title=caption(pageName||normalized.graphs[0].name||uiText('数学图','Math diagram'));
   if(editor?.replaceDocument){
    applyingAiDocument=true;
    try{editor.replaceDocument(normalized);}
    finally{applyingAiDocument=false;}
   }else{
    page.document=clone(normalized);
    mountPage();
   }
   page.document=clone(currentDocument());
   page.requirement=String(requestText||'').slice(0,2000);page.updatedAt=Date.now();
   if(!page.name||/^绘图\s*\d+$/.test(page.name)||page.name==='我的图形')page.name=title;
   name.value=page.name;nameFollowsGraph=false;requirement=page.requirement;
   persist();syncChrome();
   return page.id;
  }
  async function sendAiMessage(value){
   const text=String(value||'').trim();
   if(!features.ai||aiAbort||destroyed||!host.isConnected||panelMode!=='ai'||!active()||!text)return;
   collect();const page=active();normalizeConversationPage(page);
   const conversation=activeConversation(page)||createConversation(page);if(!conversation)return;
   const selectedPage=activeId,selectedConversation=conversation.id,kind=isDiagramGenerationRequest(text)?'generate':'guide';
   const now=Date.now(),userMessage={id:id(),role:'user',content:text,createdAt:now,kind:'text',status:'complete'};
   if(!conversation.messages.length||conversation.name===uiText('新对话','New conversation'))conversation.name=Array.from(text.replace(/\s+/g,' ').trim()).slice(0,28).join('')||uiText('新对话','New conversation');
   conversation.messages.push(userMessage);
   const pendingMessage={id:id(),role:'assistant',content:kind==='generate'?uiText('正在生成中','Generating'):uiText('正在思考中','Thinking'),
    createdAt:Date.now(),kind:'pending',status:'pending'};
   conversation.messages.push(pendingMessage);conversation.updatedAt=Date.now();
   page.requirement=text.slice(0,2000);page.updatedAt=Date.now();requirement=page.requirement;
   const history=conversationHistory(conversation.messages.slice(0,-2)),snapshot=clone(currentDocument()),snapshotKey=fingerprint(snapshot);
   const epoch=++aiEpoch,controller=new win.AbortController();aiAbort=controller;aiTask=kind;
   aiRequest={pageId:selectedPage,conversationId:selectedConversation,pendingMessageId:pendingMessage.id};
   persist();renderPanel();queueMicrotask(()=>panel.querySelector('.ddw-ai-input')?.focus({preventScroll:true}));
   const isCurrent=()=>!destroyed&&host.isConnected&&epoch===aiEpoch&&panelMode==='ai'&&activeId===selectedPage
    &&activeConversation()?.id===selectedConversation&&fingerprint(currentDocument())===snapshotKey;
   try{
    const language=root.DMateI18n?.getLanguage?.()||doc.documentElement.lang||'zh-CN';
    if(kind==='generate'){
     if(!root.DMateMathDiagram?.generate)throw new Error(uiText('数学图生成模块未加载，请刷新后重试。','The diagram generator is not loaded. Refresh and try again.'));
     const result=await root.DMateMathDiagram.generate(text,language,controller.signal,{history,currentDocument:snapshot});
     if(!isCurrent())return;
     applyGeneratedDocument(result.document,result.title,text);
     pendingMessage.content=uiText('已在当前画板生成「'+result.title+'」。你可以继续告诉我需要调整的内容。','Generated “'+result.title+'” on the current canvas. Tell me what you would like to adjust.');
     pendingMessage.kind='generated';
    }else{
     const response=await win.fetch('/drawing/guide',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({document:snapshot,requirement:text,history,language}),signal:controller.signal});
     let result;try{result=await response.json();}catch(_){throw new Error(uiText('AI 返回内容无效，请重试。'));}
     if(!isCurrent())return;
     if(!response.ok||result.ok!==true||typeof result.answer!=='string'||!result.answer.trim())throw new Error(result.error||uiText('AI 指导暂时失败，请重试。'));
     pendingMessage.content=result.answer;pendingMessage.kind='answer';
    }
    pendingMessage.status='complete';conversation.updatedAt=Date.now();page.updatedAt=Date.now();persist();
   }catch(error){
    if(isCurrent()&&error?.name!=='AbortError'){
     pendingMessage.content=error?.message||uiText('AI 请求失败，请重试。');pendingMessage.kind='error';pendingMessage.status='error';
     conversation.updatedAt=Date.now();persist();
    }
   }finally{
    if(epoch===aiEpoch){aiAbort=null;aiTask='';aiRequest=null;if(!destroyed){persist();renderPanel();}}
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
    pages=value.pages.filter(p=>p&&typeof p.id==='string'&&goodDocument(p.document)).slice(0,50).map(p=>({...p,name:caption(p.name),requirement:String(p.requirement||'').slice(0,2000),updatedAt:Number(p.updatedAt)||0}));
    const ids=new Set();pages=pages.filter(p=>{if(ids.has(p.id))return false;ids.add(p.id);return true;});activeId=pages.some(p=>p.id===value.activeId)?value.activeId:pages[0]?.id||'';savedRaw=JSON.stringify({...galleryMetadata,version:value.version,activeId,pages});
   }
  }catch(_){persistError='历史绘图暂时无法读取，当前绘图仍可编辑和导出。';}
  if(!restoredGallery){
   const legacy=meaningfulDocument(options.legacyDocument)?clone(options.legacyDocument):null;
   if(legacy){pages=[{id:id(),name:'我的图形',document:legacy,requirement:'',createdAt:Date.now(),updatedAt:Date.now()}];activeId=pages[0].id;}
  }
  // Older blank pages kept the generic graph title after receiving a page number.
  if(restoredGallery)for(const p of pages)if(/^绘图\s*\d+$/.test(p.name)&&p.document.graphs.length===1&&p.document.graphs[0].name==='我的图形')p.document.graphs[0].name=p.name;
  // Older drawing documents could contain several subgraphs. Every graph
  // becomes its own accessible page now that subgraph management is removed.
  pages=pages.flatMap(p=>p.document.graphs.length===1?[p]:p.document.graphs.map((graph,index)=>({...p,id:index?id():p.id,
   name:caption(graph.name||p.name+' '+(index+1)),document:{...clone(p.document),graphs:[clone(graph)]}})));
  if(!pages.length&&options.createBlankIfEmpty===true)newPage();
  else{mountPage();persist();}
  // Attach external chrome only after the editor mounted successfully, so a
  // failed mount cannot leave a drawing action in the shared image dialog.
  exportHeader.classList.add('has-drawing-header-export');exportHeader.insertBefore(exportButton,exportHeader.querySelector(':scope > .graph-editor-close-dot'));
  const pageHide=()=>{collect();persist(false);};win.addEventListener('pagehide',pageHide);
  return{getDocument:()=>clone(currentDocument()),getPages:()=>clone(pages),isBusy:()=>uploadBusy,flush,
   hasUnsavedChanges:()=>Boolean(sessionState.galleryDirty||pendingSaves),
   fitView:()=>editor?.fitView?.(),
   destroy(){if(destroyed)return;abortAiRequest();collect();persist(false);destroyed=true;noticeQueue=[];if(noticeFrame)win.cancelAnimationFrame(noticeFrame);root.DMateDeleteConfirm?.cancel(noticeOwner);cancelDelete();closeExportPreview();clearTimeout(timer);if(chromeFrame)win.cancelAnimationFrame(chromeFrame);chromeObserver.disconnect();resizeObserver?.disconnect();doc.removeEventListener('pointerdown',outsidePointer,true);doc.removeEventListener('keydown',escapeKey,true);doc.removeEventListener('scroll',documentScrolled,true);win.removeEventListener('resize',queueChrome);win.visualViewport?.removeEventListener('resize',queueChrome);win.visualViewport?.removeEventListener('scroll',queueChrome);win.removeEventListener('pagehide',pageHide);editor?.destroy();exportButton.remove();if(!exportHeader.querySelector(':scope > .ddw-header-export'))exportHeader.classList.remove('has-drawing-header-export');host.replaceChildren();host.classList.remove('has-drawing-workspace');}};
 }
 root.DMateDrawingWorkspace={mount,blankDocument:blank};
})(typeof window!=='undefined'?window:globalThis);
