/* Start Flask first. Exercises the real online/offline selectors and chapter
 * filters; mobile choices use taps, desktop choices keep the native select.
 */
'use strict';
const assert = require('node:assert/strict');
const { revealInterface } = require('./offline-vault-browser-fixtures.cjs');
const { chromium } = require('playwright');
const concepts = require('../static/offline-content/concepts.zh-CN.json').concepts;
const questions = require('../static/offline-content/questions.zh-CN.json').questions;
const translations = require('../static/offline-content/translations.en.json');
const baseURL = process.env.DMATE_TEST_BASE_URL || 'http://127.0.0.1:5000';
const mobile = page => page.viewportSize().width <= 1100;
const modal = page => page.locator('#mobileChoiceModal');
const difficulty = value => value === '基础' ? '简单' : ['进阶', '提高'].includes(value) ? '困难' : value;

async function settle(page) {
  await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.all(document.getAnimations().filter(animation =>
      animation.effect?.getComputedTiming().iterations !== Infinity)
      .map(animation => animation.finished.catch(() => {})));
  });
}

async function noOverflow(page, label) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), label + ': no page overflow');
  if (await modal(page).isVisible()) {
    const box = await modal(page).locator('.mobile-choice-card').boundingBox();
    assert.ok(box && box.x >= -1 && box.x + box.width <= page.viewportSize().width + 1,
      label + ': chooser fits the viewport');
  }
}

async function checkChooser(page, selectedLabel) {
  const rows = modal(page).getByRole('radio');
  assert.ok(await rows.count() > 1, 'Real choices are present');
  assert.equal(await modal(page).locator('.mobile-choice-option-check,input[type="radio"]').count(), 0,
    'Choice rows have no decorative circle or native radio');
  const selected = rows.filter({ hasText: selectedLabel }).filter({ has: page.locator('span') });
  const active = modal(page).locator('.mobile-choice-option.active');
  assert.equal(await active.count(), 1, 'Exactly one active row remains');
  assert.equal(await active.getAttribute('aria-checked'), 'true');
  assert.equal((await active.innerText()).trim(), selectedLabel);
  const paint = await modal(page).locator('.mobile-choice-option').evaluateAll(rows => {
    const active = rows.find(row => row.classList.contains('active'));
    const idle = rows.find(row => !row.classList.contains('active'));
    return { active: getComputedStyle(active).backgroundColor, idle: getComputedStyle(idle).backgroundColor };
  });
  assert.notEqual(paint.active, paint.idle, 'Active background still identifies the selected option');
  assert.ok(await selected.count() >= 1);
  const chrome = await modal(page).locator('.mobile-choice-card').evaluate(card => {
    const head = card.querySelector('.modal-head'), option = card.querySelector('.mobile-choice-option');
    return {
      cardBorder: getComputedStyle(card).borderTopWidth,
      headerDivider: getComputedStyle(head).borderBottomWidth,
      optionBorder: getComputedStyle(option).borderTopWidth
    };
  });
  assert.deepEqual(chrome, { cardBorder: '0px', headerDivider: '0px', optionBorder: '0px' },
    'Mobile dropdown windows have no card outline, header divider or option borders');
  await noOverflow(page, 'Mobile choices');
}

async function openChoice(page, select, source = select) {
  const label = await select.evaluate(select => select.selectedOptions[0]?.label || '');
  await source.tap();
  await modal(page).waitFor({ state: 'visible' });
  assert.equal(await modal(page).evaluate(dialog => dialog.open), true);
  await checkChooser(page, label);
  return source;
}

function paint(control) {
  return control.evaluate(node => {
    const css = getComputedStyle(node);
    return Object.fromEntries(['borderColor','borderWidth','borderStyle','backgroundColor','backgroundImage',
      'boxShadow','filter','outlineStyle','outlineWidth'].map(key => [key, css[key]]));
  });
}

