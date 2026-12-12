/* Regression: Mac Safari, desktop Chromium, iPad and Split View. */
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium,webkit}=require('playwright');
const root=path.resolve(__dirname,'..');
const style=fs.readFileSync(path.join(root,'static/chat-composer.css'),'utf8');
const source=fs.readFileSync(path.join(root,'static/chat-composer.js'),'utf8');
const uiSources=['language-catalog.js','language-knowledge.js','language.js','ui-tooltip.js']
 .map(name=>fs.readFileSync(path.join(root,'static',name),'utf8'));
const tooltipStyle=fs.readFileSync(path.join(root,'static/ui-tooltip.css'),'utf8');
const mathliveDir=path.dirname(require.resolve('mathlive'));
async function provideMathLive(page) {
 await page.route('https://dmate.test/static/vendor/mathlive/**',async route=>{
  const name=new URL(route.request().url()).pathname.split('/static/vendor/mathlive/')[1];
  const file=path.join(mathliveDir,name);
  if(!fs.existsSync(file)) { await route.fulfill({status:404}); return; }
  await route.fulfill({path:file,headers:{'Access-Control-Allow-Origin':'*'}});
 });
}

// Independent UI/Unicode oracle: do not obtain expected translations or values
// from the implementation under test. Duplicate glyphs have category meanings.
const symbols=[
 {id:'logic',zh:'逻辑',en:'Logic',items:[
 ['¬','逻辑非','Negation'],['∧','合取','Conjunction'],['∨','析取','Disjunction'],
 ['⊕','异或','Exclusive or'],['→','条件联结词','Conditional connective'],['↔','双条件联结词','Biconditional connective'],
 ['⇒','推出（元语言）','Metalogical implication'],['⇔','等价（元语言）','Metalogical equivalence'],
 ['∀','全称量词','Universal quantifier'],['∃','存在量词','Existential quantifier'],
 ['∄','不存在量词','There does not exist'],['⊤','真值常量（真）','Truth constant (true)'],
 ['⊥','真值常量（假）','Truth constant (false)'],['⊢','语法可证','Syntactic derivability'],
 ['⊬','语法不可证','Not provable'],['⊨','语义蕴含','Semantic entailment'],
 ['⊭','不语义蕴含','Does not entail'],['∴','所以','Therefore'],['∵','因为','Because']
 ]},
 {id:'sets',zh:'集合',en:'Sets',items:[
 ['∈','属于','Element of'],['∉','不属于','Not an element of'],
 ['∋','包含元素','Contains as an element'],['∌','不包含元素','Does not contain as an element'],
 ['⊆','子集或等于','Subset or equal'],['⊊','真子集','Proper subset'],
 ['⊇','超集或等于','Superset or equal'],['⊋','真超集','Proper superset'],
 ['∅','空集','Empty set'],
 ['∖','集合差','Set difference'],['𝒫','幂集','Power Set'],
 ['×','笛卡尔积','Cartesian Product'],['∁','补集','Complement'],
 ['⊄','非子集','Not a subset'],['⊈','既非子集也不等于','Neither a subset nor equal'],
 ['⊅','非超集','Not a superset'],['⊉','既非超集也不等于','Neither a superset nor equal']
 ]},
 {id:'relations',zh:'关系',en:'Relations',items:[
 ['≠','不等于','Not equal'],['≡','恒等／同余','Identical / congruent'],
 ['≢','不恒等','Not identical'],['≈','约等于','Approximately equal'],
 ['≉','不约等于','Not approximately equal'],['∼','等价关系','Equivalence Relations'],
 ['≃','渐近等于','Asymptotically equal to'],['≤','小于等于','Less than or equal'],
 ['≥','大于等于','Greater than or equal'],['≪','远小于','Much less than'],
 ['≫','远大于','Much greater than'],['∝','正比于','Proportional to'],
 ['∥','平行','Parallel'],['⟂','垂直','Perpendicular'],
 ['∘','关系复合','Relation composition'],['≺','先于','Precedes'],
 ['≼','先于或等于','Precedes or equal to'],
 ]},
 {id:'number',zh:'数论',en:'Number Theory',items:[
 ['ℕ','自然数集','Natural numbers'],['ℤ','整数集','Integers'],
 ['ℚ','有理数集','Rational numbers'],['ℝ','实数集','Real numbers'],
 ['ℂ','复数集','Complex numbers'],['∣','整除','Divides'],
 ['∤','不整除','Does not divide'],
 ['∞','无穷大','Infinity'],['⌊','向下取整左括号','Left floor bracket'],
 ['⌋','向下取整右括号','Right floor bracket'],['⌈','向上取整左括号','Left ceiling bracket'],
 ['⌉','向上取整右括号','Right ceiling bracket']
 ]},
 {id:'greek',zh:'希腊',en:'Greek',items:[
 ['α','小写阿尔法','Lowercase alpha'],['β','小写贝塔','Lowercase beta'],
 ['γ','小写伽马','Lowercase gamma'],['δ','小写德尔塔','Lowercase delta'],
 ['ε','小写艾普西龙','Lowercase epsilon'],['ζ','小写泽塔','Lowercase zeta'],
 ['η','小写伊塔','Lowercase eta'],['θ','小写西塔','Lowercase theta'],
 ['ι','小写约塔','Lowercase iota'],['κ','小写卡帕','Lowercase kappa'],
 ['λ','小写拉姆达','Lowercase lambda'],['μ','小写缪','Lowercase mu'],
 ['ν','小写纽','Lowercase nu'],['ξ','小写克西','Lowercase xi'],
 ['ο','小写欧米克戎','Lowercase omicron'],['π','小写派','Lowercase pi'],
 ['ρ','小写柔','Lowercase rho'],['σ','小写西格马','Lowercase sigma'],
 ['τ','小写陶','Lowercase tau'],['υ','小写宇普西龙','Lowercase upsilon'],
 ['φ','小写斐','Lowercase phi'],['χ','小写希','Lowercase chi'],
 ['ψ','小写普西','Lowercase psi'],['ω','小写欧米伽','Lowercase omega'],
 ['Α','大写阿尔法','Uppercase Alpha'],['Β','大写贝塔','Uppercase Beta'],
 ['Γ','大写伽马','Uppercase Gamma'],['Δ','大写德尔塔','Uppercase Delta'],
 ['Ε','大写艾普西龙','Uppercase Epsilon'],['Ζ','大写泽塔','Uppercase Zeta'],
 ['Η','大写伊塔','Uppercase Eta'],['Θ','大写西塔','Uppercase Theta'],
 ['Ι','大写约塔','Uppercase Iota'],['Κ','大写卡帕','Uppercase Kappa'],
 ['Λ','大写拉姆达','Uppercase Lambda'],['Μ','大写缪','Uppercase Mu'],
 ['Ν','大写纽','Uppercase Nu'],['Ξ','大写克西','Uppercase Xi'],
 ['Ο','大写欧米克戎','Uppercase Omicron'],
 ['Ρ','大写柔','Uppercase Rho'],
 ['Τ','大写陶','Uppercase Tau'],['Υ','大写宇普西龙','Uppercase Upsilon'],
 ['Φ','大写斐','Uppercase Phi'],['Χ','大写希','Uppercase Chi'],
 ['Ψ','大写普西','Uppercase Psi'],['Ω','大写欧米伽','Uppercase Omega'],

 ]},
 {id:'custom',zh:'自定义',en:'Custom',items:[]},
];
const symbolCount = symbols.reduce((n,group)=>n+group.items.length,0);
const base=[
'html,body{width:100%;height:100%;margin:0;overflow:hidden}',
'body[data-appearance-theme="dark"]{--text-primary:#ececec;--text-secondary:#c7c7c7;--text-muted:#9a9a9a;--text-strong:#f4f4f4;--surface-1:#171717;--surface-2:#242424;--surface-3:#313131;--border-strong:#3a3a3a;--accent:#3b82f6;--accent-bg:#26394c;background:#101010;color:#ececec}',
'.layout{position:relative;overflow:hidden;height:100dvh;transform:translateZ(0)}',
'.center{position:relative;height:100%;overflow:hidden;transform:translateZ(0);display:flex;align-items:center;justify-content:center}',
'.center.chat-empty>.input-wrap:not([hidden]){position:absolute;inset:50% 24px auto 24px;max-width:760px;margin:auto;transform:translateY(-50%)}',
'.input-wrap{box-sizing:border-box;position:relative;width:100%;padding:0}',
'.input{position:relative;box-sizing:border-box;display:flex;align-items:center;width:100%;min-height:58px;padding:8px;border-radius:29px;background:var(--surface-2)}',
'.manual-question-composer{box-sizing:border-box;position:relative;flex:1 1 0;width:0;height:42px}',
'#text{box-sizing:border-box;width:100%;height:42px;min-height:42px;max-height:42px;border:0;background:transparent;color:inherit;font:16px/24px system-ui;padding:9px 45px 9px 10px}',
'.mobile-topbar{display:none}',
'#outside{position:fixed;top:90px;left:10px;z-index:2}',
'#sessions{display:none}',
'@media(max-width:1100px){.mobile-topbar{display:block;position:absolute;top:0;left:0;right:0;height:56px;background:var(--surface-1);z-index:70}.center.chat-empty>.input-wrap:not([hidden]){left:12px;right:12px}}'
].join('\n');
const fixture='<!doctype html><html lang="zh-CN"><head><base href="https://dmate.test/"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>'
+base+'</style><style>'+style+'</style></head><body data-appearance-theme="dark"><div class="layout">'
+'<div class="mobile-topbar">DMate</div><div class="center chat-empty"><div class="input-wrap">'
+'<div class="manual-question-mode interaction-mode-switch" data-mode="chat"><button>Chat</button><button>Solve</button></div>'
+'<div class="input"><div class="manual-question-composer"><textarea id="text" placeholder="询问DMate"></textarea></div></div>'
+'</div></div></div><div id="sessions"><div class="session active">新对话</div></div>'
+'<button id="outside" type="button">outside</button></body></html>';
const sizes=[
{name:'Mac desktop',width:1440,height:900,compact:false},
{name:'Mac small window',width:1200,height:700,compact:false},
{name:'iPad landscape',width:1024,height:768,compact:true},
{name:'iPad portrait',width:820,height:1180,compact:true},
{name:'iPad split view',width:620,height:820,compact:true},
{name:'phone',width:390,height:844,compact:true}
];
async function verifyFormulaEditor(page,size){
  const customKey=id=>page.locator('[data-math-template="'+id+'"]');
  // The underlying textarea remains the send/draft model, but only the
  // real MathLive editor is visible once a formula is inserted.
  await page.locator('#text').evaluate(input=>{
   input.value='证明 A';input.setSelectionRange(4,4);
   input.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await page.waitForFunction(()=>Boolean(customElements.get('math-field')));
  await customKey('both').click();
  const draft=page.locator('.dmate-math-draft');
  const formula=draft.locator('math-field');
  await formula.waitFor();
  assert.equal(await formula.evaluate(el=>el.hasFocus()),true,
   'A newly inserted custom structure must receive keyboard focus, including on touch devices');
  assert.equal(await page.locator('#text').isVisible(),false);
  assert.equal(await formula.evaluate(el=>typeof el.insert),'function');
  assert.equal(await formula.evaluate(el=>el.mathVirtualKeyboardPolicy),'manual');
  assert.deepEqual(await formula.evaluate(el=>({
   fontSize:getComputedStyle(el).fontSize,
   textSize:getComputedStyle(el.parentElement.querySelector('.dmate-draft-text')).fontSize,
   verticalAlign:getComputedStyle(el).verticalAlign
  })),{fontSize:'16px',textSize:'16px',verticalAlign:'baseline'},'Inline formulas must use ordinary text size and baseline alignment');
  assert.deepEqual(await formula.evaluate(el=>({
   background:getComputedStyle(el).getPropertyValue('--selection-background-color').trim(),
   foreground:getComputedStyle(el).getPropertyValue('--selection-color').trim(),
   internalBackground:getComputedStyle(el).getPropertyValue('--_selection-background-color').trim(),
   internalForeground:getComputedStyle(el).getPropertyValue('--_selection-color').trim()
  })),{background:'#053ca9',foreground:'#fff',internalBackground:'#053ca9',internalForeground:'#fff'},'MathLive internal selection must use the rendered-text selection blue');
  assert.equal(await formula.evaluate(el=>el.shadowRoot.querySelector('[part~="keyboard-sink"]')?.getAttribute('inputmode')),'text','OS keyboard must be enabled for the MathLive sink');
  await formula.click();
  assert.equal(await formula.evaluate(el=>el.hasFocus()),true,'Tapping a formula placeholder must focus its real editor');
  await formula.evaluate(el=>el.executeCommand('moveToNextPlaceholder'));
  await page.waitForFunction(()=>{
   const field=document.querySelector('.dmate-draft-formula');
   return field?.shadowRoot?.activeElement?.matches('[part~="keyboard-sink"]');
  },null,{timeout:3000});
  await page.keyboard.type('7');
  assert.match(await formula.evaluate(el=>el.getValue('latex')),/7/,'Physical/OS keyboard input must reach the selected formula');
  assert.equal(await formula.evaluate(el=>Boolean(window.mathVirtualKeyboard?.visible)),false,'No competing MathLive keyboard may open');
  assert.equal(await draft.locator('.dmate-draft-text').first().textContent(),'证明 ');
  const editedCombinedLatex=await formula.evaluate(el=>el.getValue('latex'));
  assert.ok(editedCombinedLatex.includes('A_') && editedCombinedLatex.includes('^') && editedCombinedLatex.includes('7'),'Combined subscript/superscript template must retain both slots and accept keyboard input');
  if(size.compact){
   await page.evaluate(()=>document.body.classList.add('mobile-keyboard-open'));
   await page.setViewportSize({width:size.width,height:Math.max(300,Math.floor(size.height*.55))});
   const bounds=await page.locator('.input').boundingBox();
   assert.ok(bounds && bounds.y>=0 && bounds.y+bounds.height<=Math.max(300,Math.floor(size.height*.55))+1,'Composer must stay visible above the OS keyboard');
   await page.setViewportSize({width:size.width,height:size.height});
   await page.evaluate(()=>document.body.classList.remove('mobile-keyboard-open'));
  }
  await formula.evaluate(el=>{
   el.value='A^{n+1}';
   el.dispatchEvent(new Event('input',{bubbles:true}));
  });
  assert.match(await page.locator('#text').inputValue(),/^证明 \$A\^\{n\+1\}\$/);
  // Replace the formula in the actual MathLive field, not in an exposed source editor.
  await formula.evaluate(el=>{
   el.value='\\frac{a}{b}';
   el.dispatchEvent(new Event('input',{bubbles:true}));
  });
  assert.match(await page.locator('#text').inputValue(),/\\frac\{a\}\{b\}/);
  // Type ordinary prose after an inline formula using the actual visible editor.
  const tail=draft.locator('.dmate-draft-text').last();
  await tail.click();
  await page.keyboard.type(' next');
  assert.ok((await page.locator('#text').inputValue()).endsWith(' next'),'Plain typing after a formula must update the message');
  await tail.evaluate(el=>{
   el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
   el.textContent=' next 中文';
   el.dispatchEvent(new Event('input',{bubbles:true}));
   el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'中文'}));
  });
  assert.ok((await page.locator('#text').inputValue()).endsWith(' next 中文'),'IME text must be serialized after a formula');
  await tail.click();
  await customKey('root').click();
  assert.equal(await draft.locator('math-field').count(),2,'A new structure must create a second formula in the draft');
  assert.match(await draft.locator('math-field').last().evaluate(el=>el.getValue('latex')),/sqrt/);
  // Existing draft fractions remain editable even without a picker button.
  const nestedFormula=draft.locator('math-field').last();
  await nestedFormula.evaluate(el=>{
   el.value='\\sqrt{\\frac{abc}{def}}';
   el.focus();
  });
  const caretAfter=atom=>nestedFormula.evaluate((el,atom)=>{
   for(let offset=1;offset<=el.lastOffset;offset++){
    if(el.getValue(offset-1,offset,'latex')===atom){
     el.position=offset;
     return;
    }
   }
   throw new Error('MathLive atom not found: '+atom);
  },atom);
  await caretAfter('b');
  await page.keyboard.press('Backspace');
  assert.equal(await nestedFormula.evaluate(el=>el.getValue('latex')),'\\sqrt{\\frac{ac}{def}}');
  await caretAfter('e');
  await nestedFormula.evaluate(el=>{
   const sink=el.shadowRoot.querySelector('[part~="keyboard-sink"]');
   sink.dispatchEvent(new InputEvent('beforeinput',{inputType:'deleteContentBackward',bubbles:true,cancelable:true}));
  });
  assert.equal(await nestedFormula.evaluate(el=>el.getValue('latex')),'\\sqrt{\\frac{ac}{df}}');
  assert.equal(await draft.locator('math-field').count(),2);

  // From neighboring prose, Backspace enters the fraction before erasing it.
  await nestedFormula.evaluate(el=>{
   el.value='\\frac{12}{34}';
   el.dispatchEvent(new Event('input',{bubbles:true}));
   const tail=el.nextElementSibling;
   tail.focus();
   const range=document.createRange();
   range.selectNodeContents(tail);
   range.collapse(true);
   document.getSelection().removeAllRanges();
   document.getSelection().addRange(range);
  });
  await page.keyboard.press('Backspace');
  assert.equal(await nestedFormula.evaluate(el=>el.getValue('latex')),'\\frac{12}{34}');
  assert.equal(await nestedFormula.evaluate(el=>el.shadowRoot.activeElement?.matches('[part~="keyboard-sink"]')),true);
  await page.keyboard.press('Backspace');
  assert.equal(await nestedFormula.evaluate(el=>el.getValue('latex')),'\\frac{12}{3}');
  await page.keyboard.press('Backspace');
  assert.equal(await nestedFormula.evaluate(el=>el.getValue('latex')),'\\frac{12}{}');
  await page.keyboard.press('Backspace');
  assert.equal(await nestedFormula.evaluate(el=>el.getValue('latex')),'12');
  assert.equal(await draft.locator('math-field').count(),2);

  // Commit raw English from the IME into a selected fraction placeholder.
  const prepareIme = ()=>nestedFormula.evaluate(el=>{
   el.value='\\frac{7}{\\placeholder{}}';
   el.focus();
   el.position=0;
   el.executeCommand('moveToNextPlaceholder');
  });
  for(const [text,lateEnter] of [['ab',false],['pi',true]]){
   await prepareIme();
   await page.keyboard.type(text);
   const expected=await nestedFormula.evaluate(el=>({latex:el.getValue('latex'),selection:el.selection}));
   await prepareIme();
   const committed=await nestedFormula.evaluate((el,{text,lateEnter})=>{
    const sink=el.shadowRoot.querySelector('[part~="keyboard-sink"]');
    const composition=(type,data)=>sink.dispatchEvent(new CompositionEvent(type,{data,bubbles:true,composed:true}));
    const confirm=()=>{
     const enter=new KeyboardEvent('keydown',{
      key:'Enter',code:'Enter',isComposing:!lateEnter,bubbles:true,composed:true,cancelable:true
     });
     if(lateEnter) Object.defineProperty(enter,'keyCode',{value:229});
     return sink.dispatchEvent(enter);
    };
    let lineBreaks=0;
    const record=event=>{if(event.inputType==='insertLineBreak') lineBreaks++;};
    el.addEventListener('beforeinput',record);
    composition('compositionstart','');
    composition('compositionupdate',text);
    const blocked=!window.testComposer.canSubmit();
    const earlyDefault=lateEnter || confirm();
    composition('compositionend',text);
    if(lateEnter) confirm();
    sink.dispatchEvent(new InputEvent('input',{
     data:text,inputType:lateEnter?'insertText':'insertCompositionText',bubbles:true,composed:true
    }));
    el.removeEventListener('beforeinput',record);
    return {
     latex:el.getValue('latex'),selection:el.selection,sends:window.testSends,
     focused:el.hasFocus(),blocked,earlyDefault,lineBreaks
    };
   },{text,lateEnter});
   assert.deepEqual(committed,{...expected,sends:0,focused:true,blocked:true,earlyDefault:true,lineBreaks:0},
    'Confirming English with an IME must match hardware typing in the active fraction slot');
   assert.match(expected.latex,/^\\frac\{7\}/);
   const serialized=await page.locator('#text').inputValue();
   assert.ok(serialized.includes('$'+expected.latex+'$'),
    'The committed formula must be saved alongside the prose: '+serialized);
  }
  // Each template accepts typing in all of its slots.
  const editableTemplates=[
   ['overline',1,'overline'],['root',2,'sqrt'],
   ['vector',1,'overrightarrow'],['hat',1,'overset'],['sum',3,'sum'],['product',3,'prod'],
   ['binomial',2,'binom'],['both',3,'_'],
   ['indexed-union',3,'bigcup'],['indexed-intersection',3,'bigcap']
  ];
  for(const [id,slots,structure] of editableTemplates){
   await page.locator('#text').evaluate(input=>{input.value='';input.dispatchEvent(new Event('input',{bubbles:true}));});
   await customKey(id).click();
   const field=draft.locator('math-field').last();
   await field.waitFor();
   assert.equal(await field.evaluate(el=>el.hasFocus()),true,id+': newly inserted structure must own keyboard focus');
   if(id==='overline'){
    const geometry=await field.evaluate(async el=>{
     await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
     const line=el.shadowRoot.querySelector('.overline-line');
     const content=line.closest('.ML__content');
     const slot=[...el.shadowRoot.querySelectorAll('[part~="content"] span')]
      .find(node=>node.children.length===0 && /^[▢□]$/.test(node.textContent.trim()));
     if(!slot)throw new Error('The editable square is missing from the overline');
     const rect=line.getBoundingClientRect(),clip=content.getBoundingClientRect();
     const style=getComputedStyle(line);
     return {
      x:rect.x,y:rect.y,width:rect.width,
      clipTop:clip.top,clipBottom:clip.bottom,
      slotTop:slot.getBoundingClientRect().top,
      border:parseFloat(style.borderTopWidth),
      outline:[getComputedStyle(line,'::before').display,getComputedStyle(line,'::after').display]
     };
    });
    assert.ok(geometry.width>0,'The overline must span the editable slot');
    assert.ok(geometry.y>=geometry.clipTop && geometry.y+geometry.border<=geometry.clipBottom,
     'The painted stroke must remain inside the visible formula area');
    assert.ok(geometry.slotTop-geometry.y-geometry.border>=2,
     'The stroke and the editable slot must have a visible gap');
    assert.deepEqual(geometry.outline,['none','none'],'Default duplicate strokes must be hidden');
    const image=await page.screenshot({scale:'css',caret:'hide',clip:{
     x:Math.floor(geometry.x),y:Math.floor(geometry.y)-1,
     width:Math.ceil(geometry.width),height:4
    }});
    const painted=await page.evaluate(async encoded=>{
     const image=new Image();image.src='data:image/png;base64,'+encoded;await image.decode();
     const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
     const context=canvas.getContext('2d');context.drawImage(image,0,0);
     const pixels=context.getImageData(0,0,canvas.width,canvas.height).data;
     let rows=0;
     for(let y=0;y<canvas.height;y++){
      let light=0,total=0;
      for(let x=Math.ceil(canvas.width*.2);x<Math.floor(canvas.width*.8);x++){
       const i=(y*canvas.width+x)*4;
       if(pixels[i]>130 && pixels[i+1]>130 && pixels[i+2]>130)light++;
       total++;
      }
      if(total>0 && light/total>.7)rows++;
     }
     return rows;
    },image.toString('base64'));
    assert.ok(painted>=1 && painted<=2,'A single horizontal stroke must actually appear in the screenshot');
   }
   const accent = id==='vector' ? field.locator('[part~="content"] svg').first()
    : id==='hat' ? field.locator('[part~="content"]').getByText('∧',{exact:true}) : null;
   if(accent){
    await accent.waitFor();
    // Move off the slot first so this exercises pointer selection, not auto-selection.
    await field.evaluate(el=>{el.position=el.lastOffset;});
    const placeholder=field.locator('[part~="content"]').getByText(/^[▢□]$/);
    if(size.compact){
     // Wait for MathLive to paint the collapsed selection before hit-testing the slot.
     await field.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
     const slot=await placeholder.boundingBox();
     assert.ok(slot,id+': the slot must have a touch target');
     await page.touchscreen.tap(slot.x+slot.width/2,slot.y+slot.height/2);
    } else await placeholder.click();
   }
   for(let slot=0;slot<slots;slot++){
    if(slot>0) await field.evaluate(el=>el.executeCommand('moveToNextPlaceholder'));
    await page.keyboard.type(String.fromCharCode(97+slot));
   }
   const latex=await field.evaluate(el=>el.getValue('latex'));
   if(accent){
    const filled = id==='vector' ? /^\\overrightarrow\{a\}$/ : /^\\overset\{\\wedge\s*\}\{a\}$/;
    assert.match(latex,filled,id+': typing after a tap must fill the slot under the accent');
    await accent.waitFor();
   }
   assert.ok(latex.toLowerCase().includes(structure.toLowerCase()),id+': structure disappeared after typing');
   for(let slot=0;slot<slots;slot++){
    assert.ok(latex.includes(String.fromCharCode(97+slot)),id+': input in slot '+(slot+1)+' was lost');
   }
   assert.equal(await draft.locator('math-field').count(),1,id+': typing must not replace the formula with plain text');
   assert.equal(await field.evaluate(el=>el.hasFocus()),true,id+': formula must retain focus while editing');
  }
  const nativeInput=page.locator('#text');
  await nativeInput.evaluate(el=>{el.value='$x$';el.dispatchEvent(new Event('input',{bubbles:true}));});
  await draft.locator('math-field').evaluate(el=>{
   el.position=el.lastOffset;
   el.shadowRoot.querySelector('[part~="keyboard-sink"]').focus();
  });
  await page.keyboard.press('Backspace');
  await draft.waitFor({state:'detached'});
  await nativeInput.waitFor();
  assert.equal(await nativeInput.inputValue(),'');
  assert.equal(await nativeInput.getAttribute('aria-hidden'),null);
  assert.equal(await nativeInput.evaluate(el=>el===document.activeElement && el.selectionStart===0),true);
  await page.keyboard.type('normal text');
  assert.equal(await nativeInput.inputValue(),'normal text','Native input must work again after clearing formulas');
}

