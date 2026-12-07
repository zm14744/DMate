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


    const SUPERSCRIPT_MAP = Object.freeze({
        '0':'⁰','1':'¹','2':'²','3':'³','4':'⁴','5':'⁵','6':'⁶','7':'⁷','8':'⁸','9':'⁹',
        '+':'⁺','-':'⁻','−':'⁻','=':'⁼','(':'⁽',')':'⁾',
        'a':'ᵃ','b':'ᵇ','c':'ᶜ','d':'ᵈ','e':'ᵉ','f':'ᶠ','g':'ᵍ','h':'ʰ','i':'ⁱ','j':'ʲ',
        'k':'ᵏ','l':'ˡ','m':'ᵐ','n':'ⁿ','o':'ᵒ','p':'ᵖ','r':'ʳ','s':'ˢ','t':'ᵗ','u':'ᵘ',
        'v':'ᵛ','w':'ʷ','x':'ˣ','y':'ʸ','z':'ᶻ',
        'A':'ᴬ','B':'ᴮ','D':'ᴰ','E':'ᴱ','G':'ᴳ','H':'ᴴ','I':'ᴵ','J':'ᴶ','K':'ᴷ','L':'ᴸ',
        'M':'ᴹ','N':'ᴺ','O':'ᴼ','P':'ᴾ','R':'ᴿ','T':'ᵀ','U':'ᵁ','V':'ⱽ','W':'ᵂ',
        'β':'ᵝ','γ':'ᵞ','δ':'ᵟ','θ':'ᶿ','φ':'ᵠ','χ':'ᵡ'
    });
    const SUBSCRIPT_MAP = Object.freeze({
        '0':'₀','1':'₁','2':'₂','3':'₃','4':'₄','5':'₅','6':'₆','7':'₇','8':'₈','9':'₉',
        '+':'₊','-':'₋','−':'₋','=':'₌','(':'₍',')':'₎',
        'a':'ₐ','e':'ₑ','h':'ₕ','i':'ᵢ','j':'ⱼ','k':'ₖ','l':'ₗ','m':'ₘ','n':'ₙ','o':'ₒ',
        'p':'ₚ','r':'ᵣ','s':'ₛ','t':'ₜ','u':'ᵤ','v':'ᵥ','x':'ₓ',
        'β':'ᵦ','γ':'ᵧ','ρ':'ᵨ','φ':'ᵩ','χ':'ᵪ'
    });
    function toScriptText(value, map) {
        return Array.from(String(value)).map(character => map[character] || character).join('');
    }
    function toOverlineText(value) {
        return Array.from(String(value)).map(character =>
            /\s/u.test(character) ? character : character + '\u0305'
        ).join('');
    }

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
        let customTarget = null;
        let customValues = { superscript:{base:'',detail:''}, subscript:{base:'',detail:''}, overline:{content:''} };

        function translateSymbolKey(key) {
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
            for (const key of grid.querySelectorAll('[data-symbol-value]')) translateSymbolKey(key);
            for (const node of grid.querySelectorAll('[data-i18n-text]')) node.textContent = uiText(node.dataset.i18nText);
            for (const field of grid.querySelectorAll('[data-i18n-placeholder]')) field.placeholder = uiText(field.dataset.i18nPlaceholder);
            for (const field of grid.querySelectorAll('[data-i18n-aria]')) field.setAttribute('aria-label', uiText(field.dataset.i18nAria));
            const empty = grid.querySelector('.dmate-symbol-empty');
            if (empty) empty.textContent = uiText('该分类暂无符号。');
            requestPanelPosition();
        }

        function focusSafely(element) {
            try { element?.focus({ preventScroll:true }); }
            catch (_error) { element?.focus?.(); }
        }

        function captureCustomTarget() {
            const source = input.value || '';
            const start = Number.isInteger(input.selectionStart) ? input.selectionStart : source.length;
            const end = Number.isInteger(input.selectionEnd) ? input.selectionEnd : start;
            const selected = source.slice(start, end);
            if (selected) return { source, start, end, base:selected };
            const atom = source.slice(0, start).match(/[A-Za-z0-9\u0370-\u03ff]+$/u);
            const base = atom?.[0] || '';
            return { source, start:start - base.length, end, base };
        }

        function prepareCustomTarget() {
            const next = captureCustomTarget();
            const changed = !customTarget || customTarget.source !== next.source
                || customTarget.start !== next.start || customTarget.end !== next.end;
            if (!changed) return;
            customTarget = next;
            customValues = {
                superscript:{ base:next.base, detail:'' },
                subscript:{ base:next.base, detail:'' },
                overline:{ content:next.base }
            };
        }

        function createCustomField(parent, fieldKey, labelKey, placeholderKey, value) {
            const wrapper = doc.createElement('label');
            wrapper.className = 'dmate-symbol-custom-field';
            const caption = doc.createElement('span');
            caption.dataset.i18nText = labelKey;
            caption.textContent = uiText(labelKey);
            const field = doc.createElement('input');
            field.type = 'text';
            field.autocomplete = 'off';
            field.autocapitalize = 'off';
            field.spellcheck = false;
            field.value = value || '';
            field.placeholder = uiText(placeholderKey);
            field.dataset.customField = fieldKey;
            field.dataset.i18nPlaceholder = placeholderKey;
            field.dataset.i18nAria = labelKey;
            field.setAttribute('aria-label', uiText(labelKey));
            wrapper.append(caption, field);
            parent.append(wrapper);
        }

        function updateCustomCard(card) {
            if (!card) return;
            const kind = card.dataset.customKind;
            const base = card.querySelector('[data-custom-field="base"]')?.value || '';
            const detail = kind === 'overline'
                ? card.querySelector('[data-custom-field="content"]')?.value || ''
                : card.querySelector('[data-custom-field="detail"]')?.value || '';
            const button = card.querySelector('[data-custom-insert]');
            if (button) button.disabled = kind === 'overline'
                ? !detail.trim()
                : !base.trim() || !detail.trim();
        }

        function createCustomCard(kind, titleKey, preview, fields) {
            const card = doc.createElement('section');
            card.className = 'dmate-symbol-custom-card';
            card.dataset.customKind = kind;
            const head = doc.createElement('div');
            head.className = 'dmate-symbol-custom-head';
            const title = doc.createElement('span');
            title.className = 'dmate-symbol-custom-title';
            title.dataset.i18nText = titleKey;
            title.textContent = uiText(titleKey);
            const sample = doc.createElement('span');
            sample.className = 'dmate-symbol-custom-preview';
            sample.textContent = preview;
            head.append(title, sample);

            const fieldRow = doc.createElement('div');
            fieldRow.className = 'dmate-symbol-custom-fields';
            if (fields.length === 1) fieldRow.classList.add('is-single');
            for (const field of fields) {
                createCustomField(fieldRow, field.key, field.label, field.placeholder,
                    customValues[kind][field.key]);
            }

            const button = doc.createElement('button');
            button.type = 'button';
            button.className = 'dmate-symbol-custom-insert';
            button.dataset.customInsert = kind;
            button.dataset.i18nText = '插入';
            button.dataset.i18nAria = '插入';
            button.textContent = uiText('插入');
            button.setAttribute('aria-label', uiText('插入'));
            fieldRow.append(button);
            card.append(head, fieldRow);
            grid.append(card);
            updateCustomCard(card);
        }

        function renderCustomGroup() {
            prepareCustomTarget();
            grid.setAttribute('aria-label', uiText('自定义数学格式'));
            createCustomCard('superscript', '上标', 'xⁿ', [
                { key:'base', label:'底数', placeholder:'输入底数' },
                { key:'detail', label:'上标内容', placeholder:'输入上标内容' }
            ]);
            createCustomCard('subscript', '下标', 'xₙ', [
                { key:'base', label:'底数', placeholder:'输入底数' },
                { key:'detail', label:'下标内容', placeholder:'输入下标内容' }
            ]);
            createCustomCard('overline', '上横线', 'A̅', [
                { key:'content', label:'横线内容', placeholder:'输入需要添加横线的内容' }
            ]);
        }

        function onCustomInput(event) {
            const field = event.target.closest?.('[data-custom-field]');
            if (!field || !grid.contains(field)) return;
            const card = field.closest('[data-custom-kind]');
            if (!card) return;
            const kind = card.dataset.customKind;
            customValues[kind][field.dataset.customField] = field.value;
            updateCustomCard(card);
        }

        function insertCustomFormat(kind) {
            if (input.disabled || input.readOnly) return;
            const card = grid.querySelector('[data-custom-kind="' + kind + '"]');
            if (!card) return;
            const base = kind === 'overline'
                ? card.querySelector('[data-custom-field="content"]')?.value || ''
                : card.querySelector('[data-custom-field="base"]')?.value || '';
            const detail = card.querySelector('[data-custom-field="detail"]')?.value || '';
            if (kind === 'overline' ? !base.trim() : (!base.trim() || !detail.trim())) return;

            const inserted = kind === 'superscript'
                ? base + toScriptText(detail, SUPERSCRIPT_MAP)
                : kind === 'subscript'
                    ? base + toScriptText(detail, SUBSCRIPT_MAP)
                    : toOverlineText(base);
            const target = customTarget && customTarget.source === input.value
                ? customTarget : captureCustomTarget();
            const start = target.start;
            const end = target.end;

            if (typeof input.setRangeText === 'function') {
                input.setRangeText(inserted, start, end, 'end');
            } else {
                input.value = input.value.slice(0, start) + inserted + input.value.slice(end);
            }
            focusSafely(input);
            const caret = start + inserted.length;
            try { input.setSelectionRange(caret, caret); } catch (_error) {}

            let inputEvent;
            try {
                inputEvent = new win.InputEvent('input', {
                    bubbles:true,
                    inputType:'insertText',
                    data:inserted
                });
            } catch (_error) {
                inputEvent = new win.Event('input', { bubbles:true });
            }
            input.dispatchEvent(inputEvent);

            customTarget = { source:input.value, start, end:start + inserted.length, base:inserted };
            customValues = {
                superscript:{ base:inserted, detail:'' },
                subscript:{ base:inserted, detail:'' },
                overline:{ content:inserted }
            };
            for (const [cardKind, values] of Object.entries(customValues)) {
                const currentCard = grid.querySelector('[data-custom-kind="' + cardKind + '"]');
                if (!currentCard) continue;
                for (const [fieldKey, value] of Object.entries(values)) {
                    const field = currentCard.querySelector('[data-custom-field="' + fieldKey + '"]');
                    if (field) field.value = value;
                }
                updateCustomCard(currentCard);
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
            grid.classList.toggle('is-custom', selected.id === 'custom');
            if (selected.id === 'custom') { renderCustomGroup(); return; }
            grid.setAttribute('aria-label', uiText('可插入的数学符号'));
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
            if (!opened) customTarget = null;
            if (opened) {
                renderGroup();
                positionSymbolPanel();
                const activeTab = tabs.querySelector('[data-symbol-category="' + activeGroup + '"]');
                focusSafely(activeTab);
            } else if (restoreFocus) {
                focusSafely(toggle);
            }
        }

        function insertSymbol(value) {
            if (input.disabled || input.readOnly || !value) return;
            let start = Number.isInteger(input.selectionStart) ? input.selectionStart : input.value.length;
            let end = Number.isInteger(input.selectionEnd) ? input.selectionEnd : start;
            if (typeof input.setRangeText === 'function') {
                input.setRangeText(value, start, end, 'end');
            } else {
                input.value = input.value.slice(0, start) + value + input.value.slice(end);
            }

            focusSafely(input);
            const caret = start + value.length;
            try { input.setSelectionRange(caret, caret); } catch (_error) {}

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
            const customAction = event.target.closest?.('[data-custom-insert]');
            if (customAction && panel.contains(customAction)) {
                insertCustomFormat(customAction.dataset.customInsert || '');
                return;
            }
            const key = event.target.closest?.('[data-symbol-value]');
            if (key && panel.contains(key)) {
                insertSymbol(key.dataset.symbolValue || '');
            }
        }

        function onOutsidePointer(event) {
            if (!opened) return;
            if (panel.contains(event.target) || toggle.contains(event.target)) return;
            setOpen(false);
        }

        function onEscape(event) {
            if (event.key !== 'Escape' || !opened) return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(false, true);
        }

        function onPanelKeydown(event) {
            if (event.key === 'Enter' && event.target.matches?.('.dmate-symbol-custom-field input')) {
                event.preventDefault();
                const button = event.target.closest('[data-custom-kind]')?.querySelector('[data-custom-insert]');
                if (button && !button.disabled) button.click();
                return;
            }
            onEscape(event);
        }

        function onToggleClick() { setOpen(!opened, opened); }

        toggle.addEventListener('click', onToggleClick);
        toggle.addEventListener('keydown', onEscape);
        panel.addEventListener('click', onPanelClick);
        panel.addEventListener('input', onCustomInput);
        panel.addEventListener('keydown', onPanelKeydown);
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
                panel.removeEventListener('input', onCustomInput);
                panel.removeEventListener('keydown', onPanelKeydown);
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
