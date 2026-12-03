'use strict';
// Run with Flask available at DMATE_TEST_BASE_URL (default localhost:5001).
// No chat/model request is made: real newChat/renderAll paths use local state.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const base = process.env.DMATE_TEST_BASE_URL || 'http://127.0.0.1:5001';
const homeDraft = 'A draft with ∀ and ∈';
const sessionDraft = 'Session draft ∃y';

async function sample(page, action) {
    return page.evaluate(async action => {
        const capsule = document.querySelector('.center > .input-wrap > .input');
        const mode = document.getElementById('manualQuestionMode');
        const text = document.getElementById('text');
        const panel = document.querySelector('.dmate-symbol-panel');
        const rect = node => {
            const r = node.getBoundingClientRect();
            return {x:r.x, y:r.y, width:r.width, height:r.height};
        };
        const snapshot = () => ({...rect(capsule), mode:rect(mode), time:performance.now()});
        const first = snapshot(), rows = [];
        if (action === 'new') newChat();
        else { currentId = null; renderAll(); }
        const sync = snapshot();
        const syncDraft = text.value, syncCaret = [text.selectionStart,text.selectionEnd];
        await new Promise(resolve => {
            const started = performance.now();
            function tick(timestamp) {
                rows.push({...snapshot(), time:timestamp});
                if (performance.now()-started < 380) requestAnimationFrame(tick);
                else resolve();
            }
            requestAnimationFrame(tick);
        });
        return {first, sync, rows, syncDraft, syncCaret, sameText:text === document.getElementById('text'),
            samePanel:panel === document.querySelector('.dmate-symbol-panel'),
            draft:text.value, caret:[text.selectionStart,text.selectionEnd],
            focused:document.activeElement === text, font:getComputedStyle(text).fontSize,
            scale:visualViewport?.scale || 1,
            moving:document.querySelector('.center').hasAttribute('data-composer-motion'),
            temporary:{width:capsule.style.width, translate:capsule.style.translate, mode:mode.style.translate}};
    }, action);
}

function continuous(result, label, expectedDraft, expectedCaret) {
    for (const key of ['x','y','width','height']) {
        assert.ok(Math.abs(result.sync[key]-result.first[key]) < 2,
            `${label}: synchronous layout switch jumped ${key}`);
    }
    const end = result.rows.at(-1), distance = Math.abs(end.y-result.first.y);
    assert.ok(distance > 120, `${label}: fixture must move between center and bottom`);
    const intermediate = result.rows.filter(r => Math.abs(r.y-result.first.y) > 3 && Math.abs(r.y-end.y) > 3);
    assert.ok(intermediate.length >= 3, `${label}: movement needs several real painted intermediate positions`);
    const direction = Math.sign(end.y-result.first.y);
    for (let i=1; i<result.rows.length; i++) {
        const a=result.rows[i-1], b=result.rows[i];
        assert.ok(direction*(b.y-a.y) >= -2, `${label}: unexpected vertical reversal`);
        if (b.time-a.time < 35) {
            assert.ok(Math.abs(b.y-a.y) <= distance*5*(b.time-a.time)/220+5,
                    `${label}: frame moved faster than easing: ${JSON.stringify({a,b,distance})}`);
        }
    }
    assert.equal(result.sameText, true, label+': textarea replaced');
    assert.equal(result.samePanel, true, label+': symbol panel replaced');
    assert.equal(result.syncDraft, expectedDraft, label+': incorrect conversation draft applied');
    assert.deepEqual(result.syncCaret, expectedCaret, label+': incorrect selection after draft restoration');
    assert.equal(result.draft, expectedDraft, label+': motion changed the conversation draft');
    assert.deepEqual(result.caret, result.syncCaret, label+': motion changed the restored selection');
    assert.equal(result.focused, true, label+': layout stole focus');
    assert.equal(result.font, '16px', label+': input font size changed');
    assert.equal(result.scale, 1, label+': mobile viewport zoom changed');
    assert.equal(result.moving, false, label+': motion did not finish');
    assert.deepEqual(result.temporary, {width:'',translate:'',mode:''}, label+': temporary geometry leaked');
}

