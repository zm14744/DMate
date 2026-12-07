/* Real online drawing controls and Graphviz WASM; only paid API responses are
 * intercepted. Start Flask first, then run with the same env as browser suites.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { chromium } = require('playwright');
const baseURL = process.env.DMATE_TEST_BASE_URL || 'http://127.0.0.1:5000';
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

function fixture(kind, title, cycle = false) {
  const count = kind === 'hasse' ? 3 : 5;
  const vertices = Array.from({ length: count }, (_, i) => ({ id: 'vertex-' + i, label: kind === 'hasse' ? String(2 ** i) : String(i) }));
  const edges = [];
  for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) {
    if (kind === 'hasse' ? j === i + 1 : !cycle || j === i + 1 || (i === 0 && j === count - 1)) edges.push({ id: 'edge-' + edges.length,
      from: vertices[i].id, to: vertices[j].id, direction: 'undirected' });
  }
  return { ok: true, title, kind, document: { body_text: '', graphs: [{ id: 'G1', name: title,
    directed: false, weighted: false, vertices, edges }] } };
}

async function openDrawing(page) {
  const toggle = page.locator(page.viewportSize().width <= 1100 ? '#mobileToolsBtn' : '#desktopToolsBtn');
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  await page.locator('#graphDrawingBtn').click();
  await page.locator('#graphEditorDialog[open] .dmate-drawing-workspace').waitFor();
  await page.waitForFunction(() => !document.getElementById('graphEditorDialog').dataset.positioning);
  await settle(page);
}

async function state(page) {
  return page.evaluate(() => ({ pages: ocrEditorController.getPages(), document: ocrEditorController.getDocument(),
    name: document.querySelector('.ddw-name').value }));
}

async function ai(page, requirement) {
  const rail=page.locator('[data-drawing-ai-assistant]');
  assert.equal(await rail.isEnabled(),true);
  if(await rail.getAttribute('aria-expanded')!=='true') await rail.click();
  const input=page.locator('.ddw-ai-input'),send=page.locator('[data-drawing-ai-send]');
  await input.fill(requirement);
  assert.equal(await send.isEnabled(),Boolean(requirement.trim()));
  return send;
}
const lastAnswer=page=>page.locator('.ddw-ai-transcript > .ddw-ai-message.msg.ai').last();
async function generated(page,title) {
  await page.waitForFunction(title=>{const row=[...document.querySelectorAll('.ddw-ai-transcript > .ddw-ai-message.msg.ai')].at(-1);return row?.textContent.includes(title)&&!row.classList.contains('is-pending')&&!row.classList.contains('is-error');},title);
  await page.waitForFunction(()=>document.querySelector('[data-drawing-ai-assistant]')?.getAttribute('aria-busy')==='false');
}

async function history(page) {
  const toggle = page.locator('.ddw-page-actions button').nth(1);
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  await page.locator('.ddw-history-list').waitFor();
  return page.locator('.ddw-history-open');
}

function mockDrawingRequest(page, action) {
  const plans = [], unexpected = [], requests = [];
  const install = page.route('**/drawing/' + action, async route => {
    const payload = route.request().postDataJSON(); requests.push(payload);
    const plan = plans.shift();
    if (!plan) { unexpected.push(payload); await route.abort(); return; }
    plan.received({ payload, request: route.request() });
    await plan.released;
    await route.fulfill({ status: plan.response.status || 200,
      contentType: plan.response.raw === undefined ? 'application/json' : 'text/plain',
      body: plan.response.raw === undefined ? JSON.stringify(plan.response.json) : plan.response.raw }).catch(() => {});
  });
  return { install, unexpected, requests, enqueue(response, hold = false) {
    let received, release;
    const started = new Promise(resolve => { received = resolve; });
    const released = new Promise(resolve => { release = resolve; });
    plans.push({ response, received, released });
    if (!hold) release();
    return { started, release };
  } };
}

