(function (root) {
    'use strict';
    const instances = new WeakMap();
    const conversationMotions = new WeakMap();
    const uiText = source => root.DMateI18n?.t?.(source) ?? source;

    const SYMBOL_GROUPS = [
        { id:'logic', label:'逻辑', items:[
            ["¬","逻辑非"], ["∧","合取"], ["∨","析取"], ["⊕","异或"],
            ["→","条件联结词"], ["↔","双条件联结词"],
            ["⇒","推出（元语言）"], ["⇔","等价（元语言）"],
            ["∀","全称量词"], ["∃","存在量词"], ["∄","不存在量词"],
            ["⊤","真值常量（真）"], ["⊥","真值常量（假）"],
            ["⊢","语法可证"], ["⊬","语法不可证"],
            ["⊨","语义蕴含"], ["⊭","不语义蕴含"],
            ["∴","所以"], ["∵","因为"]
        ]},
        { id:'sets', label:'集合', items:[
            ["∈","属于"], ["∉","不属于"], ["∋","包含元素"], ["∌","不包含元素"],
            ["⊆","子集或等于"], ["⊊","真子集"],
            ["⊇","超集或等于"], ["⊋","真超集"],
            ["∪","并集"], ["∩","交集"], ["∅","空集"], ["∖","集合差"],
            ["𝒫","幂集"], ["×","笛卡尔积"], ["∁","补集"],
            ["⊄","非子集"], ["⊈","既非子集也不等于"],
            ["⊅","非超集"], ["⊉","既非超集也不等于"]
        ]},
        { id:'relations', label:'关系', items:[
            ["≠","不等于"], ["≡","恒等／同余"], ["≢","不恒等"],
            ["≈","约等于"], ["≉","不约等于"], ["∼","等价关系"],
            ["≃","渐近等于"], ["≤","小于等于"], ["≥","大于等于"],
            ["≪","远小于"], ["≫","远大于"], ["∝","正比于"],
            ["∥","平行"], ["⟂","垂直"], ["∘","关系复合"],
            ["≺","先于"], ["≼","先于或等于"],
            ["∑","求和"], ["∏","连乘"]
        ]},
        { id:'number', label:'数论', items:[
            ["ℕ","自然数集"], ["ℤ","整数集"], ["ℚ","有理数集"],
            ["ℝ","实数集"], ["ℂ","复数集"], ["∣","整除"],
            ["∤","不整除"], ["∞","无穷大"],
            ["⌊","向下取整左括号"], ["⌋","向下取整右括号"], ["⌈","向上取整左括号"], ["⌉","向上取整右括号"], ["√","根号"]
        ]},
        { id:'greek', label:'希腊', items:[
            ["α","小写阿尔法"], ["β","小写贝塔"], ["γ","小写伽马"], ["δ","小写德尔塔"],
            ["ε","小写艾普西龙"], ["ζ","小写泽塔"], ["η","小写伊塔"], ["θ","小写西塔"],
            ["ι","小写约塔"], ["κ","小写卡帕"], ["λ","小写拉姆达"], ["μ","小写缪"],
            ["ν","小写纽"], ["ξ","小写克西"], ["ο","小写欧米克戎"], ["π","小写派"],
            ["ρ","小写柔"], ["σ","小写西格马"], ["τ","小写陶"], ["υ","小写宇普西龙"],
            ["φ","小写斐"], ["χ","小写希"], ["ψ","小写普西"], ["ω","小写欧米伽"],
            ["Α","大写阿尔法"], ["Β","大写贝塔"], ["Γ","大写伽马"], ["Δ","大写德尔塔"],
            ["Ε","大写艾普西龙"], ["Ζ","大写泽塔"], ["Η","大写伊塔"], ["Θ","大写西塔"],
            ["Ι","大写约塔"], ["Κ","大写卡帕"], ["Λ","大写拉姆达"], ["Μ","大写缪"],
            ["Ν","大写纽"], ["Ξ","大写克西"], ["Ο","大写欧米克戎"], ["Π","大写派"],
            ["Ρ","大写柔"], ["Σ","大写西格马"], ["Τ","大写陶"], ["Υ","大写宇普西龙"],
            ["Φ","大写斐"], ["Χ","大写希"], ["Ψ","大写普西"], ["Ω","大写欧米伽"],

        ]},
        { id:'custom', label:'自定义', items:[] },
    ];


    // The same LaTeX defines both the rendered keycap and the editable structure.
    const T = (id,zh,en,latex,postfix=false) => ({id,zh,en,latex,postfix});
    const DISCRETE_TEMPLATES = [
        T('overline','上横线','Overline',String.raw`\overline{□}`,true),
        T('fraction','分式','Fraction',String.raw`\frac{□}{□}`),
        T('root','多次方根','Nth root',String.raw`\sqrt[□]{□}`),
        T('vector','向量','Vector',String.raw`\vec{□}`,true),
        T('hat','尖帽','Hat',String.raw`\hat{□}`,true),
        T('sum','求和','Summation',String.raw`\sum_{□}^{□}□`),
        T('product','连乘','Product',String.raw`\prod_{□}^{□}□`),
        T('binomial','组合数','Binomial coefficient',String.raw`\binom{□}{□}`),
        T('both','上下标','Subscript and superscript','□_{□}^{□}',true),
        T('matrix','矩阵','Matrix',String.raw`\begin{bmatrix}□&□\\□&□\end{bmatrix}`),
        T('det','行列式','Determinant',String.raw`\begin{vmatrix}□&□\\□&□\end{vmatrix}`),
        T('cases','分段定义','Piecewise definition',String.raw`\begin{cases}□&□\\□&□\end{cases}`),
        T('indexed-union','带指标的并集','Indexed union',String.raw`\bigcup_{□}^{□}□`),
        T('indexed-intersection','带指标的交集','Indexed intersection',String.raw`\bigcap_{□}^{□}□`)
    ];
    const templateById = new Map(DISCRETE_TEMPLATES.map(item => [item.id,item]));


    // MathLive is a pinned, same-origin asset. Warm it independently of the picker.
    let mathLiveLoading = null;
    function ensureMathLive(win) {
        const registered = win.customElements.get('math-field');
        if (registered) return Promise.resolve(registered);
        if (mathLiveLoading) return mathLiveLoading;
        mathLiveLoading = new Promise((resolve,reject) => {
            const script = win.document.createElement('script');
            script.src = new URL('/static/vendor/mathlive/mathlive.min.js',win.document.baseURI).href;
            script.onload = () => {
                const Mathfield = win.customElements.get('math-field');
                if (!Mathfield) { script.remove(); reject(new Error('MathLive did not register')); return; }
                Mathfield.fontsDirectory = new URL('/static/vendor/mathlive/fonts/',win.document.baseURI).href;
                Mathfield.soundsDirectory = null;
                resolve(Mathfield);
            };
            script.onerror = () => { script.remove(); reject(new Error('MathLive could not be loaded')); };
            win.document.head.append(script);
        }).catch(error => { mathLiveLoading = null; throw error; });
        return mathLiveLoading;
    }
    function makeTemplatePreview(doc, id) {
        const svg = doc.createElementNS('http://www.w3.org/2000/svg','svg');
        svg.setAttribute('viewBox','0 0 46 38');
        svg.setAttribute('aria-hidden','true');
        svg.setAttribute('focusable','false');
        svg.classList.add('dmate-template-preview');
        const box = (x,y,w=8,h=9) => '<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="1"/>';
        const line = d => '<path d="'+d+'"/>';
        const glyph = (x,y,value,size=18) => '<text x="'+x+'" y="'+y+'" font-size="'+size+'">'+value+'</text>';
        const two = box(12,9)+box(12,21)+box(26,9)+box(26,21);
        const limits = sign => box(19,1,7,6)+glyph(22,26,sign,23)+box(19,31,7,6);
        const shapes = {
            sup:box(11,17,12,12)+box(27,7),
            sub:box(11,8,12,12)+box(27,23),
            overline:box(16,15,14,13)+line('M14 11H32'),
            fraction:box(19,3)+line('M11 19H35')+box(19,25),
            sqrt:line('M7 20L11 26L16 10H38')+box(22,15,11,11),
            root:box(5,6,7,7)+line('M12 22L16 28L21 10H39')+box(25,15,10,11),
            vector:box(16,16,14,13)+line('M14 10H32L28 6M32 10L28 14'),
            hat:box(16,16,14,13)+line('M17 12L23 6L29 12'),
            sum:limits('∑'), product:limits('∏'),
            'indexed-union':limits('⋃'), 'indexed-intersection':limits('⋂'),
            binomial:line('M13 4Q3 19 13 34M33 4Q43 19 33 34')+box(19,6)+box(19,23),
            both:box(10,13,12,12)+box(27,3)+box(27,26),
            matrix:line('M9 5H5V33H9M37 5H41V33H37')+two,
            det:line('M6 5V33M40 5V33')+two,
            cases:line('M11 4Q6 4 6 10V14Q6 19 2 19Q6 19 6 24V28Q6 34 11 34')+box(15,9)+box(15,21)+box(29,9,10,9)+box(29,21,10,9)
        };
        svg.innerHTML = shapes[id] || box(19,14);
        return svg;
    }
    function createMathfield(doc, value, readOnly=false) {
        const field = doc.createElement('math-field');
        field.setAttribute('math-virtual-keyboard-policy','manual');
        field.mathVirtualKeyboardPolicy = 'manual';
        field.setAttribute('translate','no');
        field.style.setProperty('--selection-background-color','#053ca9','important');
        field.style.setProperty('--selection-color','#fff','important');
        field.style.setProperty('--_selection-background-color','#053ca9','important');
        field.style.setProperty('--_selection-color','#fff','important');
        if (readOnly) {
            field.setAttribute('read-only','');
            field.readOnly = true;
            field.tabIndex = -1;
            field.setAttribute('aria-hidden','true');
        }
        field.value = value;
        return field;
    }
    const formulaPattern = /\$([^$\n]+)\$/g;

    function mountSymbolKeyboard(input, win, onSend) {
        const doc = input.ownerDocument;
        const host = input.parentElement;
        if (!host) return null;
        const warmMathLive = () => { if (host.isConnected) ensureMathLive(win).catch(() => {}); };
        if (typeof win.requestIdleCallback === 'function') win.requestIdleCallback(warmMathLive,{timeout:700});
        else win.setTimeout(warmMathLive,0);

        function normalizeItem(item) {
            if (Array.isArray(item)) {
                return {
                    value:String(item[0] || ''),
                    label:String(item[1] || item[0] || ''),
                    display:String(item[2] || item[0] || '')
                };
            }
            return {
                value:String(item?.value || ''),
                label:String(item?.label || item?.value || ''),
                display:String(item?.display || item?.value || '')
            };
        }

        const existingToggle = host.querySelector(':scope > .dmate-symbol-keyboard');
        const toggle = existingToggle || doc.createElement('button');
        if (!existingToggle) {
            toggle.type = 'button';
            toggle.className = 'dmate-symbol-keyboard';
            toggle.setAttribute('aria-controls', 'dmate-symbol-panel');
            toggle.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 8h.01"/><path d="M12 12h.01"/><path d="M14 8h.01"/><path d="M16 12h.01"/><path d="M18 8h.01"/><path d="M6 8h.01"/><path d="M7 16h10"/><path d="M8 12h.01"/><rect width="20" height="16" x="2" y="4" rx="2"/></svg>';
            host.append(toggle);
        }
        toggle.setAttribute('aria-label', uiText('数学符号键盘'));
        toggle.setAttribute('title', uiText('数学符号'));
        toggle.setAttribute('aria-expanded', 'false');

        const panel = doc.createElement('div');
        panel.id = 'dmate-symbol-panel';
        panel.className = 'dmate-symbol-panel';
        panel.hidden = true;
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-label', uiText('数学符号键盘'));

        const header = doc.createElement('div');
        header.className = 'dmate-symbol-panel-head';
        const heading = doc.createElement('div');
        heading.className = 'dmate-symbol-panel-title';
        heading.textContent = uiText('数学符号');
        header.append(heading);

        const tabs = doc.createElement('div');
        tabs.className = 'dmate-symbol-tabs';
        tabs.setAttribute('role', 'tablist');
        tabs.setAttribute('aria-label', uiText('符号分类'));

        const grid = doc.createElement('div');
        grid.className = 'dmate-symbol-grid';
        grid.setAttribute('role', 'group');
        grid.setAttribute('aria-label', uiText('可插入的数学符号'));

        const templateStatus = doc.createElement('div');
        templateStatus.className = 'dmate-template-status';
        templateStatus.setAttribute('role','status');
        templateStatus.hidden = true;
        panel.append(header, tabs, grid, templateStatus);
        doc.body.append(panel);

        function syncSymbolKeyTypography() {
            const inputStyle = win.getComputedStyle(input);
            panel.style.setProperty('--dm-symbol-font-family', inputStyle.fontFamily);
            panel.style.setProperty('--dm-symbol-font-size', inputStyle.fontSize);
            panel.style.setProperty('--dm-symbol-font-weight', inputStyle.fontWeight);
            panel.style.setProperty('--dm-symbol-font-style', inputStyle.fontStyle);
            panel.style.setProperty('--dm-symbol-line-height', inputStyle.lineHeight);
            panel.style.setProperty('--dm-symbol-letter-spacing', inputStyle.letterSpacing);
        }

        syncSymbolKeyTypography();

        let activeGroup = 'logic';
        let opened = false;
        let pendingTemplate = null;

        function showTemplateError() {
            templateStatus.hidden = false;
            templateStatus.textContent = root.DMateI18n?.isEnglish?.()
                ? 'Could not load the formula editor. Try again.'
                : '公式编辑器加载失败，请重试。';
            requestPanelPosition();
        }

        function cancelTemplateInsertion() {
            if (!pendingTemplate) return;
            pendingTemplate = null;
            grid.removeAttribute('aria-busy');
        }

        function translateSymbolKey(key) {
            const template = templateById.get(key.dataset.mathTemplate);
            if (template) {
                const label = root.DMateI18n?.isEnglish?.() ? template.en : template.zh;
                key.setAttribute('title', label);
                key.setAttribute('aria-label', label);
                return;
            }
            const label = uiText(key.dataset.symbolLabel);
            const display = key.dataset.symbolDisplay || key.dataset.symbolValue;
            const visible = display === key.dataset.symbolValue ? display : uiText(display);
            const glyph = key.querySelector('span');
            if (glyph) {
                glyph.textContent = visible;
                if (display === key.dataset.symbolValue) glyph.setAttribute('translate', 'no');
                else glyph.removeAttribute('translate');
            }
            // Write the canonical label again even while a tooltip owns an
            // empty native title; its observer updates the held hover label.
            key.setAttribute('title', label);
            const separator = root.DMateI18n?.isEnglish?.() ? ': ' : '：';
            key.setAttribute('aria-label', label + separator + visible);
        }

        function refreshLanguage() {
            toggle.setAttribute('aria-label', uiText('数学符号键盘'));
            toggle.setAttribute('title', uiText('数学符号'));
            panel.setAttribute('aria-label', uiText('数学符号键盘'));
            heading.textContent = uiText('数学符号');
            tabs.setAttribute('aria-label', uiText('符号分类'));
            grid.setAttribute('aria-label', uiText(activeGroup === 'custom' ? '自定义数学格式' : '可插入的数学符号'));
            for (const tab of tabs.children) {
                const group = SYMBOL_GROUPS.find(item => item.id === tab.dataset.symbolCategory);
                if (group) tab.textContent = uiText(group.label);
            }
            for (const key of grid.querySelectorAll('[data-symbol-value],[data-math-template]')) translateSymbolKey(key);
            if (!templateStatus.hidden) showTemplateError();
            const empty = grid.querySelector('.dmate-symbol-empty');
            if (empty) empty.textContent = uiText('该分类暂无符号。');
            requestPanelPosition();
        }

        function focusSafely(element) {
            try { element?.focus({ preventScroll:true }); }
            catch (_error) { element?.focus?.(); }
        }

        function isCompactKeyboard() {
            return Boolean(win.matchMedia?.('(max-width:1100px), (pointer:coarse)').matches);
        }


        // Keep the textarea as the application's serialized message model.
        // Its visible replacement exists only for drafts containing formulas.
        let rich = null, activePart = null, lastSource = null, pendingRestore = false;
        let richComposing = false, richCommitUntil = 0, destroyed = false;
        const textRanges = new WeakMap();
        const formulaDeletionCleanups = new WeakMap();
        const isMath = node => node?.localName === 'math-field';
        const compact = () => Boolean(win.matchMedia?.('(max-width:1100px), (pointer:coarse)').matches);
        function plainText(node) { return (node?.innerText || '').replace(/\u00a0/g,' '); }
        function saveTextRange(part) {
            const selection = win.getSelection();
            if (!selection?.rangeCount || !part.contains(selection.anchorNode) || !part.contains(selection.focusNode)) return;
            const selected = selection.getRangeAt(0);
            const before = doc.createRange();
            before.selectNodeContents(part);
            before.setEnd(selected.startContainer,selected.startOffset);
            const start = before.toString().length;
            textRanges.set(part,[start,start+selected.toString().length]);
        }
        function makeText(text) {
            const part = doc.createElement('span');
            part.className = 'dmate-draft-text';
            part.contentEditable = 'plaintext-only';
            part.setAttribute('role','textbox');
            part.setAttribute('aria-label',uiText('消息输入'));
            part.textContent = text;
            textRanges.set(part,[text.length,text.length]);
            for (const event of ['focus','pointerup','keyup','blur']) part.addEventListener(event,() => {
                if (event !== 'blur') {
                    activePart = part;
                    if (event === 'focus') win.mathVirtualKeyboard?.hide();
                }
                saveTextRange(part);
            });
            part.addEventListener('compositionstart',() => { richComposing = true; });
            part.addEventListener('compositionend',() => {
                richComposing = false; richCommitUntil = Date.now() + 40; syncDraft();
            });
            part.addEventListener('input',event => {
                event.stopPropagation(); activePart = part; saveTextRange(part); syncDraft();
            });
            function removeAdjacentFormula(direction,event) {
                saveTextRange(part);
                const [start,end] = textRanges.get(part) || [0,0];
                if (start !== end) return false;
                const text = plainText(part);
                const adjacent = direction === 'backward' && start === 0 ? part.previousElementSibling
                    : direction === 'forward' && start === text.length ? part.nextElementSibling : null;
                if (!isMath(adjacent)) return false;
                event.preventDefault(); event.stopPropagation();
                const backward = direction === 'backward';
                const candidate = backward ? adjacent.previousElementSibling : adjacent.nextElementSibling;
                const other = candidate && !isMath(candidate) ? candidate : null;
                const left = backward ? plainText(other) : text;
                const right = backward ? text : plainText(other);
                formulaDeletionCleanups.get(adjacent)?.();
                formulaDeletionCleanups.delete(adjacent);
                adjacent.remove(); other?.remove();
                part.textContent = left+right;
                const caret = left.length;
                textRanges.set(part,[caret,caret]);
                syncDraft();
                if (rich?.querySelector('math-field')) {
                    placeTextCaret(part,caret);
                } else {
                    closeRich();
                    focusSafely(input);
                    try { input.setSelectionRange(caret,caret); } catch (_error) {}
                    input.dispatchEvent(new win.Event('input',{bubbles:true}));
                }
                return true;
            }
            part.addEventListener('keydown',event => {
                if (event.isComposing || richComposing || event.keyCode === 229 || Date.now() < richCommitUntil) return;
                if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
                    event.preventDefault(); if (!input.disabled && !input.readOnly) onSend?.(); return;
                }
                const direction = event.key === 'Backspace' ? 'backward' : event.key === 'Delete' ? 'forward' : null;
                if (direction) removeAdjacentFormula(direction,event);
            });
            part.addEventListener('beforeinput',event => {
                if (event.isComposing || richComposing || Date.now() < richCommitUntil) return;
                const direction = event.inputType?.endsWith('Backward') ? 'backward'
                    : event.inputType?.endsWith('Forward') ? 'forward' : null;
                if (direction) removeAdjacentFormula(direction,event);
            },true);
            return part;
        }
        function makeFormula(latex) {
            const field = createMathfield(doc,latex);
            field.className = 'dmate-draft-formula';
            field.setAttribute('aria-label',uiText('数学符号'));
            // MathLive 0.108.1 uses an open shadow-root keyboard sink with
            // inputmode=none. Enable the OS keyboard before its pointer handler
            // focuses that sink. Do not open a second, full-screen keyboard.
            function enableNativeKeyboard() {
                const sink = field.shadowRoot?.querySelector('[part~="keyboard-sink"]');
                if (sink) sink.setAttribute('inputmode','text');
                bindKeyboardSink();
            }
            field.addEventListener('focus',() => { activePart = field; enableNativeKeyboard(); });
            field.addEventListener('pointerdown',() => {
                activePart = field; enableNativeKeyboard();
            },true);
            field.addEventListener('click',() => {
                if (input.disabled || input.readOnly) return;
                enableNativeKeyboard();
                if (compact()) {
                    win.mathVirtualKeyboard?.hide();
                    focusSafely(field);
                }
            });
            field.addEventListener('mount',enableNativeKeyboard);
            win.queueMicrotask(enableNativeKeyboard);
            field.addEventListener('input',event => {
                event.stopPropagation(); activePart = field; syncDraft();
            });
            function removeFormulaAtBoundary(direction) {
                if (!rich || !rich.contains(field)) return;
                const children = Array.from(rich.children);
                const index = children.indexOf(field);
                const previous = field.previousElementSibling;
                const next = field.nextElementSibling;
                const leftPart = previous && !isMath(previous) ? previous : null;
                const rightPart = next && !isMath(next) ? next : null;
                const left = plainText(leftPart);
                const right = plainText(rightPart);
                const cursorBefore = children.slice(0,index).reduce((length,part) =>
                    length + (isMath(part) ? part.getValue('latex').length + 2 : plainText(part).length),0);
                const target = leftPart || rightPart || makeText('');
                const caret = leftPart ? left.length : 0;
                if (!leftPart && !rightPart) rich.insertBefore(target,field);
                if (leftPart) {
                    leftPart.textContent = left + right;
                    textRanges.set(leftPart,[caret,caret]);
                } else {
                    target.textContent = left + right;
                    textRanges.set(target,[0,0]);
                }
                formulaDeletionCleanups.get(field)?.();
                formulaDeletionCleanups.delete(field);
                field.remove();
                if (rightPart && rightPart !== target) rightPart.remove();
                syncDraft();
                if (rich?.querySelector('math-field')) {
                    if (rich.contains(target)) placeTextCaret(target,caret);
                } else {
                    const plain = input.value;
                    closeRich();
                    focusSafely(input);
                    const position = Math.min(cursorBefore,plain.length);
                    try { input.setSelectionRange(position,position); } catch (_error) {}
                    input.dispatchEvent(new win.Event('input',{bubbles:true}));
                }
            }
            function handleFormulaDeletion(event) {
                if (!event.composedPath?.().includes(field)) return;
                if (event.isComposing || event.keyCode === 229 || input.disabled || input.readOnly) return;
                const direction = event.type === 'keydown'
                    ? (event.key === 'Backspace' ? 'backward' : event.key === 'Delete' ? 'forward' : null)
                    : (event.inputType?.endsWith('Backward') ? 'backward' : event.inputType?.endsWith('Forward') ? 'forward' : null);
                if (!direction) return;
                const range = field.selection?.ranges?.[0] || [field.position,field.position];
                const start = Math.min(range[0],range[1]);
                const end = Math.max(range[0],range[1]);
                const collapsed = start === end;
                const wholeSelection = !collapsed && start <= 0 && end >= field.lastOffset;
                const atBoundary = collapsed && (direction === 'backward' ? start <= 0 : end >= field.lastOffset);
                const hasUnfilledSlots = /\\placeholder/.test(field.getValue('latex') || '');
                // Never let the browser remove the entire math-field while it
                // still contains editable slots. Selected placeholders remain
                // editable by MathLive; boundary deletion is safely ignored.
                if (hasUnfilledSlots) {
                    if (collapsed && atBoundary) {
                        event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation?.();
                    }
                    return;
                }
                if (!wholeSelection && !atBoundary) return;
                event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation?.();
                removeFormulaAtBoundary(direction);
            }
            function handleNativeDeletion(event) {
                if (event.defaultPrevented || event.isComposing || input.disabled || input.readOnly) return;
                const command = event.inputType === 'deleteContentBackward' ? 'deleteBackward'
                    : event.inputType === 'deleteContentForward' ? 'deleteForward' : null;
                if (!command) return;
                // Some OS keyboards send beforeinput without a Backspace or Delete keydown.
                event.preventDefault();
                field.executeCommand(command);
            }
            let keyboardSink = null;
            function bindKeyboardSink() {
                const sink = field.shadowRoot?.querySelector('[part~="keyboard-sink"]');
                if (!sink || sink === keyboardSink) return;
                unbindKeyboardSink();
                keyboardSink = sink;
                sink.addEventListener('keydown',handleFormulaDeletion,true);
                sink.addEventListener('beforeinput',handleFormulaDeletion,true);
                sink.addEventListener('beforeinput',handleNativeDeletion,true);
            }
            function unbindKeyboardSink() {
                keyboardSink?.removeEventListener('keydown',handleFormulaDeletion,true);
                keyboardSink?.removeEventListener('beforeinput',handleFormulaDeletion,true);
                keyboardSink?.removeEventListener('beforeinput',handleNativeDeletion,true);
            }
            field.addEventListener('keydown',handleFormulaDeletion,true);
            field.addEventListener('beforeinput',handleFormulaDeletion,true);
            doc.addEventListener('keydown',handleFormulaDeletion,true);
            doc.addEventListener('beforeinput',handleFormulaDeletion,true);
            formulaDeletionCleanups.set(field,() => {
                doc.removeEventListener('keydown',handleFormulaDeletion,true);
                doc.removeEventListener('beforeinput',handleFormulaDeletion,true);
                field.removeEventListener('keydown',handleFormulaDeletion,true);
                field.removeEventListener('beforeinput',handleFormulaDeletion,true);
                unbindKeyboardSink();
            });
            field.addEventListener('move-out',event => {
                const direction = event.detail?.direction;
                const neighbor = direction === 'backward' ? field.previousElementSibling
                    : direction === 'forward' ? field.nextElementSibling : null;
                if (!neighbor || !field.matches(':focus-within')) return;
                event.preventDefault();
                win.mathVirtualKeyboard?.hide();
                placeTextCaret(neighbor,direction === 'backward' ? plainText(neighbor).length : 0);
            });
            return field;
        }
        function closeRich() {
            if (!rich) return;
            if (isMath(activePart)) win.mathVirtualKeyboard?.hide();
            for (const field of rich.querySelectorAll('math-field')) {
                formulaDeletionCleanups.get(field)?.();
                formulaDeletionCleanups.delete(field);
            }
            rich.remove(); rich = null; activePart = null; lastSource = null;
            host.classList.remove('dmate-math-draft-active');
            input.removeAttribute('aria-hidden');
        }
        function openRich(source) {
            closeRich();
            rich = doc.createElement('div');
            rich.className = 'dmate-math-draft';
            rich.setAttribute('role','group');
            rich.setAttribute('aria-label',uiText('消息输入'));
            lastSource = source;
            input.value = source;
            host.insertBefore(rich,input.nextSibling);
            host.classList.add('dmate-math-draft-active');
            input.setAttribute('aria-hidden','true');
            let offset = 0;
            for (const match of source.matchAll(formulaPattern)) {
                rich.append(makeText(source.slice(offset,match.index)),makeFormula(match[1].replaceAll('□','\\placeholder{}')));
                offset = match.index + match[0].length;
            }
            const tail = makeText(source.slice(offset));
            rich.append(tail); activePart = tail; lastSource = source;
            updateRichAvailability();
        }
        function updateRichAvailability() {
            if (!rich) return;
            const locked = Boolean(input.disabled || input.readOnly);
            for (const part of rich.children) {
                if (isMath(part)) part.readOnly = locked;
                else part.contentEditable = locked ? 'false' : 'plaintext-only';
            }
        }
        function syncDraft() {
            if (!rich) return;
            const value = Array.from(rich.children,part => {
                if (!isMath(part)) return plainText(part);
                const latex = part.getValue('latex');
                return latex ? '$'+latex+'$' : '';
            }).join('');
            lastSource = value;
            input.value = value;
            input.dispatchEvent(new win.Event('input',{bubbles:true}));
            requestPanelPosition();
        }
        function refreshRich() {
            if (rich && input.value !== lastSource) {
                if (/\$[^$\n]+\$/.test(input.value)) openRich(input.value);
                else closeRich();
            } else if (!rich && !pendingRestore && /\$[^$\n]+\$/.test(input.value)) {
                // Restored drafts must also use rendered formula elements.
                const snapshot = input.value;
                pendingRestore = true;
                ensureMathLive(win).then(() => {
                    if (!destroyed && !rich && !pendingTemplate && input.value === snapshot) {
                        openRich(snapshot); input.dispatchEvent(new win.Event('input',{bubbles:true}));
                    }
                }).catch(() => {}).finally(() => { pendingRestore = false; });
            }
            updateRichAvailability();
            return rich;
        }
        function placeTextCaret(part,offset) {
            focusSafely(part);
            const range = doc.createRange();
            const walker = doc.createTreeWalker(part,win.NodeFilter.SHOW_TEXT);
            let remaining = offset, node;
            while ((node = walker.nextNode())) {
                if (remaining <= node.length) { range.setStart(node,remaining); break; }
                remaining -= node.length;
            }
            if (!node) { range.selectNodeContents(part); range.collapse(false); }
            else range.collapse(true);
            const selection = win.getSelection(); selection.removeAllRanges(); selection.addRange(range);
            textRanges.set(part,[offset,offset]);
        }
        function insertIntoText(part,value) {
            const text = plainText(part);
            const [start,end] = textRanges.get(part) || [text.length,text.length];
            part.textContent = text.slice(0,start)+value+text.slice(end);
            const caret = start+value.length;
            textRanges.set(part,[caret,caret]);
            if (!compact()) placeTextCaret(part,caret);
            syncDraft();
        }
        function insertMathTemplate(field,template) {
            const selectedSlot = template.id === 'root' ? 1 : 0;
            let index = 0;
            const structure = template.latex.replaceAll('□',() => {
                if (index++ !== selectedSlot) return '#?';
                if (template.postfix || template.id === 'fraction') return '#@';
                return field.selectionIsCollapsed ? '#?' : '#0';
            });
            field.insert(structure,{
                format:'latex',mode:'math',selectionMode:'placeholder',focus:false,feedback:false
            });
            activePart = field;
            focusSafely(field);
            syncDraft();
        }
        function selectedAsLatex(selected) {
            // Preserve mathematical symbols and ordinary identifiers. For prose,
            // use a text atom; never interpret arbitrary selected markup as HTML.
            if (/^[\p{L}\p{N}+\-−=∪∩∈∉∧∨¬⊕→↔∀∃≡≤≥≠()|., ]+$/u.test(selected) && !/[\u3400-\u9fff]/u.test(selected)) return selected;
            const escaped = selected.replace(/[\\{}%$&#_^~]/g,c => ({
                '\\':'\\textbackslash{}','{':'\\{','}':'\\}','%':'\\%','$':'\\$','&':'\\&',
                '#':'\\#','_':'\\_','^':'\\textasciicircum{}','~':'\\textasciitilde{}'
            })[c]);
            return '\\text{'+escaped+'}';
        }
        function templateLatex(template,selected) {
            const selectedSlot = template.id === 'root' ? 1 : 0;
            let index = 0;
            const structure = template.latex.replaceAll('□',() =>
                index++ === selectedSlot && selected ? selectedAsLatex(selected) : '\\placeholder{}'
            );
            return '\\displaystyle' + structure;
        }
        function insertTemplate(template) {
            if (!template || input.disabled || input.readOnly) return;
            if (rich && isMath(activePart)) { insertMathTemplate(activePart,template); return; }
            const part = rich ? (activePart || rich.lastElementChild) : null;
            const source = part ? plainText(part) : input.value;
            let [start,end] = part ? (textRanges.get(part)||[source.length,source.length])
                : [input.selectionStart ?? source.length,input.selectionEnd ?? source.length];
            let selected = source.slice(start,end);
            if (template.postfix && start === end) {
                const atom = source.slice(0,start).match(/[A-Za-z0-9\u0370-\u03ff]+$/u)?.[0] || '';
                if (atom) { start -= atom.length; selected = atom; }
            }
            const body = templateLatex(template,selected);
            let field;
            if (!rich) {
                const precedingFormulas = Array.from(source.slice(0,start).matchAll(formulaPattern)).length;
                openRich(source.slice(0,start)+'$'+body+'$'+source.slice(end));
                field = rich.querySelectorAll('.dmate-draft-formula')[precedingFormulas];
            } else {
                const tail = makeText(source.slice(end));
                field = makeFormula(body);
                part.textContent = source.slice(0,start);
                textRanges.set(part,[start,start]);
                part.after(field,tail);
            }
            if (!field) return;
            activePart = field;
            // Commit the draft before moving focus: the application's focus
            // listeners can synchronously refresh the composer.
            syncDraft();
            const sink = field.shadowRoot?.querySelector('[part~="keyboard-sink"]');
            if (sink) sink.setAttribute('inputmode','text');
            field.position = 0;
            field.executeCommand('moveToNextPlaceholder');
            focusSafely(field);
        }
        function requestTemplate(template) {
            if (!template || pendingTemplate || input.disabled || input.readOnly) return;
            templateStatus.hidden = true;
            if (win.customElements.get('math-field')) {
                insertTemplate(template);
                return;
            }
            const request = {
                value:input.value, start:input.selectionStart, end:input.selectionEnd
            };
            pendingTemplate = request;
            grid.setAttribute('aria-busy','true');
            ensureMathLive(win).then(() => {
                if (pendingTemplate !== request) return;
                cancelTemplateInsertion();
                if (input.value !== request.value || input.selectionStart !== request.start
                    || input.selectionEnd !== request.end) return;
                insertTemplate(template);
            },() => {
                if (pendingTemplate !== request) return;
                cancelTemplateInsertion();
                showTemplateError();
            });
        }
        function renderTemplates() {
            for (const item of DISCRETE_TEMPLATES) {
                const key = doc.createElement('button');
                key.type = 'button';
                key.className = 'dmate-symbol-key dmate-template-key';
                key.dataset.mathTemplate = item.id;
                translateSymbolKey(key);
                key.append(makeTemplatePreview(doc,item.id));
                grid.append(key);
            }
            warmMathLive();
        }
        function renderGroup() {
            syncSymbolKeyTypography();
            tabs.replaceChildren();
            grid.replaceChildren();
            // Use the actual active conversation fill, so selected symbol tabs
            // match the sidebar in light, dark, and custom appearance themes.
            const activeSession = doc.querySelector('#sessions .session.active');
            const activeFill = activeSession ? win.getComputedStyle(activeSession).backgroundColor : '';
            if (activeFill && activeFill !== 'transparent' && activeFill !== 'rgba(0, 0, 0, 0)') {
                panel.style.setProperty('--dm-symbol-selected-bg', activeFill);
            } else {
                panel.style.removeProperty('--dm-symbol-selected-bg');
            }

            for (const group of SYMBOL_GROUPS) {
                const tab = doc.createElement('button');
                tab.type = 'button';
                tab.className = 'dmate-symbol-tab';
                tab.textContent = uiText(group.label);
                tab.dataset.symbolCategory = group.id;
                tab.setAttribute('role', 'tab');
                tab.setAttribute('aria-selected', String(group.id === activeGroup));
                tab.setAttribute('aria-pressed', String(group.id === activeGroup));
                tabs.appendChild(tab);
            }

            const selected = SYMBOL_GROUPS.find(group => group.id === activeGroup) || SYMBOL_GROUPS[0];
            grid.setAttribute('aria-label', uiText(selected.id === 'custom' ? '自定义数学格式' : '可插入的数学符号'));
            grid.classList.toggle('is-template-grid', selected.id === 'custom');
            if (selected.id === 'custom') { renderTemplates(); return; }
            const items = selected.items.map(normalizeItem).filter(item => item.value);
            if (!items.length) {
                const empty = doc.createElement('div');
                empty.className = 'dmate-symbol-empty';
                empty.textContent = uiText('该分类暂无符号。');
                grid.appendChild(empty);
                return;
            }

            for (const item of items) {
                const key = doc.createElement('button');
                key.type = 'button';
                key.className = 'dmate-symbol-key';
                if (item.display !== item.value || item.value.length > 3 || /[A-Za-z]/.test(item.value)) key.classList.add('is-text');
                const glyph = doc.createElement('span');
                glyph.textContent = item.display === item.value ? item.value : uiText(item.display);
                if (item.display === item.value) glyph.setAttribute('translate', 'no');
                key.append(glyph);
                key.dataset.symbolValue = item.value;
                key.dataset.symbolLabel = item.label;
                key.dataset.symbolDisplay = item.display;
                translateSymbolKey(key);
                grid.appendChild(key);
            }
        }

        // A body-level popover avoids overflow/transform clipping by the
        // desktop composer, Safari visual viewport and iPad split-view shell.
        function positionSymbolPanel() {
            if (!opened || panel.hidden) return;
            const viewport = win.visualViewport;
            const viewTop = viewport?.offsetTop || 0;
            const viewLeft = viewport?.offsetLeft || 0;
            const viewWidth = viewport?.width || win.innerWidth || 360;
            const viewHeight = viewport?.height || win.innerHeight || 600;
            const compact = win.matchMedia?.('(max-width:1100px)').matches ?? false;
            const phone = win.matchMedia?.('(max-width:680px)').matches ?? false;
            const width = Math.min(phone ? 312 : compact ? 340 : 360,
                Math.max(80, viewWidth - 20));
            const topbar = doc.querySelector('.mobile-topbar');
            const topbarBottom = compact && topbar
                && win.getComputedStyle(topbar).display !== 'none'
                ? topbar.getBoundingClientRect().bottom : 0;
            const topLimit = Math.max(viewTop + 10, topbarBottom + 8);
            const bottomLimit = viewTop + viewHeight - 10;
            const toggleBounds = toggle.getBoundingClientRect();
            const inputBounds = host.closest('.input')?.getBoundingClientRect()
                || toggleBounds;
            const above = Math.max(0, inputBounds.top - topLimit - 8);
            const below = Math.max(0, bottomLimit - inputBounds.bottom - 8);

            // Compact layouts prefer the space below the input when usable;
            // desktop browsers prefer above it. Both can fall back when
            // Safari toolbars, iPad multitasking or the keyboard move.
            // A header plus two rows needs roughly 200px on a phone.
            // Never prefer a cramped side just because it clears 150px.
            const preferred = compact ? 220 : 240;
            const placeBelow = compact
                ? (below >= preferred || (above < preferred && below > above))
                : (above < preferred && below > above);
            const available = placeBelow ? below : above;
            const maxHeight = Math.max(0, Math.min(compact ? 320 : 380, available));
            panel.style.setProperty('--dm-symbol-width', width + 'px');
            panel.style.setProperty('--dm-symbol-max-height', maxHeight + 'px');

            panel.classList.toggle('is-short-panel',maxHeight < 200);
            const measured = panel.getBoundingClientRect();
            const panelHeight = measured.height;
            const rawTop = placeBelow
                ? inputBounds.bottom + 8 : inputBounds.top - panelHeight - 8;
            const top = Math.max(topLimit, Math.min(rawTop, bottomLimit - panelHeight));
            const rightLimit = viewLeft + viewWidth - width - 10;
            const left = Math.max(viewLeft + 10, Math.min(
                toggleBounds.right - width + 12, rightLimit
            ));
            panel.style.setProperty('--dm-symbol-left', Math.round(left) + 'px');
            panel.style.setProperty('--dm-symbol-top', Math.round(top) + 'px');
        }

        let positionFrame = 0;
        function requestPanelPosition(event) {
            if (!opened || (event?.target instanceof win.Node && panel.contains(event.target))) return;
            if (positionFrame) return;
            positionFrame = win.requestAnimationFrame(() => {
                positionFrame = 0;
                positionSymbolPanel();
            });
        }

        function setOpen(next, restoreFocus = false) {
            opened = Boolean(next);
            panel.hidden = !opened;
            toggle.setAttribute('aria-expanded', String(opened));
            if (opened) {
                renderGroup();
                positionSymbolPanel();
                const activeTab = tabs.querySelector('[data-symbol-category="' + activeGroup + '"]');
                if (!compact()) focusSafely(activeTab);
                requestPanelPosition();
            } else {
                cancelTemplateInsertion();
                templateStatus.hidden = true;
                if (restoreFocus) focusSafely(toggle);
            }
        }

        function insertSymbol(value) {
            if (input.disabled || input.readOnly || !value) return;
            const start = input.selectionStart ?? input.value.length;
            const end = input.selectionEnd ?? start;
            if (typeof input.setRangeText === 'function') {
                input.setRangeText(value, start, end, 'end');
            } else {
                input.value = input.value.slice(0, start) + value + input.value.slice(end);
            }

            // A symbol tap is not a request to open the mobile system keyboard.
            if (!isCompactKeyboard()) focusSafely(input);
            const caret = start + value.length;
            try { input.setSelectionRange(caret,caret); } catch (_error) {}

            let inputEvent;
            try {
                inputEvent = new win.InputEvent('input', {
                    bubbles:true,
                    inputType:'insertText',
                    data:value
                });
            } catch (_error) {
                inputEvent = new win.Event('input', { bubbles:true });
            }
            input.dispatchEvent(inputEvent);
        }

        function onPanelClick(event) {
            const tab = event.target.closest?.('[data-symbol-category]');
            if (tab && panel.contains(tab)) {
                cancelTemplateInsertion();
                templateStatus.hidden = true;
                activeGroup = tab.dataset.symbolCategory;
                renderGroup();
                positionSymbolPanel();
                if (!compact()) focusSafely(tabs.querySelector('[data-symbol-category="' + activeGroup + '"]'));
                requestPanelPosition();
                return;
            }
            const template = event.composedPath().find(node => node?.matches?.('button[data-math-template]'));
            if (template && grid.contains(template)) { requestTemplate(templateById.get(template.dataset.mathTemplate)); return; }
            const key = event.target.closest?.('[data-symbol-value]');
            if (key && panel.contains(key)) {
                const value = key.dataset.symbolValue || '';
                if (rich && isMath(activePart)) {
                    if (input.disabled || input.readOnly) return;
                    if (!compact()) focusSafely(activePart);
                    activePart.insert(value,{format:'latex',mode:'math',selectionMode:'after',focus:false,feedback:false});
                    syncDraft();
                } else if (rich) insertIntoText(activePart || rich.lastElementChild,value);
                else insertSymbol(value);
            }
        }

        function preserveEditorFocus(event) {
            // Keep the active text or formula selection while pressing a key.
            // Prevent only mouse default focus; touch scrolling remains native.
            if (event.target.closest?.('[data-symbol-value],[data-math-template]')) event.preventDefault();
        }
        function onOutsidePointer(event) {
            if (!opened) return;
            if (panel.contains(event.target) || toggle.contains(event.target)) return;
            cancelTemplateInsertion();
            // Users can edit/select their formula directly in the composer.
            if (input.contains(event.target) || rich?.contains(event.target)) return;
            setOpen(false);
        }

        function onEscape(event) {
            if (event.key !== 'Escape' || !opened) return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(false, true);
        }

        function onToggleClick() { setOpen(!opened, opened); }
        const panelAnchorObserver = typeof win.ResizeObserver === 'function'
            ? new win.ResizeObserver(() => requestPanelPosition()) : null;
        for (const element of [host.closest('.input'),host.closest('.center'),doc.querySelector('.mobile-topbar')]) {
            if (element) panelAnchorObserver?.observe(element);
        }
        input.addEventListener('input',cancelTemplateInsertion);

        toggle.addEventListener('click', onToggleClick);
        toggle.addEventListener('keydown', onEscape);
        panel.addEventListener('click', onPanelClick);
        panel.addEventListener('mousedown', preserveEditorFocus);
        panel.addEventListener('keydown', onEscape);
        input.addEventListener('keydown', onEscape);
        doc.addEventListener('pointerdown', onOutsidePointer);
        win.addEventListener('resize', requestPanelPosition);
        win.visualViewport?.addEventListener('resize', requestPanelPosition);
        win.visualViewport?.addEventListener('scroll', requestPanelPosition);
        doc.addEventListener('scroll', requestPanelPosition, true);
        win.addEventListener('dmate:languagechange', refreshLanguage);

        return {
            refreshPosition: positionSymbolPanel,
            canSubmit: () => !richComposing && Date.now() >= richCommitUntil,
            refresh() {
                toggle.disabled = Boolean(input.disabled || input.readOnly);
                if (toggle.disabled && opened) setOpen(false);
                requestPanelPosition();
                return refreshRich();
            },
            destroy() {
                destroyed = true; closeRich();
                panelAnchorObserver?.disconnect();
                cancelTemplateInsertion();
                input.removeEventListener('input',cancelTemplateInsertion);
                toggle.removeEventListener('click', onToggleClick);
                toggle.removeEventListener('keydown', onEscape);
                panel.removeEventListener('click', onPanelClick);
                panel.removeEventListener('mousedown', preserveEditorFocus);
                panel.removeEventListener('keydown', onEscape);
                input.removeEventListener('keydown', onEscape);
                doc.removeEventListener('pointerdown', onOutsidePointer);
                win.removeEventListener('resize', requestPanelPosition);
                win.visualViewport?.removeEventListener('resize', requestPanelPosition);
                win.visualViewport?.removeEventListener('scroll', requestPanelPosition);
                doc.removeEventListener('scroll', requestPanelPosition, true);
                win.removeEventListener('dmate:languagechange', refreshLanguage);
                if (positionFrame) win.cancelAnimationFrame(positionFrame);
                if (existingToggle) toggle.setAttribute('aria-expanded', 'false');
                else toggle.remove();
                panel.remove();
            }
        };
    }

    function transitionConversation(center, empty, onLayout) {
        if (!center) return;
        if (center.classList.contains('chat-empty') === empty) {
            const motion = conversationMotions.get(center);
            if (motion) onLayout?.(motion.bounds());
            return;
        }
        const win = center.ownerDocument.defaultView || root;
        const capsule = center.querySelector(':scope > .input-wrap > .input');
        const mode = center.querySelector(':scope > .input-wrap > .manual-question-mode');
        const input = capsule?.querySelector('textarea');
        const targets = [capsule, mode].filter(node => node?.getClientRects().length);
        // Capture the visible frame before cancelling an interrupted transition.
        const first = targets.map(node => node.getBoundingClientRect());
        conversationMotions.get(center)?.stop();
        center.classList.toggle('chat-empty', empty);
        const reduced = win.matchMedia?.('(prefers-reduced-motion:reduce)');
        if (!capsule || !targets.length) return;
        instances.get(input)?.refresh();
        let last = targets.map(node => node.getBoundingClientRect());
        if (last.some(rect => !rect.width || !rect.height)) return;
        onLayout?.(last[targets.indexOf(capsule)]);
        if (reduced?.matches) return;
        if (first.every((rect, i) => Math.abs(rect.x-last[i].x) < .5
            && Math.abs(rect.y-last[i].y) < .5 && Math.abs(rect.width-last[i].width) < .5)) return;

        const saved = targets.map(node => ['width', 'translate', 'margin-inline'].map(property => ({
            property, value:node.style.getPropertyValue(property),
            priority:node.style.getPropertyPriority(property)
        })));
        const restore = (node, properties) => {
            for (const {property, value, priority} of properties) {
                if (value) node.style.setProperty(property, value, priority);
                else node.style.removeProperty(property);
            }
        };
        let frame = 0, stopped = false, resizeObserver = null, currentRemaining = 1;
        const applyMotion = remaining => {
            targets.forEach((node, i) => {
                const from = first[i], to = last[i];
                if (node === capsule) {
                    const width = Math.max(1, to.width + (from.width-to.width)*remaining);
                    node.style.setProperty('width', width+'px', 'important');
                    // Auto margins become zero while the interpolated capsule
                    // is wider than the centered home wrapper. Keep its center
                    // fixed there too, so the translation remains continuous.
                    node.style.setProperty('margin-inline', 'calc(50% - '+width/2+'px)', 'important');
                }
                const dx = from.x+from.width/2-to.x-to.width/2;
                const dy = from.y+from.height/2-to.y-to.height/2;
                node.style.setProperty('translate', dx*remaining+'px '+dy*remaining+'px', 'important');
            });
        };
        const stop = () => {
            if (stopped) return;
            stopped = true;
            win.cancelAnimationFrame(frame);
            resizeObserver?.disconnect();
            targets.forEach((node, i) => restore(node, saved[i]));
            reduced?.removeEventListener?.('change', stop);
            conversationMotions.delete(center);
            delete center.dataset.composerMotion;
            const instance = instances.get(input);
            instance?.refresh();
            // The symbol panel follows the composer once, after the layout settles.
            instance?.refreshPosition();
        };
        conversationMotions.set(center, {stop, bounds:() => last[targets.indexOf(capsule)]});
        center.dataset.composerMotion = 'moving';
        reduced?.addEventListener?.('change', stop);

        // A sidebar/window resize can change the final destination during the
        // motion. Re-measure only on that external layout change, never per frame.
        if (typeof win.ResizeObserver === 'function') {
            const initialSize = center.getBoundingClientRect();
            let observedWidth = initialSize.width, observedHeight = initialSize.height;
            resizeObserver = new win.ResizeObserver(entries => {
                if (stopped) return;
                const size = entries[0]?.contentRect;
                if (!size || (Math.abs(size.width-observedWidth) < .5
                    && Math.abs(size.height-observedHeight) < .5)) return;
                observedWidth = size.width;
                observedHeight = size.height;
                // Read the natural destination without the current motion styles,
                // then restore the exact in-flight frame before the next paint.
                targets.forEach((node, i) => restore(node, saved[i]));
                const next = targets.map(node => node.getBoundingClientRect());
                if (next.every(rect => rect.width > 0 && rect.height > 0)) {
                    last = next;
                    onLayout?.(last[targets.indexOf(capsule)]);
                }
                applyMotion(currentRemaining);
            });
            resizeObserver.observe(center);
        }

        // Match the sidebar's .22s cubic-bezier(.2,.8,.2,1) without forcing
        // layout reads during animation.
        const ease = progress => {
            let low = 0, high = 1;
            for (let i = 0; i < 16; i++) {
                const t = (low+high)/2, inverse = 1-t;
                const x = .6*inverse*inverse*t + .6*inverse*t*t + t*t*t;
                if (x < progress) low = t; else high = t;
            }
            const t = (low+high)/2, inverse = 1-t;
            return 2.4*inverse*inverse*t + 3*inverse*t*t + t*t*t;
        };
        // Move on the first available frame rather than painting a second
        // stationary frame. Long synchronous renders can consume at most one
        // frame of motion before painting, keeping the rest visible.
        const queuedAt = win.performance.now();
        let started = null;
        const tick = now => {
            if (stopped) return;
            if (!center.isConnected || capsule.closest('.input-wrap')?.hidden) { stop(); return; }
            if (now !== null && started === null) {
                const elapsed = Math.max(0, win.performance.now()-queuedAt);
                started = now-Math.min(1000/60, elapsed);
            }
            const progress = now === null ? 0 : Math.min(1, Math.max(0, (now-started)/220));
            if (progress >= 1) { stop(); return; }
            currentRemaining = 1-ease(progress);
            applyMotion(currentRemaining);
            frame = win.requestAnimationFrame(tick);
        };
        tick(null);
    }

    function mount(options) {
        const input = options.input;
        if (!input) throw new Error('消息输入框未加载。');
        if (instances.has(input)) return instances.get(input);
        const win = input.ownerDocument.defaultView || root;
        const composer = input.closest('.input');
        const symbolKeyboard = mountSymbolKeyboard(input, win, options.onSend);
        let composing = false, commitUntil = 0, destroyed = false, previousWidth = -1;
        function refresh() {
            if (destroyed) return;
            const visibleInput = symbolKeyboard?.refresh() || input;
            const style = win.getComputedStyle(input);
            const line = Number.parseFloat(style.lineHeight) || 24;
            const padding = (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0);
            const minimum = Math.max(Number.parseFloat(style.minHeight) || 0, line + padding);
            const viewport = win.visualViewport?.height || win.innerHeight || 700;
            const maximum = Math.max(minimum, Math.min(line * 6 + padding, Math.max(96, viewport * .3)));
            visibleInput.style.setProperty('max-height', maximum + 'px', 'important');
            visibleInput.style.setProperty('height', 'auto', 'important');
            const measured = visibleInput.scrollHeight || minimum;
            const height = Math.max(minimum, Math.min(maximum, measured));
            visibleInput.style.setProperty('height', height + 'px', 'important');
            visibleInput.style.setProperty('overflow-y', measured > maximum + 1 ? 'auto' : 'hidden', 'important');
            composer?.classList.toggle('composer-expanded', height > minimum + 2);
        }
        const compositionStart = () => { composing = true; };
        const compositionEnd = () => { composing = false; commitUntil = Date.now() + 40; refresh(); };
        function keydown(event) {
            if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey
                || composing || event.isComposing || event.keyCode === 229 || Date.now() < commitUntil) return;
            // Enter submits on every device; Shift+Enter remains a newline.
            event.preventDefault();
            if (!input.disabled && !input.readOnly) options.onSend?.();
        }
        const widthObserver = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(() => {
            const width = input.clientWidth;
            if (width !== previousWidth) { previousWidth = width; refresh(); }
        }) : null;
        widthObserver?.observe(input);
        input.addEventListener('input', refresh);
        input.addEventListener('compositionstart', compositionStart);
        input.addEventListener('compositionend', compositionEnd);
        input.addEventListener('keydown', keydown);
        win.addEventListener('resize', refresh);
        win.visualViewport?.addEventListener('resize', refresh);
        const api = { refresh, canSubmit: () => !composing && Date.now() >= commitUntil && (symbolKeyboard?.canSubmit() ?? true),
            refreshPosition() { symbolKeyboard?.refreshPosition(); }, destroy() {
            if (destroyed) return;
            destroyed = true; widthObserver?.disconnect();
            symbolKeyboard?.destroy();
            input.removeEventListener('input', refresh);
            input.removeEventListener('compositionstart', compositionStart);
            input.removeEventListener('compositionend', compositionEnd);
            input.removeEventListener('keydown', keydown);
            win.removeEventListener('resize', refresh);
            win.visualViewport?.removeEventListener('resize', refresh);
            instances.delete(input);
        } };
        instances.set(input, api); refresh();
        return api;
    }
    root.DMateChatComposer = { mount, transitionConversation };
})(typeof window !== 'undefined' ? window : globalThis);
