(function (root) {
    'use strict';
    const instances = new WeakMap();

    const SYMBOL_GROUPS = [
        { id:'logic', label:'逻辑', items:[
            ["¬","逻辑非"], ["∧","合取"], ["∨","析取"], ["⊕","异或"],
            ["→","蕴含"], ["↔","等价"], ["⇒","推出"], ["⇔","等价推出"],
            ["∀","全称量词"], ["∃","存在量词"], ["∄","不存在"], ["⊤","永真"],
            ["⊥","矛盾／假"], ["⊢","语法可证"], ["⊨","语义蕴含"], ["⊭","不语义蕴含"],
            ["∴","所以"], ["∵","因为"]
        ]},
        { id:'sets', label:'集合', items:[
            ["∈","属于"], ["∉","不属于"], ["∋","包含元素"], ["∌","不包含元素"],
            ["⊆","子集或等于"], ["⊊","真子集"], ["⊂","子集（依教材约定）"], ["⊇","超集或等于"],
            ["⊋","真超集"], ["⊃","超集（依教材约定）"], ["∪","并集"], ["∩","交集"],
            ["∅","空集"], ["∖","集合差"], ["℘","幂集"], ["×","笛卡尔积"],
            ["∁","补集"], ["⊄","非子集"], ["⊈","非子集或等于"]
        ]},
        { id:'relations', label:'关系', items:[
            ["≠","不等于"], ["≡","恒等／同余"], ["≢","不恒等"], ["≈","约等于"],
            ["≉","不约等于"], ["∼","等价／相似关系"], ["≃","相似"], ["≤","小于等于"],
            ["≥","大于等于"], ["≪","远小于"], ["≫","远大于"], ["∝","正比于"],
            ["∥","平行"], ["⊥","垂直"], ["∘","关系复合"], ["≺","先于"],
            ["≼","不严格先于"], ["∣","整除"], ["∑","求和"], ["∏","连乘"]
        ]},
        { id:'number', label:'数论', items:[
            ["ℕ","自然数集"], ["ℤ","整数集"], ["ℚ","有理数集"], ["ℝ","实数集"],
            ["ℂ","复数集"], ["∣","整除"], ["∤","不整除"], ["≡","同余"],
            ["∞","无穷大"], ["⌊x⌋","向下取整"], ["⌈x⌉","向上取整"], ["√n","平方根"]
        ]},
        { id:'greek', label:'希腊', items:[
            ["α","alpha"], ["β","beta"], ["γ","gamma"], ["δ","delta"],
            ["ε","epsilon"], ["ζ","zeta"], ["η","eta"], ["θ","theta"],
            ["ι","iota"], ["κ","kappa"], ["λ","lambda"], ["μ","mu"],
            ["ν","nu"], ["ξ","xi"], ["π","pi"], ["ρ","rho"],
            ["σ","sigma"], ["τ","tau"], ["υ","upsilon"], ["φ","phi"],
            ["χ","chi"], ["ψ","psi"], ["ω","omega"], ["Γ","Gamma"],
            ["Δ","Delta"], ["Θ","Theta"], ["Λ","Lambda"], ["Π","Pi"],
            ["Σ","Sigma"], ["Φ","Phi"], ["Ψ","Psi"], ["Ω","Omega"]
        ]},
        { id:'custom', label:'自定义', items:[
            ["□ⁿ","自定义上标","上标"], ["□ₙ","自定义下标","下标"], ["□̅","上横线","上横线"]
        ]},
    ];

    // Insert LaTeX templates into the existing plain-text composer.
    function customSymbolEdit(source, start, end, key) {
        if (!['□ⁿ', '□ₙ', '□̅'].includes(key)) return null;
        const overline = key === '□̅';
        const operator = key === '□ⁿ' ? '^' : '_';
        const selected = source.slice(start, end);
        let prefix = '', suffix = '', base = selected;
        let open = null, lastClosed = null;
        for (let i = 0; i < start;) {
            if (source[i] === '\\') { i += 2; continue; }
            if (source[i] !== '$') { i++; continue; }
            const delimiter = source[i + 1] === '$' ? '$$' : '$';
            if (!open) open = { index:i, delimiter };
            else if (open.delimiter === delimiter) {
                lastClosed = { ...open, end:i + delimiter.length };
                open = null;
            }
            i += delimiter.length;
        }
        const whole = selected.match(/^(\$\$|\$)([\s\S]+)\1$/);
        if (!open && whole) {
            prefix = suffix = whole[1];
            base = whole[2];
        } else if (!open && !selected && lastClosed?.end === start) {
            start = lastClosed.index;
            prefix = suffix = lastClosed.delimiter;
            base = source.slice(start + prefix.length, end - suffix.length);
        } else if (open) {
            if (!selected && !overline && start > open.index + open.delimiter.length
                && /\S/.test(source[start - 1])) {
                return { start, end, value:operator + '{}', caret:start + 2 };
            }
            if (!selected && overline) {
                const tail = source.slice(open.index + open.delimiter.length, start);
                const atom = tail.match(/(?:\\[A-Za-z]+|[A-Za-z0-9\u0370-\u03ff]+)$/u);
                if (atom) { base = atom[0]; start -= base.length; }
            }
        } else {
            prefix = suffix = '$';
            if (!selected) {
                const atom = source.slice(0, start).match(/[A-Za-z0-9\u0370-\u03ff]+$/u);
                if (atom) { base = atom[0]; start -= base.length; }
            }
        }
        if (overline) {
            const value = prefix + '\\overline{' + base + '}' + suffix;
            return { start, end, value, caret:base ? start + value.length : start + prefix.length + '\\overline{'.length };
        }
        const atom = /^(?:[\p{L}\p{N}]|\\[A-Za-z]+)$/u.test(base) ? base : '{' + base + '}';
        const value = prefix + atom + operator + '{}' + suffix;
        return { start, end, value, caret:base ? start + prefix.length + atom.length + 2 : start + prefix.length + 1 };
    }

    function mountSymbolKeyboard(input, win) {
        const doc = input.ownerDocument;
        const host = input.parentElement;
        if (!host || host.querySelector('.dmate-symbol-keyboard')) return null;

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

        const toggle = doc.createElement('button');
        toggle.type = 'button';
        toggle.className = 'dmate-symbol-keyboard';
        toggle.setAttribute('aria-label', '数学符号键盘');
        toggle.setAttribute('title', '数学符号');
        toggle.setAttribute('aria-expanded', 'false');
        toggle.setAttribute('aria-controls', 'dmate-symbol-panel');
        toggle.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.8" y="5.2" width="18.4" height="13.6" rx="2.2"/><path d="M6.5 9h.01M10 9h.01M13.5 9h.01M17 9h.01M6.5 12.3h.01M10 12.3h.01M13.5 12.3h.01M17 12.3h.01M8.5 15.5h7"/></svg>';

        const panel = doc.createElement('div');
        panel.id = 'dmate-symbol-panel';
        panel.className = 'dmate-symbol-panel';
        panel.hidden = true;
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-label', '数学符号键盘');

        const header = doc.createElement('div');
        header.className = 'dmate-symbol-panel-head';
        const heading = doc.createElement('div');
        heading.className = 'dmate-symbol-panel-title';
        heading.textContent = '数学符号';
        header.append(heading);

        const tabs = doc.createElement('div');
        tabs.className = 'dmate-symbol-tabs';
        tabs.setAttribute('role', 'tablist');
        tabs.setAttribute('aria-label', '符号分类');

        const grid = doc.createElement('div');
        grid.className = 'dmate-symbol-grid';
        grid.setAttribute('role', 'group');
        grid.setAttribute('aria-label', '可插入的数学符号');

        panel.append(header, tabs, grid);
        host.append(toggle);
        doc.body.append(panel);

        let activeGroup = 'logic';
        let opened = false;

        function focusSafely(element) {
            try { element?.focus({ preventScroll:true }); }
            catch (_error) { element?.focus?.(); }
        }

        function renderGroup() {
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
                tab.textContent = group.label;
                tab.dataset.symbolCategory = group.id;
                tab.setAttribute('role', 'tab');
                tab.setAttribute('aria-selected', String(group.id === activeGroup));
                tab.setAttribute('aria-pressed', String(group.id === activeGroup));
                tabs.appendChild(tab);
            }

            const selected = SYMBOL_GROUPS.find(group => group.id === activeGroup) || SYMBOL_GROUPS[0];
            const items = selected.items.map(normalizeItem).filter(item => item.value);
            if (!items.length) {
                const empty = doc.createElement('div');
                empty.className = 'dmate-symbol-empty';
                empty.textContent = '该分类暂无符号。';
                grid.appendChild(empty);
                return;
            }

            for (const item of items) {
                const key = doc.createElement('button');
                key.type = 'button';
                key.className = 'dmate-symbol-key';
                if (item.display !== item.value || item.value.length > 3 || /[A-Za-z]/.test(item.value)) key.classList.add('is-text');
                key.textContent = item.display;
                key.dataset.symbolValue = item.value;
                key.dataset.symbolLabel = item.label;
                key.dataset.symbolDisplay = item.display;
                key.title = item.label;
                key.setAttribute('aria-label', item.label + '：' + item.display);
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

        function insertSymbol(value) {
            if (input.disabled || input.readOnly || !value) return;
            let start = Number.isInteger(input.selectionStart) ? input.selectionStart : input.value.length;
            let end = Number.isInteger(input.selectionEnd) ? input.selectionEnd : start;
            const edit = customSymbolEdit(input.value, start, end, value);
            if (edit) ({ start, end, value } = edit);

            if (typeof input.setRangeText === 'function') {
                input.setRangeText(value, start, end, 'end');
            } else {
                input.value = input.value.slice(0, start) + value + input.value.slice(end);
            }

            focusSafely(input);
            const caret = edit?.caret ?? start + value.length;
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

        return {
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
                if (positionFrame) win.cancelAnimationFrame(positionFrame);
                toggle.remove();
                panel.remove();
            }
        };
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
            // A mobile keyboard's Return inserts a new line. Desktop Enter
            // sends; Shift+Enter always remains available for a new line.
            if (win.matchMedia?.('(max-width:680px)').matches || win.matchMedia?.('(pointer:coarse)').matches) return;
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
        const api = { refresh, destroy() {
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
    root.DMateChatComposer = { mount };
})(typeof window !== 'undefined' ? window : globalThis);