async function selectValue(page, select, value, source = select) {
  const label = await select.evaluate((select, value) => [...select.options].find(option => option.value === value)?.label, value);
  assert.ok(label, 'The requested canonical value exists');
  await page.mouse.move(0, 0);
  await source.blur();
  await settle(page);
  const idle = await paint(source);
  const quiet = async () => {
    await settle(page);
    assert.equal(await page.locator('html').getAttribute('data-dmate-focus-input'), 'pointer');
    assert.deepEqual(await paint(source), idle, 'Pointer activation preserves the idle paint for ' + source);
  };
  if (mobile(page)) {
    await openChoice(page, select, source);
    await quiet();
    await modal(page).getByRole('radio', { name: label, exact: true }).tap();
    await modal(page).waitFor({ state: 'hidden' });
    await quiet();
  } else {
    await select.click();
    assert.equal(await modal(page).evaluate(dialog => dialog.open), false, 'Desktop click keeps native choices');
    assert.ok(await select.evaluate(node => node === document.activeElement), 'The pointer focuses the native select');
    await quiet();
    await page.keyboard.press('Escape');
    await select.selectOption(value);
  }
  await settle(page);
  assert.equal(await select.inputValue(), value);
}

async function choose(page, id, value, trigger) {
  const select = page.locator('#' + id);
  const source = trigger && await page.locator(trigger).isVisible() ? page.locator(trigger) : select;
  await selectValue(page, select, value, source);
  return source;
}

async function keyboardReturn(page, source) {
  await source.focus();
  if (mobile(page)) {
    assert.equal(await page.locator('html').getAttribute('data-dmate-focus-input'), 'pointer');
    await page.keyboard.press('Enter');
    await modal(page).waitFor();
    assert.equal(await page.locator('html').getAttribute('data-dmate-focus-input'), null,
      'Keyboard activation works immediately after choosing by touch');
    await page.keyboard.press('Escape');
    await modal(page).waitFor({ state: 'hidden' });
  }
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.locator('html').getAttribute('data-dmate-focus-input'), null);
  assert.ok(await source.evaluate(node => node === document.activeElement && node.matches(':focus-visible')),
    'Tab navigation returns visible keyboard focus to the chooser');
}

async function navigate(page, panel) {
  if (mobile(page) && !await page.evaluate(() => document.body.classList.contains('offline-nav-open'))) {
    await page.locator('#offlineNavToggle').tap();
  }
  const item = page.locator('.offline-nav-item[data-panel="' + panel + '"]');
  if (mobile(page)) await item.tap(); else await item.click();
  await page.locator('#' + panel + 'Panel').waitFor({ state: 'visible' });
  await settle(page);
}

async function checkNativeStyle(page) {
  if (mobile(page)) return;
  const fields = await page.locator('select:not([multiple])').evaluateAll(selects => selects.filter(select => select.size <= 1)
    .map(select => {
      const css = getComputedStyle(select);
      return { id: select.id, appearance: css.appearance, border: css.borderTopStyle,
        width: parseFloat(css.borderTopWidth), radius: parseFloat(css.borderTopLeftRadius), image: css.backgroundImage };
    }));
  assert.ok(fields.length > 0);
  for (const field of fields) {
    assert.equal(field.appearance, 'auto', field.id + ': native desktop appearance');
    assert.equal(field.border, 'none', field.id + ': borderless native select');
    assert.equal(field.width, 0, field.id + ': no border stroke');
    assert.ok(field.radius >= 8, field.id + ': rounded input shape');
    assert.equal(field.image, 'none', field.id + ': no custom arrow image');
  }
}

async function cancellationAndDisabled(page) {
  if (!mobile(page)) return;
  const id = 'questionDifficulty', select = page.locator('#' + id), before = await select.inputValue();
  await select.evaluate(select => {
    const option = new Option('暂不可用选项', '__disabled_select_test__');
    option.disabled = true; select.add(option);
  });
  await openChoice(page, select);
  const disabled = modal(page).getByRole('radio', { name: '暂不可用选项', exact: true });
  assert.equal(await disabled.isDisabled(), true);
  const box = await disabled.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  assert.equal(await select.inputValue(), before);
  assert.equal(await modal(page).evaluate(dialog => dialog.open), true, 'Disabled option cannot close or select');
  await page.locator('#mobileChoiceClose').tap();
  await modal(page).waitFor({ state: 'hidden' });
  await page.waitForFunction(id => document.activeElement?.id === id, id);
  assert.equal(await select.inputValue(), before, 'Close cancels without changing the value');
  await openChoice(page, select);
  await page.keyboard.press('Escape');
  await modal(page).waitFor({ state: 'hidden' });
  await page.waitForFunction(id => document.activeElement?.id === id, id);
  assert.equal(await select.inputValue(), before, 'Escape cancels without changing the value');
  await select.evaluate(select => { select.disabled = true; });
  const control = await select.boundingBox();
  await page.mouse.click(control.x + control.width / 2, control.y + control.height / 2);
  assert.equal(await modal(page).evaluate(dialog => dialog.open), false, 'Disabled select does not open choices');
  assert.equal(await select.inputValue(), before);
  await select.evaluate(select => {
    select.disabled = false;
    select.querySelector('option[value="__disabled_select_test__"]').remove();
  });
}

