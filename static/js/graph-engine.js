/**
 * graph-engine.js
 * Mirrors the C++ graph_engine.cpp logic in JavaScript for the browser.
 * When the C++ server is running, API_MODE=true routes calls to it instead.
 */

// ─── Config ───────────────────────────────────────────────────────────────────
const API_BASE  = 'http://localhost:8080/api';
let   API_MODE  = false; // Flip to true when C++ server is reachable

// ─── State ────────────────────────────────────────────────────────────────────
const state = {
  nodes:       [],   // { id, x, y, label }
  edges:       [],   // { id, source, target, weight, directed }
  directed:    false,
  weighted:    false,
  algorithm:   'bfs',
  sourceNode:  0,
  speed:       500,  // ms per step
  mode:        'node', // node | edge | select | delete
  animating:   false,
  visitLog:    [],
  nextId:      0,
  dragging:    null,
  edgeStart:   null,
  selectedIds: new Set()
};

// ─── SVG refs ─────────────────────────────────────────────────────────────────
const svg       = document.getElementById('graph-svg');
const edgeLayer = document.getElementById('edge-layer');
const nodeLayer = document.getElementById('node-layer');
const labelLayer= document.getElementById('label-layer');

// ─── JS Implementation of C++ Algorithms ──────────────────────────────────────

/** Build adjacency list from state.edges */
function buildAdjacency() {
  const adj    = {};
  const wAdj   = {};
  const inDeg  = {};

  for (const n of state.nodes) {
    adj[n.id]   = [];
    wAdj[n.id]  = [];
    inDeg[n.id] = 0;
  }

  for (const e of state.edges) {
    adj[e.source].push(e.target);
    wAdj[e.source].push({ v: e.target, w: e.weight || 1 });

    if (!state.directed) {
      adj[e.target].push(e.source);
      wAdj[e.target].push({ v: e.source, w: e.weight || 1 });
    } else {
      inDeg[e.target]++;
    }
  }
  return { adj, wAdj, inDeg };
}

/** BFS — mirrors graph_engine.cpp Graph::bfs() */
function runBFS(start) {
  const { adj } = buildAdjacency();
  const visited = new Set();
  const queue   = [start];
  const steps   = []; // { type, node|edge }

  visited.add(start);

  while (queue.length) {
    const node = queue.shift();
    steps.push({ type: 'visit', node });

    for (const nbr of (adj[node] || [])) {
      if (!visited.has(nbr)) {
        visited.add(nbr);
        steps.push({ type: 'edge', from: node, to: nbr });
        queue.push(nbr);
      }
    }
  }

  return { steps, algorithm: 'BFS', visitOrder: steps.filter(s=>s.type==='visit').map(s=>s.node) };
}

/** DFS — mirrors graph_engine.cpp Graph::dfs() */
function runDFS(start) {
  const { adj } = buildAdjacency();
  const visited = new Set();
  const stack   = [start];
  const steps   = [];

  while (stack.length) {
    const node = stack.pop();
    if (visited.has(node)) continue;
    visited.add(node);
    steps.push({ type: 'visit', node });

    const nbrs = [...(adj[node] || [])].reverse();
    for (const nbr of nbrs) {
      if (!visited.has(nbr)) {
        steps.push({ type: 'edge', from: node, to: nbr });
        stack.push(nbr);
      }
    }
  }

  return { steps, algorithm: 'DFS', visitOrder: steps.filter(s=>s.type==='visit').map(s=>s.node) };
}

/** Dijkstra — mirrors graph_engine.cpp Graph::dijkstra() using a min-heap */
function runDijkstra(start) {
  const { wAdj } = buildAdjacency();
  const dist    = {};
  const parent  = {};
  const steps   = [];

  for (const n of state.nodes) { dist[n.id] = Infinity; parent[n.id] = null; }
  dist[start] = 0;

  // Simple priority queue (sorted array — fine for small graphs)
  const pq = [{ d: 0, id: start }];

  while (pq.length) {
    pq.sort((a,b) => a.d - b.d);
    const { d, id: u } = pq.shift();
    if (d > dist[u]) continue;

    steps.push({ type: 'visit', node: u, dist: dist[u] });

    for (const { v, w } of (wAdj[u] || [])) {
      if (dist[u] + w < dist[v]) {
        dist[v]   = dist[u] + w;
        parent[v] = u;
        pq.push({ d: dist[v], id: v });
        steps.push({ type: 'relax', from: u, to: v, cost: dist[v] });
      }
    }
  }

  return {
    steps,
    algorithm: 'Dijkstra',
    visitOrder: steps.filter(s=>s.type==='visit').map(s=>s.node),
    distances: dist,
    parent
  };
}

