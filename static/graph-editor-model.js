(function (root) {
    'use strict';
    const LIMITS = { graphs: 64, vertices: 100, edges: 300, body: 23000 };
    const copy = value => JSON.parse(JSON.stringify(value));
    const scalar = value => typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
    const id = value => scalar(value) ? String(value) : '';
    const text = value => scalar(value) ? String(value) : '';
    const unique = (prefix, records) => {
        const used = new Set(records.map(row => row.id));
        let next = 1;
        while (used.has(prefix + next)) next++;
        return prefix + next;
    };
    const ATTRS = ['weight', 'edge_label', 'color', 'style'];
    const NODE_COLORS = ['red', 'blue', 'green', 'purple', 'orange', 'gray'];
    const unit = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
    const coordinate = value => typeof value === 'number' && Number.isFinite(value);
    const point = value => Array.isArray(value) && value.length === 2 && value.every(coordinate);
    const validPath = value => Array.isArray(value) && value.length >= 2 && value.length <= 128 && value.every(point);
    // Reduce any sampled route to one regular quadratic arc.
    // The stored middle point is the actual curve midpoint, not a Bézier handle.
    function singleBendPath(path, startPosition, endPosition) {
        if (!validPath(path)) return path;
        const start = point(startPosition) ? [...startPosition] : [...path[0]];
        const end = point(endPosition) ? [...endPosition] : [...path[path.length - 1]];
        if (path.length < 3) return [start, end];

        const dx = end[0] - start[0], dy = end[1] - start[1], length = Math.hypot(dx, dy);
        if (length <= 1e-9) return [start, end];

        let midpoint;
        if (path.length === 3) {
            midpoint = [...path[1]];
        } else {
            const cumulative = [0];
            for (let i = 1; i < path.length; i++) {
                cumulative.push(cumulative[i - 1] + Math.hypot(
                    path[i][0] - path[i - 1][0],
                    path[i][1] - path[i - 1][1]
                ));
            }
            const total = cumulative[cumulative.length - 1];
            if (total <= 1e-9) return [start, end];

            let numeratorX = 0, numeratorY = 0, denominator = 0;
            for (let i = 1; i < path.length - 1; i++) {
                const t = cumulative[i] / total, u = 1 - t, basis = 2 * u * t;
                const baseX = u * u * start[0] + t * t * end[0];
                const baseY = u * u * start[1] + t * t * end[1];
                numeratorX += basis * (path[i][0] - baseX);
                numeratorY += basis * (path[i][1] - baseY);
                denominator += basis * basis;
            }
            if (denominator <= 1e-12) return [start, end];
            const controlX = numeratorX / denominator, controlY = numeratorY / denominator;
            midpoint = [
                .25 * start[0] + .5 * controlX + .25 * end[0],
                .25 * start[1] + .5 * controlY + .25 * end[1]
            ];
        }

        // Keep the control point's projection inside the chord and cap its
        // perpendicular depth. This gives one smooth arc without reversals.
        const chordMid = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2];
        const tangent = [dx / length, dy / length];
        const normal = [-tangent[1], tangent[0]];
        const delta = [midpoint[0] - chordMid[0], midpoint[1] - chordMid[1]];
        const rawAlong = delta[0] * tangent[0] + delta[1] * tangent[1];
        const rawOffset = delta[0] * normal[0] + delta[1] * normal[1];
        // Keeping the control point's projection inside the chord prevents
        // reversals; the normal bound keeps the arc shallow and regular.
        const along = Math.max(-length * .24, Math.min(length * .24, rawAlong));
        const offset = Math.max(-length * .28, Math.min(length * .28, rawOffset));
        if (Math.abs(along) <= Math.max(1e-5, length * .001)
            && Math.abs(offset) <= Math.max(1e-5, length * .001)) return [start, end];
        return [start, [
            chordMid[0] + tangent[0] * along + normal[0] * offset,
            chordMid[1] + tangent[1] * along + normal[1] * offset
        ], end];
    }

    // Collapse a sampled self-loop to one stable apex. The overlay renders it
    // as one clean lobe, so stored loop routes cannot retain knots or extra lobes.
    function singleLoopPath(path, startPosition, endPosition) {
        if (!validPath(path)) return path;
        const start = point(startPosition) ? [...startPosition] : [...path[0]];
        const end = point(endPosition) ? [...endPosition] : [...path[path.length - 1]];
        if (path.length < 3) return [start, end];
        const apex = path.slice(1, -1).reduce((best, candidate) =>
            !best || Math.hypot(candidate[0] - start[0], candidate[1] - start[1])
                > Math.hypot(best[0] - start[0], best[1] - start[1]) ? candidate : best, null);
        return apex ? [start, [...apex], end] : [start, end];
    }

    // A moved endpoint takes its full displacement; the single bend takes half.
    // The opposite endpoint remains fixed, so the edge changes as one clean arc.
    function deformPathForVertexMove(path, moveFrom, moveTo, dx, dy) {
        if (!validPath(path) || !coordinate(dx) || !coordinate(dy)) return path;
        if (!moveFrom && !moveTo) return singleBendPath(path);
        if (moveFrom && moveTo) return path.map(p => [p[0] + dx, p[1] + dy]);

        const route = singleBendPath(path);
        const movedStart = moveFrom ? [route[0][0] + dx, route[0][1] + dy] : route[0];
        const movedEnd = moveTo
            ? [route[route.length - 1][0] + dx, route[route.length - 1][1] + dy]
            : route[route.length - 1];
        if (route.length < 3) return [movedStart, movedEnd];
        return singleBendPath([movedStart, [
            route[1][0] + dx * .5,
            route[1][1] + dy * .5
        ], movedEnd]);
    }
    const validBox = value => Array.isArray(value) && value.length === 4 && value.every(unit) && value[0] < value[2] && value[1] < value[3];
    const polygonValid = value => {
        if (!Array.isArray(value) || value.length < 3 || value.length > 64 || !value.every(p => point(p) && p.every(unit))) return false;
        const signed = value.reduce((sum, p, i) => {
            const next = value[(i + 1) % value.length];
            return sum + p[0] * next[1] - next[0] * p[1];
        }, 0);
        return Math.abs(signed) / 2 >= .00002;
    };
    const ring = number => String(number);
    const displayNumber = value => {
        if (typeof value !== 'string') return '';
        value = value.trim();
        const circles = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
        if (value.length === 1 && circles.includes(value)) return String(circles.indexOf(value) + 1);
        const legacy = /^未命名([0-9]+)$/.exec(value);
        return legacy ? String(Number(legacy[1])) : value;
    };
    const hasLabel = vertex => vertex.label != null && String(vertex.label).trim() !== '';
    function ensureAnonymousLabels(input) {
        const draft = copy(input);
        for (const graph of draft.graphs || []) {
            const vertices = graph.vertices || [];
            const used = new Set(vertices.filter(hasLabel).map(v => String(v.label)));
            // Keep the first valid existing number, before filling gaps. Real
            // printed labels always win over conflicting temporary numbers.
            const existing = new Set();
            for (const vertex of vertices) {
                if (hasLabel(vertex)) continue;
                const display = displayNumber(vertex.display_label);
                if (display && display.length <= 16 && !used.has(display) && !existing.has(display)) {
                    vertex.display_label = display; existing.add(display);
                } else delete vertex.display_label;
            }
            for (const display of existing) used.add(display);
            let next = Number.isInteger(graph.anon_next) && graph.anon_next >= 1 && graph.anon_next <= 10000 ? graph.anon_next : 1;
            for (const name of used) {
                if (/^[0-9]{1,5}$/.test(String(name)) && Number(name) >= 1 && Number(name) <= 10000)
                    next = Math.max(next, Number(name) + 1);
            }
            const byIdentity = [...vertices].sort((a, b) => String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0);
            for (const vertex of byIdentity) {
                if (hasLabel(vertex)) continue;
                vertex.label = null;
                if (vertex.display_label) continue;
                let display;
                do { display = ring(next++); } while (used.has(display));
                vertex.display_label = display;
                used.add(display);
            }
            graph.anon_next = Math.min(10000, next);
        }
        return draft;
    }

    // Canvas coordinates can extend beyond the original page. Describe their
    // relative arrangement within the graph, without inferring a graph family.
    function describeGraphGeometry(graph) {
        const vertices = Array.isArray(graph?.vertices) ? graph.vertices : [];
        const edges = Array.isArray(graph?.edges) ? graph.edges : [];
        const located = vertices.filter(vertex => coordinate(vertex.x) && coordinate(vertex.y));
        const positions = new Map();
        if (located.length) {
            const xs = located.map(vertex => vertex.x), ys = located.map(vertex => vertex.y);
            const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
            for (const vertex of located) {
                const x = right > left ? (vertex.x - left) / (right - left) : .5;
                const y = bottom > top ? (vertex.y - top) / (bottom - top) : .5;
                const horizontal = x < 1 / 3 ? '左' : x > 2 / 3 ? '右' : '';
                const vertical = y < 1 / 3 ? '上' : y > 2 / 3 ? '下' : '';
                positions.set(String(vertex.id), '图内' + (horizontal || vertical ? horizontal + vertical + '方' : '中部'));
            }
        }
        const areas = [...new Set(positions.values())];
        let description = !vertices.length && !edges.length ? '空白画布，尚未添加顶点和边。'
            : '由 ' + vertices.length + ' 个顶点、' + edges.length + ' 条边组成。';
        if (areas.length) description += '按当前画布位置，顶点分布于' + areas.join('、') + '。';
        if (vertices.length > located.length) description += '有 ' + (vertices.length - located.length) + ' 个顶点尚未记录坐标。';
        const loops = edges.filter(edge => edge.from && edge.from === edge.to).length;
        if (loops) description += '其中包含 ' + loops + ' 条自环。';
        const styles = [['dashed', '虚线'], ['dotted', '点线']].map(([style, name]) => {
            const count = edges.filter(edge => edge.style === style).length;
            return count ? count + ' 条' + name + '边' : '';
        }).filter(Boolean);
        if (styles.length) description += '边的线型包括' + styles.join('、') + '。';
        const bends = edges.filter(edge => {
            if (edge.from === edge.to || !validPath(edge.path) || edge.path.length < 3) return false;
            const first = edge.path[0], last = edge.path[edge.path.length - 1];
            const dx = last[0] - first[0], dy = last[1] - first[1], length = Math.hypot(dx, dy);
            return length > 0 && edge.path.slice(1, -1).some(p =>
                Math.abs(dx * (p[1] - first[1]) - dy * (p[0] - first[0])) / length > Math.max(.003, length * .02));
        }).length;
        if (bends) description += '有 ' + bends + ' 条边沿弯曲或折线路径连接端点。';
        return { positions, description };
    }

    function refreshDrawingMetadata(document) {
        for (const graph of document.graphs || []) {
            const geometry = describeGraphGeometry(graph);
            graph.visual_description = geometry.description;
            for (const vertex of graph.vertices || []) {
                const position = geometry.positions.get(String(vertex.id));
                if (position) vertex.position_description = position;
                else delete vertex.position_description;
            }
        }
        return document;
    }

    function importDocument(input) {
        const source = input && typeof input === 'object' ? input : {};
        const result = { body_text: text(source.body_text), graphs: [] };
        for (const raw of Array.isArray(source.graphs) ? source.graphs : []) {
            if (!raw || typeof raw !== 'object') continue;
            const graph = { id: id(raw.id) || unique('G', result.graphs), name: text(raw.name), vertices: [], edges: [] };
            if (typeof raw.directed === 'boolean') graph.directed = raw.directed;
            if (typeof raw.weighted === 'boolean') graph.weighted = raw.weighted;
            if (typeof raw.visual_description === 'string') graph.visual_description = raw.visual_description.trim().slice(0, 800);
            if (validBox(raw.bbox)) graph.bbox = [...raw.bbox];
            if (polygonValid(raw.region_polygon))
                graph.region_polygon = raw.region_polygon.map(p => [...p]);
            if (Number.isInteger(raw.anon_next) && raw.anon_next >= 1 && raw.anon_next <= 10000) graph.anon_next = raw.anon_next;
            if (result.graphs.some(row => row.id === graph.id)) graph.id = unique('G', result.graphs);
            const inputVertices = Array.isArray(raw.vertices) ? raw.vertices.filter(row => row && typeof row === 'object') : [];
            const oldCounts = new Map();
            inputVertices.forEach(row => oldCounts.set(id(row.id), (oldCounts.get(id(row.id)) || 0) + 1));
            const aliases = new Map();
            for (const rawVertex of inputVertices) {
                let vertexId = id(rawVertex.id) || unique('v', graph.vertices);
                if (graph.vertices.some(row => row.id === vertexId)) vertexId = unique('v', graph.vertices);
                const vertex = { id: vertexId, label: scalar(rawVertex.label) && text(rawVertex.label).trim() ? text(rawVertex.label) : null };
                if (coordinate(rawVertex.x) && coordinate(rawVertex.y)) { vertex.x = rawVertex.x; vertex.y = rawVertex.y; }
                if (typeof rawVertex.display_label === 'string' && rawVertex.display_label.length <= 16 && rawVertex.display_label) vertex.display_label = rawVertex.display_label;
                if (typeof rawVertex.position_description === 'string') vertex.position_description = rawVertex.position_description.trim().slice(0, 160);
                if (NODE_COLORS.includes(rawVertex.color)) vertex.color = rawVertex.color;
                graph.vertices.push(vertex);
                if (id(rawVertex.id) && oldCounts.get(id(rawVertex.id)) === 1) aliases.set(id(rawVertex.id), vertexId);
            }
            for (const rawEdge of Array.isArray(raw.edges) ? raw.edges : []) {
                if (!rawEdge || typeof rawEdge !== 'object') continue;
                let edgeId = id(rawEdge.id) || unique('e', graph.edges);
                if (graph.edges.some(row => row.id === edgeId)) edgeId = unique('e', graph.edges);
                const endpoint = value => aliases.get(id(value)) || (oldCounts.has(id(value)) ? '' : id(value));
                const edge = { id: edgeId, from: endpoint(rawEdge.from), to: endpoint(rawEdge.to),
                    direction: ['forward', 'undirected', 'unknown'].includes(rawEdge.direction) ? rawEdge.direction
                        : raw.directed === true ? 'forward' : raw.directed === false ? 'undirected' : 'unknown' };
                for (const field of ATTRS) if (rawEdge[field] === null || scalar(rawEdge[field])) edge[field] = rawEdge[field];
                if (typeof rawEdge.edge_label_is_explicit === 'boolean') edge.edge_label_is_explicit = rawEdge.edge_label_is_explicit;
                if (rawEdge.weight !== undefined && rawEdge.weight !== null && !scalar(rawEdge.weight)) edge.weight = 'unknown';
                if (validPath(rawEdge.path)) edge.path = edge.from === edge.to
                    ? singleLoopPath(rawEdge.path) : singleBendPath(rawEdge.path);
                graph.edges.push(edge);
            }
            result.graphs.push(graph.vertices.some(vertex => vertex.display_label)
                ? ensureAnonymousLabels({graphs: [graph]}).graphs[0] : graph);
        }
        if (source.text_context && typeof source.text_context === 'object') {
            const context = {};
            for (const field of ['legends', 'captions']) {
                context[field] = (Array.isArray(source.text_context[field]) ? source.text_context[field] : [])
                    .filter(row => row && typeof row.text === 'string')
                    .map(row => ({ text: row.text, graph_ids: Array.isArray(row.graph_ids) ? row.graph_ids.map(id) : [] }));
            }
            if (context.legends.length || context.captions.length) result.text_context = context;
        }
        return result;
    }

    function validateDocument(document) {
        const issues = [];
        if (!document || typeof document.body_text !== 'string' || !Array.isArray(document.graphs)) return ['题目结构无法读取。'];
        if (document.body_text.length > LIMITS.body) issues.push('题干过长，请精简至 23000 字以内。');
        if (!document.body_text.trim() && !document.graphs.length) issues.push('请至少填写题干或添加一幅图。');
        if (document.graphs.length > LIMITS.graphs) issues.push('子图数量超过 64 幅。');
        const graphIds = new Set();
        for (const [number, graph] of document.graphs.entries()) {
            const name = graph.name || '图 ' + (number + 1);
            if (!graph.id || graphIds.has(graph.id)) issues.push(name + '的编号重复或为空。');
            graphIds.add(graph.id);
            if (!graph.vertices.length) issues.push(name + '没有节点；请添加节点或删除这幅空图。');
            if (graph.vertices.length > LIMITS.vertices || graph.edges.length > LIMITS.edges) issues.push(name + '超出编辑范围（100 个节点、300 条边）。');
            if (graph.bbox !== undefined && !validBox(graph.bbox)) issues.push(name + '的框选区域无效。');
            if (graph.region_polygon !== undefined && !polygonValid(graph.region_polygon))
                issues.push(name + '的自由选区无效。');
            const vertices = new Set(), edges = new Set();
            for (const vertex of graph.vertices) {
                if (!vertex.id || vertices.has(vertex.id)) issues.push(name + '有重复或缺失的节点编号。');
                vertices.add(vertex.id);
                if (vertex.label !== null && typeof vertex.label !== 'string') issues.push(name + '有无效节点标签。');
                if (text(vertex.label).length > 128) issues.push(name + '的节点标签超过 128 字。');
                if (vertex.color !== undefined && vertex.color !== null && !NODE_COLORS.includes(vertex.color)) issues.push(name + '有不支持的节点颜色。');
                if ((vertex.x !== undefined || vertex.y !== undefined) && !(coordinate(vertex.x) && coordinate(vertex.y))) issues.push(name + '有无效顶点位置。');
            }
            graph.edges.forEach((edge, index) => {
                const label = name + '第 ' + (index + 1) + ' 条边';
                if (!edge.id || edges.has(edge.id)) issues.push(label + '编号重复或为空。');
                edges.add(edge.id);
                if (!vertices.has(edge.from) || !vertices.has(edge.to)) issues.push(label + '需要选择有效的两个端点。');
                if (!['forward', 'undirected'].includes(edge.direction)) issues.push(label + '的方向尚未确认。');
                if (edge.weight !== undefined && edge.weight !== null && (!scalar(edge.weight) || /^(unknown|未知|不确定)$/i.test(text(edge.weight).trim()))) issues.push(label + '的权重尚未确认；无权重请留空。');
                if (graph.weighted === true && (edge.weight === undefined || edge.weight === null || text(edge.weight).trim() === '')) issues.push(label + '缺少权值。');
                if (edge.path !== undefined && !validPath(edge.path)) issues.push(label + '的绘图路径无效。');
                for (const field of ATTRS) if (text(edge[field]).length > 128) issues.push(label + '的属性文字过长。');
            });
        }
        if (document.text_context) for (const field of ['legends', 'captions']) {
            for (const row of document.text_context[field] || []) {
                if (row.text.length > 2000) issues.push('图例或说明超过 2000 字。');
                if (row.graph_ids.some(gid => !graphIds.has(gid))) issues.push('图例或说明关联了不存在的子图，请重新选择归属。');
            }
        }
        return [...new Set(issues)];
    }

    function groupEdges(graph, individually) {
        const groups = new Map();
        for (const edge of graph.edges) {
            const endpoints = edge.direction === 'undirected' ? [edge.from, edge.to].sort() : [edge.from, edge.to];
            const key = individually ? edge.id : JSON.stringify([endpoints, edge.direction, ...ATTRS.map(field => edge[field] ?? null)]);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(edge);
        }
        return [...groups.values()];
    }

    function createModel(input, initialDocument, options = {}) {
        const prepare = value => options.drawingOnly ? refreshDrawingMetadata(importDocument(value)) : importDocument(value);
        let state = prepare(input);
        const initial = prepare(initialDocument || input), history = [], future = [];
        const listeners = new Set();
        const getGraph = (draft, gid) => {
            const graph = draft.graphs.find(row => row.id === gid);
            if (!graph) throw new Error('找不到这幅子图。');
            return graph;
        };
        const publish = () => listeners.forEach(listener => listener(copy(state)));
        function change(operation) {
            const next = copy(state);
            operation(next);
            if (options.drawingOnly) refreshDrawingMetadata(next);
            if (JSON.stringify(next) === JSON.stringify(state)) return;
            history.push(state);
            if (history.length > 40) history.shift();
            future.length = 0;
            state = next;
            publish();
        }
        function remapContext(draft, before, after) {
            if (!draft.text_context) return;
            for (const rows of Object.values(draft.text_context)) for (const row of rows) {
                row.graph_ids = [...new Set(row.graph_ids.flatMap(gid => gid === before ? (after ? [after] : []) : [gid]))];
            }
        }
        const api = {
            getDocument: () => copy(state),
            singleBendPath,
            singleLoopPath,
            deformPathForVertexMove,
            validate: () => validateDocument(state),
            replaceDocument: value => {
                const next = prepare(value);
                const issues = validateDocument(next);
                if (issues.length) throw new Error(issues[0]);
                if (JSON.stringify(next) === JSON.stringify(state)) return copy(state);
                history.push(state);
                if (history.length > 40) history.shift();
                future.length = 0;
                state = next;
                publish();
                return copy(state);
            },
            canUndo: () => history.length > 0,
            canRedo: () => future.length > 0,
            subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
            undo: () => { if (history.length) { future.push(state); state = history.pop(); publish(); } },
            redo: () => { if (future.length) { history.push(state); state = future.pop(); publish(); } },
            reset: () => change(draft => { Object.keys(draft).forEach(key => delete draft[key]); Object.assign(draft, copy(initial)); }),
            setBody: value => change(draft => { draft.body_text = String(value); }),
            renameGraph: (gid, name) => change(draft => { getGraph(draft, gid).name = String(name); }),
            addGraph: (region) => {
                let gid;
                change(draft => { if (draft.graphs.length >= LIMITS.graphs) throw new Error('最多编辑 64 幅子图。');
                    if(region && (!validBox(region.bbox) || region.region_polygon && !polygonValid(region.region_polygon)))throw new Error('图形选区无效。');
                    gid = unique('G', draft.graphs); draft.graphs.push({ id: gid, name: '图 ' + (draft.graphs.length + 1), vertices: [], edges: [],
                        ...(region?{bbox:[...region.bbox],...(region.region_polygon?{region_polygon:region.region_polygon.map(p=>[...p])}:{})}:{}) }); });
                return gid;
            },
            deleteGraph: gid => change(draft => {
                getGraph(draft, gid);
                draft.graphs = draft.graphs.filter(row => row.id !== gid);
                remapContext(draft, gid, null);
            }),
            addVertex: (gid, label, x, y) => {
                let vertexId;
                change(draft => { const graph = getGraph(draft, gid); if (graph.vertices.length >= LIMITS.vertices) throw new Error('每幅图最多 100 个节点。');
                    vertexId = unique('v', graph.vertices);
                    const vertex = { id: vertexId, label: String(label || '').trim() || null };
                    if (x !== undefined || y !== undefined) {
                        if (!coordinate(x) || !coordinate(y)) throw new Error('顶点位置必须为有效坐标。');
                        vertex.x = x; vertex.y = y;
                    }
                    if (!vertex.label) {
                        let next = Math.max(1, graph.anon_next || 1);
                        const names = new Set(graph.vertices.map(v => v.label || v.display_label));
                        while (names.has(ring(next))) next++;
                        vertex.display_label = ring(next++);
                        graph.anon_next = next;
                    }
                    graph.vertices.push(vertex); });
                return vertexId;
            },
            renameVertex: (gid, vid, label) => change(draft => {
                const graph = getGraph(draft, gid), vertex = graph.vertices.find(row => row.id === vid);
                if (!vertex) throw new Error('找不到这个节点。');
                vertex.label = String(label).trim() || null;
                if (!vertex.label && !vertex.display_label) {
                    let next = Math.max(1, graph.anon_next || 1);
                    const used = new Set(graph.vertices.flatMap(v => [v.label, v.display_label]).filter(Boolean));
                    while (used.has(ring(next))) next++;
                    vertex.display_label = ring(next++);
                    graph.anon_next = next;
                }
            }),
            updateVertex: (gid, vid, field, value) => change(draft => {
                if (!['label', 'color', 'x', 'y', 'position_description'].includes(field)) throw new Error('无法修改这个节点属性。');
                if (field === 'color' && value !== null && !NODE_COLORS.includes(value)) throw new Error('节点颜色不受支持。');
                const graph = getGraph(draft, gid), vertex = graph.vertices.find(row => row.id === vid);
                if (!vertex) throw new Error('找不到这个节点。');
                if (field === 'x' || field === 'y') {
                    const other = field === 'x' ? 'y' : 'x';
                    if (!coordinate(value) || !coordinate(vertex[other])) throw new Error('顶点位置必须同时提供横、纵坐标。');
                }
                if (field === 'label') {
                    vertex.label = String(value ?? '').trim() || null;
                    if (!vertex.label && !vertex.display_label) {
                        let next = Math.max(1, graph.anon_next || 1);
                        const used = new Set(graph.vertices.flatMap(v => [v.label, v.display_label]).filter(Boolean));
                        while (used.has(ring(next))) next++;
                        vertex.display_label = ring(next++);
                        graph.anon_next = next;
                    }
                } else if (value === null || value === '') delete vertex[field];
                else vertex[field] = value;
            }),
            moveVertex: (gid, vid, x, y, beforePosition) => change(draft => {
                if (!coordinate(x) || !coordinate(y)) throw new Error('顶点位置必须为有效坐标。');
                const graph = getGraph(draft, gid), vertex = graph.vertices.find(v => v.id === vid);
                if (!vertex) throw new Error('找不到这个节点。');
                const before = point(beforePosition) ? [...beforePosition]
                    : coordinate(vertex.x) && coordinate(vertex.y) ? [vertex.x, vertex.y] : null;
                vertex.x = x; vertex.y = y;
                for (const edge of graph.edges) {
                    if (!validPath(edge.path)) continue;
                    const moveFrom = edge.from === vid, moveTo = edge.to === vid;
                    if (!moveFrom && !moveTo) continue;
                    const origin = before || edge.path[moveFrom ? 0 : edge.path.length - 1];
                    const dx = x - origin[0], dy = y - origin[1];
                    const movedPath = deformPathForVertexMove(edge.path, moveFrom, moveTo, dx, dy);
                    if (moveFrom) movedPath[0] = [x, y];
                    if (moveTo) movedPath[movedPath.length - 1] = [x, y];
                    edge.path = movedPath;
                }
            }),
            moveEdge:(gid,eid,dx,dy,renderedPath)=>change(draft=>{
                if(!coordinate(dx)||!coordinate(dy))throw new Error('移动位置无效。');
                const g=getGraph(draft,gid),edge=g.edges.find(e=>e.id===eid);
                if(!edge)throw new Error('找不到这条边。');
                const from=g.vertices.find(v=>v.id===edge.from),to=g.vertices.find(v=>v.id===edge.to);
                if(!from||!to||!coordinate(from.x)||!coordinate(from.y)||!coordinate(to.x)||!coordinate(to.y))
                    throw new Error('请先定位边的端点。');
                const start=[from.x,from.y],end=[to.x,to.y];
                const sourcePath=validPath(renderedPath)?renderedPath:validPath(edge.path)?edge.path:null;
                if(edge.from===edge.to){
                    const route=sourcePath?singleLoopPath(sourcePath,start,end):[start,[start[0],start[1]-.08],end];
                    const apex=route.length===3?route[1]:[start[0],start[1]-.08];
                    edge.path=singleLoopPath([start,[apex[0]+dx,apex[1]+dy],end],start,end);
                    return;
                }
                const route=sourcePath?singleBendPath(sourcePath,start,end):[start,end];
                const bend=route.length===3?route[1]:[(start[0]+end[0])/2,(start[1]+end[1])/2];
                edge.path=singleBendPath([start,[bend[0]+dx,bend[1]+dy],end],start,end);
            }),
            setGraphBounds: (gid, bbox) => change(draft => {
                if (!validBox(bbox)) throw new Error('请框选有效的图形范围。');
                const graph = getGraph(draft, gid);
                graph.bbox = [...bbox];
                delete graph.region_polygon;
                if (!graph.edges.length) { delete graph.directed; delete graph.weighted; }
            }),
            setGraphPolygon: (gid, polygon) => change(draft => {
                if (!polygonValid(polygon)) throw new Error('自由选区需要至少三个有效角点。');
                const graph = getGraph(draft, gid);
                graph.region_polygon = polygon.map(p => [...p]);
                if (!graph.edges.length) { delete graph.directed; delete graph.weighted; }
                // A new custom region supersedes the previous rectangle.
                delete graph.bbox;
            }),
            setGraphType: (gid, type, enabled) => change(draft => {
                if (!['directed', 'weighted'].includes(type) || typeof enabled !== 'boolean') throw new Error('图形类型无效。');
                const graph = getGraph(draft, gid); graph[type] = enabled;
                if (type === 'directed') graph.edges.forEach(edge => {
                    // Direction is a graph-level setting in the drawing canvas:
                    // choosing directed gives every edge an arrow; undirected removes them.
                    edge.direction = enabled ? 'forward' : 'undirected';
                });
                if (type === 'weighted') graph.edges.forEach(edge => {
                    // Selecting either weighted mode starts with empty values;
                    // users add weights explicitly to individual edges.
                    edge.weight = null;
                });
            }),
            setEdgePath: (gid, eid, path) => change(draft => {
                if (path !== null && !validPath(path)) throw new Error('边的路径必须位于原图内。');
                const edge = getGraph(draft, gid).edges.find(e => e.id === eid);
                if (!edge) throw new Error('找不到这条边。');
                if (path === null) delete edge.path;
                else edge.path = edge.from === edge.to ? singleLoopPath(path) : singleBendPath(path);
            }),
            deleteVertices: (gid, ids) => change(draft => { const graph = getGraph(draft, gid), selected = new Set(ids);
                graph.vertices = graph.vertices.filter(row => !selected.has(row.id));
                graph.edges = graph.edges.filter(row => !selected.has(row.from) && !selected.has(row.to)); }),
            addEdge: (gid, values) => {
                let edgeId;
                change(draft => { const graph = getGraph(draft, gid); if (graph.edges.length >= LIMITS.edges) throw new Error('每幅图最多 300 条边。');
                    edgeId = unique('e', graph.edges);
                    const edge = { id: edgeId, from: values.from || '', to: values.to || '', direction: values.direction || (graph.directed === true ? 'forward' : 'undirected'), weight: values.weight ?? null };
                    if (validPath(values.path)) edge.path = edge.from === edge.to
                        ? singleLoopPath(values.path) : singleBendPath(values.path);
                    graph.edges.push(edge); });
                return edgeId;
            },
            updateEdges: (gid, ids, field, value) => change(draft => {
                if (!['from', 'to', 'direction', ...ATTRS].includes(field)) throw new Error('无法修改这个字段。');
                const graph = getGraph(draft, gid), selected = new Set(ids);
                graph.edges.forEach(edge => { if (selected.has(edge.id)) {
                    edge[field] = value;
                    if (field === 'edge_label') edge.edge_label_is_explicit = value != null && String(value).trim() !== '';
                    if (field === 'from' || field === 'to') delete edge.path;
                } });
            }),
            reverseEdges: (gid, ids) => change(draft => { const graph = getGraph(draft, gid);
                graph.edges.forEach(edge => { if (ids.includes(edge.id)) {
                    [edge.from, edge.to] = [edge.to, edge.from];
                    if (validPath(edge.path)) edge.path.reverse();
                } }); }),
            setEdgeCount: (gid, ids, count) => change(draft => {
                if (!Number.isInteger(count) || count < 1 || count > 50) throw new Error('相同边数量须为 1 到 50。');
                const graph = getGraph(draft, gid), selected = graph.edges.filter(row => ids.includes(row.id));
                if (!selected.length) throw new Error('找不到这条边。');
                if (graph.edges.length - selected.length + count > LIMITS.edges) throw new Error('每幅图最多 300 条边。');
                const removed = new Set(selected.slice(count).map(row => row.id));
                graph.edges = graph.edges.filter(row => !removed.has(row.id));
                for (let number = selected.length; number < count; number++) {
                    const duplicate = { ...copy(selected[0]), id: unique('e', graph.edges) };
                    // Every new parallel edge must have an independent path:
                    // overlapping traces cannot be selected individually.
                    delete duplicate.path;
                    graph.edges.push(duplicate);
                }
            }),
            deleteEdges: (gid, ids) => change(draft => { const graph = getGraph(draft, gid); graph.edges = graph.edges.filter(row => !ids.includes(row.id)); }),
            moveVertices: (fromId, toId, ids) => change(draft => {
                if (fromId === toId) return;
                const from = getGraph(draft, fromId), to = getGraph(draft, toId), selected = new Set(ids);
                if (!selected.size) throw new Error('请先勾选要移动的节点。');
                if (from.edges.some(edge => selected.has(edge.from) !== selected.has(edge.to))) throw new Error('这些节点还有连接本图其他节点的边。请一并勾选相连节点，或先修改这些边。');
                const moving = from.vertices.filter(row => selected.has(row.id));
                if (to.vertices.length + moving.length > LIMITS.vertices) throw new Error('目标子图的节点数量超过 100。');
                const movingEdges = from.edges.filter(edge => selected.has(edge.from) && selected.has(edge.to));
                if (to.edges.length + movingEdges.length > LIMITS.edges) throw new Error('目标子图的边数量超过 300。');
                const mapping = new Map();
                for (const vertex of moving) { const vid = to.vertices.some(row => row.id === vertex.id) ? unique('v', to.vertices) : vertex.id;
                    mapping.set(vertex.id, vid); to.vertices.push({ ...vertex, id: vid }); }
                for (const edge of movingEdges) to.edges.push({ ...edge, id: to.edges.some(row => row.id === edge.id) ? unique('e', to.edges) : edge.id,
                    from: mapping.get(edge.from), to: mapping.get(edge.to) });
                from.vertices = from.vertices.filter(row => !selected.has(row.id));
                from.edges = from.edges.filter(edge => !selected.has(edge.from));
            }),
            moveEdges: (fromId, toId, ids, fromVertex, toVertex) => change(draft => {
                if (fromId === toId) throw new Error('请选择另一幅目标子图。');
                const from = getGraph(draft, fromId), to = getGraph(draft, toId);
                const valid = new Set(to.vertices.map(row => row.id));
                if (!valid.has(fromVertex) || !valid.has(toVertex)) throw new Error('请在目标子图中选择这条边的两个端点。');
                const moving = from.edges.filter(row => ids.includes(row.id));
                if (to.edges.length + moving.length > LIMITS.edges) throw new Error('目标子图的边数量超过 300。');
                for (const edge of moving) to.edges.push({ ...edge, id: to.edges.some(row => row.id === edge.id) ? unique('e', to.edges) : edge.id,
                    from: fromVertex, to: toVertex });
                from.edges = from.edges.filter(row => !ids.includes(row.id));
            }),
            mergeGraph: (fromId, toId) => {
                const from = state.graphs.find(row => row.id === fromId);
                if (!from || fromId === toId) throw new Error('请选择另一幅目标子图。');
                change(draft => {
                    const source = getGraph(draft, fromId), target = getGraph(draft, toId);
                    if (source.vertices.length + target.vertices.length > LIMITS.vertices || source.edges.length + target.edges.length > LIMITS.edges) throw new Error('合并后的图超过 100 个节点或 300 条边。');
                    const mapping = new Map();
                    for (const vertex of source.vertices) { const vid = target.vertices.some(row => row.id === vertex.id) ? unique('v', target.vertices) : vertex.id;
                        mapping.set(vertex.id, vid); target.vertices.push({ ...vertex, id: vid }); }
                    for (const edge of source.edges) target.edges.push({ ...edge, id: target.edges.some(row => row.id === edge.id) ? unique('e', target.edges) : edge.id,
                        from: mapping.get(edge.from) || '', to: mapping.get(edge.to) || '' });
                    draft.graphs = draft.graphs.filter(row => row.id !== fromId); remapContext(draft, fromId, toId);
                });
            },
            setContext: (kind, index, value) => change(draft => {
                if (!['legends', 'captions'].includes(kind)) throw new Error('说明类型无效。');
                draft.text_context ||= { legends: [], captions: [] };
                draft.text_context[kind] ||= [];
                if (value !== null && index >= 32) throw new Error('每种图例或说明最多添加 32 条。');
                if (value === null) draft.text_context[kind].splice(index, 1);
                else draft.text_context[kind][index] = { text: String(value.text), graph_ids: [...value.graph_ids] };
            })
        };
        return api;
    }

    // All semantic graph mutations and validation live here, without DOM access.
    const api = { createModel, importDocument, validateDocument, groupEdges, describeGraphGeometry,
        singleBendPath, singleLoopPath, deformPathForVertexMove, ensureAnonymousLabels, valueText: text };
    root.DMateGraphEditorModel = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