async function expectConceptRows(page, expected, language = 'zh-CN') {
  assert.deepEqual(await page.locator('#conceptList .concept-item').evaluateAll(items => items.map(item => item.dataset.conceptId)),
    expected.map(item => item.id), 'Chapter and selection filters yield the expected real concepts');
  assert.equal(await page.locator('#conceptCount').innerText(), language === 'en'
    ? expected.length + (expected.length === 1 ? ' concept' : ' concepts') : expected.length + ' 个概念');
  if (!expected.length) {
    assert.equal(await page.locator('#conceptList .active').count(), 0, 'Empty results have no stale selection');
    assert.equal(await page.locator('#conceptDetail .detail-title').count(), 0, 'Empty results clear the old detail');
    assert.equal((await page.locator('#conceptDetail .offline-empty').innerText()).trim(),
      language === 'en' ? 'None' : '无');
    return;
  }
  const active = page.locator('#conceptList .concept-item.active');
  assert.equal(await active.count(), 1);
  assert.equal(await active.getAttribute('aria-current'), 'true');
  const id = await active.getAttribute('data-concept-id');
  const current = expected.find(item => item.id === id);
  assert.ok(current, 'Selected concept belongs to the filtered chapter');
  const title = language === 'en' ? translations.concepts[id].title : current.title;
  assert.equal((await page.locator('#conceptDetail .detail-title').innerText()).trim(), title);
}

async function conceptFilters(page) {
  await navigate(page, 'concepts');
  const categories = id => page.locator('#' + id + ' option').evaluateAll(options => options.map(option => option.value));
  assert.deepEqual((await categories('conceptCategory')).slice(1), (await categories('knowledgeGraphCategory')).slice(1),
    'Concept chapters use the graph category order');
  await expectConceptRows(page, concepts);
  await choose(page, 'conceptCategory', '图论');
  const graph = concepts.filter(item => item.category === '图论');
  await expectConceptRows(page, graph);
  await page.locator('#conceptList .concept-item[data-concept-id="graph_basic__simple_graph"]').click();
  assert.equal(await page.locator('#conceptSearch,#questionSearch').count(), 0,
    'Libraries have no search controls');
  await expectConceptRows(page, graph);
  assert.equal(await page.locator('#conceptList .concept-item.active').getAttribute('data-concept-id'), 'graph_basic__simple_graph',
    'Selecting a concept retains the complete chapter list');
  await page.evaluate(() => window.DMateI18n.setLanguage('en', false));
  await page.waitForFunction(() => document.documentElement.dataset.uiLanguage === 'en');
  await expectConceptRows(page, graph, 'en');
  assert.equal(await page.locator('#conceptList .concept-item.active').getAttribute('data-concept-id'), 'graph_basic__simple_graph',
    'Language changes preserve the selected concept');
  assert.equal(await page.locator('#conceptCategory').inputValue(), '图论', 'Language changes keep the canonical category');
  assert.equal(await page.locator('#conceptCategory').evaluate(select => select.selectedOptions[0].label), 'Graph Theory');
  await choose(page, 'conceptCategory', '命题逻辑');
  await expectConceptRows(page, concepts.filter(item => item.category === '命题逻辑'), 'en');
  await choose(page, 'conceptSelection', 'selected');
  await expectConceptRows(page, [], 'en');
  await choose(page, 'conceptSelection', '');
  await choose(page, 'conceptCategory', '');
  await expectConceptRows(page, concepts, 'en');
  await noOverflow(page, 'Concept chapter/selection filters');
}

