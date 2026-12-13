/* Verify drawing galleries participate in account cloud sync and cross-device merges. */
'use strict';
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const baseURL = process.env.DMATE_TEST_BASE_URL || 'http://127.0.0.1:5000';
const json = value => ({contentType:'application/json',body:JSON.stringify(value)});
const pageDocument = label => ({body_text:'',graphs:[{
  id:'G1',name:label,directed:false,weighted:false,
  vertices:[{id:'v1',label:'A',x:.2,y:.2}],edges:[]
}]});
const pageRecord = (id,name,updatedAt) => ({id,name,createdAt:updatedAt-10,updatedAt,
  requirement:'',document:pageDocument(name)});

(async()=>{
  const browser=await chromium.launch({headless:true,
    ...(process.env.CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.CHROMIUM_EXECUTABLE_PATH}:{})});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/auth/me',route=>route.fulfill(json({
    ok:true,configured:true,authenticated:false,emailConfigured:false
  })));
  let putPayload=null,resolvePut,resolveActualPush,responseRevision=1,putSeenResolved=false;
  const putSeen=new Promise(resolve=>{resolvePut=resolve;});
  const actualPushSeen=new Promise(resolve=>{resolveActualPush=resolve;});
  let getPayload=null;
  await page.route(/\/sync(?:\?|$)/,async route=>{
    const request=route.request();
    if(request.method()==='PUT'){
      putPayload=JSON.parse(request.postData()||'{}');
      if(!resolvePut)resolvePut=()=>{};
      if(!putPayload.data?.drawings?.pages?.some(item=>item.name==='实际工作区修改后同步')) {
        // The gallery may first upload a harmless normalized view-state snapshot.
      } else {
        resolveActualPush(putPayload);
      }
      if(putPayload.parts?.includes('drawings')&&!putSeenResolved){
        putSeenResolved=true;resolvePut(putPayload);
      }
      const revision=Math.max(responseRevision,Number(putPayload.baseRevision||0)+1);
      responseRevision=revision+1;
      await route.fulfill(json({ok:true,revision,parts:{
        sessions:{hash:'a'.repeat(64),bytes:0},
        learning:{hash:'b'.repeat(64),bytes:0},
        drawings:{hash:'d'.repeat(64),bytes:256}
      }}));
      return;
    }
    getPayload=new URL(request.url()).search;
    await route.fulfill(json({
      ok:true,partialUpdates:true,delta:true,revision:2,changed:true,
      changedParts:['drawings'],updatedAt:new Date().toISOString(),
      parts:{
        sessions:{hash:'a'.repeat(64),bytes:0},
        learning:{hash:'b'.repeat(64),bytes:0},
        drawings:{hash:'e'.repeat(64),bytes:512}
      },
      data:{drawings:{
        version:2,activeId:'remote-after-sync',
        pages:[pageRecord('remote-after-sync','来自另一台设备',400)],
        deletedPageIds:{}
      }}
    }));
  });
  try{
    await page.goto(baseURL,{waitUntil:'networkidle'});
    await page.waitForFunction(()=>!accountVerificationOperation);
    const owner='account:drawing-sync-fixture';
    const key='dmate:graph-gallery:v1::'+encodeURIComponent(owner);
    const localGallery={
      version:2,activeId:'local-page',
      pages:[
        pageRecord('local-page','本机绘图',200),
        pageRecord('shared-page','本机较新版本',300)
      ],
      deletedPageIds:{'deleted-page':350}
    };
    const remoteGallery={
      version:2,activeId:'remote-page',
      pages:[
        pageRecord('remote-page','云端绘图',210),
        pageRecord('shared-page','云端较旧版本',100),
        pageRecord('deleted-page','已删除的旧绘图',250)
      ],
      deletedPageIds:{}
    };
    const prepared=await page.evaluate(({owner,key,localGallery,remoteGallery})=>{
      accountState.authenticated=true;
      accountState.username=owner.slice('account:'.length);
      accountState.revision=0;
      accountState.syncing=false;
      accountState.status='已同步';
      cloudSyncContextVersion+=1;
      cloudInitialSyncPending=false;
      cloudInitialSyncInFlight=false;
      cloudPartialSyncSupported=true;
      cloudDeltaSyncSupported=true;
      cloudLivePollEnabled=false;
      cloudPendingDirtyParts=new Set();
      cloudAppliedPartHashes={
        sessions:'a'.repeat(64),learning:'b'.repeat(64),drawings:'c'.repeat(64)
      };
      standaloneDrawingOwner=owner;
      standaloneDrawingSessionState={};
      localStorage.setItem(key,JSON.stringify(localGallery));
      writeCloudSyncMeta({username:accountState.username,revision:0,dirty:false,
        dirtyParts:[],sectionHashes:cloudAppliedPartHashes});
      const snapshot=collectCloudSnapshot();
      const merged=mergeCloudDrawingGalleries(snapshot.drawings,remoteGallery);
      const byId=new Map(merged.pages.map(item=>[item.id,item]));
      const applied=applyCloudSnapshot({drawings:merged});
      return {
        collected:snapshot.drawings.pages.map(item=>item.id),
        merged:[...byId.keys()],
        sharedName:byId.get('shared-page')?.name,
        deletedPageKept:Boolean(byId.has('deleted-page')),
        activeId:merged.activeId,
        applied,
        saved:JSON.parse(localStorage.getItem(key))
      };
    },{owner,key,localGallery,remoteGallery});
    assert.deepEqual(prepared.collected,['local-page','shared-page'],
      'The authenticated snapshot reads the gallery stored for this exact account');
    assert.deepEqual(prepared.merged,['shared-page','local-page','remote-page'],
      'Merged history retains creation order across devices');
    assert.equal(prepared.sharedName,'本机较新版本',
      'The newest version of a drawing wins when two devices edited the same page');
    assert.equal(prepared.deletedPageKept,false,
      'A page deletion tombstone prevents an older remote page from reappearing');
    assert.equal(prepared.activeId,'local-page','Each device keeps its own active drawing selection');
    assert.equal(prepared.applied,true);
    assert.deepEqual(prepared.saved.pages.map(item=>item.id),prepared.merged,
      'Applying a cloud snapshot writes the merged gallery to this account’s local cache');

    await page.evaluate(()=>{
      scheduleCloudSync(['drawings']);
    });
    const pushed=await Promise.race([
      putSeen,
      new Promise((_,reject)=>setTimeout(()=>reject(new Error('Drawing gallery was not uploaded')),10000))
    ]);
    assert.deepEqual(pushed.parts,['drawings'],
      'A drawing edit uploads only the drawings section instead of resending every account section');
    assert.deepEqual(pushed.data.drawings.pages.map(item=>item.id),prepared.merged);
    await page.waitForFunction(()=>!accountState.syncing&&accountState.revision===1);

    await page.evaluate(()=>{
      cloudLivePollEnabled=true;
      cloudLivePollGeneration+=1;
      accountState.revision=1;
      writeCloudSyncMeta({username:accountState.username,revision:1,dirty:false,dirtyParts:[],
        sectionHashes:cloudAppliedPartHashes});
    });
    const pulled=await page.evaluate(async()=>{
      const result=await pullLatestCloudSnapshot();
      cloudLivePollEnabled=false;
      return {result,revision:accountState.revision};
    });
    assert.equal(pulled.result,true,'The live delta poll accepts a changed drawings section');
    assert.equal(pulled.revision,2);
    assert.match(getPayload,/parts=sessions%2Clearning%2Cdrawings|parts=sessions,learning,drawings/,
      'The live poll asks the server for drawing gallery deltas too');
    const finalGallery=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
    assert.deepEqual(finalGallery.pages.map(item=>item.id),['remote-after-sync'],
      'A remote drawing update is applied to the same account’s local gallery');

    // Exercise the real online drawing entry point, not just the sync helpers:
    // editing a page must commit to the same account sync queue before the
    // drawing dialog is closed.
    await page.evaluate(()=>{
      accountState.revision=2;
      accountState.syncing=false;
      accountState.status='已同步';
      cloudInitialSyncPending=false;
      cloudInitialSyncInFlight=false;
      cloudPartialSyncSupported=true;
      cloudPendingDirtyParts=new Set();
      cloudAppliedPartHashes={
        sessions:'a'.repeat(64),learning:'b'.repeat(64),drawings:'e'.repeat(64)
      };
      writeCloudSyncMeta({username:accountState.username,revision:2,dirty:false,
        dirtyParts:[],sectionHashes:cloudAppliedPartHashes});
      openGraphDrawing();
    });
    await page.locator('#graphEditorDialog[open] .dmate-drawing-workspace').waitFor();
    await page.waitForFunction(()=>!document.getElementById('graphEditorDialog').dataset.positioning);
    assert.equal(await page.evaluate(()=>typeof DMateDrawingWorkspace?.mount),'function',
      'The online workspace uses the shared drawing workspace implementation');
    await page.locator('.ddw-name').fill('实际工作区修改后同步');
    const actualPush=await Promise.race([
      actualPushSeen,
      new Promise((_,reject)=>setTimeout(()=>reject(new Error('The real drawing workspace did not enqueue a cloud save')),10000))
    ]);
    assert.deepEqual(actualPush.parts,['drawings'],
      'The real drawing workspace enqueues the drawings section through the existing account sync mechanism');
    assert.equal(actualPush.data.drawings.pages.find(item=>item.id==='remote-after-sync')?.name,
      '实际工作区修改后同步');
    await page.waitForFunction(()=>!accountState.syncing&&cloudPendingDirtyParts.size===0&&!readCloudSyncMeta().dirty
      &&accountState.revision>=3);
    assert.equal(await page.locator('#graphEditorDialog').evaluate(node=>node.open),true,
      'The gallery is synchronized while the drawing editor remains open');
    assert.deepEqual(errors,[]);
    console.log('PASS drawing gallery merge, delete tombstones, upload/download, and live workspace-to-account sync');
  }finally{
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
