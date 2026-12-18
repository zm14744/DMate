/* Unified drawing AI chat regression. Start Flask first; model responses are mocked. */
'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const baseURL = process.env.DMATE_TEST_BASE_URL || 'http://127.0.0.1:5000';
const settle = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));

function graph(title, labels, pairs, directed = false, annotation = '') {
  const vertices = labels.map((label, index) => ({ id: 'v' + index, label }));
  return { ok:true, action:'generate', kind:'graph', title, document:{ body_text:'', graphs:[{
    id:'G1', name:title, directed, weighted:false, vertices,
    edges:pairs.map(([from,to], index)=>({
      id:'e'+index,from:'v'+from,to:'v'+to,direction:directed?'forward':'undirected',
      edge_label:'e'+(index+1)+(annotation?' · '+annotation:'')
    }))
  }] } };
}

function mockEndpoint(page, action) {
  const plans = [], requests = [], unexpected = [];
  const install = page.route('**/drawing/' + action, async route => {
    const payload = route.request().postDataJSON();
    requests.push(payload);
    const plan = plans.shift();
    if (!plan) {
      unexpected.push(payload);
      await route.fulfill({status:500,contentType:'application/json',body:JSON.stringify({ok:false,error:'Unexpected test request'})});
      return;
    }
    await route.fulfill({status:plan.status||200,contentType:'application/json',body:JSON.stringify(plan.body)});
  });
  return {install,requests,unexpected,enqueue(body,status=200){plans.push({body,status});}};
}

async function setChinese(page) {
  await page.evaluate(() => window.DMateI18n?.setLanguage('zh-CN',false));
  await settle(page);
}

async function openDrawing(page) {
  const compact = page.viewportSize().width <= 1100;
  const expandedClass = compact ? 'mobile-tools-open' : 'desktop-tools-open';
  if (!await page.evaluate(name => document.body.classList.contains(name), expandedClass)) {
    await page.locator(compact ? '#mobileToolsBtn' : '#desktopToolsBtn').click();
  }
  await page.locator('#graphDrawingBtn').click();
  await page.locator('#graphEditorDialog[open] .dmate-drawing-workspace').waitFor();
  await page.waitForFunction(() => !document.getElementById('graphEditorDialog').dataset.positioning);
  await page.locator('.dge-overlay[data-geometry-ready="true"]').waitFor();
  await settle(page);
}

async function drawingState(page) {
  return page.evaluate(() => ({
    pages:ocrEditorController.getPages(),
    document:ocrEditorController.getDocument(),
    name:document.querySelector('.ddw-name').value
  }));
}

function assertSamePage(state, original) {
  assert.deepEqual(state.pages.map(item=>item.id),original.pages.map(item=>item.id));
  assert.equal(state.name,original.name,'Generating a graph must preserve the visible page title');
  assert.equal(state.pages[0].name,original.pages[0].name,'The saved page title must also stay unchanged');
}

