'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const api = require('../static/math-diagram.js');

(async () => {
  const vendorPath = path.join(__dirname, '..', 'static', 'vendor', 'viz-js-3.31.0', 'viz-global.js');
  const vendorBytes = fs.readFileSync(vendorPath);
  const sri = 'sha256-' + crypto.createHash('sha256').update(vendorBytes).digest('base64');
  assert.equal(sri, 'sha256-yeCzEPmIORDgHGYFS0i3/0vj2GlRQRFmNecrCvFSaS4=',
    'The vendored Graphviz bundle must match its verified upstream bytes.');

  const Viz = require(vendorPath);
  const viz = await Viz.instance();
  assert.ok(viz.graphvizVersion, 'The vendored layout engine should report its Graphviz version.');

  const graphDocument = {
    body_text: '',
    graphs: [{
      id: 'G1', name: '测试图', directed: false, weighted: false,
      vertices: [{id: 'v1', label: '甲'}, {id: 'v2', label: '乙'}],
      edges: [{id: 'e1', from: 'v1', to: 'v2', direction: 'undirected'}]
    }]
  };
  const dot = api.buildDot(graphDocument, 'graph');
  assert.match(dot, /graph DMate/);
  assert.match(dot, /甲/);
  assert.match(dot, /"v1" -- "v2"/);

  const plain = [
    'graph 1 2 2',
    'node v1 0 0 0.4 0.4 A solid circle black white',
    'node v2 2 2 0.4 0.4 B solid circle black white',
    'stop'
  ].join('\n');
  const positions = api.parsePlain(plain);
  assert.deepEqual(positions.get('v1'), [0, 0]);
  assert.deepEqual(positions.get('v2'), [2, 2]);
  assert.deepEqual(api.parsePlain('node "vertex-1" 0.25 0.75 0.4 0.4 A solid circle black white').get('vertex-1'), [0.25, 0.75]);

  const laidOut = await api.layoutDocument(graphDocument, 'graph', viz);
  assert.equal(laidOut.engine, 'neato');
  for (const vertex of laidOut.document.graphs[0].vertices) {
    assert.ok(Number.isFinite(vertex.x) && vertex.x >= 0 && vertex.x <= 1);
    assert.ok(Number.isFinite(vertex.y) && vertex.y >= 0 && vertex.y <= 1);
  }
  const hyphenDocument = JSON.parse(JSON.stringify(graphDocument));
  hyphenDocument.graphs[0].vertices[0].id = 'vertex-1';
  hyphenDocument.graphs[0].edges[0].from = 'vertex-1';
  const hyphenLayout = await api.layoutDocument(hyphenDocument, 'graph', viz);
  assert.equal(hyphenLayout.document.graphs[0].vertices[0].id, 'vertex-1');
  assert.ok(Number.isFinite(hyphenLayout.document.graphs[0].vertices[0].x), 'Valid hyphenated IDs must survive real Graphviz output');

  const hasseDocument = {
    body_text: '',
    graphs: [{
      id: 'G1', name: '哈斯图', directed: false, weighted: false,
      vertices: [
        {id: 'v1', label: '1'}, {id: 'v2', label: '2'}, {id: 'v3', label: '4'}
      ],
      edges: [
        {id: 'e1', from: 'v1', to: 'v2', direction: 'undirected'},
        {id: 'e2', from: 'v2', to: 'v3', direction: 'undirected'}
      ]
    }]
  };
  const hasse = await api.layoutDocument(hasseDocument, 'hasse', viz);
  assert.equal(hasse.engine, 'dot');
  assert.equal(hasse.document.graphs[0].vertices.length, 3);
  assert.ok(hasse.document.graphs[0].vertices[0].y > hasse.document.graphs[0].vertices[1].y
    && hasse.document.graphs[0].vertices[1].y > hasse.document.graphs[0].vertices[2].y,
    'Hasse covers place smaller elements physically below larger elements');

  const cayleyDocument = {
    body_text: '',
    graphs: [{
      id: 'G1', name: 'Z4 Cayley 图', directed: true, weighted: false,
      vertices: [0, 1, 2, 3].map(value => ({id: 'v' + value, label: String(value)})),
      edges: [0, 1, 2, 3].map(value => ({
        id: 'e' + value, from: 'v' + value, to: 'v' + ((value + 1) % 4),
        direction: 'forward', edge_label: '+1'
      }))
    }]
  };
  const cayley = await api.layoutDocument(cayleyDocument, 'cyclic_cayley', viz);
  assert.equal(cayley.engine, 'circo');
  assert.equal(cayley.document.graphs[0].vertices.length, 4);

  const kleinDocument = {body_text:'', graphs:[{id:'G1', name:'V4 Cayley', directed:true, weighted:false,
    vertices:['e','a','b','ab'].map((label, index) => ({id:'v' + index,label})),
    edges:[[0,1,'a'],[0,2,'b'],[1,0,'a'],[1,3,'b'],[2,3,'a'],[2,0,'b'],[3,2,'a'],[3,1,'b']]
      .map(([from,to,edge_label], index) => ({id:'e' + index,from:'v'+from,to:'v'+to,direction:'forward',edge_label}))}]};
  const finiteCayley = await api.layoutDocument(kleinDocument, 'finite_group_cayley', viz);
  assert.equal(finiteCayley.engine, 'circo');
  assert.deepEqual(finiteCayley.document.graphs[0].edges.map(edge => [edge.from,edge.to,edge.edge_label]),
    kleinDocument.graphs[0].edges.map(edge => [edge.from,edge.to,edge.edge_label]),
    'Finite-group layout preserves right multiplication, arrow directions, and generator labels');
  const finiteRing = await api.layoutDocument({body_text:'',graphs:[{id:'G1',name:'Z2 × Z2 zero divisors',directed:false,weighted:false,
    vertices:[{id:'v0',label:'(0,1)'},{id:'v1',label:'(1,0)'}],
    edges:[{id:'e0',from:'v0',to:'v1',direction:'undirected'}]}]}, 'finite_zero_divisor_graph', viz);
  assert.equal(finiteRing.engine, 'neato');
  assert.equal(finiteRing.document.graphs[0].vertices.length, 2);

  // A valid Hasse cover used to be drawn straight through an unrelated vertex
  // after throwing away Graphviz's spline. Keep its actual routed geometry.
  const covers = [[0,1],[1,2],[1,4],[2,3],[2,5],[3,6],[3,7],[3,11],
    [4,8],[4,9],[5,7],[5,8],[6,10],[8,11],[9,10],[9,11]];
  const routedInput = {body_text:'', graphs:[{id:'G1', name:'Hasse routing', directed:false, weighted:false,
    vertices:Array.from({length:12}, (_, i) => ({id:'v' + i, label:String(i)})),
    edges:covers.map(([from,to], i) => ({id:'e' + i, from:'v' + from, to:'v' + to, direction:'undirected'}))}]};
  const routed = (await api.layoutDocument(routedInput, 'hasse', viz)).document;
  const routedGraph = routed.graphs[0], obstacle = routedGraph.vertices.find(vertex => vertex.id === 'v7');
  const routedEdge = routedGraph.edges.find(edge => edge.id === 'e7');
  const segmentDistance = (point, from, to) => {
    const dx=to[0]-from[0], dy=to[1]-from[1], length=dx*dx+dy*dy;
    const t=length ? Math.max(0,Math.min(1,((point.x-from[0])*dx+(point.y-from[1])*dy)/length)) : 0;
    return Math.hypot(point.x-from[0]-t*dx,point.y-from[1]-t*dy);
  };
  assert.ok(segmentDistance(obstacle,routedEdge.path[0],routedEdge.path.at(-1)) < .002, 'Dropping the route would create a false incidence');
  assert.ok(Math.min(...routedEdge.path.slice(1).map((point,i) => segmentDistance(obstacle,routedEdge.path[i],point))) > .03,
    'The routed edge must clear the unrelated vertex');
  for (const edge of routedGraph.edges) {
    assert.ok(edge.path.length >= 2 && edge.path.length <= 128);
    assert.ok(edge.path.every(point => point.every(value => Number.isFinite(value) && value >= 0 && value <= 1)));
  }
  const model = require('../static/graph-editor-model.js');
  const logicTreeInput = {body_text:'', graphs:[{id:'G1', name:'¬p∧(q∨r)', directed:true, weighted:false,
    vertices:['∧','¬','p','∨','q','r'].map((label,index) => ({id:'t'+index,label})),
    edges:[[0,1,'1'],[0,3,'2'],[1,2,'1'],[3,4,'1'],[3,5,'2']].map(([from,to,label],index) =>
      ({id:'logic'+index,from:'t'+from,to:'t'+to,direction:'forward',edge_label:label}))}]};
  const logicTree = await api.layoutDocument(logicTreeInput, 'rooted_tree', viz);
  assert.equal(logicTree.engine, 'dot');
  const treeGraph = logicTree.document.graphs[0], treeNodes = new Map(treeGraph.vertices.map(vertex => [vertex.id, vertex]));
  for (const edge of treeGraph.edges) assert.ok(treeNodes.get(edge.from).y < treeNodes.get(edge.to).y,
    'Every rooted-tree parent must remain above its child');
  assert.ok(treeNodes.get('t1').x < treeNodes.get('t3').x, 'First operand is left of second operand');
  assert.ok(treeNodes.get('t4').x < treeNodes.get('t5').x, 'Nested operand ordering is stable');
  assert.deepEqual(treeGraph.edges.map(({from,to,edge_label,direction}) => ({from,to,edge_label,direction})),
    logicTreeInput.graphs[0].edges.map(({from,to,edge_label,direction}) => ({from,to,edge_label,direction})),
    'Layout must preserve logic operand roles and edge directions');
  assert.deepEqual(model.validateDocument(model.importDocument(logicTree.document)), []);
  assert.deepEqual(model.validateDocument(model.importDocument(finiteCayley.document)), []);
  assert.deepEqual(model.validateDocument(model.importDocument(finiteRing.document)), []);
  const imported = model.importDocument(routed);
  assert.deepEqual(model.validateDocument(imported), []);
  assert.ok(imported.graphs[0].edges.every(edge => !edge.path || edge.path.length <= 3),
    'Imported edge routes are normalized to one bend, or one self-loop apex');
  const importedVertices=new Map(imported.graphs[0].vertices.map(vertex=>[vertex.id,vertex]));
  for(const edge of imported.graphs[0].edges)if(edge.path){
    assert.ok(Math.hypot(edge.path[0][0]-importedVertices.get(edge.from).x,
      edge.path[0][1]-importedVertices.get(edge.from).y)<1e-9,'Stored route begins at its source vertex');
    assert.ok(Math.hypot(edge.path.at(-1)[0]-importedVertices.get(edge.to).x,
      edge.path.at(-1)[1]-importedVertices.get(edge.to).y)<1e-9,'Stored route ends at its target vertex');
  }

  // Every ordinary edge is either straight or one bounded quadratic arc.
  assert.deepEqual(model.singleBendPath([[.1,.1],[.2,.2],[.3,.3]]), [[.1,.1],[.3,.3]],
    'Collinear routes remain straight');
  const knotLikeRoute=[[.1,.1],[.9,.9],[.1,.9],[.9,.1]];
  const oneBend=model.singleBendPath(knotLikeRoute);
  assert.equal(oneBend.length,3,'A route with many bends is reduced to one bend');
  assert.ok(Math.abs(oneBend[1][1]-.1)<=.28+1e-12,
    'The single bend is capped to a regular, bounded arc');
  const oneBendStart=oneBend[0],oneBendEnd=oneBend[2],
    oneBendControl=[2*oneBend[1][0]-(oneBendStart[0]+oneBendEnd[0])/2,
      2*oneBend[1][1]-(oneBendStart[1]+oneBendEnd[1])/2],
    sampledArc=Array.from({length:65},(_,index)=>{
      const t=index/64,u=1-t;
      return [u*u*oneBendStart[0]+2*u*t*oneBendControl[0]+t*t*oneBendEnd[0],
        u*u*oneBendStart[1]+2*u*t*oneBendControl[1]+t*t*oneBendEnd[1]];
    });
  let previousAlong=-Infinity,side=0;
  for(const point of sampledArc){
    const along=point[0]-oneBendStart[0];
    assert.ok(along>previousAlong,'The curve never reverses along its endpoint direction');
    previousAlong=along;
    const signedSide=point[1]-oneBendStart[1];
    if(Math.abs(signedSide)>1e-10){
      if(!side)side=Math.sign(signedSide);
      assert.equal(Math.sign(signedSide),side,'The curve never changes sides or forms an S-bend');
    }
  }

  // Moving a high-degree vertex must deform every incident saved route smoothly,
  // not drag only the endpoint away from its original interior path.
  const deformationInput = {body_text:'', graphs:[{id:'Gmove', name:'Shared endpoint', directed:false, weighted:false,
    vertices:[
      {id:'hub',label:'H',x:.2,y:.2},{id:'right',label:'R',x:.8,y:.2},
      {id:'left',label:'L',x:.1,y:.7},{id:'lower',label:'D',x:.8,y:.8}
    ],
    edges:[
      {id:'out',from:'hub',to:'right',direction:'undirected',path:[[.2,.2],[.32,.22],[.48,.24],[.8,.2]]},
      {id:'in',from:'left',to:'hub',direction:'undirected',path:[[.1,.7],[.15,.55],[.18,.38],[.2,.2]]},
      {id:'loop',from:'hub',to:'hub',direction:'undirected',path:[[.2,.2],[.12,.12],[.2,.04],[.28,.12],[.2,.2]]},
      {id:'untouched',from:'right',to:'lower',direction:'undirected',path:[[.8,.2],[.8,.5],[.8,.8]]}
    ]}]};
  const deformationModel = model.createModel(deformationInput, deformationInput, {drawingOnly:true});
  const originalRoutes = new Map(deformationModel.getDocument().graphs[0].edges.map(edge => [edge.id, edge.path]));
  const originalOut=model.singleBendPath(originalRoutes.get('out'));
  const originalIn=model.singleBendPath(originalRoutes.get('in'));
  deformationModel.moveVertex('Gmove','hub',.4,.35,[.2,.2]);
  const movedGraph = deformationModel.getDocument().graphs[0];
  const movedRoutes = new Map(movedGraph.edges.map(edge => [edge.id, edge.path]));
  const delta = [.2,.15];
  assert.equal(movedRoutes.get('out').length,3,'Outgoing edge is reduced to one smooth bend');
  assert.deepEqual(movedRoutes.get('out')[0], [.4,.35], 'Outgoing route follows the moved vertex exactly');
  assert.deepEqual(movedRoutes.get('out').at(-1), originalRoutes.get('out').at(-1),
    'Outgoing route keeps its opposite endpoint fixed');
  const expectedOut=model.singleBendPath([
    [originalOut[0][0]+delta[0],originalOut[0][1]+delta[1]],
    [originalOut[1][0]+delta[0]*.5,originalOut[1][1]+delta[1]*.5],
    originalOut[2]
  ]);
  assert.ok(Math.hypot(movedRoutes.get('out')[1][0]-expectedOut[1][0],
    movedRoutes.get('out')[1][1]-expectedOut[1][1])<1e-12,
    'Outgoing single bend moves halfway, then remains within the regular arc bounds');
  assert.equal(movedRoutes.get('in').length,3,'Incoming edge is reduced to one smooth bend');
  assert.deepEqual(movedRoutes.get('in')[0], originalRoutes.get('in')[0],
    'Incoming route keeps its opposite endpoint fixed');
  assert.deepEqual(movedRoutes.get('in').at(-1), [.4,.35], 'Incoming route follows the moved vertex exactly');
  const expectedIn=model.singleBendPath([
    originalIn[0],
    [originalIn[1][0]+delta[0]*.5,originalIn[1][1]+delta[1]*.5],
    [originalIn[2][0]+delta[0],originalIn[2][1]+delta[1]]
  ]);
  assert.ok(Math.hypot(movedRoutes.get('in')[1][0]-expectedIn[1][0],
    movedRoutes.get('in')[1][1]-expectedIn[1][1])<1e-12,
    'Incoming single bend moves halfway, then remains within the regular arc bounds');
  assert.ok(movedRoutes.get('loop').every((point,index) => point.every((value,axis) =>
    Math.abs(value - (originalRoutes.get('loop')[index][axis] + delta[axis])) < 1e-12)),
    'A self-loop translates as a whole with its vertex');
  assert.deepEqual(movedRoutes.get('untouched'), originalRoutes.get('untouched'),
    'Edges unrelated to the moved vertex remain unchanged');

  // Dragging one edge changes only its own route; endpoints and neighbouring
  // edges (including parallel edges) remain exactly where they were.
  const edgeDragInput={body_text:'',graphs:[{id:'Gdrag',name:'Independent edge drag',directed:false,weighted:false,
    vertices:[{id:'a',label:'A',x:.1,y:.2},{id:'b',label:'B',x:.4,y:.2},{id:'c',label:'C',x:.7,y:.2}],
    edges:[
      {id:'selected',from:'a',to:'b',direction:'undirected',path:[[.1,.2],[.25,.24],[.4,.2]]},
      {id:'parallel',from:'a',to:'b',direction:'undirected',path:[[.1,.2],[.25,.15],[.4,.2]]},
      {id:'adjacent',from:'a',to:'c',direction:'undirected',path:[[.1,.2],[.4,.35],[.7,.2]]}
    ]}]};
  const edgeDragModel=model.createModel(edgeDragInput,edgeDragInput,{drawingOnly:true});
  const edgeDragBefore=edgeDragModel.getDocument().graphs[0];
  const verticesBefore=edgeDragBefore.vertices.map(vertex=>[vertex.id,vertex.x,vertex.y]);
  const untouchedBefore=new Map(edgeDragBefore.edges.filter(edge=>edge.id!=='selected').map(edge=>[edge.id,edge.path]));
  edgeDragModel.moveEdge('Gdrag','selected',.03,.04,[[.1,.2],[.18,.22],[.25,.24],[.32,.23],[.4,.2]]);
  const edgeDragAfter=edgeDragModel.getDocument().graphs[0];
  const selectedAfter=edgeDragAfter.edges.find(edge=>edge.id==='selected');
  assert.deepEqual(edgeDragAfter.vertices.map(vertex=>[vertex.id,vertex.x,vertex.y]),verticesBefore,
    'Dragging an edge never moves either endpoint vertex');
  assert.deepEqual(selectedAfter.path[0],[.1,.2],'The selected edge keeps its source endpoint fixed');
  assert.deepEqual(selectedAfter.path.at(-1),[.4,.2],'The selected edge keeps its target endpoint fixed');
  assert.equal(selectedAfter.path.length,3,'The dragged edge remains one regular bend');
  assert.notDeepEqual(selectedAfter.path,edgeDragBefore.edges.find(edge=>edge.id==='selected').path,
    'The selected edge itself moves');
  for(const edge of edgeDragAfter.edges.filter(edge=>edge.id!=='selected'))
    assert.deepEqual(edge.path,untouchedBefore.get(edge.id),edge.id+' is not affected by another edge drag');

  const liveModel = model.createModel(graphDocument, graphDocument, {drawingOnly:true});
  const replacementDocument = {
    body_text: '',
    graphs: [{
      id: 'G2', name: 'Replacement', directed: false, weighted: false,
      vertices: [{id:'a',label:'A'},{id:'b',label:'B'},{id:'c',label:'C'}],
      edges: [{id:'ab',from:'a',to:'b',direction:'undirected'},{id:'bc',from:'b',to:'c',direction:'undirected'}]
    }]
  };
  liveModel.replaceDocument(replacementDocument);
  assert.equal(liveModel.getDocument().graphs[0].name, 'Replacement',
    'AI generation replaces the active graph model instead of creating another drawing page');
  assert.equal(liveModel.canUndo(), true, 'The in-place replacement remains undoable');
  liveModel.undo();
  assert.equal(liveModel.getDocument().graphs[0].name, '测试图');
  liveModel.redo();
  assert.equal(liveModel.getDocument().graphs[0].name, 'Replacement');

  const originalFetch = global.fetch, originalViz = global.Viz;
  try {
    global.Viz = Viz;
    const contextHistory = [{role:'user',content:'请先检查当前图。'},{role:'assistant',content:'它有两个顶点。'}];
    let sentPayload = null;
    global.fetch = async (url, options) => {
      sentPayload = JSON.parse(options.body);
      return {ok:true, json:async () => ({ok:true, kind:'graph', title:'Generated', document:graphDocument})};
    };
    await api.generate('继续修改当前图', 'zh-CN', undefined, {history:contextHistory, currentDocument:graphDocument});
    assert.deepEqual(sentPayload.history, contextHistory, 'Generation forwards the same conversation history');
    assert.deepEqual(sentPayload.current_document, graphDocument, 'Generation receives the active canvas snapshot');
    const clarification = {ok:true, action:'clarification', answer:'你指的是偏序的哈斯图吗？'};
    global.fetch = async (url, options) => {
      assert.equal(url, '/drawing/assist');
      assert.equal(JSON.parse(options.body).requirement, '一个哈里森图啊');
      return {ok:true, json:async () => clarification};
    };
    assert.deepEqual(await api.assist('一个哈里森图啊', 'zh-CN'), clarification,
      'Clarification is a text outcome without Graphviz layout');

    const contradictory = {...clarification, document:graphDocument};
    global.fetch = async () => ({ok:true, json:async () => contradictory});
    await assert.rejects(api.assist('不要改图', 'zh-CN'), /返回内容无效/);

    global.fetch = async () => ({ok:true, json:async () => ({
      ok:true, action:'generate', kind:'graph', title:'Generated', document:graphDocument
    })});
    const rendered = await api.assist('画一个例子', 'zh-CN');
    assert.equal(rendered.action, 'generate');
    assert.ok(rendered.document.graphs[0].vertices.every(vertex => Number.isFinite(vertex.x)));

    global.fetch = async () => ({ok:true, json:async () => null});
    await assert.rejects(api.generate('Draw a graph', 'en'), /invalid response/i);
    await assert.rejects(api.generate('画图', 'zh-CN'), /返回内容无效/);
    global.fetch = async () => ({ok:true, json:async () => { throw new SyntaxError('bad JSON'); }});
    await assert.rejects(api.generate('Draw a graph', 'en'), /invalid response/i);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(api.generate('Draw a graph', 'en', controller.signal), {name:'AbortError'});
  } finally {
    global.fetch = originalFetch;
    if (originalViz === undefined) delete global.Viz; else global.Viz = originalViz;
  }

  console.log('PASS real Graphviz WASM layout, pinned bundle integrity, Hasse/Cayley and ordered rooted-tree layouts');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
