/* Saved visuals must paint before the main application or account API is ready.
 * Identity in the HTML fixture represents the server-verified home hint. */
'use strict';
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {installStorageProbe} = require('./offline-vault-browser-fixtures.cjs');
const base = process.env.DMATE_TEST_BASE_URL || 'http://127.0.0.1:5000';
const owner = 'appearance-first-paint';
const profile = {mode:'dark',accent:'purple',backgroundFit:'contain',mask:17,blur:3,panelOpacity:80,bubbleOpacity:70};
function gate() {let release;const ready = new Promise(resolve => {release = resolve;});return {ready,release};}
async function incompleteGuestHome(context) {
  const page=await context.newPage(),head=gate(),fragment=gate(),main=gate();
  try {
    await page.route(base+'/',async route=>{
      const response=await route.fetch();
      const html=(await response.text()).replace('<div class="input">','$&<script src="/__pause_composer__"></script>');
      await route.fulfill({response,body:html});
    });
    await page.route('**/static/guest-session.js*',async route=>{await head.ready;await route.continue();});
    await page.route('**/__pause_composer__',async route=>{await fragment.ready;await route.fulfill({contentType:'application/javascript',body:''});});
    await page.route('**/static/script.js*',async route=>{await main.ready;await route.continue();});
    await page.goto(base+'/',{waitUntil:'commit'});
    await page.waitForFunction(()=>document.querySelector('script[src*="guest-session.js"]'),null,{polling:10});
    const beforeScripts=await page.evaluate(()=>{
      const root=getComputedStyle(document.documentElement);
      return [root.backgroundColor,root.colorScheme];
    });
    head.release();
    const wrap=page.locator('.center.chat-empty > .input-wrap');
    await page.waitForFunction(()=>document.querySelector('.input-wrap .input'),null,{polling:10});
    const partial=await wrap.evaluate(async node=>{
      // Paint timing must have an opportunity to report a partial frame, including on engines that hold rAF.
      await new Promise(resolve=>setTimeout(resolve,80));
      return {visibility:getComputedStyle(node).visibility,field:!!node.querySelector('#text'),
        waitsForControls:!!document.querySelector('link[rel~=expect][blocking~=render][href="#voiceInputStatus"]'),
        expectSupported:document.createElement('link').relList.supports('expect'),
        contentPainted:performance.getEntriesByName('first-contentful-paint').length>0};
    });
    assert.deepEqual(beforeScripts,['rgb(13, 13, 13)','dark'],'The empty document already has its final canvas before external scripts execute');
    assert.equal(partial.field,false);
    assert.equal(partial.visibility,'hidden','A partial input rim is never revealed while the HTML is streaming');
    assert.ok(partial.waitsForControls,'The page waits for the final composer controls before its first render');
    if(partial.expectSupported) assert.equal(partial.contentPainted,false,'The initial content paint waits for the full composer');
    fragment.release();
    await page.waitForFunction(()=>performance.getEntriesByName('first-contentful-paint').length>0,null,{polling:10});
    const keyboard=wrap.locator('.dmate-symbol-keyboard');
    const initialKeyboard=await keyboard.elementHandle();
    assert.ok(initialKeyboard && await initialKeyboard.isVisible(),'The complete composer includes the visible symbol keyboard before the app is initialized');
    const complete=await wrap.evaluate(node=>{
      const field=node.querySelector('#text'),box=getComputedStyle(node.querySelector('.input'));
      return [getComputedStyle(node).visibility,!!node.querySelector('#sendBtn'),!!node.querySelector('#voiceInputStatus'),
        box.backgroundColor,box.borderTopColor,getComputedStyle(field).borderTopWidth,document.activeElement===field,typeof appearanceSettings];
    });
    assert.deepEqual(complete,['visible',true,true,'rgb(38, 38, 38)','rgb(48, 48, 48)','0px',false,'undefined'],
      'The fully parsed default composer paints with its final unfocused rim while the main script is still delayed');
    const keyboardBox=await initialKeyboard.boundingBox();
    main.release();
    await page.waitForFunction(()=>!!window.dmateChatComposer);
    assert.equal(await keyboard.count(),1);
    assert.ok(await initialKeyboard.evaluate(button=>button===document.querySelector('.dmate-symbol-keyboard')),'Initialization reuses the already painted keyboard');
    assert.deepEqual(await keyboard.boundingBox(),keyboardBox);
    await keyboard.click();
    assert.equal(await keyboard.getAttribute('aria-expanded'),'true');
    assert.ok(await page.locator('#dmate-symbol-panel').isVisible());
  } finally {head.release();fragment.release();main.release();await page.close();}
}
async function sample(page) {
  return page.evaluate(() => ({theme:document.documentElement.dataset.appearanceTheme,
    bodyTheme:document.body?.dataset.appearanceTheme,
    accent:document.documentElement.style.getPropertyValue('--accent'),
    font:document.documentElement.style.getPropertyValue('--font-scale'),
    panel:document.documentElement.style.getPropertyValue('--panel-alpha'),
    bubble:document.documentElement.style.getPropertyValue('--bubble-alpha'),
    background:document.body?.classList.contains('has-custom-background'),
    backgroundImage:document.getElementById('appearanceBackgroundLayer')?.style.backgroundImage}));
}
async function savedPaint(page, accent) {
  try { await page.waitForFunction(() => document.body?.classList.contains('has-custom-background')); }
  catch(error) {console.error('Missing wallpaper',await sample(page),await page.evaluate(()=>({bootstrap:window.DMateAppearanceBootstrap && {scope:DMateAppearanceBootstrap.scope,owner:DMateAppearanceBootstrap.owner,settings:DMateAppearanceBootstrap.settings},meta:localStorage.getItem('discrete_math_ai_cloud_sync_v1')})));throw error;}
  const actual = await sample(page);
  assert.deepEqual({...actual,backgroundImage:''},{theme:'dark',bodyTheme:'dark',accent,font:'1',panel:'0.8',bubble:'0.7',background:true,backgroundImage:''});
  assert.match(actual.backgroundImage,/blob:/);
}
async function seed(page, width) {
  await page.goto(base+'/static/offline.html',{waitUntil:'networkidle'});
  await page.waitForFunction(() => document.documentElement.dataset.offlineReady === 'true');
  await page.evaluate(async ({owner,online,offline}) => {
    const canvas = document.createElement('canvas');canvas.width=16;canvas.height=16;
    const drawing=canvas.getContext('2d');drawing.fillStyle='#a74060';drawing.fillRect(0,0,16,16);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    localStorage.setItem('discrete_math_ai_appearance_v1::'+encodeURIComponent(owner),JSON.stringify(online));
    localStorage.setItem('discrete_math_ai_cloud_sync_v1',JSON.stringify({username:owner}));
    await new Promise((resolve,reject) => {
      const opening=indexedDB.open('discrete_math_ai_appearance_assets_v1',1);
      opening.onupgradeneeded=()=>opening.result.createObjectStore('assets');
      opening.onerror=()=>reject(opening.error);
      opening.onsuccess=()=>{const db=opening.result,tx=db.transaction('assets','readwrite');
        tx.objectStore('assets').put(blob,'global_background');tx.oncomplete=()=>{db.close();resolve();};tx.onerror=()=>reject(tx.error);};
    });
    await __offlineTestStore.put('settings',{id:'appearance',settings:offline,backgroundBlob:blob});
    await DMateOfflineAppearance.apply(offline,blob);
    localStorage.setItem('dmate:offline:appearance-paint:v1',JSON.stringify(offline));
  },{
    owner,
    online:{...profile,mode:width===1440?'navy':'light',accent:width===1440?'purple':'teal',fontSize:width===1440?'large':'small'},
    offline:{...profile,mode:width===1440?'navy':'system',accent:width===1440?'purple':'teal',fontSize:width===1440?'large':'small'}
  });
}
async function captureFrames(context) {
  await context.addInitScript(() => {
    window.__appearanceFrames=[];
    const frame=()=>{
      const layer=document.getElementById('appearanceBackgroundLayer'), mask=document.querySelector('.appearance-mask-layer');
      const field=document.querySelector('.input #text');
      if (document.body && layer && mask) {
      __appearanceFrames.push({accent:document.documentElement.style.getPropertyValue('--accent'),theme:document.documentElement.dataset.appearanceTheme,font:document.documentElement.style.getPropertyValue('--font-scale'),
        panel:document.documentElement.style.getPropertyValue('--panel-alpha'),
        visible:getComputedStyle(document.body).opacity!=='0' && getComputedStyle(document.body).visibility==='visible',
        wallpaper:document.body.classList.contains('has-custom-background') && !!layer.style.backgroundImage,
        imageOpacity:getComputedStyle(layer).opacity, maskOpacity:getComputedStyle(mask).opacity,
        capsule:field && getComputedStyle(field.closest('.input')).borderTopColor,
        fieldBorder:field && getComputedStyle(field).borderTopWidth, fieldFocused:field && field===document.activeElement});
    } if (__appearanceFrames.length<180) requestAnimationFrame(frame);};requestAnimationFrame(frame);
  });
}
function verifyWorkspaceFrames(frames, valid) {
  const visible=frames.filter(frame=>frame.visible);
  assert.ok(visible.length && visible.every(frame=>frame.wallpaper===valid),valid
    ? 'The first visible workspace frame already contains the saved wallpaper'
    : 'An invalid saved image reveals the normal workspace');
  if (valid) assert.ok(visible.every(frame=>frame.imageOpacity==='1' && frame.maskOpacity==='1'),
    'The wallpaper and its mask are fully painted on every visible startup frame');
  const composer=visible.filter(frame=>frame.capsule);
  assert.ok(composer.length && composer.every(frame=>frame.capsule===composer[composer.length-1].capsule
    && frame.fieldBorder==='0px' && !frame.fieldFocused),'The unfocused composer keeps its settled border throughout startup');
}
async function delayWallpaperDecode(page) {
  await page.addInitScript(() => {
    const decode=HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode=async function () {
      if (this.src.startsWith('blob:')) {
        HTMLImageElement.prototype.decode=decode;
        await new Promise(resolve=>{window.__releaseWallpaperDecode=resolve;});
      }
      return decode.call(this);
    };
  });
}
async function releaseWallpaperDecode(page, valid=true) {
  await page.waitForFunction(()=>window.__releaseWallpaperDecode && window.__appearanceFrames.length>=2);
  const waiting=await page.evaluate(()=>__appearanceFrames.slice());
  assert.ok(waiting.every(frame=>!frame.visible),'The workspace must remain unpainted while its saved wallpaper is being decoded');
  await page.evaluate(()=>__releaseWallpaperDecode());
  await page.waitForFunction(()=>__appearanceFrames.some(frame=>frame.visible && frame.capsule));
  verifyWorkspaceFrames(await page.evaluate(()=>__appearanceFrames),valid);
}
async function verifiedOnline(context, accent) {
  const page=await context.newPage(), main=gate(), auth=gate();let authRequested=false;
  await delayWallpaperDecode(page);
  await page.route(base+'/',async route=>{
    const response=await route.fetch(),html=(await response.text()).replace(/(id="dmateAppearanceBootstrap"[^>]*data-owner=")[^"]*/, '$1'+owner);
    await route.fulfill({response,body:html});
  });
  await page.route('**/static/script.js*',async route=>{await main.ready;await route.continue();});
  await page.route('**/auth/me',async route=>{authRequested=true;await auth.ready;await route.fulfill({json:{configured:true,authenticated:true,user:{username:owner}}});});
  await page.route('**/sync*',route=>route.fulfill({json:{revision:0,sessions:[],learning:{}}}));
  await page.goto(base+'/',{waitUntil:'commit'});
  await releaseWallpaperDecode(page);
  await savedPaint(page,accent); // Main script is still held, proving head restoration.
  const initialURL=(await sample(page)).backgroundImage;
  main.release();await page.waitForFunction(()=>typeof initAppearanceSystem==='function');
  await page.waitForTimeout(120);
  assert.equal(authRequested,true);
  await savedPaint(page,accent); // The slower auth API must not repaint the OS default.
  assert.equal((await sample(page)).backgroundImage,initialURL,'Main script adopts the decoded wallpaper URL');
  auth.release();await page.waitForFunction(owner=>accountState.authenticated && accountState.username===owner,owner);
  await savedPaint(page,accent);
  assert.equal((await sample(page)).backgroundImage,initialURL,'Verified account initialization keeps the same wallpaper');
  const frames=await page.evaluate(()=>__appearanceFrames);
  verifyWorkspaceFrames(frames,true);
  assert.ok(frames.length>0);
  assert.ok(frames.every(frame=>frame.theme==='dark' && frame.accent===accent && frame.font==='1' && frame.panel==='0.8'),'Every painted frame keeps the saved colors and standard text size');
  assert.equal(await page.evaluate(()=>document.documentElement.style.backgroundColor),'rgb(13, 13, 13)','The root overscroll color is black after legacy settings load');
  await page.close();
}
async function offlineStartup(context, accent) {
  const page=await context.newPage(), storage=gate();
  await page.route('**/static/offline-storage.js*',async route=>{await storage.ready;await route.continue();});
  await page.goto(base+'/static/offline.html',{waitUntil:'commit'});
  await savedPaint(page,accent);
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.offlineReady),undefined,'Device appearance loads independently of workspace migration');
  const initialURL=(await sample(page)).backgroundImage;
  storage.release();await page.waitForFunction(()=>document.documentElement.dataset.offlineReady==='true');
  await savedPaint(page,accent);
  assert.equal((await sample(page)).backgroundImage,initialURL,'Offline application adopts its predecoded device wallpaper');
  const frames=await page.evaluate(()=>__appearanceFrames);
  assert.ok(frames.length>0 && frames.every(frame=>frame.theme==='dark' && frame.accent===accent && frame.font==='1' && frame.panel==='0.8'));
  await page.close();
}
async function guestIsolation(context) {
  const page=await context.newPage();let main=gate();
  await page.route('**/static/script.js*',async route=>{await main.ready;await route.continue();});
  await page.route('**/auth/me',route=>route.fulfill({json:{configured:true,authenticated:false}}));
  await page.goto(base+'/',{waitUntil:'commit'});
  await page.waitForFunction(()=>document.body && document.getElementById('appearanceBackgroundLayer'));
  await page.waitForFunction(()=>__appearanceFrames.length>=1);
  assert.ok(await page.evaluate(()=>__appearanceFrames[0].visible),'A new guest sees the first workspace frame immediately');
  assert.equal((await sample(page)).theme,'dark');assert.equal((await sample(page)).background,false,'Guest does not inherit account wallpaper or offline appearance');
  assert.deepEqual(await page.evaluate(()=>[
    document.documentElement.style.backgroundColor,
    document.querySelector('meta[name="theme-color"]').content,
    getComputedStyle(document.body).backgroundColor
  ]),['rgb(13, 13, 13)','#171717','rgb(13, 13, 13)'],'The first document, browser bar and page use their black-theme colors despite the light OS preference');
  main.release();await page.waitForFunction(()=>typeof appearanceSettings!=='undefined' && accountState.configured!==null);
  await page.evaluate(profile=>{appearanceSettings={...profile};applyAppearanceSettings({save:true});},profile);
  const writePicture=corrupt=>page.evaluate(async corrupt=>{
    const canvas=document.createElement('canvas');canvas.width=canvas.height=8;
    const png=await new Promise(resolve=>canvas.toBlob(resolve));
    await writeAppearanceBackgroundBlob(corrupt ? new Blob([new Uint8Array(png.size)],{type:png.type}) : png);
  },corrupt);
  await writePicture(false);
  await delayWallpaperDecode(page);
  main=gate();await page.reload({waitUntil:'commit'});
  await releaseWallpaperDecode(page);main.release();
  await page.waitForFunction(()=>typeof appearanceSettings!=='undefined' && accountState.configured!==null);
  assert.equal((await sample(page)).theme,'dark');assert.equal((await sample(page)).accent,'#8b5cf6');assert.equal((await sample(page)).background,true,'Same guest tab reload preserves its temporary appearance');
  await writePicture(true);
  main=gate();await page.reload({waitUntil:'commit'});
  await releaseWallpaperDecode(page,false);main.release();
  await page.waitForFunction(()=>typeof appearanceSettings!=='undefined' && accountState.configured!==null);
  await page.evaluate(()=>loadAppearanceBackground());
  assert.equal((await sample(page)).background,false,'Later application initialization also leaves the broken wallpaper cleared');
  await writePicture(false);await page.evaluate(()=>loadAppearanceBackground());
  await savedPaint(page,'#8b5cf6'); // A replacement of the same size and MIME type still restores normally.
  await page.close();
  const fresh=await context.newPage();await fresh.goto(base+'/',{waitUntil:'domcontentloaded'});
  assert.equal((await sample(fresh)).theme,'dark');assert.equal((await sample(fresh)).accent,'#3b82f6');assert.equal((await sample(fresh)).background,false,'Closed guest tab never restores in a new tab');
  await fresh.close();
}
(async()=>{
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.CHROMIUM_EXECUTABLE_PATH}:{})});
  try {
    for (const width of [1440,390]) {
      // The offline seed page can install a worker that bypasses the routed HTML
      // identity and the deliberately held scripts used by these first-paint checks.
      const context=await browser.newContext({viewport:{width,height:900},colorScheme:'light',serviceWorkers:'block'});
      await installStorageProbe(context);await captureFrames(context);
      if(width===1440) await incompleteGuestHome(context);
      const seedPage=await context.newPage();await seed(seedPage,width);await seedPage.close();
      const expectedAccent=width===1440?'#8b5cf6':'#3b82f6';
      await verifiedOnline(context,expectedAccent);await offlineStartup(context,expectedAccent);await guestIsolation(context);
      await context.close();console.log('Appearance first-paint, delayed initialization, and isolation passed at '+width+'px');
    }
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