async function checkDiagram(page, expected) {
  const actual = await state(page), graph = actual.document.graphs[0], source = expected.document.graphs[0];
  assert.equal(graph.name, expected.title);
  assert.deepEqual(graph.vertices.map(vertex => [vertex.id, vertex.label]), source.vertices.map(vertex => [vertex.id, vertex.label]));
  assert.deepEqual(graph.edges.map(edge => [edge.from, edge.to]), source.edges.map(edge => [edge.from, edge.to]));
  for (const vertex of graph.vertices) assert.ok(Number.isFinite(vertex.x) && vertex.x >= 0 && vertex.x <= 1
    && Number.isFinite(vertex.y) && vertex.y >= 0 && vertex.y <= 1, 'Graphviz supplies real normalized coordinates');
  const vertices = new Map(graph.vertices.map(vertex => [vertex.id, vertex]));
  for (const edge of graph.edges) {
    assert.ok(Array.isArray(edge.path) && edge.path.length >= 2 && edge.path.length <= 128,
      edge.id + ': Graphviz routing survives import into the editor');
    for (const point of edge.path) assert.ok(Array.isArray(point) && point.length === 2
      && point.every(value => Number.isFinite(value) && value >= 0 && value <= 1), edge.id + ': finite normalized path coordinates');
    for (const [point, vertex] of [[edge.path[0], vertices.get(edge.from)], [edge.path.at(-1), vertices.get(edge.to)]]) {
      assert.ok(Math.hypot(point[0] - vertex.x, point[1] - vertex.y) < 1e-9, edge.id + ': routed endpoints match their vertices');
    }
  }
  assert.equal(new Set(graph.vertices.map(vertex => vertex.x + ',' + vertex.y)).size, graph.vertices.length, 'Layout must not collapse all vertices');
  assert.equal(await page.locator('.dge-overlay-node').count(), source.vertices.length);
  assert.equal(await page.locator('.dge-overlay-edge').count(), source.edges.length);
  const renderedPaths = await page.locator('.dge-overlay-edge').evaluateAll(groups => groups.map(group => [group.dataset.edgeId,
    (group.querySelector('.dge-overlay-hit').getAttribute('d').match(/L/g) || []).length]));
  for (const [id, segments] of renderedPaths) assert.equal(segments, graph.edges.find(edge => edge.id === id).path.length - 1,
    id + ': real SVG renders the routed path rather than a replacement straight line');
  assert.equal(await page.locator('script[src="/static/vendor/viz-js-3.31.0/viz-global.js"]').count(), 1, 'The real pinned Graphviz bundle was loaded');
  if (expected.kind === 'hasse') assert.ok(graph.vertices[0].y > graph.vertices[1].y && graph.vertices[1].y > graph.vertices[2].y,
    'Hasse layout orders the divisibility chain from bottom to top');
  return actual;
}

