/* Real request-payload regressions; /chat responses are local fixtures, not model calls. */
'use strict';
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const baseURL = process.env.DMATE_TEST_BASE_URL || 'http://127.0.0.1:5000';
const user = text => ({role:'user', text});
const ai = text => ({role:'ai', text});
const problem = text => ({role:'user',text,manualIsQuestion:true});
const textOf = messages => messages.map(message => message.content).join('\n');
(async()=>{
 const browser = await chromium.launch({headless:true,
  ...(process.env.CHROMIUM_EXECUTABLE_PATH ? {executablePath:process.env.CHROMIUM_EXECUTABLE_PATH} : {})});
 try {
  const page = await browser.newPage();
  const payloads = [];
  await page.route('**/chat', route => {
   payloads.push(route.request().postDataJSON());
   return route.fulfill({contentType:'text/event-stream',body:'event: final\ndata: '+JSON.stringify({reply:'已根据本轮要求继续。'})+'\n\n'});
  });
  await page.route('**/analyze-questions', route=>route.fulfill({contentType:'application/json',body:'{"entries":[]}'}));
  await page.goto(baseURL,{waitUntil:'networkidle'});
  const build = async (messages, navigate=false) => page.evaluate(({messages,navigate})=>{
   newChat(); const session=getCurrent(); session.messages=messages;
   let target=null;
   if(navigate){target=collectConversationQuestionCandidates(session)[0];session.messages.at(-1).targetQuestionFingerprint=questionCandidateFingerprint(target);}
   return {messages:buildApiMessages(session,target), exercise:isSessionExerciseRequest(session,messages.at(-1).text),
    fresh:looksLikeActualLearningProblem(messages.at(-1))};
  },{messages,navigate});
  const origin='请生成一段用于测试数学公式渲染的文字，覆盖行内与独立公式、矩阵和证明，所有部分用中文。TASK_ORIGIN';
  const explanation='第一段展示矩阵，第二段展示证明。ASSISTANT_EXPLANATION';
  for(const followup of ['再来一个','继续','按上面的要求再写一个','请说详细一点','能不能再具体些','用表格','把第二段缩短','再给我一个要求更多的版本','再来一个，改用英文']){
   const result=await build([user(origin),ai(explanation),user(followup)]);
   assert.equal(result.exercise,false,followup+' stays ordinary conversation');
   assert.equal(result.fresh,false,followup+' is not a new standalone problem');
   assert.ok(textOf(result.messages).includes('TASK_ORIGIN'),followup+' retains the original task');
   assert.ok(textOf(result.messages).includes('ASSISTANT_EXPLANATION'),followup+' retains the previous answer');
   assert.equal(result.messages.at(-1).content,followup);
  }
  await page.evaluate(async()=>{renderChat();return await requestAiReply(getCurrent());});
  assert.equal(payloads.at(-1).request_kind,'chat');
  assert.ok(textOf(payloads.at(-1).messages).includes('TASK_ORIGIN'));
  console.log('PASS ordinary generation, unlisted follow-ups and actual /chat payload preserve instructions and answer');

  const question='设整数 n 为奇数，证明 n 的平方也是奇数。QUESTION_ONE';
  const preference='以后都用中文，而且先只给提示。PERSISTENT_PREFERENCE';
  let result=await build([problem(question),ai('设 n=2k+1。FIRST_EXPLANATION'),user(preference),ai('这一步使用奇数的定义。LATEST_EXPLANATION'),user('这一步为什么')]);
  for(const marker of ['QUESTION_ONE','PERSISTENT_PREFERENCE','LATEST_EXPLANATION'])assert.ok(textOf(result.messages).includes(marker),marker);
  result=await build([problem(question),ai('取 n=2。OLD_DATA'),user('不对，n 应为3，不是2；撤销只给提示的要求，给完整解答。CORRECTION'),ai('已更正为3。CORRECTED_ANSWER'),user('继续')]);
  for(const marker of ['CORRECTION','CORRECTED_ANSWER'])assert.ok(textOf(result.messages).includes(marker),marker);
  for(const followup of ['证明这个结论','Prove this conclusion','改成英文']){
   result=await build([problem(question),ai('这里得到平方仍为奇数。CURRENT_CONCLUSION'),user(followup)]);
   assert.equal(result.fresh,false,followup+' does not reset the task');
   assert.ok(textOf(result.messages).includes('CURRENT_CONCLUSION'));
  }
  console.log('PASS mathematical follow-ups retain constraints, corrections and recent reasoning');

  const makeImageContext=(id,weight=2)=>({
   document:{body_text:'求图中 A 到 C 的最短路径。',graphs:[{
    id:'graph-'+id,name:'已确认图',complete:true,directed:false,weighted:true,multigraph:false,
    vertices:[{id:'a',label:'A'},{id:'b',label:'B'},{id:'c',label:'C'}],
    edges:[{id:'ab',from:'a',to:'b',direction:'undirected',weight,status:'accepted'},
     {id:'bc',from:'b',to:'c',direction:'undirected',weight:3,status:'accepted'}]
   }]},
   question_text:'求图中 A 到 C 的最短路径。\n[canonical graph '+id+']',
   rendered_question_text:'【题目文字】\n求图中 A 到 C 的最短路径。',
   source_sha256:'a'.repeat(64),confirmation_token:'fixture-confirmation-'+id,
   document_sha256:'b'.repeat(64),revision:1,request_id:id,profile:'editable-v1'
  });
  const imageMessage=context=>({role:'user',source:'ocr',ocrIsQuestion:true,
   text:context.rendered_question_text,apiText:context.question_text,semanticContext:context});
  const sendConversation=async messages=>{
   const count=payloads.length+1;
   await page.evaluate(async messages=>{
    stopCurrentAiReply();newChat();const session=getCurrent();session.messages=messages;
    ensureSessionMessageIds(session);renderChat();
    await requestAiReply(session,{completeImmediately:true});
   },messages);
   assert.equal(payloads.length,count,'The real reply pipeline issues one scoped request');
   return payloads.at(-1);
  };
  const firstImage=makeImageContext('first-image');
  for(const followup of ['求上面这张图中从 A 到 C 的最短路径','计算这张图的邻接矩阵',
                         'Compute the adjacency matrix of this graph']){
   const payload=await sendConversation([user(preference),imageMessage(firstImage),
    ai('先沿 A 到 B 再到 C。IMAGE_PREVIOUS_REASONING'),user(followup)]);
   assert.equal(payload.request_kind,'chat');
   assert.equal(payload.semantic_context.request_id,firstImage.request_id,
    followup+' retains the exact confirmed source image');
   assert.equal(payload.semantic_context.confirmation_token,firstImage.confirmation_token);
   assert.ok(textOf(payload.messages).includes(firstImage.question_text),
    'The complete canonical question stays in the scoped history');
   assert.ok(payload.messages.at(-1).content.includes(firstImage.document.body_text),
    'The latest request carries the readable question anchor');
   assert.ok(payload.messages.at(-1).content.includes(followup));
   assert.ok(textOf(payload.messages).includes('IMAGE_PREVIOUS_REASONING'));
   assert.ok(textOf(payload.messages).includes('PERSISTENT_PREFERENCE'));
  }
  for(const newProblem of ['给定图 G=(V,E)，V={A,B}，E={{A,B}}，计算其邻接矩阵。',
                           'Compute the adjacency matrix of the following graph: V={A,B}, E={AB}']){
   const payload=await sendConversation([imageMessage(firstImage),ai('OLD_IMAGE_REASONING'),problem(newProblem)]);
   assert.equal(payload.semantic_context,undefined,'A self-contained new graph never borrows old signed data');
   assert.equal(payload.semantic_contexts,undefined);
   assert.ok(!textOf(payload.messages).includes(firstImage.question_text));
   assert.ok(!textOf(payload.messages).includes('OLD_IMAGE_REASONING'));
   assert.ok(payload.messages.at(-1).content.includes(newProblem));
  }
  const laterImage=makeImageContext('second-image',7);
  const latestImagePayload=await sendConversation([imageMessage(firstImage),ai('EARLIER_IMAGE_ANSWER'),
   imageMessage(laterImage),ai('LATEST_IMAGE_ANSWER'),user('再解释一下这张图')]);
  assert.equal(latestImagePayload.semantic_context.request_id,laterImage.request_id,
   'Repeated visible OCR text must bind to the latest actual image turn');
  assert.equal(latestImagePayload.semantic_context.document.graphs[0].edges[0].weight,7);
  assert.ok(!JSON.stringify(latestImagePayload).includes(firstImage.confirmation_token));
  assert.ok(textOf(latestImagePayload.messages).includes('LATEST_IMAGE_ANSWER'));
  console.log('PASS action-first image follow-ups retain context; explicit new problems and repeated pictures keep source identity');

  const second='已知整数84和30，求它们的最大公约数。QUESTION_TWO';
  result=await build([user(preference),problem(question),ai('OLD_TOPIC_ANSWER'),problem(second)]);
  assert.ok(!textOf(result.messages).includes('QUESTION_ONE'));
  assert.ok(!textOf(result.messages).includes('OLD_TOPIC_ANSWER'));
  assert.ok(textOf(result.messages).includes('PERSISTENT_PREFERENCE'));
  result=await build([problem(question),ai('FIRST_TOPIC_ANSWER'),problem(second),ai('SECOND_TOPIC_ANSWER'),user('第一题')],true);
  assert.ok(textOf(result.messages).includes('QUESTION_ONE'));
  assert.ok(textOf(result.messages).includes('FIRST_TOPIC_ANSWER'));
  assert.ok(!textOf(result.messages).includes('QUESTION_TWO'));
  assert.ok(!textOf(result.messages).includes('SECOND_TOPIC_ANSWER'));
  console.log('PASS new problem and explicit navigation isolate unrelated problem threads');

  for(const followup of ['解释一下为什么','请再解释一遍','Explain why','解释第二步','它为什么成立？','Explain step 2','Why does it work?']){
   result=await build([problem(question),ai('DERIVATION_STEP_TWO'),user(followup)]);
   assert.ok(textOf(result.messages).includes('DERIVATION_STEP_TWO'),followup);
  }
  result=await build([user('这个怎么理解'),ai('FIRST_SHORT_REPLY'),user('继续')]);
  assert.ok(textOf(result.messages).includes('FIRST_SHORT_REPLY'));
  result=await build([user('设整数 n 为奇数，证明它的平方为奇数。'),ai('证明过程'),user('再来一个')]);
  assert.equal(result.exercise,true,'pronouns within a self-contained problem refer to its own variables');
  const revisit=await page.evaluate(({question,second})=>{
   newChat();
   const session=getCurrent();
   session.messages=[{role:'user',text:question,manualIsQuestion:true},{role:'ai',text:'ORIGINAL_PROOF'},
     {role:'user',text:second,manualIsQuestion:true},{role:'ai',text:'DISTRACTOR_REPLY'},
     {role:'user',text:'第一题'}];
   ensureSessionMessageIds(session);
   prepareQuestionNavigationMessage(session,session.messages.at(-1));
   session.messages.push({role:'ai',text:'REVISITED_PROOF'},{role:'user',text:'继续'});
   return buildApiMessages(session);
  },{question,second});
  for(const marker of ['QUESTION_ONE','ORIGINAL_PROOF','REVISITED_PROOF']) assert.ok(textOf(revisit).includes(marker),marker);
  for(const marker of ['QUESTION_TWO','DISTRACTOR_REPLY']) assert.ok(!textOf(revisit).includes(marker),marker);
  assert.ok(revisit.at(-1).content.includes('QUESTION_ONE'));
  console.log('PASS navigation stays on the selected question across later turns');

  const history=[user(origin),ai(explanation),user(preference),ai('记录偏好。')];
  for(let index=0;index<42;index++)history.push(user('请说详细一点，第'+index+'轮补充。'),ai('第'+index+'轮的解释。LATEST_'+index));
  history.push(user('继续'));
  result=await build(history);
  for(const marker of ['TASK_ORIGIN','PERSISTENT_PREFERENCE','LATEST_41'])assert.ok(textOf(result.messages).includes(marker),marker);
  assert.ok(result.messages.length<=64);
  assert.ok(Array.from(textOf(result.messages)).length<=100000+64);
  const latest='继续，并保留这个完整用户请求。'+ '甲'.repeat(19980);
  result=await build([user(origin),ai('较长回答。'+ '乙'.repeat(60000)),user(latest)]);
  assert.equal(result.messages.at(-1).content,latest,'latest request is never truncated');
  assert.ok(textOf(result.messages).includes('中间部分已省略'),'older oversized answer has explicit omission marker');
  const crowded=[user('以后所有回答都用中文。OLD_GLOBAL_PREFERENCE'),ai('已记录。'),user(origin),ai(explanation)];
  for(let index=0;index<75;index++)crowded.push(user('请说详细一点，第'+index+'轮继续。'),ai('第'+index+'轮的解释。CROWDED_LATEST_'+index));
  crowded.push(user('继续，保留最新要求。CROWDED_LATEST_USER'));
  result=await build(crowded);
  for(const marker of ['OLD_GLOBAL_PREFERENCE','TASK_ORIGIN','CROWDED_LATEST_73','CROWDED_LATEST_74','CROWDED_LATEST_USER'])assert.ok(textOf(result.messages).includes(marker),marker+' survives >70 rounds');
  assert.ok(result.messages.length<=64);
  const recall=[user(origin),ai(explanation),user('继续，代号 ORBIT_47 的配色是什么？'),ai('靛蓝色 OLD_MATCHED_REPLY'),
   ...crowded.slice(4,-1),user('还记得“ORBIT_47”的配色吗？')];
  result=await build(recall);
  assert.ok(textOf(result.messages).includes('OLD_MATCHED_REPLY'));
  assert.ok(textOf(result.messages).includes('代号 ORBIT_47'));
  assert.ok(result.messages.length<=64);
  const correctionHistory=[user(origin)];
  for(let index=0;index<8;index++){
   correctionHistory.push(user('不对，第'+index+'项应为'+(index+1)+'，旧值作废。BROWSER_CORRECTION_'+index));
   correctionHistory.push(ai('已按更正处理 '+index));
  }
  for(let index=0;index<75;index++)correctionHistory.push(user('继续解释第'+index+'轮。'),ai('普通后续说明 '+index));
  correctionHistory.push(user('继续，使用全部更正后的条件。'));
  result=await build(correctionHistory);
  for(let index=0;index<8;index++)assert.ok(textOf(result.messages).includes('BROWSER_CORRECTION_'+index),'correction '+index+' survives long browser history');
  assert.ok(result.messages.length<=64);

  const sharedPreference=user('本次对话中所有代码都使用 Python，不要使用其他语言。SHARED_PERSISTENT_CONTEXT');
  result=await build([sharedPreference,problem('求 84 和 30 的最大公约数。OLD_MATH_TASK'),ai('OLD_MATH_ANSWER'),
   user('请写一封关于课程调研的邮件。'),ai('邮件正文。CURRENT_WRITING_TASK_ANSWER'),user('继续')]);
  assert.ok(textOf(result.messages).includes('SHARED_PERSISTENT_CONTEXT'),'shared persistent rules retain task-wide preferences');
  assert.ok(textOf(result.messages).includes('CURRENT_WRITING_TASK_ANSWER'));
  assert.ok(!textOf(result.messages).includes('OLD_MATH_TASK'),'an independent writing task cuts off old problem context');
  assert.ok(!textOf(result.messages).includes('OLD_MATH_ANSWER'),'an independent writing task cuts off old answer context');

  const originLarge=origin+'甲'.repeat(18000);
  const correction='不对，撤销旧条件，使用新的输入数据。RECENT_CORRECTION'+'乙'.repeat(18000);
  const latestAnswer='按新的条件重新整理。RECENT_ASSISTANT'+'丙'.repeat(19000);
  const latestLarge='继续，只处理最新更正后的数据。LATEST_USER'+'丁'.repeat(19000);
  result=await build([user('以后都保持中文。GLOBAL_LARGE'+'戊'.repeat(18000)),ai('收到。'),
   user(originLarge),ai('EARLY_ASSISTANT'+'己'.repeat(19500)),
   user('以后所有公式都标明变量范围。LATER_PREFERENCE'+'庚'.repeat(18000)),ai('中间说明。'+'辛'.repeat(19500)),
   user(correction),ai(latestAnswer),user(latestLarge)]);
  assert.equal(result.messages.at(-1).content,latestLarge);
  assert.ok(result.messages.some(message=>message.content===correction),'recent correction has priority over early assistant text');
  assert.ok(result.messages.some(message=>message.content===latestAnswer),'latest assistant has priority near the character budget');
  assert.ok(textOf(result.messages).includes('TASK_ORIGIN'));
  assert.ok(!textOf(result.messages).includes('EARLY_ASSISTANT'),'the earliest assistant is not privileged over current context');
  assert.ok(Array.from(textOf(result.messages)).length<=100000+64);
  console.log('PASS long threads retain task origin/preferences/latest answer within finite message and character budgets');

  result=await build([user('什么是欧拉图？'),ai('欧拉图的概念说明。CONCEPT_TOPIC'),user('出一道题')]);
  assert.equal(result.exercise,true);
  assert.ok(textOf(result.messages).includes('CONCEPT_TOPIC'),'unthemed exercise retains the current concept');
  result=await build([user('什么是欧拉图？'),ai('一个示例。CONCEPT_EXAMPLE'),user('再来一个')]);
  assert.equal(result.exercise,false,'another example after a concept is not forced into exercise');
  result=await build([user('请生成一段排版测试文字。'),ai('渲染测试内容。'),user('再来一个')]);assert.equal(result.exercise,false);
  result=await build([user('出一道图论题'),ai('设 G 为有限树，证明 G 存在叶子。'),user('再来一个')]);assert.equal(result.exercise,true);
  for(const origin of ['请生成一段排版测试文字。','出一道图论题']){
   for(const format of ['请说详细一点','用表格','把第二段缩短']){
    result=await build([user(origin),ai('上一轮回答。'),user(format),ai('更新格式后的回答。'),user('再来一个')]);
    assert.equal(result.exercise,origin==='出一道图论题',origin+'/'+format+' retains the task source');
   }
  }
  result=await build([problem(question),ai('OLD_PROBLEM_ANSWER'),user(origin),ai(explanation),user('再来一个')]);
  assert.equal(result.exercise,false);
  assert.ok(!result.messages.at(-1).content.includes('【当前指向题目】'),'later ordinary task cancels the stale problem anchor');
  assert.ok(textOf(result.messages).includes('TASK_ORIGIN'));
  result=await build([user('出一道图论题，所有小问使用三段格式。EXERCISE_FORMAT'),
   {role:'ai',text:'设 G 为有限树，证明 G 存在叶子。',generatedQuestion:'设 G 为有限树，证明 G 存在叶子。'},user('再来一个')]);
  assert.ok(textOf(result.messages).includes('EXERCISE_FORMAT'),'generated-question context preserves the original generation constraints');
  console.log('PASS generic continuation is disambiguated from real exercise context');
 const deletion = await page.evaluate(async()=>{
   newChat();
   const session=getCurrent();
   const originalConfirm=showAppConfirm;
   showAppConfirm=async()=>true;
   try {
     const source={role:'user',text:'求 84 和 30 的最大公约数。REMOVED_SOURCE',manualIsQuestion:true};
     const reference={role:'user',text:'第一题'};
     session.messages=[{role:'user',text:'请记住我的昵称 KEEP_ME'},source,
       {role:'ai',text:'REMOVED_REPLY'},reference,{role:'ai',text:'REMOVED_NAV_REPLY'}];
     ensureSessionMessageIds(session);
     reference.targetQuestionMessageId=source.messageId;
     reference.apiText=buildTargetQuestionApiText(reference.text,source);
     const snapshot=collectCloudSnapshot();
     const controller=new AbortController();
     activeAiRequests.set(sessionBusyKey(session.id),{session,controller,userMessage:reference});
     await deleteChatMessage(session.id,1);
     activeAiRequests.delete(sessionBusyKey(session.id));
     session.messages.push({role:'user',text:'继续'});
     ensureSessionMessageIds(session);
     const merged=mergeCloudSnapshots(collectCloudSnapshot(),snapshot).sessions.sessions.find(item=>item.id===session.id);
     return {visible:session.messages.map(row=>row.text),aborted:controller.signal.aborted,
       current:buildApiMessages(session),merged:buildApiMessages(merged)};
   } finally {showAppConfirm=originalConfirm;}
 });
 assert.equal(deletion.aborted,true);
 assert.ok(deletion.visible.includes('REMOVED_REPLY'));
 for(const rows of [deletion.current,deletion.merged]){
   assert.ok(textOf(rows).includes('KEEP_ME'));
   assert.ok(!textOf(rows).includes('REMOVED_'),JSON.stringify(rows));
 }
 const followupChain = await page.evaluate(async()=>{
    newChat();
    const session=getCurrent();
    const originalConfirm=showAppConfirm;
    showAppConfirm=async()=>true;
    try {
      session.messages=[
        {role:'user',text:'为什么？'},
        {role:'ai',text:'此前的追问回答。KEEP_PREEXISTING_TURN'},
        {role:'user',text:'求 84 和 30 的最大公约数。CHAIN_SOURCE',manualIsQuestion:true},
        {role:'ai',text:'直接回答。ORPHAN_DIRECT_ANSWER'},
        {role:'user',text:'为什么？'},
        {role:'ai',text:'追问回答。ORPHAN_WHY_ANSWER'},
        {role:'user',text:'继续'},
        {role:'ai',text:'继续回答。ORPHAN_CONTINUE_ANSWER'},
        {role:'user',text:'以后所有回复都用中文。KEEP_PREFERENCE'},
        {role:'ai',text:'已记住偏好。PREFERENCE_ACK'},
        {role:'user',text:'请写一封关于课程调研的邮件。KEEP_NEW_TASK'},
        {role:'ai',text:'邮件草稿。KEEP_NEW_TASK_ANSWER'},
        {role:'user',text:'继续'}
      ];
      ensureSessionMessageIds(session);
      const before=collectCloudSnapshot();
      await deleteChatMessage(session.id,2);
      const merged=mergeCloudSnapshots(collectCloudSnapshot(),before).sessions.sessions.find(item=>item.id===session.id);
      return {
        visible:session.messages.map(row=>row.text),
        syncedTargets:merged.messages.slice(0,2).map(row=>row.targetQuestionMessageId || ''),
        priorTargets:session.messages.slice(0,2).map(row=>row.targetQuestionMessageId || ''),
        current:buildApiMessages(session),
        merged:buildApiMessages(merged)
      };
    } finally {showAppConfirm=originalConfirm;}
  });
  assert.deepEqual(followupChain.syncedTargets,['','']);
  assert.deepEqual(followupChain.priorTargets,['',''],'deleting a later task must not taint earlier messages');
  assert.ok(followupChain.visible.some(text=>text?.includes('KEEP_PREEXISTING_TURN')));
  for(const rows of [followupChain.current,followupChain.merged]){
    const content=textOf(rows);
    for(const marker of ['ORPHAN_DIRECT_ANSWER','ORPHAN_WHY_ANSWER','ORPHAN_CONTINUE_ANSWER'])
      assert.ok(!content.includes(marker),marker+' must not survive as context after its source is deleted');
    assert.ok(content.includes('KEEP_PREFERENCE'),'a durable preference after the deleted turn remains available');
    assert.ok(content.includes('KEEP_NEW_TASK'),'a later independent task remains available');
    assert.ok(content.includes('KEEP_NEW_TASK_ANSWER'),'the later task answer remains available');
  }
  for(const marker of ['ORPHAN_DIRECT_ANSWER','ORPHAN_WHY_ANSWER','ORPHAN_CONTINUE_ANSWER'])
    assert.ok(followupChain.visible.some(text=>text?.includes(marker)),marker+' remains visible in the transcript');
  console.log('PASS deleting a task also detaches dependent follow-up chains without losing later tasks or durable preferences');
  console.log('PASS deleted sources, answers and navigation stay out of context after sync');
 } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