async function offlineCase(browser, width, theme) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block',
    ...(width <= 1100 ? { isMobile: true, hasTouch: true } : {}) });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(baseURL + '/offline', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.documentElement.dataset.offlineReady === 'true');
    await revealInterface(page);
    await page.evaluate(mode => window.DMateOfflineAppearance.apply({ mode }, null), theme);
    const values = id => page.locator('#' + id + ' option').evaluateAll(options => options.map(option => option.value));
    const graphCategories = await values('knowledgeGraphCategory');
    assert.equal(graphCategories[0], '全部', 'The all-module canonical value remains unchanged');
    assert.equal(await page.locator('#knowledgeGraphCategory option').first().textContent(), '全部模块');
    assert.equal(graphCategories.length, 11, 'All ten real major categories are available');
    await checkNativeStyle(page);
    const moduleControl = await choose(page, 'knowledgeGraphCategory', '图论', '#knowledgeGraphCategoryTrigger');
    await keyboardReturn(page, moduleControl);
    await navigate(page, 'questions');
    await choose(page, 'questionCategory', '图论');
    await choose(page, 'questionDifficulty', '简单');
    const expected = questions.filter(item => item.category === '图论' && difficulty(item.difficulty) === '简单');
    assert.deepEqual(await page.locator('#questionList .question-item').evaluateAll(items => items.map(item => item.dataset.questionId)),
      expected.map(item => item.id), 'Real chapter and difficulty filters compose');
    assert.equal(await page.locator('#questionCount').innerText(), expected.length + ' 道题目');
    await cancellationAndDisabled(page);
    await conceptFilters(page);
    assert.deepEqual(errors, [], 'No offline selection script errors');
    console.log('PASS offline ' + width + '/' + theme + ': graph/practice/concept choices, library filters, selection and live English');
  } finally { await context.close(); }
}

async function onlineCase(browser, width, theme) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block',
    ...(width <= 1100 ? { isMobile: true, hasTouch: true } : {}) });
  const page = await context.newPage(), errors = [], modelRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/auth/me', route => route.fulfill({ contentType: 'application/json',
    body: '{"configured":true,"authenticated":false}' }));
  await page.route(/\/(?:chat|ocr(?:\/[^?]*)?|graph\/[^?]*|analyze-questions|classify|conversation\/title)(?:\?|$)/, route => {
    modelRequests.push(new URL(route.request().url()).pathname); return route.abort();
  });
  try {
    await page.goto(baseURL, { waitUntil: 'networkidle' });
    await page.evaluate(mode => { appearanceSettings.mode = mode; applyAppearanceSettings({ save: false }); openKnowledgeGraph(); }, theme);
    await page.waitForFunction(() => knowledgeGraphInitialized);
    await page.evaluate(() => selectKnowledgeGraphDisplayMode('full'));
    await page.waitForSelector('#knowledgeGraphCanvas .kg-section');
    assert.equal(await page.locator('#knowledgeGraphCategory option').first().textContent(), '全部模块');
    await checkNativeStyle(page);
    const moduleControl = await choose(page, 'knowledgeGraphCategory', '图论', '#knowledgeGraphCategoryTrigger');
    await keyboardReturn(page, moduleControl);
    await noOverflow(page, 'Online graph choices');
    await page.evaluate(() => { closeKnowledgeGraph(); openWrongBook(); });
    await choose(page, 'wrongBookSort', 'oldest', '#wrongBookSortTrigger');
    await page.locator('#wrongBookClose').click();
    await ocrSelectors(page);
    assert.deepEqual(modelRequests, [], 'Changing OCR grouping and region mode never recognizes images');
    assert.deepEqual(errors, [], 'No online selection script errors');
    console.log('PASS online ' + width + '/' + theme + ': shared mobile choices and native desktop selects');
  } finally { await context.close(); }
}