async function interrupted(page, desktop) {
    return page.evaluate(async desktop => {
        const box = () => {
            const r=document.querySelector('.center>.input-wrap>.input').getBoundingClientRect();
            return {x:r.x,y:r.y,width:r.width,height:r.height};
        };
        const frames = count => new Promise(resolve => {
            function next() { if (--count <= 0) resolve(); else requestAnimationFrame(next); }
            requestAnimationFrame(next);
        });
        const changes=[];
        currentId=null; renderAll();
        await frames(4);
        const first=box(); newChat(); changes.push([first,box()]);
        if (desktop) document.getElementById('desktopSidebarOpen').click();
        await frames(4);
        const second=box(); currentId=null; renderAll(); changes.push([second,box()]);
        await frames(3);
        const third=box(); newChat(); changes.push([third,box()]);
        if (desktop) document.getElementById('desktopSidebarToggle').click();
        await new Promise(resolve => setTimeout(resolve, 450));
        const final=box();
        return {changes,final,moving:document.querySelector('.center').hasAttribute('data-composer-motion'),
            empty:document.querySelector('.center').classList.contains('chat-empty'),
            style:document.querySelector('.center>.input-wrap>.input').style.cssText,
            font:getComputedStyle(document.getElementById('text')).fontSize};
    }, desktop);
}

async function savedConversationFrames(page) {
    return page.evaluate(async () => {
        const previousSessions = sessions, previousId = currentId;
        const fixture = (id, text) => ({id, name:id, nameSource:'user', createdAt:Date.now(),
            messages:[{role:'user', source:'ocr', ocrIsQuestion:true, text},
                {role:'ai', text:'已保存的回答。'}, {role:'user', text:'给出答案', manualIsQuestion:false}],
            teaching:null, learningQuestion:null, retest:null});
        const short = fixture('motion-saved-short', '这是保存的图片题目。');
        const long = fixture('motion-saved-long', Array.from({length:70}, (_, i) =>
            '第'+i+'行：保留题目的条件和所有聊天内容。').join('\n'));
        sessions = [...sessions, short, long];
        const chat = document.getElementById('chat'), center = chat.closest('.center');
        const capsule = center.querySelector(':scope > .input-wrap > .input');
        const settle = () => new Promise(resolve => setTimeout(resolve, 300));
        const snapshot = () => {
            const chatTop = chat.getBoundingClientRect().top;
            return {users:[...chat.querySelectorAll('.msg.user > .msg-bubble')].map(bubble => {
                const box = bubble.getBoundingClientRect();
                return {right:box.right, y:box.top-chatTop};
            }), right:capsule.getBoundingClientRect().right, scrollTop:chat.scrollTop,
                reserve:center.style.getPropertyValue('--dmate-chat-input-height')};
        };
        const open = async id => {
            document.querySelector('#sessions [data-session-id="'+id+'"] [data-session-name]').click();
            const rows = [];
            await new Promise((resolve, reject) => {
                const requested = performance.now();
                let visibleAt = null;
                function sample() {
                    if (String(currentId) === id && String(lastRenderedChatSessionId) === id) {
                        if (visibleAt === null) visibleAt = performance.now();
                        rows.push(snapshot());
                    }
                    if (visibleAt !== null && performance.now()-visibleAt > 350) resolve();
                    else if (performance.now()-requested > 2000) reject(new Error('Saved conversation did not open'));
                    else requestAnimationFrame(sample);
                }
                sample();
            });
            return rows;
        };
        try {
            currentId = null; renderAll(); await settle();
            const shortFromHome = await open(short.id);
            currentId = null; renderAll(); await settle();
            const longFromHome = await open(long.id);
            const alternate = await open(short.id);
            return {shortFromHome, longFromHome, alternate};
        } finally {
            sessions = previousSessions; currentId = previousId;
            renderAll({skipComposerTransition:true});
        }
    });
}