/** Topological Sort (Kahn's) — mirrors graph_engine.cpp Graph::topologicalSort() */
function runTopoSort() {
  if (!state.directed) {
    return { error: 'Topological sort requires a directed graph' };
  }

  const { adj, inDeg } = buildAdjacency();
  const queue  = state.nodes.filter(n => inDeg[n.id] === 0).map(n => n.id);
  const steps  = [];
  let   count  = 0;

  while (queue.length) {
    const u = queue.shift();
    steps.push({ type: 'visit', node: u });
    count++;

    for (const v of (adj[u] || [])) {
      inDeg[v]--;
      if (inDeg[v] === 0) {
        steps.push({ type: 'edge', from: u, to: v });
        queue.push(v);
      }
    }
  }

  if (count !== state.nodes.length) {
    return { error: 'Cycle detected — topological sort not possible', steps };
  }

  return { steps, algorithm: 'Topological Sort', visitOrder: steps.filter(s=>s.type==='visit').map(s=>s.node) };
}

// ─── API Bridge ───────────────────────────────────────────────────────────────
async function runAlgorithmAPI() {
  const payload = {
    nodes:    state.nodes.map((n,i) => ({ id: i })),
    edges:    state.edges.map(e => ({
      source: state.nodes.findIndex(n=>n.id===e.source),
      target: state.nodes.findIndex(n=>n.id===e.target),
      weight: e.weight || 1
    })),
    algorithm: state.algorithm === 'topo' ? 'topo' : state.algorithm,
    start:     state.nodes.findIndex(n => n.id === state.sourceNode),
    directed:  state.directed
  };

  try {
    const res  = await fetch(`${API_BASE}/algorithm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return await res.json();
  } catch {
    API_MODE = false;
    log('C++ server unreachable — falling back to JS engine', 'warn');
    return null;
  }
}

// ─── Run & Animate ────────────────────────────────────────────────────────────
async function runAlgorithm() {
  if (state.animating) return;
  if (state.nodes.length === 0) { setStatus('Add some nodes first!'); return; }

  resetVisuals();
  state.animating = true;
  state.visitLog  = [];

  updateBtn(true);

  let result;

  if (API_MODE) {
    const apiResult = await runAlgorithmAPI();
    if (!apiResult) API_MODE = false;
  }

  // JS engine (always used if API unavailable)
  switch (state.algorithm) {
    case 'bfs':      result = runBFS(state.sourceNode);      break;
    case 'dfs':      result = runDFS(state.sourceNode);      break;
    case 'dijkstra': result = runDijkstra(state.sourceNode); break;
    case 'topo':     result = runTopoSort();                 break;
  }

  if (result.error) {
    log(result.error, 'error');
    setStatus(`⚠ ${result.error}`);
    state.animating = false;
    updateBtn(false);
    return;
  }

  await animateSteps(result);

  state.animating = false;
  updateBtn(false);
  renderInfoPanel(result);
  setStatus(`${result.algorithm} complete — visited ${result.visitOrder?.length || 0} nodes`);
}

async function animateSteps(result) {
  const steps   = result.steps || [];
  const total   = steps.length;
  const progress= document.getElementById('progress-fill');

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (progress) progress.style.width = `${((i+1)/total)*100}%`;

    if (step.type === 'visit') {
      highlightNode(step.node, 'visited');
      if (step.node === state.sourceNode) highlightNode(step.node, 'source');
      state.visitLog.push({ step: i+1, node: step.node, dist: step.dist });
      updateVisitLog(state.visitLog);
    } else if (step.type === 'edge' || step.type === 'relax') {
      highlightEdge(step.from, step.to);
    }

    await sleep(state.speed);
  }

  if (progress) progress.style.width = '100%';
}

// ─── SVG Rendering ────────────────────────────────────────────────────────────
function renderGraph() {
  edgeLayer.innerHTML = '';
  nodeLayer.innerHTML = '';
  labelLayer.innerHTML= '';

  // Arrowhead marker
  const defs = svg.querySelector('defs') || (() => {
    const d = document.createElementNS('http://www.w3.org/2000/svg','defs');
    svg.insertBefore(d, svg.firstChild);
    return d;
  })();
  defs.innerHTML = `
    <marker id="arrow-default" markerWidth="8" markerHeight="8" refX="22" refY="3" orient="auto">
      <path d="M0,0 L0,6 L8,3 z" fill="#30363d"/>
    </marker>
    <marker id="arrow-highlighted" markerWidth="8" markerHeight="8" refX="22" refY="3" orient="auto">
      <path d="M0,0 L0,6 L8,3 z" fill="#58a6ff"/>
    </marker>
    <marker id="arrow-tree" markerWidth="8" markerHeight="8" refX="22" refY="3" orient="auto">
      <path d="M0,0 L0,6 L8,3 z" fill="#3fb950"/>
    </marker>`;

  // Edges
  for (const edge of state.edges) {
    const src = state.nodes.find(n => n.id === edge.source);
    const tgt = state.nodes.find(n => n.id === edge.target);
    if (!src || !tgt) continue;

    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.dataset.edgeId = edge.id;

    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', src.x); line.setAttribute('y1', src.y);
    line.setAttribute('x2', tgt.x); line.setAttribute('y2', tgt.y);
    line.classList.add('edge-line');
    if (state.directed) line.classList.add('directed');

    g.appendChild(line);

    // Weight label
    if (state.weighted && edge.weight && edge.weight !== 1) {
      const t = document.createElementNS('http://www.w3.org/2000/svg','text');
      t.setAttribute('x', (src.x + tgt.x)/2 + 6);
      t.setAttribute('y', (src.y + tgt.y)/2 - 6);
      t.classList.add('edge-weight');
      t.textContent = edge.weight;
      g.appendChild(t);
    }

    edgeLayer.appendChild(g);
  }

  // Nodes
  for (const node of state.nodes) {
    const g = document.createElementNS('http://www.w3.org/2000/svg','g');
    g.dataset.nodeId = node.id;
    g.style.cursor = state.mode === 'delete' ? 'not-allowed' : 'grab';

    const circle = document.createElementNS('http://www.w3.org/2000/svg','circle');
    circle.setAttribute('cx', node.x);
    circle.setAttribute('cy', node.y);
    circle.classList.add('node-circle');
    if (node.id === state.sourceNode) circle.classList.add('source');

    const label = document.createElementNS('http://www.w3.org/2000/svg','text');
    label.setAttribute('x', node.x);
    label.setAttribute('y', node.y);
    label.classList.add('node-label');
    label.textContent = node.label;

    g.appendChild(circle);
    g.appendChild(label);
    g.addEventListener('mousedown', onNodeMouseDown);

    nodeLayer.appendChild(g);
  }
}

// ─── Interaction ──────────────────────────────────────────────────────────────
svg.addEventListener('click', onSVGClick);
svg.addEventListener('mousemove', onSVGMouseMove);
svg.addEventListener('mouseup', onSVGMouseUp);

function onSVGClick(e) {
  if (state.dragging) { state.dragging = null; return; }
  const rect = svg.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;

  if (state.mode === 'node') {
    const hit = hitNode(x, y);
    if (!hit) addNode(x, y);
  }
}

function onNodeMouseDown(e) {
  e.stopPropagation();
  const id = +e.currentTarget.dataset.nodeId;

  if (state.mode === 'delete') { deleteNode(id); return; }
  if (state.mode === 'edge') {
    if (state.edgeStart === null) {
      state.edgeStart = id;
      highlightNode(id, 'current');
      setStatus(`Edge from node ${getLabel(id)} — click target node`);
    } else {
      if (state.edgeStart !== id) addEdge(state.edgeStart, id);
      state.edgeStart = null;
      resetVisuals();
    }
    return;
  }

  // Drag
  state.dragging = id;
  const rect = svg.getBoundingClientRect();
  state.dragOffX = e.clientX - rect.left - state.nodes.find(n=>n.id===id).x;
  state.dragOffY = e.clientY - rect.top  - state.nodes.find(n=>n.id===id).y;
}

function onSVGMouseMove(e) {
  if (!state.dragging && state.mode !== 'edge') return;
  const rect = svg.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;

  if (state.dragging !== null) {
    const node = state.nodes.find(n => n.id === state.dragging);
    if (node) {
      node.x = x - (state.dragOffX || 0);
      node.y = y - (state.dragOffY || 0);
      renderGraph();
    }
  }
}

function onSVGMouseUp() { state.dragging = null; }

// ─── Graph Mutations ──────────────────────────────────────────────────────────
function addNode(x, y) {
  const id    = state.nextId++;
  const label = String.fromCharCode(65 + (id % 26)) + (id >= 26 ? Math.floor(id/26) : '');
  state.nodes.push({ id, x, y, label });
  renderGraph();
  updateStats();
  setStatus(`Added node ${label}`);
}

function deleteNode(id) {
  state.nodes  = state.nodes.filter(n => n.id !== id);
  state.edges  = state.edges.filter(e => e.source !== id && e.target !== id);
  renderGraph();
  updateStats();
}

function addEdge(src, tgt) {
  const existing = state.edges.find(e => e.source === src && e.target === tgt);
  if (existing) { setStatus('Edge already exists'); return; }

  const weight = state.weighted ? (parseInt(prompt('Edge weight:', '1')) || 1) : 1;
  const id     = `${src}-${tgt}-${Date.now()}`;
  state.edges.push({ id, source: src, target: tgt, weight });
  renderGraph();
  updateStats();
  setStatus(`Added edge ${getLabel(src)} → ${getLabel(tgt)}${state.weighted ? ` (w=${weight})` : ''}`);
}

function clearGraph() {
  state.nodes  = [];
  state.edges  = [];
  state.nextId = 0;
  resetVisuals();
  renderGraph();
  updateStats();
  setStatus('Graph cleared');
}

// ─── Visual Helpers ───────────────────────────────────────────────────────────
function highlightNode(id, cls) {
  const g = nodeLayer.querySelector(`[data-node-id="${id}"]`);
  if (g) {
    const c = g.querySelector('circle');
    if (cls === 'current') { c.classList.remove('visited'); c.classList.add('current'); }
    else                   { c.classList.remove('current'); c.classList.add(cls); }
  }
}

function highlightEdge(from, to) {
  for (const g of edgeLayer.querySelectorAll('[data-edge-id]')) {
    const line = g.querySelector('line');
    const id   = g.dataset.edgeId;
    const edge = state.edges.find(e => e.id === id);
    if (edge && edge.source === from && edge.target === to) {
      line.classList.add('highlighted');
      if (state.directed) line.setAttribute('marker-end', 'url(#arrow-highlighted)');
    }
  }
}

function resetVisuals() {
  document.querySelectorAll('.node-circle').forEach(c => {
    c.classList.remove('visited','current');
    if (+c.parentElement.dataset.nodeId === state.sourceNode) c.classList.add('source');
    else c.classList.remove('source');
  });
  document.querySelectorAll('.edge-line').forEach(l => {
    l.classList.remove('highlighted','tree-edge');
    if (state.directed) l.setAttribute('marker-end', 'url(#arrow-default)');
    else l.removeAttribute('marker-end');
  });
  const p = document.getElementById('progress-fill');
  if (p) p.style.width = '0%';
  updateVisitLog([]);
  document.getElementById('distance-table').innerHTML = '';
}

function hitNode(x, y) {
  return state.nodes.find(n => Math.hypot(n.x - x, n.y - y) < 24);
}

function getLabel(id) {
  return state.nodes.find(n => n.id === id)?.label || id;
}

// ─── Preset Graphs ────────────────────────────────────────────────────────────
const PRESETS = {
  simple: {
    nodes: [{id:0,x:200,y:150,label:'A'},{id:1,x:350,y:80,label:'B'},{id:2,x:350,y:220,label:'C'},{id:3,x:500,y:150,label:'D'}],
    edges: [{id:'0-1',source:0,target:1,weight:4},{id:'0-2',source:0,target:2,weight:2},{id:'1-3',source:1,target:3,weight:5},{id:'2-3',source:2,target:3,weight:3}]
  },
  dag: {
    nodes: [{id:0,x:150,y:200,label:'A'},{id:1,x:300,y:100,label:'B'},{id:2,x:300,y:300,label:'C'},{id:3,x:450,y:100,label:'D'},{id:4,x:450,y:300,label:'E'},{id:5,x:580,y:200,label:'F'}],
    edges: [{id:'0-1',source:0,target:1,weight:1},{id:'0-2',source:0,target:2,weight:1},{id:'1-3',source:1,target:3,weight:1},{id:'2-4',source:2,target:4,weight:1},{id:'3-5',source:3,target:5,weight:1},{id:'4-5',source:4,target:5,weight:1}]
  },
  weighted: {
    nodes: [{id:0,x:150,y:200,label:'A'},{id:1,x:300,y:80,label:'B'},{id:2,x:300,y:300,label:'C'},{id:3,x:450,y:80,label:'D'},{id:4,x:450,y:300,label:'E'},{id:5,x:580,y:200,label:'F'}],
    edges: [{id:'0-1',source:0,target:1,weight:7},{id:'0-2',source:0,target:2,weight:9},{id:'1-3',source:1,target:3,weight:6},{id:'2-4',source:2,target:4,weight:11},{id:'3-5',source:3,target:5,weight:5},{id:'4-5',source:4,target:5,weight:10},{id:'1-2',source:1,target:2,weight:3}]
  }
};

function loadPreset(name) {
  const p = PRESETS[name];
  if (!p) return;
  state.nodes   = p.nodes.map(n => ({...n}));
  state.edges   = p.edges.map(e => ({...e}));
  state.nextId  = Math.max(...state.nodes.map(n=>n.id)) + 1;
  if (name === 'dag') { state.directed = true; syncDirectedToggle(); }
  if (name === 'weighted') { state.weighted = true; syncWeightedToggle(); }
  renderGraph();
  updateStats();
  setStatus(`Loaded preset: ${name}`);
}

// ─── UI Sync ──────────────────────────────────────────────────────────────────
function setMode(m) {
  state.mode     = m;
  state.edgeStart= null;
  document.querySelectorAll('.mode-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === m));
  setStatus(m === 'node' ? 'Click canvas to add nodes' : m === 'edge' ? 'Click a node to start an edge' : m === 'delete' ? 'Click nodes/edges to delete' : 'Drag nodes to reposition');
}

function setAlgo(a) {
  state.algorithm = a;
  document.querySelectorAll('.algo-btn').forEach(b => b.classList.toggle('active', b.dataset.algo === a));
  updateComplexity(a);
}

function setStatus(msg) {
  const el = document.getElementById('status-bar');
  if (el) el.textContent = msg;
}

function updateBtn(running) {
  const btn = document.getElementById('run-btn');
  if (btn) {
    btn.textContent = running ? '⏸ Running…' : '▶  Run Algorithm';
    btn.disabled    = running;
  }
}

function updateStats() {
  document.getElementById('stat-nodes').textContent = state.nodes.length;
  document.getElementById('stat-edges').textContent = state.edges.length;
  // Repopulate source selector
  const sel = document.getElementById('source-select');
  if (sel) {
    sel.innerHTML = state.nodes.map(n => `<option value="${n.id}">${n.label}</option>`).join('');
    sel.value = state.sourceNode;
  }
}

function syncDirectedToggle() {
  const t = document.getElementById('directed-toggle');
  if (t) t.classList.toggle('on', state.directed);
  renderGraph();
}

function syncWeightedToggle() {
  const t = document.getElementById('weighted-toggle');
  if (t) t.classList.toggle('on', state.weighted);
  renderGraph();
}

function updateVisitLog(log) {
  const el = document.getElementById('visit-log');
  if (!el) return;
  el.innerHTML = log.map(l =>
    `<div class="log-entry"><span class="step">${l.step}.</span><span>Node <b>${getLabel(l.node)}</b>${l.dist !== undefined ? ` (d=${l.dist===Infinity?'∞':l.dist})` : ''}</span></div>`
  ).join('');
}

function renderInfoPanel(result) {
  // Visit sequence
  const vl = document.getElementById('visit-log');
  if (vl && result.visitOrder) {
    vl.innerHTML = result.visitOrder.map((id,i) =>
      `<div class="log-entry"><span class="step">${i+1}.</span><span>Node <b>${getLabel(id)}</b></span></div>`
    ).join('') + `<div class="log-entry success"><span>✓ Done</span></div>`;
  }

  // Distance table for Dijkstra
  const dt = document.getElementById('distance-table');
  if (dt && result.distances) {
    dt.innerHTML = `<table class="dist-table">
      <tr><th>Node</th><th>Dist from ${getLabel(state.sourceNode)}</th></tr>
      ${state.nodes.map(n =>
        `<tr><td>${n.label}</td><td class="${result.distances[n.id]===Infinity?'inf':'reached'}">${result.distances[n.id]===Infinity?'∞':result.distances[n.id]}</td></tr>`
      ).join('')}
    </table>`;
  }
}

const COMPLEXITY = {
  bfs:      { time: 'O(V + E)',        space: 'O(V)',         note: 'Queue-based level traversal' },
  dfs:      { time: 'O(V + E)',        space: 'O(V) stack',   note: 'Iterative with explicit stack' },
  dijkstra: { time: 'O((V+E) log V)',  space: 'O(V)',         note: 'Min-heap priority queue' },
  topo:     { time: 'O(V + E)',        space: 'O(V)',         note: "Kahn's in-degree BFS" }
};

function updateComplexity(algo) {
  const c  = COMPLEXITY[algo];
  const el = document.getElementById('complexity-block');
  if (!el || !c) return;
  el.innerHTML = `
    <div class="complexity-card">
      <h4>Complexity</h4>
      <div class="complexity-row"><span>Time</span><span class="tag">${c.time}</span></div>
      <div class="complexity-row"><span>Space</span><span class="tag">${c.space}</span></div>
      <div class="complexity-row" style="font-size:11px;color:var(--muted)">${c.note}</div>
    </div>`;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function log(msg, type='info') {
  const el = document.getElementById('visit-log');
  if (!el) return;
  el.innerHTML += `<div class="log-entry ${type}">${msg}</div>`;
}

// ─── Bootstrap ────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  // Algo buttons
  document.querySelectorAll('.algo-btn').forEach(b =>
    b.addEventListener('click', () => setAlgo(b.dataset.algo)));

  // Mode buttons
  document.querySelectorAll('.mode-btn').forEach(b =>
    b.addEventListener('click', () => setMode(b.dataset.mode)));

  // Run
  document.getElementById('run-btn').addEventListener('click', runAlgorithm);
  document.getElementById('clear-btn').addEventListener('click', clearGraph);
  document.getElementById('reset-btn').addEventListener('click', () => { resetVisuals(); setStatus('Visuals reset'); });

  // Directed toggle
  document.getElementById('directed-toggle').addEventListener('click', function() {
    state.directed = !state.directed;
    this.classList.toggle('on', state.directed);
    renderGraph();
  });

  // Weighted toggle
  document.getElementById('weighted-toggle').addEventListener('click', function() {
    state.weighted = !state.weighted;
    this.classList.toggle('on', state.weighted);
    renderGraph();
  });

  // Source node
  document.getElementById('source-select').addEventListener('change', function() {
    state.sourceNode = +this.value;
    resetVisuals();
  });

  // Speed slider
  document.getElementById('speed-slider').addEventListener('input', function() {
    state.speed = 1100 - +this.value; // invert so right = faster
  });

  // Presets
  document.querySelectorAll('.chip').forEach(c =>
    c.addEventListener('click', () => loadPreset(c.dataset.preset)));

  // Load default preset
  loadPreset('weighted');
  setAlgo('bfs');
  setMode('node');
  updateComplexity('bfs');

  // Check API health
  fetch(`${API_BASE}/health`, { signal: AbortSignal.timeout(800) })
    .then(r => r.json())
    .then(d => { API_MODE = true; log(`Connected to ${d.engine}`, 'success'); })
    .catch(() => { /* JS fallback silently */ });
});
