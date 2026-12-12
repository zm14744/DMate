/* Start Flask first. All model, OCR and account routes use local fixtures. */
'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const baseURL = process.env.DMATE_TEST_BASE_URL || 'http://127.0.0.1:5000';
const marker = '\n\n【我的要求】\n';

function context(question, id = 'confirmed-image-one') {
  return { document:{ body_text:question, graphs:[{
    id:'graph-' + id, name:'已确认图', complete:true, directed:false, weighted:false,
    multigraph:false, vertices:[{id:'v-a',label:'A'},{id:'v-b',label:'B'}],
    edges:[{id:'edge-a-b',from:'v-a',to:'v-b',direction:'undirected',status:'accepted',
      weight:null,edge_label:null,color:null,style:null}]
  }] }, question_text:question + '\n[canonical graph ' + id + ']',
  rendered_question_text:'【题目文字】\n' + question, source_sha256:'a'.repeat(64),
  confirmation_token:'fixture-confirmation-' + id, document_sha256:'b'.repeat(64),
  revision:1, request_id:id, profile:'editable-v1' };
}

async function checkMobileImageEdits(browser) {
  const browserContext=await browser.newContext({viewport:{width:390,height:844},
    isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const page=await browserContext.newPage(),requests=[],imageRequests=[],errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const json=value=>({contentType:'application/json',body:JSON.stringify(value)});
  await page.route('**/auth/me',route=>route.fulfill(json({configured:true,authenticated:false})));
  await page.route('**/analyze-questions',route=>route.fulfill(json({entries:[]})));
  await page.route('**/conversation/title',route=>route.fulfill(json({})));
  await page.route(/\/(?:ocr(?:\/|$)|graph\/)/,route=>{
    imageRequests.push(route.request().url());return route.abort();
  });
  await page.route('**/chat',route=>{requests.push({route,payload:route.request().postDataJSON()});});
  try {
    await page.goto(baseURL,{waitUntil:'networkidle'});
    await page.waitForFunction(()=>!accountVerificationOperation);
    const signed=context('求图中顶点 A 的度数','confirmed-mobile-image');
    const original={role:'user',source:'ocr',ocrIsQuestion:true,
      text:signed.rendered_question_text+marker+'旧手机要求',
      apiText:signed.question_text+'\n旧手机要求',semanticContext:signed};
    const seed=()=>page.evaluate(messages=>{
      stopCurrentAiReply();newChat();const session=getCurrent();
      session.name='保留手机标题';session.nameSource='user';session.messages=messages;
      ensureSessionMessageIds(session);saveState();renderChat();renderSessions();
      return JSON.parse(JSON.stringify(session));
    },[original,{role:'ai',text:'原手机图片回答 KEEP_MOBILE_REPLY'}]);
    const input=page.locator('#text'),bar=page.locator('#chatComposerEditBar');
    const open=async()=>{
      await page.locator('.msg.user > .msg-bubble').tap();
      await page.locator('.msg.user .chat-message-edit-button').click();
      await bar.waitFor({state:'visible'});
    };
    const send=async request=>{
      const count=requests.length+1;
      await input.fill(request);await page.locator('#sendBtn').click();
      for(let n=0;n<200&&requests.length<count;n++)await page.waitForTimeout(20);
      assert.equal(requests.length,count,'one chat request for each phone edit send');
      return requests[count-1].payload;
    };
    const finish=async()=>{
      await requests.at(-1).route.fulfill(json({reply:'手机图片修改后的回答'}));
      await page.waitForFunction(()=>!isSessionBusy(currentId));
    };
    const latest=()=>page.evaluate(()=>JSON.parse(JSON.stringify(getLatestUserMessage(getCurrent()))));

    await seed();await open();
    assert.equal(await input.inputValue(),'旧手机要求','The phone composer edits only the image requirement');
    assert.equal(await page.locator('.chat-message-edit-input').count(),0);
    assert.equal(await page.locator('#imagePickerWrap').isHidden(),true);
    const originalBubble=page.locator('.msg.user > .msg-bubble');
    assert.ok((await originalBubble.textContent()).includes(signed.rendered_question_text),
      'The original confirmed question stays visible in the phone message bubble');
    assert.equal(await originalBubble.locator('textarea,input,[contenteditable="true"]').count(),0,
      'The confirmed image question is read-only');
    assert.equal(await page.evaluate(()=>getCurrent().messages[0].text),original.text);
    let payload=await send('改为解释图中顶点 B，先不要计算');
    let edited=await latest();
    assert.equal(edited.text,signed.rendered_question_text+marker+'改为解释图中顶点 B，先不要计算');
    assert.deepEqual(edited.semanticContext,signed);
    assert.deepEqual(payload.semantic_context,signed);
    assert.ok(payload.messages.at(-1).content.includes(signed.question_text));
    assert.ok(payload.messages.at(-1).content.includes('改为解释图中顶点 B，先不要计算'));
    assert.ok(!payload.messages.at(-1).content.includes('旧手机要求'));
    await finish();
    assert.equal(await bar.isHidden(),true);

    await open();
    assert.equal(await input.inputValue(),'改为解释图中顶点 B，先不要计算');
    payload=await send('');
    edited=await latest();
    assert.equal(edited.text,signed.rendered_question_text);
    assert.equal(edited.apiText,signed.question_text);
    assert.deepEqual(payload.semantic_context,signed);
    await finish();

    const committed=await seed();await open();
    payload=await send('失败后保留的手机图片要求 MOBILE_RETRY');
    assert.equal(payload.semantic_context.confirmation_token,signed.confirmation_token);
    const pending=await page.evaluate(()=>{
      const saved=collectCloudSnapshot().sessions.sessions.find(session=>session.id===currentId);
      return {messages:saved.messages,deleted:saved.deletedMessageIds};
    });
    assert.deepEqual(pending.messages,committed.messages);
    assert.deepEqual(pending.deleted,committed.deletedMessageIds);
    await requests.at(-1).route.fulfill({status:409,
      ...json({error:'图片确认信息已失效，请重新核对。',code:'confirmation_expired'})});
    await bar.waitFor({state:'visible'});
    await page.waitForFunction(()=>!isSessionBusy(currentId));
    assert.equal(await input.inputValue(),'失败后保留的手机图片要求 MOBILE_RETRY');
    const restored=await page.evaluate(()=>JSON.parse(JSON.stringify(getCurrent())));
    assert.deepEqual(restored.messages,committed.messages);
    assert.deepEqual(restored.deletedMessageIds,committed.deletedMessageIds);
    assert.equal(restored.name,committed.name);
    assert.deepEqual(restored.messages[0].semanticContext,signed);
    assert.ok((await page.locator('.msg.user > .msg-bubble').textContent()).includes(signed.rendered_question_text));
    assert.equal(await page.locator('#imagePickerWrap').isHidden(),true);
    await page.locator('#chatComposerEditCancel').click();
    assert.equal(await bar.isHidden(),true);
    assert.equal(await input.inputValue(),'');
    assert.deepEqual(imageRequests,[],'Phone edits never re-upload or re-confirm the image');
    assert.deepEqual(errors,[]);
    console.log('PASS phone image edits keep the confirmed question read-only, send and clear request-only text, and restore a failed draft');
  } finally {await browserContext.close();}
}

(async () => {
  const browser = await chromium.launch({headless:true,
    ...(process.env.CHROMIUM_EXECUTABLE_PATH ? {executablePath:process.env.CHROMIUM_EXECUTABLE_PATH} : {})});
  try {
    const browserContext = await browser.newContext({viewport:{width:1440,height:1000},serviceWorkers:'block'});
    const page = await browserContext.newPage(), requests = [], imageRequests = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const json = value => ({contentType:'application/json',body:JSON.stringify(value)});
    await page.route('**/auth/me', route => route.fulfill(json({configured:true,authenticated:false})));
    await page.route('**/analyze-questions', route => route.fulfill(json({entries:[]})));
    await page.route('**/conversation/title', route => route.fulfill(json({})));
    await page.route(/\/(?:ocr(?:\/|$)|graph\/)/, route => {
      imageRequests.push(route.request().url()); return route.abort();
    });
    await page.route('**/chat', route => { requests.push({route,payload:route.request().postDataJSON()}); });
    await page.goto(baseURL,{waitUntil:'networkidle'});
    await page.waitForFunction(() => !accountVerificationOperation);
    const seed = (messages,retest = null) => page.evaluate(({messages,retest}) => {
      stopCurrentAiReply(); newChat(); const session = getCurrent();
      session.name = '手动标题'; session.nameSource = 'user'; session.messages = messages;
      session.retest = retest; ensureSessionMessageIds(session); renderChat(); renderSessions();
    },{messages,retest});
    const openEdit = async index => {
      await page.locator(`.msg[data-message-index="${index}"]`).hover();
      await page.locator(`.msg[data-message-index="${index}"] .chat-message-edit-button`).click();
      return page.locator('.chat-message-edit-input');
    };
    const sendEdit = async (index,text) => {
      const count = requests.length + 1;
      const input = await openEdit(index);
      await input.fill(text);
      await page.locator('.chat-message-edit-send').click();
      await assert.doesNotReject(async () => {
        for (let n = 0; n < 200 && requests.length < count; n++) await page.waitForTimeout(20);
        assert.equal(requests.length,count,'one chat request is made for the edited message');
      });
      return requests[count - 1].payload;
    };
    const message = () => page.evaluate(() => JSON.parse(JSON.stringify(getLatestUserMessage(getCurrent()))));
    const finish = async () => {
      await requests.at(-1).route.fulfill(json({reply:'已根据修改后的要求回答。'}));
      await page.waitForFunction(() => !isSessionBusy(currentId));
    };

    // An unchanged confirmed question may reuse its exact signed graph snapshot.
    const signed = context('求图中顶点 A 的度数');
    const original = {role:'user',source:'ocr',ocrIsQuestion:true,
      text:signed.rendered_question_text + marker + '旧要求',
      apiText:signed.question_text + '\n旧要求',semanticContext:signed};
    await seed([original]);
    assert.equal(await page.evaluate(() => Boolean(sanitizeSemanticContext(
      getCurrent().messages[0].semanticContext,getCurrent().messages[0]))),true,'fixture passes the actual client schema');
    const initialInput = await openEdit(0);
    assert.equal(await initialInput.inputValue(),'旧要求','Only the editable requirement enters the text field');
    assert.equal(await page.locator('[data-chat-message-edit-attachment]').textContent()
      .then(text=>text.includes(signed.rendered_question_text)),true,'The confirmed image content remains visible separately');
    await page.locator('.chat-message-edit-cancel').click();
    let payload = await sendEdit(0,'先说明每条边如何计数');
    let edited = await message();
    assert.equal(edited.source,'ocr'); assert.equal(edited.ocrIsQuestion,true);
    assert.deepEqual(payload.semantic_context,edited.semanticContext);
    assert.equal(payload.semantic_context.confirmation_token,signed.confirmation_token);
    assert.equal(payload.semantic_context.document.graphs[0].edges[0].status,'accepted');
    assert.ok(payload.messages.at(-1).content.endsWith(edited.apiText));
    assert.ok(edited.apiText.includes(signed.question_text));
    assert.ok(edited.apiText.includes('先说明每条边如何计数')); assert.ok(!edited.apiText.includes('旧要求'));
    await finish();
    console.log('PASS requirement-only edit preserves the confirmed graph, token and canonical question');

    // New wording changes the request, while the confirmed image stays attached.
    await seed([original]);
    payload = await sendEdit(0,'改为求图中顶点 B 的度数，使用新的条件');
    edited = await message();
    assert.equal(edited.source,'ocr');
    assert.deepEqual(edited.semanticContext,signed);
    assert.equal(edited.text,signed.rendered_question_text + marker + '改为求图中顶点 B 的度数，使用新的条件');
    assert.equal(payload.semantic_context.confirmation_token,signed.confirmation_token);
    assert.ok(payload.messages.at(-1).content.includes(signed.question_text));
    assert.ok(payload.messages.at(-1).content.includes('改为求图中顶点 B 的度数，使用新的条件'));
    await finish();
    console.log('PASS edited image request keeps its original confirmed attachment');

    // Removing the old requirement is valid and sends the original confirmed image alone.
    await seed([original]);
    payload = await sendEdit(0,'');
    edited = await message();
    assert.equal(edited.text,signed.rendered_question_text);
    assert.equal(edited.apiText,signed.question_text);
    assert.deepEqual(payload.semantic_context,signed);
    await finish();
    console.log('PASS clearing an image requirement preserves the confirmed question');

    // Pure graph OCR has no question-text heading and still retains its signed attachment.
    const graphOnly=context('','confirmed-graph-only');
    graphOnly.rendered_question_text='【图结构】\n顶点：A、B\n边：A—B';
    graphOnly.question_text=graphOnly.rendered_question_text+'\n[canonical graph confirmed-graph-only]';
    const graphOnlyMessage={role:'user',source:'ocr',ocrIsQuestion:true,
      text:graphOnly.rendered_question_text,apiText:graphOnly.question_text,semanticContext:graphOnly};
    await seed([graphOnlyMessage]);
    const graphOnlyInput=await openEdit(0);
    assert.equal(await graphOnlyInput.inputValue(),'','A pure graph starts with an empty editable requirement');
    assert.ok((await page.locator('[data-chat-message-edit-attachment]').textContent())
      .includes(graphOnly.rendered_question_text));
    await page.locator('.chat-message-edit-cancel').click();
    payload=await sendEdit(0,'先解释这张图是否连通 GRAPH_ONLY_REQUEST');
    edited=await message();
    assert.equal(edited.text,graphOnly.rendered_question_text+marker+'先解释这张图是否连通 GRAPH_ONLY_REQUEST');
    assert.ok(edited.apiText.includes(graphOnly.question_text));
    assert.deepEqual(edited.semanticContext,graphOnly);
    assert.deepEqual(payload.semantic_context,graphOnly);
    await finish();
    const graphFollowupCount=requests.length+1;
    await page.evaluate(()=>{
      const session=getCurrent();
      session.messages.push({role:'user',text:'计算这张图的邻接矩阵',manualIsQuestion:false});
      ensureSessionMessageIds(session);renderChat();
      requestAiReply(session,{completeImmediately:true});
    });
    for(let n=0;n<200&&requests.length<graphFollowupCount;n++)await page.waitForTimeout(20);
    assert.equal(requests.length,graphFollowupCount);
    payload=requests.at(-1).payload;
    assert.deepEqual(payload.semantic_context,graphOnly,
      'A normal follow-up after editing a pure graph retains the original confirmation');
    assert.ok(payload.messages.at(-1).content.includes('计算这张图的邻接矩阵'));
    await finish();
    payload=await sendEdit(0,'');
    edited=await message();
    assert.equal(edited.text,graphOnly.rendered_question_text);
    assert.equal(edited.apiText,graphOnly.question_text);
    assert.deepEqual(edited.semanticContext,graphOnly);
    assert.deepEqual(payload.semantic_context,graphOnly);
    await finish();

    // A request-like marker inside the confirmed question is immutable source content.
    const embeddedMarker=context('原题前半 QUESTION_BEFORE_MARKER'+marker+'原题后半 QUESTION_AFTER_MARKER',
      'confirmed-question-with-marker');
    await seed([{role:'user',source:'ocr',ocrIsQuestion:true,
      text:embeddedMarker.rendered_question_text+marker+'原附加要求 EXTERNAL_REQUEST',
      apiText:embeddedMarker.question_text+'\n原附加要求 EXTERNAL_REQUEST',semanticContext:embeddedMarker}]);
    const markerInput=await openEdit(0);
    assert.equal(await markerInput.inputValue(),'原附加要求 EXTERNAL_REQUEST',
      'A marker inside the signed question is never parsed as the editable requirement');
    assert.ok((await page.locator('[data-chat-message-edit-attachment]').textContent())
      .includes(embeddedMarker.rendered_question_text));
    await page.locator('.chat-message-edit-cancel').click();
    payload=await sendEdit(0,'修改真正的附加要求 NEW_EXTERNAL_REQUEST');
    edited=await message();
    assert.equal(edited.text,embeddedMarker.rendered_question_text+marker+'修改真正的附加要求 NEW_EXTERNAL_REQUEST');
    assert.ok(edited.apiText.includes(embeddedMarker.question_text));
    assert.ok(!edited.apiText.includes('原附加要求 EXTERNAL_REQUEST'));
    assert.deepEqual(edited.semanticContext,embeddedMarker);
    assert.deepEqual(payload.semantic_context,embeddedMarker);
    await finish();
    console.log('PASS pure graph edits and embedded request markers retain the complete confirmed attachment');

    // An image edit never silently turns into an unrelated unsigned exercise request.
    await seed([original,{role:'ai',text:'保留图片回答 BEFORE_EXERCISE_EDIT'}]);
    const beforeExerciseEdit=await page.evaluate(()=>JSON.parse(JSON.stringify(getCurrent())));
    const beforeExerciseRequests=requests.length;
    const exerciseEditInput=await openEdit(0);
    await exerciseEditInput.fill('根据这张图给我出一道练习题');
    await page.locator('.chat-message-edit-send').click();
    await page.waitForFunction(()=>Boolean(chatMessageEditState) && !isSessionBusy(currentId));
    assert.equal(requests.length,beforeExerciseRequests,'An image edit cannot issue an unsigned generation request');
    assert.equal(await page.locator('.chat-message-edit-input').inputValue(),'根据这张图给我出一道练习题');
    assert.deepEqual(await page.evaluate(()=>getCurrent().messages),beforeExerciseEdit.messages);
    await page.locator('.chat-message-edit-cancel').click();

    // A stale confirmation must restore the old branch and the typed retry draft.
    await seed([original,{role:'ai',text:'原图片回答 KEEP_OLD_REPLY'}]);
    const committedBeforeFailure=await page.evaluate(()=>JSON.parse(JSON.stringify(getCurrent())));
    payload=await sendEdit(0,'请重新解释图片中的顶点 B');
    const whilePending=await page.evaluate(()=>{
      const saved=collectCloudSnapshot().sessions.sessions.find(session=>session.id===currentId);
      return {messages:saved.messages,deleted:saved.deletedMessageIds};
    });
    assert.deepEqual(whilePending.messages,committedBeforeFailure.messages,
      'No provisional image edit is serialized to cloud while the request is pending');
    assert.deepEqual(whilePending.deleted,committedBeforeFailure.deletedMessageIds);
    await requests.at(-1).route.fulfill({
      status:409,...json({error:'图片确认信息已失效，请重新核对。',code:'confirmation_expired'})
    });
    await page.locator('.chat-message-edit-input').waitFor();
    await page.waitForFunction(()=>!isSessionBusy(currentId));
    assert.equal(await page.locator('.chat-message-edit-input').inputValue(),'请重新解释图片中的顶点 B');
    const restored=await page.evaluate(()=>JSON.parse(JSON.stringify(getCurrent())));
    assert.deepEqual(restored.messages,committedBeforeFailure.messages);
    assert.deepEqual(restored.deletedMessageIds,committedBeforeFailure.deletedMessageIds);
    assert.deepEqual(restored.messages[0].semanticContext,signed);
    await page.locator('.chat-message-edit-cancel').click();
    console.log('PASS failed image edit retains the original conversation, attachment and editable draft');

    // Group identity, order and question/supporting flags survive an edit to requirements only.
    const grouped = [context('第一张图的问题','image-one'),context('第二张图的补充材料','image-two')];
    const rendered = grouped.map((value,index) => `【图片 ${index + 1}】\n${value.rendered_question_text}`).join('\n\n');
    const canonical = grouped.map((value,index) => `【图片 ${index + 1}】\n${value.question_text}`).join('\n\n');
    const ocrGroup = {id:'confirmed-group',groupId:'group-one',members:[
      {requestId:'image-one',isQuestion:true},{requestId:'image-two',isQuestion:false}]};
    const assembled = await page.evaluate(contexts => {
      const tasks = contexts.map((context,index) => ({id:context.request_id,groupId:'group-one',
        sourceSha256:context.source_sha256,confirmation:{semantic_context:context},isQuestion:index===0,
        userRequest:index===0?'  用图2的条件解释图1。\n保留原图图号。  ':'核对两张图之间的差异。'}));
      const foreign = {...tasks[0],id:'foreign-image',groupId:'other-group',userRequest:'OTHER_GROUP_ONLY'};
      const original = tasks.map(task=>task.userRequest);
      const group = partitionOcrTasks([tasks[0],foreign,tasks[1]])[0];
      const message = buildOcrGroupMessage(group,'请逐条回应全部要求。');
      return {message,original,after:tasks.map(task=>task.userRequest),
        single:ocrGroupRequestForApi('只分析这张图。',1)};
    },grouped);
    assert.deepEqual(assembled.after,assembled.original,'Sharing scope never overwrites individual image drafts');
    assert.equal(assembled.single,'只分析这张图。','Single-image request semantics stay unchanged');
    for(const raw of assembled.original) assert.ok(assembled.message.apiText.includes(raw),'Keep each requirement verbatim');
    assert.ok(assembled.message.apiText.includes('要求适用于本组全部图片'));
    assert.ok(assembled.message.apiText.includes('引用组内其他图片'));
    assert.ok(assembled.message.apiText.includes('图片 1：'+assembled.original[0]));
    assert.ok(assembled.message.apiText.includes('图片 2：'+assembled.original[1]));
    assert.ok(!assembled.message.apiText.includes('OTHER_GROUP_ONLY'),'Requirements never leak from another group');
    assert.deepEqual(assembled.message.semanticContexts.map(context=>context.request_id),['image-one','image-two']);
    await seed([assembled.message]);
    payload = await sendEdit(0,assembled.message.text.slice(assembled.message.text.indexOf(marker)+marker.length) + '\n继续使用相同图片顺序。');
    assert.ok(payload.messages.at(-1).content.includes('要求适用于本组全部图片'));
    assert.ok(payload.messages.at(-1).content.includes(assembled.original[1]));
    assert.ok(!JSON.stringify(payload).includes('OTHER_GROUP_ONLY'));
    await finish();
    await seed([{role:'user',source:'ocr',ocrIsQuestion:true,text:rendered + marker + '旧组合要求',
      apiText:canonical,semanticContexts:grouped,ocrGroup}]);
    payload = await sendEdit(0,'结合第二张图解释');
    edited = await message();
    assert.deepEqual(edited.ocrGroup,ocrGroup);
    assert.deepEqual(payload.semantic_contexts.map(value => value.request_id),['image-one','image-two']);
    assert.equal(payload.semantic_context,undefined);
    assert.deepEqual(payload.semantic_contexts,edited.semanticContexts);
    assert.ok(payload.messages.at(-1).content.includes('要求适用于本组全部图片'));
    assert.ok(payload.messages.at(-1).content.includes('结合第二张图解释'));
    await finish();
    console.log('PASS grouped OCR edits preserve confirmed image order and question/supporting membership');

    // A student answer is rechecked against the retained generated question and reference answer.
    const retest = {wrongQuestionId:'saved-question',stage:'finished',targetPoints:['关系'],
      referenceQuestion:'原错题 ORIGINAL_REFERENCE',targetDifficulty:'中等',
      generatedQuestion:'复测题 GENERATED_QUESTION',generatedAnswer:'系统答案 HIDDEN_REFERENCE',startedAt:1,result:'wrong'};
    await seed([{role:'user',text:'原始出题请求',isRetestPrompt:true},
      {role:'ai',text:retest.generatedQuestion,generatedQuestion:retest.generatedQuestion,generatedExercise:true},
      {role:'user',text:'旧学生答案 OLD_STUDENT_ANSWER',isRetestAnswer:true,apiText:'旧核验上下文 OLD_CHECK'},
      {role:'ai',text:'旧核验结果 OLD_FEEDBACK'}],retest);
    payload = await sendEdit(2,'新的学生答案 NEW_STUDENT_ANSWER');
    edited = await message();
    const continued = await page.evaluate(() => getCurrent().retest);
    assert.equal(continued.stage,'checking'); assert.equal(continued.result,'');
    assert.equal(continued.generatedQuestion,retest.generatedQuestion);
    assert.equal(continued.generatedAnswer,retest.generatedAnswer);
    assert.equal(continued.referenceQuestion,retest.referenceQuestion);
    assert.equal(edited.isRetestAnswer,true);
    assert.ok(edited.apiText.includes(retest.generatedQuestion));
    assert.ok(edited.apiText.includes(retest.generatedAnswer));
    assert.ok(edited.apiText.includes('NEW_STUDENT_ANSWER'));
    assert.ok(!edited.apiText.includes('OLD_STUDENT_ANSWER')); assert.ok(!edited.apiText.includes('OLD_CHECK'));
    assert.ok(payload.messages.at(-1).content.includes(edited.apiText));
    assert.ok(!JSON.stringify(payload.messages).includes('OLD_FEEDBACK'));
    await finish();
    console.log('PASS edited retest answer reuses the retained question/reference and clears the previous assessment');

    // Editing the generation prompt becomes an ordinary new request, with no obsolete retest state.
    await seed([{role:'user',text:'旧的复测出题请求',apiText:'旧隐藏指令 STALE_GENERATION_PROMPT',isRetestPrompt:true},
      {role:'ai',text:retest.generatedQuestion,generatedQuestion:retest.generatedQuestion,generatedExercise:true}],
      {...retest,stage:'generating',result:''});
    payload = await sendEdit(0,'请用自己的话说明等价关系 NEW_NORMAL_REQUEST');
    edited = await message();
    assert.equal(await page.evaluate(() => getCurrent().retest),null);
    assert.equal(edited.isRetestPrompt,undefined); assert.equal(edited.isRetestAnswer,undefined);
    assert.equal(edited.apiText,undefined); assert.equal(payload.exercise_reference,undefined);
    for (const stale of ['STALE_GENERATION_PROMPT','ORIGINAL_REFERENCE','HIDDEN_REFERENCE','GENERATED_QUESTION'])
      assert.ok(!JSON.stringify(payload).includes(stale),'new request excludes ' + stale);
    assert.ok(payload.messages.at(-1).content.includes(edited.text));
    await finish();
    assert.deepEqual(imageRequests,[],'re-editing never starts OCR, recognition or graph confirmation');
    assert.deepEqual(errors,[]);
    await page.evaluate(() => stopCurrentAiReply());
    await browserContext.close();
    console.log('PASS edited generation prompt exits the old retest without leaking its cached reference');
    await checkMobileImageEdits(browser);
  } finally { await browser.close(); }
})().catch(error => {console.error(error);process.exitCode = 1;});
