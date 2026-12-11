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


    // Discrete-math structures: preview markup is fixed, never user-supplied.
    const slot = '<i class="dmate-template-slot"></i>';
    const stack = (a,b,bar=false) => '<span class="dmate-template-stack'+(bar?' has-bar':'')+'">'+a+'<span>'+b+'</span></span>';
    const scripts = (base,upper,lower) => '<span class="dmate-template-scripts">'+base+stack(upper,lower)+'</span>';
    const rootSign = (degree='') => '<span class="dmate-template-root">'+(degree?'<sup>'+degree+'</sup>':'')+'√<span>'+slot+'</span></span>';
    const accent = mark => '<span class="dmate-template-accent"><span>'+mark+'</span>'+slot+'</span>';
    const matrix = '<span class="dmate-template-matrix">'+slot+slot+slot+slot+'</span>';
    const T = (id,zh,en,latex,preview,postfix=false) => ({id,zh,en,latex,preview,postfix});
    const DISCRETE_TEMPLATES = [
        T('sup','上标','Superscript','□^{□}',scripts('x',slot,''),true),
        T('sub','下标','Subscript','□_{□}',scripts('x','',slot),true),
        T('overline','上横线','Overline',String.raw`\overline{□}`,'<span class="dmate-template-overline">'+slot+'</span>',true),
        T('fraction','分式','Fraction',String.raw`\frac{□}{□}`,stack(slot,slot,true)),
        T('sqrt','平方根','Square root',String.raw`\sqrt{□}`,rootSign()),
        T('root','多次方根','Nth root',String.raw`\sqrt[□]{□}`,rootSign(slot)),
        T('vector','向量','Vector',String.raw`\vec{□}`,accent('→'),true),
        T('hat','尖帽','Hat',String.raw`\hat{□}`,accent('⌃'),true),
        T('abs','绝对值／基数','Absolute value / cardinality',String.raw`\left|□\right|`,'|'+slot+'|'),
        T('sum','求和','Summation',String.raw`\sum_{□}^{□}□`,scripts('∑',slot,slot)),
        T('product','连乘','Product',String.raw`\prod_{□}^{□}□`,scripts('∏',slot,slot)),
        T('binomial','组合数','Binomial coefficient',String.raw`\binom{□}{□}`,'('+stack(slot,slot)+')'),
        T('both','上下标','Subscript and superscript','□_{□}^{□}',scripts('x',slot,slot),true),
        T('set','集合','Set',String.raw`\{□\}`,'{'+slot+'}'),
        T('builder','集合构造式','Set builder',String.raw`\{□\mid □\}`,'{'+slot+'|'+slot+'}'),
        T('pair','有序对','Ordered pair','(□,□)','('+slot+','+slot+')'),
        T('tuple','有序三元组','Ordered triple','(□,□,□)','('+slot+','+slot+','+slot+')'),
        T('floor','向下取整','Floor',String.raw`\lfloor □\rfloor`,'⌊'+slot+'⌋'),
        T('ceil','向上取整','Ceiling',String.raw`\lceil □\rceil`,'⌈'+slot+'⌉'),
        T('matrix','矩阵','Matrix',String.raw`\begin{bmatrix}□&□\\□&□\end{bmatrix}`,'['+matrix+']'),
        T('det','行列式','Determinant',String.raw`\begin{vmatrix}□&□\\□&□\end{vmatrix}`,'|'+matrix+'|'),
        T('cases','分段定义','Piecewise definition',String.raw`\begin{cases}□&□\\□&□\end{cases}`,'{'+matrix),
        T('map','函数映射','Function mapping',String.raw`□:□\to □`,slot+':'+slot+'→'+slot),
        T('mod','模同余','Modular congruence',String.raw`□\equiv □\pmod{□}`,slot+'≡'+slot+' <small>mod</small>'+slot),
        T('forall','全称量化','Universal quantification',String.raw`\forall □\in □,\;□`,'∀'+slot+'∈'+slot),
        T('exists','存在量化','Existential quantification',String.raw`\exists □\in □,\;□`,'∃'+slot+'∈'+slot)
    ];
    const templateById = new Map(DISCRETE_TEMPLATES.map(item => [item.id,item]));

    function mountSymbolKeyboard(input, win) {
        const doc = input.ownerDocument;
        const host = input.parentElement;
        if (!host) return null;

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

        panel.append(header, tabs, grid);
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
            refreshSlotLabels();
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

        function insertTemplate(template) {
            if (!template || input.disabled || input.readOnly) return;
            const source = input.value || '';
            let start = input.selectionStart ?? source.length;
            const end = input.selectionEnd ?? start;
            let selected = source.slice(start,end);
            if (selected === '□') selected = '';
            if (template.postfix && start === end) {
                const atom = source.slice(0,start).match(/[A-Za-z0-9\u0370-\u03ff]+$/u)?.[0] || '';
                if (atom) { start -= atom.length; selected = atom; }
            }
            // Reuse an existing $...$ or \(...\) expression instead of nesting delimiters.
            const before = source.slice(0,start);
            const dollars = before.replace(/\\./g,'').match(/\$/g)?.length || 0;
            const inMath = dollars % 2 === 1 || before.lastIndexOf('\\(') > before.lastIndexOf('\\)')
                || before.lastIndexOf('\\[') > before.lastIndexOf('\\]');
            const body = selected ? template.latex.replace('□',() => selected) : template.latex;
            const value = inMath ? body : '$'+body+'$';
            const first = value.indexOf('□');
            insertSymbol(value,start,end,first < 0 ? null : first);
        }

        function nextSlot(backward) {
            const value = input.value || '';
            const start = input.selectionStart ?? value.length, end = input.selectionEnd ?? start;
            const index = backward ? (start > 0 ? value.lastIndexOf('□',start-1) : -1) : value.indexOf('□',end);
            if (index >= 0) {
                if (!isCompactKeyboard()) focusSafely(input);
                input.setSelectionRange(index,index+1);
            }
        }

        function renderTemplates() {
            for (const item of DISCRETE_TEMPLATES) {
                const key = doc.createElement('button');
                key.type = 'button';
                key.className = 'dmate-symbol-key dmate-template-key';
                key.dataset.mathTemplate = item.id;
                const glyph = doc.createElement('span');
                glyph.className = 'dmate-template-glyph';
                glyph.setAttribute('aria-hidden','true');
                glyph.setAttribute('translate','no');
                glyph.innerHTML = item.preview;
                key.append(glyph);
                translateSymbolKey(key);
                grid.append(key);
            }
            for (const [direction,display,zh,en] of [
                ['previous','←','上一个公式空位','Previous formula slot'],
                ['next','→','下一个公式空位','Next formula slot']
            ]) {
                const key = doc.createElement('button');
                key.type = 'button';
                key.className = 'dmate-symbol-key';
                key.dataset.slotDirection = direction;
                key.textContent = display;
                key.dataset.slotZh = zh; key.dataset.slotEn = en;
                grid.append(key);
            }
            refreshSlotLabels();
        }
        function refreshSlotLabels() {
            for (const key of grid.querySelectorAll('[data-slot-direction]')) {
                const label = root.DMateI18n?.isEnglish?.() ? key.dataset.slotEn : key.dataset.slotZh;
                key.title = label; key.setAttribute('aria-label',label);
            }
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
            const placeBelow = compact
                ? (below >= 150 || below > above)
                : (above < 160 && below > above);
            const available = placeBelow ? below : above;
            const maxHeight = Math.max(0, Math.min(compact ? 320 : 380, available));
            panel.style.setProperty('--dm-symbol-width', width + 'px');
            panel.style.setProperty('--dm-symbol-max-height', maxHeight + 'px');

            const measured = panel.getBoundingClientRect();
            const panelHeight = Math.min(measured.height, maxHeight);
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
            if (!opened || (event?.target && panel.contains(event.target))) return;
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
                focusSafely(activeTab);
            } else if (restoreFocus) {
                focusSafely(toggle);
            }
        }

        function insertSymbol(value, rangeStart, rangeEnd, slotOffset = null) {
            if (input.disabled || input.readOnly || !value) return;
            const start = rangeStart ?? (Number.isInteger(input.selectionStart) ? input.selectionStart : input.value.length);
            const end = rangeEnd ?? (Number.isInteger(input.selectionEnd) ? input.selectionEnd : start);
            if (typeof input.setRangeText === 'function') {
                input.setRangeText(value, start, end, 'end');
            } else {
                input.value = input.value.slice(0, start) + value + input.value.slice(end);
            }

            // A symbol tap is not a request to open the mobile system keyboard.
            if (!isCompactKeyboard()) focusSafely(input);
            const caret = start + (slotOffset === null ? value.length : slotOffset);
            try { input.setSelectionRange(caret, caret + (slotOffset === null ? 0 : 1)); } catch (_error) {}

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
                activeGroup = tab.dataset.symbolCategory;
                renderGroup();
                positionSymbolPanel();
                focusSafely(tabs.querySelector('[data-symbol-category="' + activeGroup + '"]'));
                return;
            }
            const template = event.target.closest?.('[data-math-template]');
            if (template && grid.contains(template)) { insertTemplate(templateById.get(template.dataset.mathTemplate)); return; }
            const navigation = event.target.closest?.('[data-slot-direction]');
            if (navigation && grid.contains(navigation)) { nextSlot(navigation.dataset.slotDirection === 'previous'); return; }
            const key = event.target.closest?.('[data-symbol-value]');
            if (key && panel.contains(key)) insertSymbol(key.dataset.symbolValue || '');
        }

        function onOutsidePointer(event) {
            if (!opened) return;
            if (panel.contains(event.target) || toggle.contains(event.target)) return;
            // Users can edit/select their formula directly in the composer.
            if (input.contains(event.target)) return;
            setOpen(false);
        }

        function onEscape(event) {
            if (event.key !== 'Escape' || !opened) return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(false, true);
        }

        function onToggleClick() { setOpen(!opened, opened); }

        toggle.addEventListener('click', onToggleClick);
        toggle.addEventListener('keydown', onEscape);
        panel.addEventListener('click', onPanelClick);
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
            refresh() {
                toggle.disabled = Boolean(input.disabled || input.readOnly);
                if (toggle.disabled && opened) setOpen(false);
            },
            destroy() {
                toggle.removeEventListener('click', onToggleClick);
                toggle.removeEventListener('keydown', onEscape);
                panel.removeEventListener('click', onPanelClick);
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
        const symbolKeyboard = mountSymbolKeyboard(input, win);
        let composing = false, commitUntil = 0, destroyed = false, previousWidth = -1;
        function refresh() {
            if (destroyed) return;
            symbolKeyboard?.refresh();
            const style = win.getComputedStyle(input);
            const line = Number.parseFloat(style.lineHeight) || 24;
            const padding = (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0);
            const minimum = Math.max(Number.parseFloat(style.minHeight) || 0, line + padding);
            const viewport = win.visualViewport?.height || win.innerHeight || 700;
            const maximum = Math.max(minimum, Math.min(line * 6 + padding, Math.max(96, viewport * .3)));
            input.style.setProperty('max-height', maximum + 'px', 'important');
            input.style.setProperty('height', 'auto', 'important');
            const measured = input.scrollHeight || minimum;
            const height = Math.max(minimum, Math.min(maximum, measured));
            input.style.setProperty('height', height + 'px', 'important');
            input.style.setProperty('overflow-y', measured > maximum + 1 ? 'auto' : 'hidden', 'important');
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
        const api = { refresh, canSubmit: () => !composing && Date.now() >= commitUntil,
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