async function ocrSelectors(page) {
  await page.evaluate(() => {
    closeKnowledgeGraph();
    if (!currentId) newChat();
    const originalUrl = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="white"/></svg>');
    ocrTasks.clear();
    ocrTasks.set('select-fixture', { id: 'select-fixture', groupId: '1', isQuestion: true, state: 'ready',
      file: new File(['local fixture'], 'local-selector.png', { type: 'image/png' }), sessionId: currentId, contextVersion: cloudSyncContextVersion,
      originalUrl, startedAt: performance.now(), finishedAt: performance.now(),
      draft: { body_text: '本地选择器测试', graphs: [] }, initialDocument: { body_text: '本地选择器测试', graphs: [] } });
    renderOcrTasks(); openOcrGrouping();
  });
  const group = page.locator('#ocrGroupingDialog select[data-group-field="groupId"]');
  const shape = async select => select.evaluate(node => {
    node.blur();
    const css = getComputedStyle(node);
    return ['borderTopStyle', 'borderTopWidth', 'borderTopLeftRadius', 'backgroundColor', 'color']
      .map(key => css[key]);
  });
  const reference = page.locator(mobile(page) ? '#knowledgeGraphCategoryTrigger' : '#knowledgeGraphCategory');
  assert.deepEqual(await shape(group), await shape(reference), 'OCR group choice shares the ordinary select surface');
  await selectValue(page, group, '2');
  assert.equal(await page.evaluate(() => ocrTasks.get('select-fixture').groupId), '2', 'A dynamic choice reaches the real grouping handler');
  await page.locator('#ocrGroupingDialog .ocr-group-close').click();
  await page.evaluate(() => editOcrTask('select-fixture'));
  const region = page.locator('#graphEditorDialog .dge-overlay-tools select');
  assert.equal(await region.isVisible(), false, 'Region shape is hidden while selecting or panning');
  const assertCompactRegionMode = async label => {
    if (!mobile(page)) return;
    const sizes = await page.evaluate(() => {
      const select = document.querySelector('#graphEditorDialog .dge-overlay-tools select');
      const buttons = [...document.querySelectorAll('#graphEditorDialog .dge-overlay-tools button[data-overlay-tool]')];
      return { select: select.getBoundingClientRect().height,
        selectMinHeight: getComputedStyle(select).minHeight,
        buttons: buttons.map(button => button.getBoundingClientRect().height) };
    });
    assert.ok(sizes.buttons.length >= 3, label + ': all scan tool buttons remain present');
    assert.equal(sizes.selectMinHeight, '34px', label + ': the mobile shape selector uses the compact toolbar minimum height');
    assert.ok(Math.max(...sizes.buttons) - Math.min(...sizes.buttons) <= 1,
      label + ': select/pan, graph and text tools retain one consistent height');
    assert.ok(Math.abs(sizes.select - sizes.buttons[0]) <= 1,
      label + ': the visible shape selector does not enlarge the toolbar row');
  };
  await page.locator('#graphEditorDialog [data-overlay-tool="bounds"]').click();
  await region.waitFor({ state: 'visible' });
  await assertCompactRegionMode('Graph framing');
  assert.deepEqual(await shape(region), await shape(reference), 'Region mode shares the ordinary select surface');
  await selectValue(page, region, 'irregular');
  assert.equal(await page.evaluate(() => ocrTasks.get('select-fixture').scanState.view.irregular), true,
    'A dynamic choice reaches the real region-mode handler');
  await page.locator('#graphEditorDialog [data-overlay-tool="select"]').click();
  assert.equal(await region.isVisible(), false, 'Returning to selection hides the region shape control');
  await page.locator('#graphEditorDialog [data-overlay-tool="text_rect"]').click();
  assert.equal(await region.isVisible(), true);
  await assertCompactRegionMode('Text framing');
  assert.equal(await region.inputValue(), 'irregular', 'Graph and text framing retain the chosen shape');
  await page.locator('#graphEditorClose').click();
  await page.evaluate(() => { ocrTasks.clear(); renderOcrTasks(); });
}

async function disconnectedCase(browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 900 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  try {
    await page.goto(baseURL + '/offline', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.documentElement.dataset.offlineReady === 'true');
    await revealInterface(page);
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/offline-service-worker.js', { scope: '/' });
      await navigator.serviceWorker.ready;
    });
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    await context.setOffline(true);
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => document.documentElement.dataset.offlineReady === 'true');
    await revealInterface(page);
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    await navigate(page, 'concepts');
    await choose(page, 'conceptCategory', '图论');
    await expectConceptRows(page, concepts.filter(item => item.category === '图论'));
    assert.equal(await page.locator('#conceptSearch,#questionSearch').count(), 0);
    await choose(page, 'conceptSelection', 'selected');
    await expectConceptRows(page, []);
    await choose(page, 'conceptSelection', '');
    await expectConceptRows(page, concepts.filter(item => item.category === '图论'));
    console.log('PASS disconnected reload: cached mobile chooser and concept chapter/selection filters work');
  } finally { await context.close(); }
}

(async () => {
  const browser = await chromium.launch({ headless: true,
    ...(process.env.CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.CHROMIUM_EXECUTABLE_PATH } : {}) });
  try {
    for (const [width, theme] of [[390, 'dark'], [820, 'dark'], [1440, 'dark']]) {
      await onlineCase(browser, width, theme);
      await offlineCase(browser, width, theme);
    }
    await disconnectedCase(browser);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