function stableSavedConversation(rows, label) {
    const last = rows.at(-1);
    assert.equal(last.users.length, 2, label+': OCR and ordinary user bubbles render');
    for (const row of rows) {
        assert.equal(row.reserve, last.reserve, label+': footer reservation changes after first paint');
        assert.ok(Math.abs(row.scrollTop-last.scrollTop) < 1.5, label+': history scroll jumps after opening');
        row.users.forEach((user, i) => {
            assert.ok(Math.abs(user.right-last.right) < 1.5, label+': bubble waits for the composer to align');
            assert.ok(Math.abs(user.y-last.users[i].y) < 1.5, label+': bubble moves inside the transcript');
        });
    }
}

(async () => {
    const browser=await chromium.launch({headless:true,
        executablePath:process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
        ignoreDefaultArgs:['--hide-scrollbars'],
        args:['--no-sandbox']});
    let cases=0;
    try {
        for (const width of [1440,390]) for (const language of ['zh-CN','en']) {
            const context=await browser.newContext({viewport:{width,height:900},
                isMobile:width<500,hasTouch:width<500,serviceWorkers:'block'});
            try {
                const page=await context.newPage(), errors=[];
                page.on('pageerror', error => errors.push(error.message));
                let modelCalls=0;
                await page.route('**/chat', route => { modelCalls++; return route.abort(); });
                await page.goto(base,{waitUntil:'networkidle'});
                await page.waitForFunction(() => window.dmateChatComposer && window.DMateChatComposer.transitionConversation);
                // Restoring an existing conversation on the first render
                // must land at its final layout without playing navigation motion.
                const startup = await page.evaluate(() => {
                    const id = 'composer-startup-motion-fixture';
                    sessions = sessions.filter(session => session.id !== id);
                    sessions.push({id,createdAt:Date.now(),name:'启动布局测试',nameSource:'default',
                        messages:[{role:'user',text:'侧栏信息预载测试'}],teaching:null,learningQuestion:null,retest:null});
                    currentId = id;
                    renderAll({skipComposerTransition:true});
                    const center = document.querySelector('.center');
                    const capsule = center.querySelector(':scope > .input-wrap > .input');
                    const initial = {empty:center.classList.contains('chat-empty'),
                        moving:center.hasAttribute('data-composer-motion'),
                        width:capsule.getBoundingClientRect().width,
                        inlineWidth:capsule.style.getPropertyValue('width'),
                        inlineTranslate:capsule.style.getPropertyValue('translate'),
                        infoVisible:!document.getElementById('conversationInfoSection').hidden,
                        infoAnimating:document.getElementById('conversationInfoSection').hasAttribute('data-info-animating'),
                        infoText:document.getElementById('info').textContent};
                    // Exercise the same snapshot-application path used by initial cloud restore.
                    // That path is intentionally unavailable to an unverified guest.
                    const previousAuth = {authenticated:accountState.authenticated, username:accountState.username};
                    accountState.authenticated = true;
                    accountState.username = 'composer-startup-fixture';
                    let restored = false;
                    try {
                        restored = applyCloudSnapshot({
                            sessions:{sessions:[],currentId:null,deletedSessionIds:{}}
                        }, {selectionId:null,skipComposerTransition:true});
                    } finally {
                        accountState.authenticated = previousAuth.authenticated;
                        accountState.username = previousAuth.username;
                    }
                    const home = {empty:center.classList.contains('chat-empty'),
                        moving:center.hasAttribute('data-composer-motion'),
                        width:capsule.getBoundingClientRect().width,
                        inlineWidth:capsule.style.getPropertyValue('width'),
                        inlineTranslate:capsule.style.getPropertyValue('translate'),
                        infoVisible:!document.getElementById('conversationInfoSection').hidden,
                        infoAnimating:document.getElementById('conversationInfoSection').hasAttribute('data-info-animating')};
                    const deferredStyles = [...document.querySelectorAll('link[rel="stylesheet"]')]
                        .filter(link => link.getAttribute('media') === 'print' || link.hasAttribute('onload'))
                        .map(link => link.getAttribute('href'));
                    return {initial,home,restored,deferredStyles};
                });
                assert.equal(startup.initial.empty,false,'startup fixture must restore an active conversation');
                assert.equal(startup.initial.moving,false,'initial conversation restore must not animate');
                assert.ok(startup.initial.width > 0,'startup composer must have its final measurable width');
                assert.equal(startup.initial.inlineWidth,'','startup must not leave temporary width styles');
                assert.equal(startup.initial.inlineTranslate,'','startup must not leave temporary translation');
                assert.equal(startup.initial.infoVisible,true,'initial conversation info must be ready before opening the tools panel');
                assert.equal(startup.initial.infoAnimating,false,'initial conversation info must not animate during startup');
                assert.match(startup.initial.infoText,/消息数：1/,'initial conversation info must be populated synchronously');
                assert.equal(startup.restored,true,'initial cloud snapshot must apply successfully');
                assert.equal(startup.home.empty,true,'initial account reconciliation must return to the home composer');
                assert.equal(startup.home.moving,false,'initial account reconciliation must not animate or flash the composer');
                assert.ok(startup.home.width > 0,'home composer must have its final measurable width');
                assert.equal(startup.home.inlineWidth,'','home composer must not retain temporary width styles');
                assert.equal(startup.home.inlineTranslate,'','home composer must not retain temporary translation');
                assert.equal(startup.home.infoVisible,false,'cloud restore must hide stale conversation info immediately');
                assert.equal(startup.home.infoAnimating,false,'cloud restore must not animate stale info into view');
                assert.deepEqual(startup.deferredStyles,[],'interactive workspace styles must be ready at startup, not deferred');
                const sidebar = await page.evaluate(() => {
                    const before = performance.getEntriesByType('resource').length;
                    const layout = document.querySelector('body > .layout');
                    const panel = document.getElementById('conversationSidebar');
                    const layoutDuration = getComputedStyle(layout).transitionDuration;
                    const panelTransition = getComputedStyle(panel).transitionProperty;
                    let opened, closed, toolsOpened, toolsClosed;
                    if (matchMedia('(min-width:1101px)').matches) {
                        document.getElementById('desktopSidebarOpen').click();
                        opened = document.documentElement.dataset.desktopSidebar === 'expanded';
                        document.getElementById('desktopSidebarToggle').click();
                        closed = document.documentElement.dataset.desktopSidebar === 'collapsed';
                        document.getElementById('desktopToolsBtn').click();
                        toolsOpened = document.body.classList.contains('desktop-tools-open');
                        document.getElementById('desktopToolsBtn').click();
                        toolsClosed = !document.body.classList.contains('desktop-tools-open');
                    } else {
                        document.getElementById('mobileNavBtn').click();
                        opened = document.body.classList.contains('mobile-left-open');
                        document.getElementById('mobileNavClose').click();
                        closed = !document.body.classList.contains('mobile-left-open');
                        document.getElementById('mobileToolsBtn').click();
                        toolsOpened = document.body.classList.contains('mobile-tools-open');
                        document.getElementById('mobileToolsClose').click();
                        toolsClosed = !document.body.classList.contains('mobile-tools-open');
                    }
                    return {opened,closed,toolsOpened,toolsClosed,layoutDuration,panelTransition,
                        resourcesAdded:performance.getEntriesByType('resource').length-before};
                });
                assert.equal(sidebar.opened,true,'conversation sidebar must open immediately');
                assert.equal(sidebar.closed,true,'conversation sidebar must close immediately');
                assert.equal(sidebar.toolsOpened,true,'learning tools panel must open immediately');
                assert.equal(sidebar.toolsClosed,true,'learning tools panel must close immediately');
                assert.equal(sidebar.resourcesAdded,0,'opening a sidebar must not fetch or lazy-load assets');
                if (width>1100) {
                    assert.ok(sidebar.layoutDuration.split(',').some(value => parseFloat(value)>0),
                        'desktop chat grid must resize continuously with the sidebar');
                    assert.ok(sidebar.panelTransition.includes('opacity') && sidebar.panelTransition.includes('padding'),
                        'desktop sidebar padding and opacity must follow the animated grid');
                }
                await page.waitForFunction(() => !document.querySelector('.center').hasAttribute('data-composer-motion'));
                const saved = await savedConversationFrames(page);
                for (const [name, rows] of Object.entries(saved)) {
                    stableSavedConversation(rows, `${width}/${language}/${name}`); cases++;
                }
                await page.evaluate(({language,homeDraft}) => {
                    window.DMateI18n.setLanguage(language,false);
                    currentId=null; renderAll();
                    const t=document.getElementById('text');
                    t.value=homeDraft;t.dispatchEvent(new Event('input',{bubbles:true}));
                    document.querySelector('.dmate-symbol-keyboard').click();
                    t.focus({preventScroll:true}); t.setSelectionRange(2,7);
                },{language,homeDraft});
                await page.waitForFunction(() => !document.querySelector('.center').hasAttribute('data-composer-motion'));
                if (width<500) {
                    const geometry=await page.evaluate(() => {
                        const t=document.getElementById('text'), capsule=t.closest('.input');
                        const before=capsule.getBoundingClientRect();
                        document.body.classList.add('mobile-keyboard-open');
                        const after=capsule.getBoundingClientRect();
                        return {before:[before.width,before.height],after:[after.width,after.height]};
                    });
                    assert.deepEqual(geometry.before,geometry.after,'keyboard class changed capsule size');
                }
                // Conversation changes restore their own drafts; the motion
                // must preserve that restored state throughout its frames.
                // Both drafts fit one line, keeping resizing out of this fixture.
                continuous(await sample(page,'new'), `${width}/${language}/new`, '', [0,0]);cases++;
                const sessionId = await page.evaluate(sessionDraft => {
                    const t=document.getElementById('text');
                    t.value=sessionDraft;t.dispatchEvent(new Event('input',{bubbles:true}));
                    t.setSelectionRange(3,9);
                    return currentId;
                },sessionDraft);
                continuous(await sample(page,'home'), `${width}/${language}/home`, homeDraft,
                    [homeDraft.length,homeDraft.length]);cases++;
                assert.equal(await page.evaluate(id => getConversationComposerDraft(id).text,sessionId),sessionDraft,
                    'Returning home must retain the other conversation\'s independent draft');
                const rapid=await interrupted(page,width>1100);
                for (const [before,after] of rapid.changes) for (const key of ['x','y','width','height']) {
                    assert.ok(Math.abs(before[key]-after[key])<2, `interrupted ${width}/${language} jumped ${key}`);
                }
                assert.equal(rapid.moving,false);assert.equal(rapid.empty,false);
                assert.equal(rapid.font,'16px');
                assert.ok(!rapid.style.includes('translate')&&!rapid.style.includes('width'), 'interruption left styles');
                assert.ok(rapid.final.y>600);cases++;
                assert.equal(modelCalls,0);assert.deepEqual(errors,[]);
                await page.emulateMedia({reducedMotion:'reduce'});
                const reduced=await page.evaluate(() => {
                    currentId=null;renderAll();const home=document.querySelector('.input').getBoundingClientRect().y;
                    newChat();return {home,bottom:document.querySelector('.input').getBoundingClientRect().y,
                        moving:document.querySelector('.center').hasAttribute('data-composer-motion')};
                });
                assert.equal(reduced.moving,false);assert.ok(reduced.bottom-reduced.home>120);cases++;
                console.log(`PASS ${width}px ${language}: bidirectional frames, interruption/sidebar, reduced motion; independent drafts and restored caret/DOM preserved`);
            } finally { await context.close(); }
        }
    } finally { await browser.close(); }
    console.log(`${cases} composer motion cases passed; no model requests.`);
})().catch(error => {console.error(error);process.exitCode=1;});
