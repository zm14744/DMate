/* The notebook's mobile editor and analysis use the same native bottom sheet. */
(function (root) {
    'use strict';
    const mounted = new WeakMap();

    function mount(owner) {
        if (mounted.has(owner)) return mounted.get(owner);
        const document = owner.ownerDocument;
        const window = document.defaultView || root;
        const mobile = window.matchMedia('(max-width:760px)');
        const viewport = window.visualViewport;
        let current = null;
        let drag = null;
        let draggedHandle = false;

        const sheet = document.createElement('dialog');
        sheet.className = 'dcn-mobile-sheet';
        const header = document.createElement('header');
        header.className = 'dcn-sheet-head';
        const handle = document.createElement('button');
        handle.type = 'button';
        handle.className = 'dcn-sheet-handle';
        const grip = document.createElement('span');
        grip.className = 'dcn-sheet-grip';
        grip.setAttribute('aria-hidden', 'true');
        handle.append(grip);
        header.append(handle);
        const body = document.createElement('div');
        body.className = 'dcn-sheet-body';
        sheet.append(header, body);
        owner.append(sheet);
        owner.setAttribute('data-dcn-mobile-ready', '');

        function focus(target) {
            const node = typeof target === 'function' ? target() : target;
            if (node?.isConnected && !node.disabled) node.focus({ preventScroll:true });
        }

        function fitViewport() {
            const top = viewport?.offsetTop || 0;
            const bottom = Math.min(owner.getBoundingClientRect().bottom, top + (viewport?.height || window.innerHeight));
            sheet.style.setProperty('--dcn-sheet-visible-height', Math.max(0, bottom - top) + 'px');
            sheet.style.setProperty('--dcn-sheet-bottom-offset', Math.max(0, window.innerHeight - bottom) + 'px');
        }

        function endDrag() {
            if (!drag) return;
            const { id } = drag;
            drag = null;
            delete sheet.dataset.dcnSheetDragging;
            sheet.style.removeProperty('--dcn-sheet-drag-offset');
            if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
        }

        function close({ restoreFocus = false } = {}) {
            if (!current) return false;
            const previous = current;
            current = null;
            endDrag();
            if (sheet.open) sheet.close();
            previous.placeholder.replaceWith(previous.content);
            body.replaceChildren();
            delete sheet.dataset.dcnSheetState;
            viewport?.removeEventListener('resize', fitViewport);
            viewport?.removeEventListener('scroll', fitViewport);
            window.removeEventListener('resize', fitViewport);
            previous.onClose?.();
            if (restoreFocus) focus(previous.returnFocus);
            return true;
        }

        const isPeeked = () => sheet.dataset.dcnSheetState === 'peek';

        function setPeek(peek, initialFocus) {
            if (!current) return false;
            endDrag();
            const wasOpen = sheet.open;
            sheet.dataset.dcnSheetState = peek ? 'peek' : 'expanded';
            body.hidden = peek;
            handle.setAttribute('aria-expanded', String(!peek));
            const source = peek ? '展开面板' : '收起面板';
            const english = peek ? 'Expand panel' : 'Collapse panel';
            handle.setAttribute('aria-label', root.DMateI18n?.t?.(source, english) || source);
            fitViewport();
            // Keep the editor as a non-modal floating layer. The notebook list
            // remains interactive underneath so another entry opens in one tap.
            if (!wasOpen) sheet.show();
            if (initialFocus) focus(initialFocus);
            else focus(handle);
            return true;
        }

        function open(content, { label, returnFocus = document.activeElement, initialFocus, onClose, peek = false } = {}) {
            if (!mobile.matches || !owner.isConnected || !owner.contains(content)) return false;
            if (current?.content === content) {
                current.returnFocus = returnFocus;
                current.onClose = onClose;
            } else {
                close();
                const placeholder = document.createComment('notebook sheet content');
                content.before(placeholder);
                body.append(content);
                body.scrollTop = 0;
                current = { content, placeholder, returnFocus, onClose };
                viewport?.addEventListener('resize', fitViewport);
                viewport?.addEventListener('scroll', fitViewport);
                window.addEventListener('resize', fitViewport);
            }
            sheet.setAttribute('aria-label', label);
            return setPeek(peek, initialFocus);
        }

        const dismissSheet = () => {
            if (!current) return false;
            return isPeeked() ? close({ restoreFocus:true }) : setPeek(true);
        };
        // Escape must work while focus is inside the editor, not only when the
        // small sheet handle itself has focus. The first press collapses the
        // editor to its grabber; the next press closes the sheet.
        sheet.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || event.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            dismissSheet();
        });
        handle.addEventListener('click', event => {
            if (!draggedHandle || event.detail === 0) setPeek(!isPeeked());
        });
        sheet.addEventListener('cancel', event => {
            event.preventDefault();
            event.stopPropagation();
            dismissSheet();
        });
        sheet.addEventListener('close', () => {
            if (!sheet.open) dismissSheet();
        });
        sheet.addEventListener('click', event => {
            if (event.target !== sheet) return;
            const box = sheet.getBoundingClientRect();
            if (event.clientX < box.left || event.clientX > box.right
                || event.clientY < box.top || event.clientY > box.bottom) dismissSheet();
        });
        handle.addEventListener('pointerdown', event => {
            if (drag || event.button !== 0) return;
            draggedHandle = false;
            drag = { id:event.pointerId, start:event.clientY };
            handle.setPointerCapture(event.pointerId);
        });
        handle.addEventListener('pointermove', event => {
            if (drag?.id !== event.pointerId) return;
            const delta = event.clientY - drag.start;
            if (Math.abs(delta) < 6 && !draggedHandle) return;
            draggedHandle = true;
            sheet.dataset.dcnSheetDragging = '';
            const offset = isPeeked() ? Math.min(0, delta) : Math.max(0, delta);
            sheet.style.setProperty('--dcn-sheet-drag-offset', offset + 'px');
        });
        handle.addEventListener('pointerup', event => {
            if (drag?.id !== event.pointerId) return;
            const delta = event.clientY - drag.start;
            if (isPeeked() ? delta < -32 : delta > 48) setPeek(!isPeeked());
            else endDrag();
        });
        for (const type of ['pointercancel', 'lostpointercapture']) {
            handle.addEventListener(type, event => { if (drag?.id === event.pointerId) endDrag(); });
        }
        const onBreakpoint = () => { if (!mobile.matches) close(); };
        mobile.addEventListener('change', onBreakpoint);

        const controller = {
            isMobile:() => mobile.matches,
            isPeeked,
            expand:() => isPeeked() && setPeek(false),
            collapse:() => !isPeeked() && setPeek(true),
            open, close,
            contains:content => current?.content === content,
            destroy() {
                close();
                mobile.removeEventListener('change', onBreakpoint);
                sheet.remove();
                owner.removeAttribute('data-dcn-mobile-ready');
                mounted.delete(owner);
            }
        };
        mounted.set(owner, controller);
        return controller;
    }


    function mountReorder(list, options = {}) {
        if (!list) throw new Error('笔记列表未加载。');
        const document = list.ownerDocument;
        const window = document.defaultView || root;
        let gesture = null, suppressClick = false, suppressTimer = null, destroyed = false;
        const getIds = () => {
            const value = options.getIds?.();
            return Array.isArray(value) ? value : [];
        };
        function removeWindowListeners() {
            window.removeEventListener('pointermove', onPointerMove);
            window.removeEventListener('pointerup', onPointerUp);
            window.removeEventListener('pointercancel', onPointerCancel);
            window.removeEventListener('blur', onWindowBlur);
        }
        function clearGesture(active) {
            if (active.timer !== null) window.clearTimeout(active.timer);
            active.row.classList.remove('is-pressing', 'is-dragging');
            delete list.dataset.dcnReordering;
            gesture = null;
            removeWindowListeners();
        }
        function suppressFollowingClick() {
            suppressClick = true;
            if (suppressTimer !== null) window.clearTimeout(suppressTimer);
            suppressTimer = window.setTimeout(() => {
                suppressClick = false;
                suppressTimer = null;
            }, 0);
        }
        function activate(active) {
            if (destroyed || gesture !== active || active.scrolling || !active.allowReorder || getIds().length < 2) return;
            active.dragging = true;
            active.row.classList.remove('is-pressing');
            active.row.classList.add('is-dragging');
            list.dataset.dcnReordering = 'true';
        }
        function placeRow(row, y) {
            const rows = [...list.querySelectorAll('.dcn-note')].filter(candidate => candidate !== row);
            if (!rows.length) return;
            let before = null;
            for (const candidate of rows) {
                const rect = candidate.getBoundingClientRect();
                if (y < rect.top + rect.height / 2) { before = candidate; break; }
            }
            if (before) {
                if (row.nextElementSibling !== before) list.insertBefore(row, before);
            } else if (row !== list.lastElementChild) list.append(row);
        }
        function onPointerMove(event) {
            const active = gesture;
            if (!active || event.pointerId !== active.pointerId) return;
            const dx = event.clientX - active.startX, dy = event.clientY - active.startY;
            if (!active.dragging) {
                if (active.pointerType !== 'mouse') {
                    if (!active.scrolling && Math.hypot(dx, dy) > 8) {
                        if (active.timer !== null) window.clearTimeout(active.timer);
                        active.timer = null;
                        active.scrolling = true;
                        active.row.classList.remove('is-pressing');
                    }
                    if (active.scrolling) {
                        list.scrollTop -= event.clientY - active.lastY;
                        active.lastY = event.clientY;
                        event.preventDefault();
                    }
                } else if (Math.hypot(dx, dy) > 6) {
                    if (active.timer !== null) window.clearTimeout(active.timer);
                    active.timer = null;
                    active.cancelled = true;
                    active.row.classList.remove('is-pressing');
                }
                return;
            }
            event.preventDefault();
            placeRow(active.row, event.clientY);
            const bounds = list.getBoundingClientRect(), edge = 34;
            if (event.clientY < bounds.top + edge) list.scrollTop -= Math.min(22, 5 + (bounds.top + edge - event.clientY) * 0.35);
            else if (event.clientY > bounds.bottom - edge) list.scrollTop += Math.min(22, 5 + (event.clientY - bounds.bottom + edge) * 0.35);
        }
        function finish(event, cancelled = false) {
            const active = gesture;
            if (!active || event && event.pointerId !== active.pointerId) return;
            const wasDragging = active.dragging, wasScrolling = active.scrolling;
            const orderedIds = wasDragging ? [...list.querySelectorAll('.dcn-note')].map(row => row.dataset.noteId) : null;
            clearGesture(active);
            if (cancelled) {
                if (wasDragging) options.onCancel?.();
                return;
            }
            if (wasDragging) {
                suppressFollowingClick();
                options.onReorder?.(orderedIds, active.id);
            } else if (wasScrolling) suppressFollowingClick();
        }
        function onPointerUp(event) { finish(event, false); }
        function onPointerCancel(event) { finish(event, true); }
        function onWindowBlur() { finish(null, true); }
        function onPointerDown(event) {
            if (destroyed || gesture || event.isPrimary === false) return;
            if ((event.pointerType === 'mouse' || event.pointerType === 'pen') && event.button !== 0) return;
            const target = event.target?.nodeType === 1 ? event.target : event.target?.parentElement;
            const row = target?.closest('.dcn-note');
            if (!row || !list.contains(row)) return;
            const pointerType = event.pointerType || 'mouse';
            const blocked = target.closest('.dcn-note-select, .dcn-note-delete, input, textarea, select');
            const allowReorder = !blocked;
            if (pointerType === 'mouse' && !allowReorder) return;
            const active = {
                id:row.dataset.noteId, pointerId:event.pointerId, pointerType, row,
                startX:event.clientX, startY:event.clientY, lastY:event.clientY,
                allowReorder, dragging:false, scrolling:false, cancelled:false, timer:null
            };
            gesture = active;
            if (allowReorder) {
                row.classList.add('is-pressing');
                const delay = pointerType === 'touch' ? 400 : pointerType === 'pen' ? 320 : 220;
                active.timer = window.setTimeout(() => activate(active), delay);
            }
            window.addEventListener('pointermove', onPointerMove, {passive:false});
            window.addEventListener('pointerup', onPointerUp);
            window.addEventListener('pointercancel', onPointerCancel);
            window.addEventListener('blur', onWindowBlur);
        }
        function onClickCapture(event) {
            if (!suppressClick) return;
            const target = event.target?.nodeType === 1 ? event.target : event.target?.parentElement;
            if (!target?.closest('.dcn-note')) return;
            suppressClick = false;
            if (suppressTimer !== null) window.clearTimeout(suppressTimer);
            suppressTimer = null;
            event.preventDefault();
            event.stopImmediatePropagation();
        }
        function onContextMenu(event) {
            if (gesture?.pointerType !== 'mouse' && gesture?.allowReorder) event.preventDefault();
        }
        function onKeyDown(event) {
            const target = event.target?.nodeType === 1 ? event.target : event.target?.parentElement;
            const open = target?.closest('.dcn-note-open');
            if (!open) return;
            const row = open.closest('.dcn-note'), ids = getIds();
            const index = ids.indexOf(row?.dataset.noteId);
            if (index < 0) return;
            let next = index;
            if (event.key === 'ArrowUp') next = index - 1;
            else if (event.key === 'ArrowDown') next = index + 1;
            else if (event.key === 'Home') next = 0;
            else if (event.key === 'End') next = ids.length - 1;
            else return;
            event.preventDefault();
            if (next !== index) options.onMove?.(row.dataset.noteId, next);
        }
        list.addEventListener('pointerdown', onPointerDown);
        list.addEventListener('click', onClickCapture, true);
        list.addEventListener('contextmenu', onContextMenu);
        list.addEventListener('keydown', onKeyDown);
        return {
            cancel() { if (gesture) finish(null, true); },
            destroy() {
                if (destroyed) return;
                destroyed = true;
                if (gesture) finish(null, true);
                list.removeEventListener('pointerdown', onPointerDown);
                list.removeEventListener('click', onClickCapture, true);
                list.removeEventListener('contextmenu', onContextMenu);
                list.removeEventListener('keydown', onKeyDown);
                if (suppressTimer !== null) window.clearTimeout(suppressTimer);
                suppressTimer = null;
                suppressClick = false;
            }
        };
    }

    root.DMateNotebookSheet = Object.freeze({ mount });
    root.DMateNotebookReorder = Object.freeze({ mount:mountReorder });
})(typeof window === 'undefined' ? globalThis : window);
