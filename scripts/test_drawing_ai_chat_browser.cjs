/* Unified drawing AI chat regression. Start Flask first; model responses are mocked. */
'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const baseURL = process.env.DMATE_TEST_BASE_URL || 'http://127.0.0.1:5000';
const settle = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));

function graph(title, labels, pairs) {
  const vertices = labels.map((label, index) => ({ id: 'v' + index, label }));
  return { ok:true, kind:'graph', title, document:{ body_text:'', graphs:[{
    id:'G1', name:title, directed:false, weighted:false, vertices,
    edges:pairs.map(([from,to], index)=>({id:'e'+index,from:'v'+from,to:'v'+to,direction:'undirected'}))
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
  const toggle = page.locator(page.viewportSize().width <= 1100 ? '#mobileToolsBtn' : '#desktopToolsBtn');
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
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
  const answer = page.locator('.ddw-ai-transcript > .ddw-ai-message.msg.ai').last();
  await answer.getByText(text, {exact:true}).waitFor();
  return answer;
}

async function deleteConversation(page, index) {
  const menu = page.locator('.ddw-ai-conversation-menu');
  const summary = menu.locator(':scope > summary');
  if (await menu.getAttribute('open') === null) await summary.click();
  const row = page.locator('.ddw-ai-conversation-item').nth(index);
  await row.locator('.ddw-ai-conversation-delete').click();
  const confirm = page.locator('.dmate-delete-confirm[open]');
  await confirm.waitFor();
  await confirm.locator('.dmate-delete-confirm-delete').click();
  await confirm.waitFor({state:'detached'});
}

async function run(width) {
  const browser = await chromium.launch({headless:true,
    ...(process.env.CHROMIUM_EXECUTABLE_PATH ? {executablePath:process.env.CHROMIUM_EXECUTABLE_PATH} : {})});
  const page = await browser.newPage({viewport:{width,height:900},isMobile:width<760,hasTouch:width<760,
    ...(width<760?{userAgent:'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'}:{}),
    serviceWorkers:'block'});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const guide=mockEndpoint(page,'guide'),generate=mockEndpoint(page,'generate');
  await Promise.all([guide.install,generate.install]);
  try {
    await page.goto(baseURL+'/',{waitUntil:'networkidle'});
    await setChinese(page);
    await openDrawing(page);
    const initial=await drawingState(page);
    assert.equal(initial.pages.length,1);
    const pageId=initial.pages[0].id;

    const rail=page.locator('[data-drawing-ai-assistant]');
    assert.equal(await rail.count(),1,'Exactly one AI guidance / generation rail button remains');
    assert.equal(await page.locator('[data-drawing-ai-guidance],[data-drawing-ai-generation]').count(),0,
      'The two former entries are removed');
    await rail.click();
    const panel=page.locator('.ddw-side-panel.ddw-ai-chat-panel');
    await panel.waitFor();
    assert.equal(await panel.getAttribute('aria-label'),'AI指导/生图');
    assert.equal(await panel.locator('.ddw-ai-chat-header').count(),1);
    assert.equal(await panel.locator('.ddw-ai-transcript').count(),1);
    assert.equal(await panel.locator('.ddw-ai-composer').count(),1);
    assert.equal(await panel.locator('[data-drawing-ai-send]').count(),1);
    assert.equal(await panel.locator('[data-drawing-guide],[data-math-diagram-generate]').count(),0,
      'Both tasks use the same ordinary chat composer');

    const composerStyle = async selector => page.locator(selector).evaluate(node => {
      const style=getComputedStyle(node);
      return Object.fromEntries(['backgroundColor','borderTopColor','borderTopWidth','borderRadius','boxShadow','paddingTop','paddingRight']
        .map(key=>[key,style[key]]));
    });
    assert.deepEqual(await composerStyle('.ddw-ai-composer > .input'),
      await composerStyle('.center > .input-wrap > .input'),
      'The drawing composer reuses the main chat composer surface styling');

    const question1='为什么这个图每个顶点的度数都是2？';
    const answer1='因为每个顶点都恰好连接另外两个顶点。';
    guide.enqueue({ok:true,answer:answer1});
    await send(page,question1);
    const firstPayload=guide.requests.at(-1);
    assert.deepEqual(firstPayload.history,[],'A new conversation starts with no previous messages');
    assert.deepEqual(firstPayload.document,initial.document,'Guidance receives the active canvas snapshot');
    await lastAnswer(page,answer1);
    assert.equal(await page.locator('.ddw-ai-transcript > .msg.user > .msg-bubble').count(),1,
      'User messages use the main chat bubble structure');

    const question2='那如果删掉一条边呢？';
    const answer2='删掉一条边后，两个端点的度数各减少一。';
    guide.enqueue({ok:true,answer:answer2});
    await send(page,question2);
    const secondPayload=guide.requests.at(-1);
    assert.deepEqual(secondPayload.history,[
      {role:'user',content:question1},{role:'assistant',content:answer1}
    ],'Follow-up guidance receives the preceding user and assistant turns');
    await lastAnswer(page,answer2);
    assert.deepEqual((await drawingState(page)).document,initial.document,
      'Guidance answers do not alter the canvas');

    const beforeGeneration=await drawingState(page);
    await page.evaluate(()=>{window.__drawingCanvasBefore=document.querySelector('.dge-overlay-viewport');});
    const c5=graph('C5',['0','1','2','3','4'],[[0,1],[1,2],[2,3],[3,4],[4,0]]);
    generate.enqueue(c5);
    await send(page,'生成五阶环图 C5');
    const generationPayload=generate.requests.at(-1);
    assert.deepEqual(generationPayload.history,[
      {role:'user',content:question1},{role:'assistant',content:answer1},
      {role:'user',content:question2},{role:'assistant',content:answer2}
    ],'Generation shares the same continuous conversation context');
    assert.deepEqual(generationPayload.current_document,beforeGeneration.document,
      'Generation receives the current canvas, not a new blank page');
    await lastAnswer(page,'已在当前画板生成「C5」。你可以继续告诉我需要调整的内容。');
    const generated=await drawingState(page);
    assert.equal(generated.pages.length,beforeGeneration.pages.length,
      'Generation does not create another drawing page');
    assert.equal(generated.pages[0].id,pageId,'The existing page identity is preserved');
    assert.equal(generated.document.graphs[0].id,beforeGeneration.document.graphs[0].id,
      'The existing graph identity is preserved so undo and redo remain attached to the same graph');
    assert.equal(generated.name,'C5');
    assert.equal(generated.document.graphs[0].vertices.length,5);
    assert.equal(await page.evaluate(()=>window.__drawingCanvasBefore===document.querySelector('.dge-overlay-viewport')),true,
      'The existing canvas/editor instance remains mounted');

    const expanded=graph('C5 + F',['0','1','2','3','4','F'],[[0,1],[1,2],[2,3],[3,4],[4,5]]);
    generate.enqueue(expanded);
    await send(page,'再添加一个节点F');
    const followupPayload=generate.requests.at(-1);
    assert.deepEqual(followupPayload.current_document,generated.document,
      'A generation follow-up receives the latest in-place drawing');
    assert.equal(followupPayload.history.at(-1).content,
      '已在当前画板生成「C5」。你可以继续告诉我需要调整的内容。');
    await lastAnswer(page,'已在当前画板生成「C5 + F」。你可以继续告诉我需要调整的内容。');
    const expandedState=await drawingState(page);
    assert.equal(expandedState.pages.length,1);
    assert.equal(expandedState.pages[0].id,pageId);
    assert.equal(expandedState.document.graphs[0].vertices.length,6,
      'A follow-up edit modifies the existing graph in place');

    await rail.click();
    await page.waitForTimeout(350);
    await rail.click();
    assert.equal(await page.locator('.ddw-ai-transcript > .ddw-ai-message.msg.ai').count(),4,
      'Closing and reopening the panel does not clear unviewed conversation messages');

    await page.locator('.ddw-ai-new-chat').click();
    assert.equal(await page.locator('.ddw-ai-transcript > .ddw-ai-message.msg.ai').count(),0);
    const independent='请解释一下图的顶点是什么。';
    guide.enqueue({ok:true,answer:'顶点是图中的基本对象。'});
    await send(page,independent);
    assert.deepEqual(guide.requests.at(-1).history,[],
      'A new conversation does not inherit another conversation history');
    await lastAnswer(page,'顶点是图中的基本对象。');

    const menu=page.locator('.ddw-ai-conversation-menu');
    await menu.locator(':scope > summary').click();
    assert.equal(await page.locator('.ddw-ai-conversation-item').count(),2,
      'Conversation list contains independently saved conversations');
    await deleteConversation(page,1);
    assert.equal(await page.locator('.ddw-ai-conversation-item').count(),1,
      'One conversation can be deleted without deleting the active conversation');
    assert.equal(await page.locator('.ddw-ai-transcript > .ddw-ai-message.msg.ai').count(),1);

    await rail.click();
    await page.waitForTimeout(250);
    await rail.click();
    assert.equal(await page.locator('.ddw-ai-transcript > .ddw-ai-message.msg.ai').count(),1,
      'The remaining conversation is still present after the panel was not viewed');

    await page.locator('#graphEditorClose').click();
    await page.locator('#graphEditorDialog').waitFor({state:'hidden'});
    await page.reload({waitUntil:'networkidle'});
    await setChinese(page);
    await openDrawing(page);
    const restored=await drawingState(page);
    assert.equal(restored.pages.length,1);
    assert.equal(restored.pages[0].id,pageId);
    assert.equal(restored.document.graphs[0].vertices.length,6);
    await page.locator('[data-drawing-ai-assistant]').click();
    await page.locator('.ddw-ai-transcript').waitFor();
    assert.equal(await page.locator('.ddw-ai-conversation-item').count(),1,
      'Only the surviving conversation is restored from persistent drawing data');
    await page.locator('.ddw-ai-conversation-menu > summary').click();
    assert.equal(await page.locator('.ddw-ai-conversation-item').count(),1);
    assert.match(await page.locator('.ddw-ai-conversation-open').first().innerText(),/请解释一下图的顶点/,
      'The deleted conversation does not return after refresh');
    assert.equal(await page.locator('.ddw-ai-transcript > .ddw-ai-message.msg.ai').count(),1,
      'The saved assistant reply remains after refresh');

    assert.deepEqual(guide.unexpected,[]);
    assert.deepEqual(generate.unexpected,[]);
    assert.deepEqual(errors,[],'No browser runtime errors');
    console.log('PASS unified drawing AI chat at width '+width+': continuous context, in-place generation, independent chats, deletion, persistence');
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