async function pngDownload(page, mobile) {
  const historyToggle = page.locator('.ddw-page-actions button').nth(1);
  if (await historyToggle.getAttribute('aria-expanded') === 'true') await historyToggle.click();
  const downloading = page.waitForEvent('download');
  downloading.catch(() => {});
  await page.locator('[data-drawing-export]').click();
  if (mobile) {
    const preview = page.locator('.ddw-export-preview'); await preview.waitFor();
    await page.waitForFunction(() => document.querySelector('.ddw-export-image')?.naturalWidth > 64);
    const typography = locator => locator.evaluate(node => Object.fromEntries(
      ['fontFamily','fontSize','fontWeight','lineHeight'].map(key => [key,getComputedStyle(node)[key]])));
    assert.deepEqual(await typography(preview.locator('.ddw-export-header>h3')),
      await typography(page.locator('#appConfirmTitle')), 'Drawing export title matches ordinary modal typography');
    const dot = locator => locator.evaluate(node => {
      const style = getComputedStyle(node), box = node.getBoundingClientRect();
      return { width:box.width, height:box.height, background:style.backgroundColor,
        border:style.borderWidth, radius:style.borderRadius };
    });
    assert.deepEqual(await dot(preview.locator('.ddw-export-close')),
      await dot(page.locator('#graphEditorClose')), 'Image preview uses the same solid red close dot as the drawing dialog');
    await preview.locator('.ddw-export-download').click();
  }
  const download = await downloading;
  assert.match(download.suggestedFilename(), /\.png$/);
  const stream = await download.createReadStream(), chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(bytes.readUInt32BE(16) > 64 && bytes.readUInt32BE(20) > 64, 'Export contains a usable raster drawing');
  assert.equal(await download.failure(), null);
  if (mobile) await page.locator('.ddw-export-close').click();
  return { bytes: bytes.length, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

async function runCase(browser, width, language) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: width < 760, hasTouch: width < 760,
    ...(width < 760 ? { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' } : {}),
    serviceWorkers: 'block' }); // keep paid endpoints entirely inside Playwright's route interception
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const mock = mockDrawingRequest(page, 'generate'), guidance = mockDrawingRequest(page, 'guide');
  await Promise.all([mock.install, guidance.install]);
  try {
    await page.goto(baseURL + '/', { waitUntil: 'networkidle' });
    await page.evaluate(value => DMateI18n.setLanguage(value, false), language);
    await openDrawing(page);
    const initial = await state(page);
    assert.equal(initial.pages.length, 1, 'Opening an empty online gallery creates one blank page');
    assert.deepEqual(initial.document.graphs[0].vertices, []);
    assert.deepEqual(initial.document.graphs[0].edges, []);
    assert.equal(await page.locator('.ddw-name').isEnabled(), true, 'The automatic page is editable');
    const rail=page.locator('[data-drawing-ai-assistant]');
    assert.equal(await rail.count(),1);
    for (const blank of ['', '   ']) {
      const send=await ai(page,blank);
      await page.locator('.ddw-ai-input').press('Enter');
      assert.equal(await send.isDisabled(),true);
      assert.equal(mock.requests.length,0);
      assert.deepEqual((await state(page)).document,initial.document);
    }
    const cycleRequirement=language==='en'?'Draw a cycle graph C5.':'生成五阶环图 C5。';
    const starter=fixture('graph','C5',true),cycle=mock.enqueue({json:starter});
    await (await ai(page,'  '+cycleRequirement+'  ')).click();
    const cyclePayload=(await cycle.started).payload;
    assert.equal(cyclePayload.requirement,cycleRequirement);
    assert.deepEqual(cyclePayload.history,[]);
    assert.deepEqual(cyclePayload.current_document,initial.document);
    await generated(page,'C5');
    const first=await checkDiagram(page,starter);
    assert.deepEqual(first.pages.map(item=>item.id),initial.pages.map(item=>item.id));
    assert.equal(first.pages[0].requirement,cycleRequirement);

    const q=language==='en'?'Explain the cycle.':'解释这个环图。';
    const answer='Each vertex in this cycle has degree two.';
    const g=guidance.enqueue({json:{ok:true,answer}});
    await (await ai(page,q)).click();
    const guided=(await g.started).payload;
    assert.deepEqual(guided.document,first.document);
    assert.equal(guided.history[0].content,cycleRequirement);
    await lastAnswer(page).getByText(answer,{exact:true}).waitFor();
    assert.deepEqual((await state(page)).document,first.document);
    await rail.click(); await rail.click();
    assert.ok(await page.locator('.ddw-ai-transcript').getByText(answer,{exact:true}).isVisible());

    const requirement=language==='en'?'Draw the complete graph K5.':'生成完全图 K5。';
    const complete=fixture('graph','K5'),second=mock.enqueue({json:complete});
    await (await ai(page,requirement)).click();
    const secondPayload=(await second.started).payload;
    assert.deepEqual(secondPayload.current_document,first.document);
    await generated(page,'K5');
    const original=await checkDiagram(page,complete);
    assert.deepEqual(original.pages.map(item=>item.id),initial.pages.map(item=>item.id));

    await rail.click();
    await page.locator('.ddw-page-actions button').nth(0).click();
    const before=await state(page);
    const hasse=fixture('hasse',language==='en'?'Divisibility Hasse diagram':'整除关系哈斯图');
    const third=mock.enqueue({json:hasse});
    await (await ai(page,language==='en'?'Draw the Hasse diagram of divisibility on {1,2,4}.':'生成集合 {1,2,4} 整除关系的哈斯图。')).click();
    await third.started;
    await generated(page,hasse.title);
    const result=await checkDiagram(page,hasse);
    assert.deepEqual(result.pages.map(item=>item.id),before.pages.map(item=>item.id),'AI writes into the existing active page');
    assert.deepEqual(result.pages[0].document,original.document,'The other drawing is untouched');

    for(const action of ['cancel','switch','dismiss','close']){
      const held=mock.enqueue({json:fixture('graph','STALE '+action)},true);
      await (await ai(page,'Draw K5 pending '+action)).click(); await held.started;
      const prior=await state(page);
      assert.equal(await page.locator('[data-drawing-ai-send]').isDisabled(),true);
      if(action==='cancel') await page.locator('[data-drawing-ai-cancel]').click();
      if(action==='switch') await (await history(page)).first().click();
      if(action==='dismiss') await rail.click();
      if(action==='close'){
        await page.locator('#graphEditorClose').click();
        await page.locator('#graphEditorDialog').waitFor({state:'hidden'});
      }
      held.release();
      await page.waitForTimeout(150);
      if(action==='close') await openDrawing(page);
      const current=await state(page);
      assert.deepEqual(current.pages.map(item=>[item.id,item.document]),prior.pages.map(item=>[item.id,item.document]),action+' never applies stale results');
      assert.equal(await page.locator('.dmate-delete-confirm[open]').count(),0);
    }

    const localized=language==='en'?'Enter a valid mathematical diagram request.':'请输入有效的数学图要求。';
    for(const response of [{status:400,json:{ok:false,error:localized}},{json:null},{raw:'invalid JSON'}]){
      const plan=mock.enqueue(response),beforeError=await state(page);
      await (await ai(page,'Draw K5 error')).click();await plan.started;
      const error=page.locator('.ddw-ai-transcript > .ddw-ai-message.is-error').last();
      await error.waitFor();
      assert.ok((await error.textContent()).trim(),'Failure is recorded in the conversation');
      assert.deepEqual((await state(page)).document,beforeError.document);
      assert.equal(await page.locator('[data-drawing-ai-assistant]').getAttribute('aria-busy'),'false');
    }
    await (await history(page)).first().click();
    const restored=await checkDiagram(page,complete);
    assert.deepEqual(restored.document.graphs[0].edges.map(edge=>[edge.id,edge.path]),original.document.graphs[0].edges.map(edge=>[edge.id,edge.path]),'Saved routes survive page switching');
    const png = await pngDownload(page, width < 760);
    if (process.env.OFFLINE_SCREENSHOT_DIR) {
      await fs.mkdir(process.env.OFFLINE_SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: process.env.OFFLINE_SCREENSHOT_DIR + '/math-diagram-' + width + '-' + language + '.png' });
    }
    assert.deepEqual(mock.unexpected, [], 'Every generation request is mocked');
    assert.deepEqual(guidance.unexpected, [], 'Every guidance request is mocked');
    assert.deepEqual(errors, [], 'No page errors');
    console.log('PASS ' + width + '/' + language + ': unified composer, C5/K5/Hasse in-place generation, real Graphviz routes, cancellation, API errors and PNG ' + JSON.stringify(png));
  } catch (error) {
    console.error('Drawing state at failure:', JSON.stringify(await state(page).catch(() => null)));
    if (process.env.OFFLINE_SCREENSHOT_DIR) {
      await fs.mkdir(process.env.OFFLINE_SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: process.env.OFFLINE_SCREENSHOT_DIR + '/FAILED-math-diagram-' + width + '-' + language + '.png' }).catch(() => {});
    }
    throw error;
  } finally { await page.close(); }
}

(async () => {
  const browser = await chromium.launch({ headless: true,
    ...(process.env.CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.CHROMIUM_EXECUTABLE_PATH } : {}) });
  try { for (const width of [390, 1440]) for (const language of ['zh-CN', 'en']) await runCase(browser, width, language); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
