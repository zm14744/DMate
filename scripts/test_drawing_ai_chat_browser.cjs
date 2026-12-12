/* Unified drawing AI chat regression. Start Flask first; model responses are mocked. */
'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const baseURL = process.env.DMATE_TEST_BASE_URL || 'http://127.0.0.1:5000';
const settle = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));

function graph(title, labels, pairs, directed = false) {
  const vertices = labels.map((label, index) => ({ id: 'v' + index, label }));
  return { ok:true, action:'generate', kind:'graph', title, document:{ body_text:'', graphs:[{
    id:'G1', name:title, directed, weighted:false, vertices,
    edges:pairs.map(([from,to], index)=>({id:'e'+index,from:'v'+from,to:'v'+to,direction:directed?'forward':'undirected'}))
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
    const pageId=initial.pages[0].id;
    const entry=page.locator('[data-drawing-ai-assistant]');
    assert.equal(await entry.count(),1);
    await entry.click();
    const dialog=page.locator('dialog.ddw-ai-dialog[open]');
    await dialog.waitFor();
    assert.equal(await dialog.getAttribute('aria-label'),'AI指导/生图');
    assert.equal(await dialog.locator('[data-drawing-ai-send]').count(),1);

    const example='随机画一个群';
    const exampleAnswer='这次随机选了「循环群 Z₃ 的 Cayley 图」。';
    assist.enqueue({...graph('循环群 Z₃ 的 Cayley 图',['0','1','2'],[[0,1],[1,2],[2,0]],true),
      kind:'cyclic_cayley',answer:exampleAnswer});
    await page.evaluate(()=>{window.__drawingCanvasBefore=document.querySelector('.dge-overlay-viewport');});
    await send(page,example);
    await lastAnswer(page,exampleAnswer);
    assert.deepEqual(assist.requests[0].current_document,initial.document);
    assert.deepEqual(assist.requests[0].history,[]);
    const generated=await drawingState(page);
    assert.equal(generated.pages.length,1);
    assert.equal(generated.pages[0].id,pageId);
    assert.equal(generated.document.graphs[0].id,initial.document.graphs[0].id);
    assert.equal(generated.document.graphs[0].vertices.length,3);
    assert.equal(await page.evaluate(()=>window.__drawingCanvasBefore===document.querySelector('.dge-overlay-viewport')),true);

    const unclear='画一张课本里的蓝星关系图';
    const clarify='可以给一下题图或顶点和边的定义吗？';
    assist.enqueue({ok:true,action:'clarification',answer:clarify});
    await send(page,unclear);
    await lastAnswer(page,clarify);
    assert.deepEqual((await drawingState(page)).document,generated.document,'Clarification leaves the drawing intact');
    assert.deepEqual(assist.requests[1].current_document,generated.document);
    assert.deepEqual(assist.requests[1].history,[{role:'user',content:example},{role:'assistant',content:exampleAnswer}]);

    const definition='就是 1、2、4 按整除关系的那个，画出来';
    const definitionAnswer='1 整除 2，2 整除 4，哈斯图省略 1 到 4 的传递边。';
    assist.enqueue({...graph('整除关系',['1','2','4'],[[0,1],[1,2]]),kind:'hasse',answer:definitionAnswer});
    await send(page,definition);
    await lastAnswer(page,definitionAnswer);
    assert.equal(assist.requests[2].requirement,definition);
    assert.deepEqual(assist.requests[2].history.slice(-2),[
      {role:'user',content:unclear},{role:'assistant',content:clarify}
    ]);
    const afterDefinition=await drawingState(page);
    assert.equal(afterDefinition.document.graphs[0].edges.length,2);

    const explanation='别帮我画，只告诉我怎么画';
    const answer='先确定顶点，再按照定义连接。';
    assist.enqueue({ok:true,action:'guidance',answer});
    await send(page,explanation);
    await lastAnswer(page,answer);
    assert.deepEqual((await drawingState(page)).document,afterDefinition.document,'Guidance is read only');

    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    await entry.click();
    await lastAnswer(page,answer);
    assert.equal(await page.locator('.ddw-ai-transcript > .msg.ai').count(),4,'The same canvas retains its transcript');
    assert.equal(assist.requests.length,4);
    assert.deepEqual(assist.unexpected,[]);
    assert.deepEqual(errors,[],'No browser runtime errors');
    console.log('PASS drawing assistant at width '+width+': example, clarification, read-only guidance, and current canvas context');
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