async function verify(browser,engine,size){
 const context=await browser.newContext({
   viewport:{width:size.width,height:size.height},
   hasTouch:size.compact,isMobile:size.compact
 });
 try {
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>{
   // WebKit reports this benign ResizeObserver scheduling warning when MathLive
   // adjusts inline formula metrics; it is not an uncaught application exception.
   if(error.message==='ResizeObserver loop completed with undelivered notifications.') return;
   errors.push(error.message);
  });
  await provideMathLive(page);
  await page.setContent(fixture);
  await page.addScriptTag({content:source});
  const geometry=()=>page.evaluate(()=>{
    const rect=selector=>{
      const {x,y,width,height}=document.querySelector(selector).getBoundingClientRect();
      return {x,y,width,height};
    };
    return {input:rect('.input'),text:rect('#text'),mode:rect('.manual-question-mode')};
  });
  await page.evaluate(()=>{
    window.testSends=0;
    window.testComposer=window.DMateChatComposer.mount({
     input:document.getElementById('text'),onSend:()=>{window.testSends++;}
    });
   });
  const unfocused=await geometry();
  await page.locator('#text').focus();
  const focused=await geometry();
  assert.deepEqual(focused.input,unfocused.input,engine+'/'+size.name+': focus moved or resized the capsule');
  assert.deepEqual(focused.text,unfocused.text,engine+'/'+size.name+': focus moved or resized the textarea');
  if(size.compact){
    assert.equal(focused.mode.x,focused.input.x,engine+'/'+size.name+': initial mode switch must align left');
    await page.evaluate(()=>document.body.classList.add('mobile-keyboard-open'));
    const keyboardInput=(await geometry()).input;
    assert.equal(keyboardInput.x,focused.input.x,engine+'/'+size.name+': keyboard must not shift capsule horizontally');
    assert.equal(keyboardInput.width,focused.input.width,engine+'/'+size.name+': keyboard must preserve capsule width');
    assert.ok(keyboardInput.y>=focused.input.y,engine+'/'+size.name+': keyboard should dock the capsule toward the bottom');
    assert.ok(keyboardInput.y+keyboardInput.height<=size.height,engine+'/'+size.name+': capsule must remain inside the visible viewport');
    await page.evaluate(()=>{
      document.body.classList.remove('mobile-keyboard-open');
      document.querySelector('.center').classList.remove('chat-empty');
    });
    const conversation=await geometry();
    assert.equal(conversation.mode.x,conversation.input.x,engine+'/'+size.name+': new conversation mode switch must align left');
    await page.evaluate(()=>document.querySelector('.center').classList.add('chat-empty'));
  }
  await page.evaluate(()=>{
    const input=document.getElementById('text');
    input.value='AB';input.focus();input.setSelectionRange(1,1);
  });
  await page.locator('.dmate-symbol-keyboard').click();
  const typography=await page.evaluate(()=>{
    const input=getComputedStyle(document.querySelector('#text'));
    const key=getComputedStyle(document.querySelector('.dmate-symbol-key:not(.is-text)'));
    return {input:{family:input.fontFamily,size:input.fontSize,weight:input.fontWeight,
      style:input.fontStyle,lineHeight:input.lineHeight,letterSpacing:input.letterSpacing},
     key:{family:key.fontFamily,size:key.fontSize,weight:key.fontWeight,
      style:key.fontStyle,lineHeight:key.lineHeight,letterSpacing:key.letterSpacing}};
  });
  assert.deepEqual(typography.key,typography.input,engine+'/'+size.name+': symbol glyph typography must match the input');

  const box=await page.evaluate(()=>{
    const p=document.querySelector('.dmate-symbol-panel');
    const i=document.querySelector('.input').getBoundingClientRect();
    const r=p.getBoundingClientRect(),h=p.querySelector('.dmate-symbol-panel-head').getBoundingClientRect();
    return {portal:p.parentElement===document.body,hidden:p.hidden,
       pos:getComputedStyle(p).position,x:r.left,y:r.top,right:r.right,bottom:r.bottom,
       headTop:h.top,headBottom:h.bottom,inputTop:i.top,inputBottom:i.bottom,
       vw:innerWidth,vh:innerHeight};
  });
  const label=engine+'/'+size.name;
  assert.equal(box.portal,true,label+': panel must belong to body');
  assert.equal(box.hidden,false);
  assert.equal(box.pos,'fixed');
  assert.ok(box.x>=5 && box.right<=box.vw-5,label+': horizontal '+JSON.stringify(box));
  assert.ok(box.y>=5 && box.bottom<=box.vh-5,label+': vertical '+JSON.stringify(box));
  assert.ok(box.headTop>=5 && box.headBottom<=box.vh-5,label+': header clipped '+JSON.stringify(box));
  if(!size.compact && box.inputTop>200) {
    assert.ok(box.bottom<=box.inputTop,label+': desktop should open above input');
  }
  if(size.compact && box.vh-box.inputBottom>=240) {
    assert.ok(box.y>=box.inputBottom,label+': compact should open below if space permits');
  }
  await page.locator('.dmate-symbol-tab[data-symbol-category="sets"]').click();
  const gridScrollbar=await page.locator('.dmate-symbol-grid').evaluate(el=>{
   const style=getComputedStyle(el),webkit=getComputedStyle(el,'::-webkit-scrollbar');
   return {width:style.scrollbarWidth,webkit:webkit.display};
  });
  assert.equal(gridScrollbar.width,'none',label+': symbol grid scrollbar must be hidden');
  assert.equal(gridScrollbar.webkit,'none',label+': WebKit symbol grid scrollbar must be hidden');
  const key=page.locator('.dmate-symbol-key[data-symbol-value="∈"]');
  assert.equal(await key.count(),1,label+': cannot select Sets tab');
  const hit=await page.evaluate(()=>{
    const el=document.querySelector('.dmate-symbol-key[data-symbol-value="∈"]'),r=el.getBoundingClientRect();
    const t=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    return t===el || el.contains(t);
  });
  assert.equal(hit,true,label+': key covered by another layer');
  await key.click();
  assert.equal(await page.locator('#text').inputValue(),'A∈B',label+': click did not insert');
  if(size.compact) assert.equal(await page.locator('#text').evaluate(el=>el===document.activeElement),false,label+': symbol must not focus mobile textarea');
  await page.locator('.dmate-symbol-tab[data-symbol-category="custom"]').click();
  await page.locator('[data-math-template="root"] svg').waitFor();
  assert.equal(await page.locator('.dmate-symbol-empty').count(),0,'No loading placeholder in the picker');
  const customLayout=await page.locator('.dmate-symbol-grid').evaluate(el=>({
    keys:el.querySelectorAll('.dmate-symbol-key').length,
    previewSize:(()=>{const r=el.querySelector('.dmate-template-preview').getBoundingClientRect();return [Math.round(r.width),Math.round(r.height)];})(),
    keyStyle:(()=>{const s=getComputedStyle(el.querySelector('.dmate-template-key'));return {height:Math.round(el.querySelector('.dmate-template-key').getBoundingClientRect().height),border:s.borderTopWidth,bg:s.backgroundColor,padding:s.padding};})(),
    fields:el.querySelectorAll('input,textarea').length,
    overflow:el.scrollWidth>el.clientWidth+1,
    display:getComputedStyle(el).display
  }));
  assert.equal(customLayout.keys,10,label+': only non-redundant discrete math structures should remain');
  assert.deepEqual(customLayout.previewSize,[28,23],label+': formula previews must match ordinary symbol text size');
  assert.deepEqual({border:customLayout.keyStyle.border,bg:customLayout.keyStyle.bg,padding:customLayout.keyStyle.padding},{border:'0px',bg:'rgba(0, 0, 0, 0)',padding:'0px'},label+': custom keys must be borderless and unfilled');
  assert.equal(await page.locator('[data-slot-direction]').count(),0,label+': custom cursor arrows must be removed');
  await page.locator('.dmate-symbol-tab[data-symbol-category="logic"]').click();
  const ordinaryKeyStyle=await page.locator('.dmate-symbol-key').first().evaluate(el=>{const s=getComputedStyle(el);return {height:Math.round(el.getBoundingClientRect().height),border:s.borderTopWidth,bg:s.backgroundColor,padding:s.padding};});
  assert.deepEqual({border:ordinaryKeyStyle.border,bg:ordinaryKeyStyle.bg,padding:ordinaryKeyStyle.padding},{border:'0px',bg:'rgba(0, 0, 0, 0)',padding:'0px'},label+': every symbol category must use borderless, unfilled keys');
  assert.equal(customLayout.keyStyle.height,ordinaryKeyStyle.height,label+': custom formula keys must match the other symbol keys in size');
  assert.equal(customLayout.keyStyle.height,size.compact?31:36,label+': key height must use the shared category sizing');
  for(const group of symbols){
   await page.locator('.dmate-symbol-tab[data-symbol-category="'+group.id+'"]').click();
   const styles=await page.locator('.dmate-symbol-key').evaluateAll(keys=>keys.map(el=>{
    const s=getComputedStyle(el);
    return {border:s.borderTopWidth,background:s.backgroundColor,padding:s.padding};
   }));
   assert.ok(styles.length>0,label+'/'+group.id+': symbol category is unexpectedly empty');
   assert.ok(styles.every(s=>s.border==='0px'&&s.background==='rgba(0, 0, 0, 0)'&&s.padding==='0px'),
    label+'/'+group.id+': every key must be borderless and unfilled');
   if(styles.length){
    const first=page.locator('.dmate-symbol-key').first();
    await first.hover();
    const hover=await first.evaluate(el=>{const s=getComputedStyle(el);return {border:s.borderTopWidth,background:s.backgroundColor};});
    assert.deepEqual(hover,{border:'0px',background:'rgba(0, 0, 0, 0)'},label+'/'+group.id+': hover must not add a border or fill');
   }
  }
  await page.locator('.dmate-symbol-tab[data-symbol-category="custom"]').click();
  assert.equal(customLayout.fields,0,label+': no separate formula fields');
  assert.equal(customLayout.overflow,false,label+': custom keyboard overflows horizontally');
  assert.equal(customLayout.display,'grid',label+': custom uses the ordinary symbol grid');
  assert.equal(await page.locator('.dmate-template-preview').count(),10);
  assert.equal(await page.locator('.dmate-symbol-grid math-field').count(),0,'Keycaps must not instantiate editors');
  if(size.compact){
   const keyBounds=await page.locator('[data-math-template="both"]').boundingBox();
   const gridBounds=await page.locator('.dmate-symbol-grid').boundingBox();
   assert.ok(keyBounds && gridBounds && gridBounds.height>=Math.min(keyBounds.height,40),'At least one complete row must be visible');
  }
  await verifyFormulaEditor(page,size);
  await page.locator('#outside').click();
  assert.equal(await page.locator('.dmate-symbol-panel').getAttribute('hidden'),'',label+': outside click did not close');
  await page.locator('.dmate-symbol-keyboard').click();
  const visible=await page.locator('.dmate-symbol-panel').evaluate(el=>{
    const style=getComputedStyle(el);
    return el.getBoundingClientRect().height>0 && style.backgroundColor!=='transparent' && style.backgroundColor!=='rgba(0, 0, 0, 0)';
  });
  assert.equal(visible,true,label+': palette invisible');
  await page.locator('.dmate-symbol-keyboard').click();
  assert.deepEqual(errors,[],label+': JavaScript page errors');
  console.log('PASS '+label+' '+box.vw+'x'+box.vh+' at '+Math.round(box.x)+','+Math.round(box.y));
 } finally {await context.close();}
}