async function assertVisibleSeparatedGraphs(page, document) {
  await settle(page);
  const visible=await page.locator('.dge-overlay [data-drawing-graph-id]').evaluateAll(graphs=>graphs.map(graph=>{
    const shapes=Array.from(graph.querySelectorAll(
      '.dge-overlay-dot,.dge-overlay-node text,.dge-overlay-stroke,.dge-overlay-label'
    ));
    const boxes=shapes.map(shape=>shape.getBBox());
    return {
      id:graph.dataset.drawingGraphId,
      vertices:graph.querySelectorAll('.dge-overlay-node').length,
      edges:graph.querySelectorAll('.dge-overlay-edge').length,
      names:Array.from(graph.querySelectorAll('.dge-overlay-edge .dge-overlay-label'),label=>label.textContent),
      left:Math.min(...boxes.map(box=>box.x)),
      right:Math.max(...boxes.map(box=>box.x+box.width))
    };
  }));
  assert.equal(visible.length,document.graphs.length,'All graphs are drawn on the active canvas');
  const byId=new Map(visible.map(graph=>[graph.id,graph]));
  let right=-Infinity;
  for(const graph of document.graphs){
    const actual=byId.get(graph.id);
    assert.ok(actual,'Each saved graph must have a visible SVG group');
    assert.equal(actual.vertices,graph.vertices.length);
    assert.equal(actual.edges,graph.edges.length);
    assert.ok(Number.isFinite(actual.left)&&Number.isFinite(actual.right));
    assert.ok(actual.left>right,'Each appended graph, including its visible labels and routed edges, must sit beside the previous graphs');
    right=actual.right;
    assert.ok(/^[A-Za-z0-9]+$/.test(graph.name),'AI graph names contain only ASCII letters and digits');
    assert.ok(graph.vertices.every(vertex=>/^[A-Za-z0-9]+$/.test(String(vertex.label??vertex.display_label??''))),
      'AI vertex names contain only ASCII letters and digits');
    const names=graph.edges.map(edge=>String(edge.edge_label??'').trim());
    assert.ok(names.every(name=>/^[A-Za-z0-9]+$/.test(name)),'AI edge names contain only ASCII letters and digits');
    assert.equal(new Set(names).size,names.length,'Edge names are unique within each graph');
    assert.deepEqual([...actual.names].sort(),[...names].sort(),'The editor renders every generated edge name');
  }
}

async function assertExportedCanvas(page, original) {
  await page.evaluate(()=>{
    const exporter=window.DMateDrawingExport;
    const documentForImage=exporter.documentForImage, save=exporter.save;
    const capture={};
    window.__drawingExport=capture;
    exporter.documentForImage=(model,svg)=>{
      capture.document=documentForImage(model,svg);
      capture.svg={
        nodes:svg.querySelectorAll('.dge-overlay-node').length,
        edges:svg.querySelectorAll('.dge-overlay-edge').length,
        viewBox:svg.getAttribute('viewBox').trim().split(/\s+/).map(Number),
        sourceWidth:Number(svg.getAttribute('data-source-width')),
        sourceHeight:Number(svg.getAttribute('data-source-height'))
      };
      return capture.document;
    };
    // Keep real SVG construction, document normalization and PNG rasterization.
    // Inspect the resulting Blob before handing it to a platform save dialog.
    exporter.save=async (blob,name)=>{
      try{
        const bitmap=await createImageBitmap(blob);
        const canvas=document.createElement('canvas');
        canvas.width=bitmap.width;
        canvas.height=bitmap.height;
        const context=canvas.getContext('2d');
        context.drawImage(bitmap,0,0);
        const verticesOnPng=capture.document.graphs.map(graph=>graph.vertices.map(vertex=>{
          const x=Math.round(vertex.x*(canvas.width-1)),y=Math.round(vertex.y*(canvas.height-1));
          const pixels=context.getImageData(x-2,y-2,5,5).data;
          for(let i=0;i<pixels.length;i+=4){
            const [red,green,blue,alpha]=pixels.slice(i,i+4);
            const dark=red<180&&green<180&&blue<180;
            const chromatic=Math.max(red,green,blue)-Math.min(red,green,blue)>50;
            if(alpha>240&&(dark||chromatic))return true;
          }
          return false;
        }));
        bitmap.close();
        capture.png={name,type:blob.type,size:blob.size,width:canvas.width,height:canvas.height,verticesOnPng};
        return {filename:exporter.pngFilename(name)};
      }catch(error){
        capture.error=error.message;
        throw error;
      }finally{
        exporter.documentForImage=documentForImage;
        exporter.save=save;
      }
    };
  });
  await page.locator('[data-drawing-export]').click();
  await page.waitForFunction(()=>window.__drawingExport?.png||window.__drawingExport?.error);
  const {svg,document,png,error}=await page.evaluate(()=>window.__drawingExport);
  assert.equal(error,undefined);
  assert.equal(png.name,original.name,'The image uses the existing page title');
  assert.equal(png.type,'image/png');
  assert.ok(png.size>0&&png.width>0&&png.height>0,'The real exporter returns a decodable image');
  const graphIds=original.document.graphs.map(graph=>graph.id);
  assert.deepEqual(document.graphs.map(graph=>graph.id),graphIds,'Image metadata includes all appended graphs');
  assert.equal(svg.nodes,original.document.graphs.reduce((sum,graph)=>sum+graph.vertices.length,0));
  assert.equal(svg.edges,original.document.graphs.reduce((sum,graph)=>sum+graph.edges.length,0));
  const [left,top,width,height]=svg.viewBox;
  assert.ok(svg.sourceWidth>0&&svg.sourceHeight>0&&width>0&&height>0);
  for(const [index,graph] of original.document.graphs.entries()){
    const exported=document.graphs[index];
    assert.deepEqual(exported.vertices.map(vertex=>[vertex.id,vertex.label]),
      graph.vertices.map(vertex=>[vertex.id,vertex.label]));
    const edges=edges=>edges.map(edge=>[edge.id,edge.from,edge.to,edge.direction,edge.edge_label]);
    assert.deepEqual(edges(exported.edges),edges(graph.edges),'Export metadata retains topology and edge names');
    for(const [vertexIndex,vertex] of graph.vertices.entries()){
      const exportedVertex=exported.vertices[vertexIndex];
      assert.ok(Math.abs(exportedVertex.x-(vertex.x*svg.sourceWidth-left)/width)<1e-8);
      assert.ok(Math.abs(exportedVertex.y-(vertex.y*svg.sourceHeight-top)/height)<1e-8);
      assert.equal(png.verticesOnPng[index][vertexIndex],true,'Every normalized vertex lands on actual drawing ink');
    }
  }
  assert.deepEqual((await drawingState(page)).document,original.document,'Export does not change the canvas');
}