async function verifyTranslations(browser,engine,size){
 const context=await browser.newContext({
  viewport:{width:size.width,height:size.height},hasTouch:size.compact,isMobile:size.compact
 });
 const label=engine+'/'+size.name+'/i18n';
 try {
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>{
   // WebKit reports this benign ResizeObserver scheduling warning when MathLive
   // adjusts inline formula metrics; it is not an uncaught application exception.
   if(error.message==='ResizeObserver loop completed with undelivered notifications.') return;
   errors.push(error.message);
  });
  // Exercise the real delayed tooltip without spending 360 ms per symbol.
  await page.clock.install();
  await provideMathLive(page);
  await page.setContent(fixture.replace('</head>','<style>'+tooltipStyle+'</style></head>'));
  await page.evaluate(()=>{
   const content=document.createElement('div');
   content.id='protected-math';content.dataset.i18nContent='';content.hidden=true;
   content.textContent='等价 集合 ∣ α Γ 上标 2';document.body.append(content);
  });
  // Match the page's catalog registration order, including knowledge labels
  // that can override an identically named generic catalog entry.
  for(const content of uiSources.slice(0,3))await page.addScriptTag({content});
  await page.addScriptTag({content:source});
  await page.addScriptTag({content:uiSources[3]});
  await page.evaluate(()=>{
   window.DMateChatComposer.mount({input:document.getElementById('text'),onSend:()=>{}});
   document.getElementById('text').addEventListener('input',event=>{
    window.lastSymbolInput={data:event.data,inputType:event.inputType};
   });
  });
  await page.locator('.dmate-symbol-keyboard').click();
  const panel=page.locator('.dmate-symbol-panel');
  const tab=id=>page.locator('.dmate-symbol-tab[data-symbol-category="'+id+'"]');
  const keyAt=index=>page.locator('.dmate-symbol-key').nth(index);
  const tooltip=page.locator('.dm-ui-tooltip:not([hidden])');
  async function showTooltip(key,expected){
   // Scrolling dismisses a real tooltip. Finish Playwright's key auto-scroll
   // before initiating a fresh hover, particularly for the last Greek row.
   await key.scrollIntoViewIfNeeded();
   await page.clock.fastForward(50);
   // Returning from outside also clears tooltip dismissal after insertion.
   await page.mouse.move(1,1);
   await key.hover();
   await page.clock.fastForward(400);
   assert.equal(await tooltip.count(),1,label+': missing hover tooltip '+expected);
   assert.equal(await tooltip.textContent(),expected,label+': stale/incorrect tooltip');
   assert.equal(await key.getAttribute('aria-describedby'),await tooltip.getAttribute('id'),label+': inaccessible tooltip');
  }

  // Switch languages while a key owns the suppressed native title. This
  // catches stale tooltip caches and accidental rerenders/caret loss.
  await tab('greek').click();
  const gamma=panel.locator('[data-symbol-value="Γ"]');
  await gamma.focus();
  await page.evaluate(()=>{
   const input=document.getElementById('text');
   input.value='Before αΓ_² after';input.setSelectionRange(7,9,'backward');
   window.savedSymbolKey=document.activeElement;
   window.savedSymbolTab=document.querySelector('.dmate-symbol-tab[aria-selected="true"]');
   window.savedSymbolState={value:input.value,start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection};
  });
  await showTooltip(gamma,'大写伽马');
  for(const language of ['en','zh-CN','en']){
   await page.evaluate(value=>window.DMateI18n.setLanguage(value,false),language);
   const retained=await page.evaluate(()=>{
    const input=document.getElementById('text');
    return {state:{value:input.value,start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection},
     saved:window.savedSymbolState,sameKey:document.activeElement===window.savedSymbolKey,
     sameTab:document.querySelector('.dmate-symbol-tab[aria-selected="true"]')===window.savedSymbolTab,
     category:document.querySelector('.dmate-symbol-tab[aria-selected="true"]').dataset.symbolCategory,
     open:!document.querySelector('.dmate-symbol-panel').hidden};
   });
   assert.deepEqual(retained.state,retained.saved,label+': language switch changed draft/selection');
   assert.equal(retained.sameKey,true,label+': language switch lost the focused key');
   assert.equal(retained.sameTab,true,label+': language switch recreated the current tab');
   assert.equal(retained.category,'greek');assert.equal(retained.open,true);
   await showTooltip(gamma,language==='en'?'Uppercase Gamma':'大写伽马');
  }
  await page.locator('#outside').focus();
  await page.mouse.move(1,1);
  assert.equal(await gamma.getAttribute('title'),'Uppercase Gamma',label+': hover cache restored an old-language title');

  let insertions=0;
  for(const language of ['zh-CN','en']){
   const english=language==='en';
   await page.evaluate(value=>window.DMateI18n.setLanguage(value,false),language);
   assert.equal(await page.locator('.dmate-symbol-panel-title').textContent(),english?'Math symbols':'数学符号');
   assert.equal(await panel.getAttribute('aria-label'),english?'Math symbol keyboard':'数学符号键盘');
   assert.equal(await page.locator('.dmate-symbol-keyboard').getAttribute('aria-label'),english?'Math symbol keyboard':'数学符号键盘');
   assert.equal(await page.locator('.dmate-symbol-tabs').getAttribute('aria-label'),english?'Symbol categories':'符号分类');
   await tab('logic').click();
   assert.equal(await page.locator('.dmate-symbol-grid').getAttribute('aria-label'),english?'Insertable math symbols':'可插入的数学符号');
   for(const group of symbols){
    await tab(group.id).click();
    await page.mouse.move(1,1);
    await page.locator('#outside').focus();
    assert.deepEqual(await page.locator('.dmate-symbol-tab').allTextContents(),symbols.map(item=>english?item.en:item.zh));
    assert.equal(await tab(group.id).getAttribute('aria-selected'),'true');
    if(group.id==='custom') continue; // Custom keys have their own direct-insertion checks below.
    const actual=await page.locator('.dmate-symbol-key').evaluateAll(keys=>keys.map(key=>({
     text:key.textContent,value:key.dataset.symbolValue,title:key.getAttribute('title'),
     aria:key.getAttribute('aria-label'),protectedGlyph:key.querySelector('span')?.getAttribute('translate')
    })));
    const expected=group.items.map(([value,zh,en,displayZh,displayEn])=>{
     const display=english?(displayEn||value):(displayZh||value);
     return {text:display,value,title:english?en:zh,aria:(english?en+': ':zh+'：')+display,
      protectedGlyph:display===value?'no':null};
    });
    assert.deepEqual(actual,expected,label+'/'+language+'/'+group.id+': incomplete/incorrect symbol names or values');
    for(let index=0;index<group.items.length;index++){
     const [value,zh,en,displayZh,displayEn]=group.items[index],key=keyAt(index),name=english?en:zh;
     const display=english?(displayEn||value):(displayZh||value);
     assert.equal(await page.locator('.dmate-symbol-grid').getByRole('button',{name:(english?name+': ':name+'：')+display,exact:true}).count(),1);
     await showTooltip(key,name);
     await page.evaluate(()=>{
      const input=document.getElementById('text');input.value='Before αΓ_² after';
      input.setSelectionRange(7,9,'backward');window.lastSymbolInput=null;
     });
     await key.click();
     const inserted=await page.locator('#text').evaluate(input=>({
      value:input.value,start:input.selectionStart,end:input.selectionEnd,event:window.lastSymbolInput
     }));
     assert.deepEqual(inserted,{value:'Before '+value+'_² after',start:7+value.length,end:7+value.length,
      event:{data:value,inputType:'insertText'}},label+'/'+language+'/'+group.id+': altered inserted Unicode '+value);
     assert.equal(await panel.getAttribute('hidden'),null,label+': inserting a symbol closed the panel');
     insertions++;
    }
   }
   assert.equal(await page.locator('#protected-math').textContent(),'等价 集合 ∣ α Γ 上标 2',label+': language pass rewrote content');
  }
  assert.equal(insertions,2*symbolCount);
  await tab('custom').click();
  const customGrid=panel.locator('.dmate-symbol-grid');
  await customGrid.locator('[data-math-template="root"] svg').waitFor();
  assert.equal(await customGrid.locator('input,textarea,.dmate-symbol-custom-card').count(),0,label+': no separate editor');
  assert.equal(await customGrid.getAttribute('aria-label'),'Custom math formatting');
  const customKey=id=>customGrid.locator('[data-math-template="'+id+'"]');
  assert.equal(await customGrid.locator('[data-math-template]').count(),10);
  for(const id of ['overline','root','vector','hat','sum','product','binomial','both','indexed-union','indexed-intersection']) {
   assert.equal(await customKey(id).count(),1,label+': missing structure '+id);
  }
  for(const id of ['fraction','matrix','det','cases','sup','sub','sqrt','negation','conjunction','implication','powerset','set','builder','pair','tuple','floor','ceil','map','mod','forall','exists','inverse','factorial','gcd','lcm']) {
    assert.equal(await customKey(id).count(),0,label+': redundant linear notation '+id);
   }
   assert.equal(await customGrid.locator('[data-slot-direction]').count(),0);
   const upper=customKey('both');
  assert.equal(await upper.getAttribute('aria-label'),'Subscript and superscript');
  await upper.focus();
  await page.evaluate(()=>window.DMateI18n.setLanguage('zh-CN',false));
  assert.equal(await upper.getAttribute('aria-label'),'上下标');
  assert.equal(await upper.evaluate(node=>node===document.activeElement),true);
  assert.deepEqual(errors,[],label+': JavaScript page errors');
  console.log('PASS '+label+' localized symbols and actual MathLive formula editing');
 } finally {await context.close();}
}
(async()=>{
 const requested=(process.env.SYMBOL_PICKER_BROWSERS||'chromium,webkit').split(',');
 assert.ok(requested.length && requested.every(name=>['chromium','webkit'].includes(name)),'Unknown SYMBOL_PICKER_BROWSERS engine');
 for(const [id,engine,type] of [['chromium','Chromium',chromium],['webkit','WebKit Safari',webkit]]){
  if(!requested.includes(id))continue;
  const options={headless:true};
  if(id==='chromium' && process.env.CHROMIUM_EXECUTABLE_PATH)options.executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
  const browser=await type.launch(options);
  try {
   for(const size of sizes)await verify(browser,engine,size);
   for(const size of [sizes[0],sizes.at(-1)])await verifyTranslations(browser,engine,size);
  }
  finally {await browser.close();}
 }
 console.log('All browser regressions passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