async function send(page, text) {
  const input = page.locator('.ddw-ai-input');
  await input.fill(text);
  const button = page.locator('[data-drawing-ai-send]');
  assert.equal(await button.isEnabled(), true, 'Nonempty chat input enables the shared send button');
  await button.click();
}

async function lastAnswer(page, text) {
  const answer = page.locator('.ddw-ai-transcript > .msg.ai').last();
  await answer.getByText(text, {exact:true}).waitFor();
  return answer;
}

async function run(width) {
  const browser = await chromium.launch({headless:true,
    ...(process.env.CHROMIUM_EXECUTABLE_PATH ? {executablePath:process.env.CHROMIUM_EXECUTABLE_PATH} : {})});
  const page = await browser.newPage({viewport:{width,height:900},isMobile:width<760,hasTouch:width<760,
    ...(width<760?{userAgent:'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'}:{}),
    serviceWorkers:'block'});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const assist=mockEndpoint(page,'assist');
  await assist.install;
  try {
    await page.goto(baseURL+'/',{waitUntil:'networkidle'});
    await setChinese(page);
    await openDrawing(page);
    const initial=await drawingState(page);
    assert.equal(initial.pages.length,1);
    assert.equal(initial.document.graphs[0].vertices.length,0,'The first request starts on a blank page');
    const entry=page.locator('[data-drawing-ai-assistant]');
    assert.equal(await entry.count(),1);
    await entry.click();
    const dialog=page.locator('dialog.ddw-ai-dialog[open]');
    await dialog.waitFor();
    assert.equal(await dialog.getAttribute('aria-label'),'AI指导/生图');
    assert.equal(await dialog.locator('[data-drawing-ai-send]').count(),1);

    const example='随机画一个群';
    const exampleAnswer='这次随机选了「循环群 Z₃ 的 Cayley 图」。';
    assist.enqueue({...graph('循环群 Z₃ 的 Cayley 图',['0','1','2'],[[0,1],[1,2],[2,0]],true,'+1'),
      kind:'cyclic_cayley',answer:exampleAnswer});
    await page.evaluate(()=>{window.__drawingCanvasBefore=document.querySelector('.dge-overlay-viewport');});
    await send(page,example);
    await lastAnswer(page,exampleAnswer);
    assert.deepEqual(assist.requests[0].current_document,initial.document);
    assert.deepEqual(assist.requests[0].history,[]);
    let generated=await drawingState(page);
    assertSamePage(generated,initial);
    assert.equal(generated.document.graphs.length,1,'Use the initially blank canvas without adding an empty graph');
    assert.equal(generated.document.graphs[0].vertices.length,3);
    assert.ok(generated.document.graphs[0].edges.every((edge,index)=>edge.edge_label==='e'+(index+1)+'PLUS1'),
      'Generator annotations are retained using letters and digits only');

    const beforeEdgeDrag=generated.document.graphs[0];
    const selectedEdgeId=beforeEdgeDrag.edges[0].id;
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    await page.evaluate(()=>{
      const palette=document.querySelector('.dge-tool-palette');
      if(palette){palette.open=true;palette.querySelector('[data-overlay-tool="select"]')?.click();}
    });
    const dragPoint=await page.locator('.dge-overlay-edge[data-edge-id="'+selectedEdgeId+'"] .dge-overlay-hit').evaluate(path=>{
      const point=path.getPointAtLength(path.getTotalLength()*.5);
      const screen=new DOMPoint(point.x,point.y).matrixTransform(path.getScreenCTM());
      return {x:screen.x,y:screen.y};
    });
    const dragTarget=await page.evaluate(({x,y})=>{
      const target=document.elementFromPoint(x,y);
      return target?.closest('[data-edge-id]')?.dataset.edgeId||null;
    },dragPoint);
    assert.equal(dragTarget,selectedEdgeId,'The drag starts on the visible selected edge');
    await page.mouse.move(dragPoint.x,dragPoint.y);
    await page.mouse.down();
    await page.mouse.move(dragPoint.x+18,dragPoint.y+14,{steps:4});
    await page.mouse.up();
    await settle(page);
    generated=await drawingState(page);
    const afterEdgeDrag=generated.document.graphs[0];
    assert.deepEqual(afterEdgeDrag.vertices.map(vertex=>[vertex.id,vertex.x,vertex.y]),
      beforeEdgeDrag.vertices.map(vertex=>[vertex.id,vertex.x,vertex.y]),
      'Dragging one edge leaves every endpoint vertex fixed');
    assert.notDeepEqual(afterEdgeDrag.edges.find(edge=>edge.id===selectedEdgeId).path,
      beforeEdgeDrag.edges.find(edge=>edge.id===selectedEdgeId).path,'The dragged edge changes its own route');
    for(const edge of afterEdgeDrag.edges.filter(edge=>edge.id!==selectedEdgeId))
      assert.deepEqual(edge.path,beforeEdgeDrag.edges.find(row=>row.id===edge.id).path,
        'Dragging one edge does not move any neighbouring edge');
    await entry.click();
    await dialog.waitFor();
    assert.equal(await page.evaluate(()=>window.__drawingCanvasBefore===document.querySelector('.dge-overlay-viewport')),true);

    const recolor='把第三个顶点改成红色。';
    const recolorAnswer='已保留原图结构，将第三个顶点改为红色。';
    const recolored=JSON.parse(JSON.stringify(generated.document));
    recolored.graphs[0].vertices[2].color='red';
    assist.enqueue({ok:true,action:'edit',answer:recolorAnswer,document:recolored});
    await send(page,recolor);
    await lastAnswer(page,recolorAnswer);
    assert.deepEqual(assist.requests[1].current_document,generated.document);
    assert.equal(assist.requests[1].current_graph_id,generated.document.graphs[0].id,
      'The AI receives the graph currently selected in the canvas');
    assert.deepEqual(assist.requests[1].history.map(({role,content})=>({role,content})),[
      {role:'user',content:example},{role:'assistant',content:exampleAnswer}
    ]);
    generated=await drawingState(page);
    assertSamePage(generated,initial);
    assert.equal(generated.document.graphs.length,1,'An edit updates the current graph instead of appending a new one');
    assert.equal(generated.document.graphs[0].vertices[2].color,'red');
    assert.deepEqual(generated.document.graphs[0].edges,afterEdgeDrag.edges,
      'Changing a vertex color preserves every edge and its manually adjusted path');

    const straighten='把所有边改成直线。';
    const straightenAnswer='已保留顶点颜色和连接关系，将所有边调整为直线。';
    const straightened=JSON.parse(JSON.stringify(generated.document));
    const verticesById=new Map(straightened.graphs[0].vertices.map(vertex=>[vertex.id,vertex]));
    for(const edge of straightened.graphs[0].edges){
      const from=verticesById.get(edge.from),to=verticesById.get(edge.to);
      edge.path=[[from.x,from.y],[to.x,to.y]];
    }
    assist.enqueue({ok:true,action:'edit',answer:straightenAnswer,document:straightened});
    await send(page,straighten);
    await lastAnswer(page,straightenAnswer);
    assert.deepEqual(assist.requests[2].current_document,generated.document);
    assert.deepEqual(assist.requests[2].history.slice(-2).map(({role,content})=>({role,content})),[
      {role:'user',content:recolor},{role:'assistant',content:recolorAnswer}
    ]);
    generated=await drawingState(page);
    assert.equal(generated.document.graphs[0].vertices[2].color,'red',
      'A later geometry edit preserves the earlier vertex color');
    assert.ok(generated.document.graphs[0].edges.every(edge=>edge.path.length===2),
      'The straight-line edit updates paths without replacing the graph');
    const afterAiEdit=JSON.parse(JSON.stringify(generated.document));
    await page.locator('.ddw-ai-dialog .modal-close-dot').click();
    await page.locator('.ddw-ai-dialog').waitFor({state:'hidden'});
    await page.locator('[data-editor-undo]').click();
    assert.deepEqual((await drawingState(page)).document,recolored,
      'Undo restores the canvas state immediately before the last AI edit');
    await page.locator('[data-editor-redo]').click();
    assert.deepEqual((await drawingState(page)).document,afterAiEdit,
      'Redo restores the last AI edit without losing earlier vertex colors');
    await page.locator('[data-drawing-ai-assistant]').click();
    await page.locator('.ddw-ai-dialog').waitFor({state:'visible'});

    const unclear='画一张课本里的蓝星关系图';
    const clarify='可以给一下题图或顶点和边的定义吗？';
    assist.enqueue({ok:true,action:'clarification',answer:clarify});
    await send(page,unclear);
    await lastAnswer(page,clarify);
    assert.deepEqual((await drawingState(page)).document,generated.document,'Clarification leaves the drawing intact');
    assert.deepEqual(assist.requests[3].current_document,generated.document);
    assert.ok(assist.requests[3].history.some(message=>message.content===straighten),
      'The browser sends candidate history rather than discarding it before semantic routing');
    assert.equal(assist.requests[1].history[1].graph_id,generated.document.graphs[0].id);
    assert.equal(assist.requests[1].history[1].action,'generated');

    const definition='就是 1、2、4 按整除关系的那个，画出来';
    const definitionAnswer='1 整除 2，2 整除 4，哈斯图省略 1 到 4 的传递边。';
    assist.enqueue({...graph('整除关系',['1','2','4'],[[0,1],[1,2]]),kind:'hasse',answer:definitionAnswer});
    await send(page,definition);
    await lastAnswer(page,definitionAnswer);
    assert.equal(assist.requests[4].requirement,definition);
    assert.deepEqual(assist.requests[4].history.slice(-2).map(({role,content})=>({role,content})),[
      {role:'user',content:unclear},{role:'assistant',content:clarify}
    ]);
    const afterDefinition=await drawingState(page);
    assertSamePage(afterDefinition,initial);
    assert.equal(afterDefinition.document.graphs.length,2);
    assert.deepEqual(afterDefinition.document.graphs[0],generated.document.graphs[0],
      'Appending the Hasse diagram must preserve the entire Cayley graph');
    assert.equal(afterDefinition.document.graphs[1].edges.length,2);
    assert.equal(afterDefinition.document.graphs[0].edges[0].edge_label,'e1PLUS1');
    assert.equal(afterDefinition.document.graphs[1].edges[0].edge_label,'e1',
      'Independent graphs may use the same edge name');

    const explanation='别帮我画，只告诉我第一张图怎么画';
    const answer='先确定顶点，再按照定义连接。';
    assist.enqueue({ok:true,action:'guidance',answer,target_graph_id:afterDefinition.document.graphs[0].id});
    await send(page,explanation);
    await lastAnswer(page,answer);
    assert.deepEqual((await drawingState(page)).document,afterDefinition.document,'Guidance is read only');

    const triangle='再画一个完全图 K3';
    const triangleAnswer='已在当前画板添加 K3。';
    assist.enqueue({...graph('K3',['A','B','C'],[[0,1],[1,2],[2,0]]),answer:triangleAnswer});
    await send(page,triangle);
    await lastAnswer(page,triangleAnswer);
    assert.deepEqual(assist.requests[6].current_document,afterDefinition.document,
      'A later request receives all existing graphs and their positions');
    assert.equal(assist.requests[6].current_graph_id,afterDefinition.document.graphs[0].id);
    assert.deepEqual(assist.requests[6].history.slice(-2).map(m=>m.graph_id),Array(2).fill(afterDefinition.document.graphs[0].id));
    const appended=await drawingState(page);
    assertSamePage(appended,initial);
    assert.equal(appended.document.graphs.length,3);
    assert.deepEqual(appended.document.graphs.slice(0,2),afterDefinition.document.graphs,
      'Appending again must preserve original labels, geometry and topology');

    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    await assertVisibleSeparatedGraphs(page,appended.document);
    await page.locator('[data-editor-undo]').click();
    const undone=await drawingState(page);
    assertSamePage(undone,initial);
    assert.deepEqual(undone.document,afterDefinition.document,'One undo removes only the most recent graph');
    await page.locator('[data-editor-redo]').click();
    assert.deepEqual((await drawingState(page)).document,appended.document,
      'Redo restores the graph with the same names and placement');

    await page.locator('#graphEditorClose').click();
    await page.locator('#graphEditorDialog').waitFor({state:'hidden'});
    await openDrawing(page);
    const reopened=await drawingState(page);
    assertSamePage(reopened,initial);
    assert.deepEqual(reopened.document,appended.document,'Reopening must retain all graphs on this page');
    await assertVisibleSeparatedGraphs(page,reopened.document);
    await assertExportedCanvas(page,reopened);
    await entry.click();
    await lastAnswer(page,triangleAnswer);
    assert.equal(await page.locator('.ddw-ai-transcript > .msg.ai').count(),7,'The same canvas retains its transcript');
    assert.equal(assist.requests.length,7);
    assert.deepEqual(assist.unexpected,[]);
    assert.deepEqual(errors,[],'No browser runtime errors');
    console.log('PASS drawing assistant at width '+width+': appended graphs, in-place AI edits, context continuity, undo, persistence, and guidance');
  } catch(error) {
    console.error('Drawing state at failure:',JSON.stringify(await drawingState(page).catch(()=>null)));
    throw error;
  } finally {
    await page.close();
    await browser.close();
  }
}

(async()=>{for(const width of [390,1440])await run(width);})().catch(error=>{
  console.error(error);process.exitCode=1;
});
