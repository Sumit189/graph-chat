const STORAGE_KEY = 'gemini-graph-chat-v1';
const KEY_STORAGE = 'gemini-api-key';
const MODEL_STORAGE = 'gemini-model';

/** @typedef {{ id: string, x: number, y: number, w?: number, h?: number, messages: Array<{role:'user'|'model', content:string}>, parentId?: string }} GraphNode */
/** @typedef {{ id: string, sourceId: string, targetId: string }} GraphEdge */

/** @type {{ nodes: Record<string, GraphNode>, edges: GraphEdge[], rootId?: string }} */
let graph = { nodes: {}, edges: [], rootId: undefined };

const canvas = document.getElementById('canvas');
const edgesSvg = document.getElementById('edges');
const canvasWrapper = document.getElementById('canvasWrapper');
const nodeTemplate = document.getElementById('nodeTemplate');
const mergeModeBtn = document.getElementById('mergeModeBtn');
const centerAddBtn = document.getElementById('centerAddBtn');
const zoomInBtn = document.getElementById('zoomInBtn');
const zoomOutBtn = document.getElementById('zoomOutBtn');
const zoomFabIn = document.getElementById('zoomFabIn');
const zoomFabOut = document.getElementById('zoomFabOut');
const hamburgerBtn = document.getElementById('hamburgerBtn');
// header shrink removed
let mergeMode = false;
let zoom = 1;
const MIN_ZOOM = 0.6;
const MAX_ZOOM = 2.0;
const ZOOM_STEP = 0.1;
const MAX_CONTEXT_MESSAGES = 100;
const RECENT_TAIL_MESSAGES = 40;
let offsetX = 0;
let offsetY = 0;

edgesSvg.style.transformOrigin = '0 0';
canvas.style.transformOrigin = '0 0';

const apiKeyInput = document.getElementById('apiKeyInput');
const modelSelect = document.getElementById('modelSelect');
const saveKeyBtn = document.getElementById('saveKeyBtn');
const clearKeyBtn = document.getElementById('clearKeyBtn');
apiKeyInput.value = localStorage.getItem(KEY_STORAGE) || '';
if (modelSelect) {
  const savedModel = localStorage.getItem(MODEL_STORAGE) || 'gemini-2.5-flash';
  modelSelect.value = savedModel;
  modelSelect.addEventListener('change', () => {
    localStorage.setItem(MODEL_STORAGE, modelSelect.value);
  });
}
saveKeyBtn.addEventListener('click', () => {
  localStorage.setItem(KEY_STORAGE, apiKeyInput.value.trim());
});
clearKeyBtn.addEventListener('click', () => {
  localStorage.removeItem(KEY_STORAGE);
  apiKeyInput.value = '';
});

function uid(prefix = 'n') {
  return prefix + Math.random().toString(36).slice(2, 9);
}

function save() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(graph));
}

function load() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return false;
  try {
    const data = JSON.parse(raw);
    if (!data || !data.nodes) return false;
    graph = data;
    return true;
  } catch (e) {
    console.error('Failed to parse saved graph', e);
    return false;
  }
}

function createNode({ x, y, parentId }) {
  const id = uid();
  /** @type {GraphNode} */
  const viewportWidth = window.innerWidth || 1024;
  const defaultWidth = viewportWidth <= 700 ? Math.min(Math.floor(viewportWidth * 0.92), 340) : 320;
  const node = { id, x, y, w: defaultWidth, h: 160, parentId, messages: [] };
  graph.nodes[id] = node;
  if (!graph.rootId) graph.rootId = id;
  if (parentId) {
    graph.edges.push({ id: uid('e'), sourceId: parentId, targetId: id });
  }
  save();
  renderNode(node);
  redrawEdges();
  return node;
}

function getPathToRoot(nodeId) {
  const path = [];
  let curr = graph.nodes[nodeId];
  while (curr) {
    path.unshift(curr);
    if (!curr.parentId) break;
    curr = graph.nodes[curr.parentId];
  }
  return path;
}

function renderNode(node) {
  let el = document.querySelector(`[data-id="${node.id}"]`);
  if (!el) {
    el = nodeTemplate.content.firstElementChild.cloneNode(true);
    el.dataset.id = node.id;
    canvas.appendChild(el);
    wireNode(el, node);
  }
  el.style.transform = `translate(${node.x}px, ${node.y}px)`;
  el.style.width = (node.w || 320) + 'px';
  el.style.height = (node.h || 160) + 'px';
  updateMessages(el, node);
}

function wireNode(el, node) {
  const left = el.querySelector('.handle-left');
  const right = el.querySelector('.handle-right');
  const up = el.querySelector('.handle-up');
  const down = el.querySelector('.handle-down');
  const prompt = el.querySelector('.prompt');
  const send = el.querySelector('.send');
  const messages = el.querySelector('.messages');
  const deleteBtn = el.querySelector('.delete-btn');
  if (prompt) {
    prompt.placeholder = node.parentId ? 'Ask Followup' : 'Ask something...';
  }

  function spawn(dx, dy) {
    const nx = node.x + dx;
    const ny = node.y + dy;
    const child = createNode({ x: nx, y: ny, parentId: node.id });
    save();
    renderNode(child);
    redrawEdges();
  }

  left.addEventListener('click', () => spawn(-380, 0));
  right.addEventListener('click', () => spawn(380, 0));
  up.addEventListener('click', () => spawn(0, -260));
  down.addEventListener('click', () => spawn(0, 260));

  if (deleteBtn) {
    deleteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const ok = confirm('Delete this node and all its children?');
      if (!ok) return;
      deleteSubtree(node.id);
      redrawEdges();
      save();
    });
  }

  send.addEventListener('click', async () => {
    const text = prompt.value.trim();
    if (!text) return;
    prompt.value = '';
    appendMsg(messages, 'user', text);
    node.messages.push({ role: 'user', content: text });
    save();
    try {
      const typingEl = showTyping(messages);
      const reply = await askGemini(node);
      if (typingEl && typingEl.parentElement) typingEl.parentElement.removeChild(typingEl);
      appendMsg(messages, 'model', reply);
      node.messages.push({ role: 'model', content: reply });
      save();
    } catch (e) {
      const typingEl = messages.querySelector('.msg.ai.typing');
      if (typingEl && typingEl.parentElement) typingEl.parentElement.removeChild(typingEl);
      appendMsg(messages, 'model', `Error: ${e.message || e}`);
    }
  });

  prompt.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send.click();
    }
  });

  interact(el).draggable({
    listeners: {
      start() { el.classList.add('dragging'); },
      move(event) {
        const dx = event.dx / zoom;
        const dy = event.dy / zoom;
        node.x += dx;
        node.y += dy;
        el.style.transform = `translate(${node.x}px, ${node.y}px)`;
        redrawEdges();
      },
      end() { el.classList.remove('dragging'); save(); }
    }
  });

  interact(el).resizable({
    edges: { left: false, right: true, bottom: true, top: false },
    allowFrom: '.resize-grip',
    ignoreFrom: '.messages, .ask, .handles, .prompt, .send, .delete-btn',
    listeners: {
      move(event) {
        const target = event.target;
        const width = Math.max(240, Math.min(800, event.rect.width / zoom));
        const height = Math.max(140, Math.min(1000, event.rect.height / zoom));
        node.w = width; node.h = height;
        target.style.width = width + 'px';
        target.style.height = height + 'px';
        redrawEdges();
      },
      end() { save(); }
    }
  });

  // Merge mode dropzone
  interact(el).dropzone({
    enabled: true,
    accept: '.node',
    overlap: 0.25,
    ondragenter(ev) {
      if (!mergeMode) return;
      const source = ev.relatedTarget;
      if (source === el) return;
      el.classList.add('merge-target');
    },
    ondragleave() { el.classList.remove('merge-target'); },
    ondrop(ev) {
      el.classList.remove('merge-target');
      if (!mergeMode) return;
      const sourceEl = ev.relatedTarget;
      if (sourceEl === el) return;
      const fromId = sourceEl.dataset.id;
      const toId = el.dataset.id;
      mergeNodes(fromId, toId);
    }
  });
}

// Auto-resize removed per user request; manual resize only
function appendMsg(container, role, text) {
  const div = document.createElement('div');
  div.className = `msg ${role === 'user' ? 'user' : 'ai'}`;
  if (role === 'user') {
    div.textContent = text;
  } else {
    try {
      const html = window.marked ? window.marked.parse(text) : text;
      const safe = window.DOMPurify ? window.DOMPurify.sanitize(html) : html;
      div.innerHTML = safe;
    } catch (e) {
      div.textContent = text;
    }
  }
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
}

function updateMessages(el, node) {
  const msgEl = el.querySelector('.messages');
  msgEl.innerHTML = '';
  for (const m of node.messages) {
    appendMsg(msgEl, m.role === 'user' ? 'user' : 'model', m.content);
  }
}

function redrawEdges() {
  edgesSvg.innerHTML = '';
  for (const e of graph.edges) {
    const a = graph.nodes[e.sourceId];
    const b = graph.nodes[e.targetId];
    if (!a || !b) continue;
    const aRect = getNodeRect(a);
    const bRect = getNodeRect(b);
    const path = computeConnector(aRect, bRect);
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', path);
    p.setAttribute('class', 'edge');
    edgesSvg.appendChild(p);
  }
  updateCanvasBounds();
}

function getNodeRect(n) {
  const width = n.w || 320; const height = n.h || 160;
  return { x: n.x, y: n.y, w: width, h: height };
}

function computeConnector(a, b) {
  const ax = a.x + a.w / 2; const ay = a.y + a.h / 2;
  const bx = b.x + b.w / 2; const by = b.y + b.h / 2;
  const dx = (bx - ax) / 2; const dy = (by - ay) / 2;
  return `M ${ax} ${ay} C ${ax + dx} ${ay} ${bx - dx} ${by} ${bx} ${by}`;
}

async function askGemini(node) {
  const key = localStorage.getItem(KEY_STORAGE) || apiKeyInput.value.trim();
  if (!key) throw new Error('Missing API key. Enter it in the top bar.');

  const messages = getPathToRoot(node.id)
    .flatMap(n => n.messages);

  // Use fetch to Google Generative Language API (client-side; key is exposed)
  const selectedModel = (modelSelect && modelSelect.value) || localStorage.getItem(MODEL_STORAGE) || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(selectedModel)}:generateContent?key=${encodeURIComponent(key)}`;

  const contents = [];
  if (messages.length > MAX_CONTEXT_MESSAGES) {
    const head = messages.slice(0, Math.max(0, messages.length - RECENT_TAIL_MESSAGES));
    const tail = messages.slice(-RECENT_TAIL_MESSAGES);
    const summary = await summarizeMessages(head, key);
    contents.push({ role: 'user', parts: [{ text: `Conversation summary so far:\n${summary}` }] });
    for (const m of tail) {
      contents.push({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.content }] });
    }
  } else {
    for (const m of messages) {
      contents.push({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.content }] });
    }
  }
  if (contents.length === 0) {
    contents.push({ role: 'user', parts: [{ text: 'You are a helpful assistant.' }] });
  }

  const last = node.messages[node.messages.length - 1];
  if (last && last.role === 'user') {
    // already included as part of path flattening
  }

  const body = { contents };

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini error ${res.status}: ${errText}`);
  }
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '(no response)';
  return text;
}

function init() {
  const restored = load();
  if (!restored) {
    // Start empty; let user add from center button or create default root
  } else {
    for (const id of Object.keys(graph.nodes)) {
      renderNode(graph.nodes[id]);
    }
    redrawEdges();
    // Center the first node if it exists
    centerFirstNode();
  }
  if (mergeModeBtn) mergeModeBtn.addEventListener('click', () => {
    mergeMode = !mergeMode;
    mergeModeBtn.classList.toggle('active', mergeMode);
  });

  if (zoomInBtn) zoomInBtn.addEventListener('click', () => setZoom(Math.min(MAX_ZOOM, +(zoom + ZOOM_STEP).toFixed(2))));
  if (zoomOutBtn) zoomOutBtn.addEventListener('click', () => setZoom(Math.max(MIN_ZOOM, +(zoom - ZOOM_STEP).toFixed(2))));
  if (zoomFabIn && zoomFabOut) {
    zoomFabIn.addEventListener('click', () => setZoom(Math.min(MAX_ZOOM, +(zoom + ZOOM_STEP).toFixed(2))));
    zoomFabOut.addEventListener('click', () => setZoom(Math.max(MIN_ZOOM, +(zoom - ZOOM_STEP).toFixed(2))));
  }

  if (centerAddBtn) centerAddBtn.addEventListener('click', () => {
    // place a node at the visual center (convert to world coords, accounting for offset)
    const cx = canvasWrapper.scrollLeft + canvasWrapper.clientWidth / 2;
    const cy = canvasWrapper.scrollTop + canvasWrapper.clientHeight / 2;
    const worldX = (cx / zoom) - offsetX;
    const worldY = (cy / zoom) - offsetY;
    const node = createNode({ x: Math.round(worldX - 160), y: Math.round(worldY - 80), parentId: undefined });
    renderNode(node);
    updateEmptyState();
  });

  updateEmptyState();

  // Mobile menu toggle
  if (hamburgerBtn) {
    hamburgerBtn.addEventListener('click', () => {
      const isOpen = document.body.classList.toggle('menu-open');
      hamburgerBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });
  }
}

function mergeNodes(fromId, toId) {
  if (fromId === toId) return;
  const from = graph.nodes[fromId];
  const to = graph.nodes[toId];
  if (!from || !to) return;

  // Merge messages: append from's messages to to's
  to.messages = [...to.messages, ...from.messages];

  // Reparent children of from -> to
  for (const e of graph.edges) {
    if (e.sourceId === fromId) {
      e.sourceId = toId;
      const child = graph.nodes[e.targetId];
      if (child) child.parentId = toId;
    }
  }

  // Remove edge from parent to 'from'
  graph.edges = graph.edges.filter(e => {
    if (e.targetId === fromId) return false;
    return true;
  });

  // If from was root, keep to as root
  if (graph.rootId === fromId) graph.rootId = toId;

  // Remove the node element and delete node
  const fromEl = document.querySelector(`[data-id="${fromId}"]`);
  if (fromEl && fromEl.parentElement) fromEl.parentElement.removeChild(fromEl);
  delete graph.nodes[fromId];

  // Rerender target and edges
  const toEl = document.querySelector(`[data-id="${toId}"]`);
  if (toEl) updateMessages(toEl, to);
  redrawEdges();
  save();
}

function deleteSubtree(nodeId) {
  const toDelete = new Set();
  (function dfs(id){
    if (!graph.nodes[id]) return;
    toDelete.add(id);
    for (const e of graph.edges) {
      if (e.sourceId === id) dfs(e.targetId);
    }
  })(nodeId);

  // Remove DOM for these nodes
  for (const id of toDelete) {
    const el = document.querySelector(`[data-id="${id}"]`);
    if (el && el.parentElement) el.parentElement.removeChild(el);
    delete graph.nodes[id];
  }

  // Remove edges touching deleted nodes
  graph.edges = graph.edges.filter(e => !toDelete.has(e.sourceId) && !toDelete.has(e.targetId));

  // Reset root if needed
  if (graph.rootId && !graph.nodes[graph.rootId]) {
    const remainingIds = Object.keys(graph.nodes);
    graph.rootId = remainingIds[0];
  }
  updateEmptyState();
}

function setZoom(z) {
  zoom = z;
  applyViewportTransform();
}

function updateEmptyState() {
  const hasNodes = Object.keys(graph.nodes).length > 0;
  centerAddBtn.style.display = hasNodes ? 'none' : 'block';
}

function centerFirstNode() {
  const nodeIds = Object.keys(graph.nodes);
  if (nodeIds.length === 0) return;
  
  const firstNode = graph.nodes[nodeIds[0]];
  if (!firstNode) return;
  
  // Center the first node in the viewport
  const canvasRect = canvasWrapper.getBoundingClientRect();
  const centerX = (canvasRect.width / 2) / zoom - offsetX;
  const centerY = (canvasRect.height / 2) / zoom - offsetY;
  
  firstNode.x = centerX - (firstNode.w || 320) / 2;
  firstNode.y = centerY - (firstNode.h || 160) / 2;
  
  // Update the node position
  const nodeEl = document.querySelector(`[data-id="${firstNode.id}"]`);
  if (nodeEl) {
    nodeEl.style.transform = `translate(${firstNode.x}px, ${firstNode.y}px)`;
  }
  
  redrawEdges();
  save();
}

function updateCanvasBounds() {
  // Compute bounds from nodes
  const ids = Object.keys(graph.nodes);
  if (ids.length === 0) {
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    edgesSvg.setAttribute('width', '100%');
    edgesSvg.setAttribute('height', '100%');
    return;
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const id of ids) {
    const n = graph.nodes[id];
    const r = getNodeRect(n);
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  // Add padding
  const pad = 200;
  const width = Math.max(canvasWrapper.clientWidth, (maxX - minX) + pad);
  const height = Math.max(canvasWrapper.clientHeight, (maxY - minY) + pad);
  // Account for negative minX/minY by translating the viewport
  offsetX = Math.max(0, -minX + pad / 2);
  offsetY = Math.max(0, -minY + pad / 2);
  canvas.style.width = width + 'px';
  canvas.style.height = height + 'px';
  edgesSvg.setAttribute('width', width);
  edgesSvg.setAttribute('height', height);
  edgesSvg.style.width = width + 'px';
  edgesSvg.style.height = height + 'px';
  edgesSvg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  applyViewportTransform();
}

function applyViewportTransform() {
  const translate = `translate(${offsetX}px, ${offsetY}px)`;
  const scale = ` scale(${zoom})`;
  canvas.style.transform = translate + scale;
  edgesSvg.style.transform = translate + scale;
  // Ensure wrapper scroll remains usable on small screens
  canvasWrapper.style.touchAction = 'pan-x pan-y';
}

async function summarizeMessages(msgs, key) {
  const selectedModel = (modelSelect && modelSelect.value) || localStorage.getItem(MODEL_STORAGE) || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(selectedModel)}:generateContent?key=${encodeURIComponent(key)}`;
  const transcript = msgs.map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join('\n');
  const body = {
    contents: [
      { role: 'user', parts: [{ text: 'Summarize the following conversation into 150-250 words. Include key facts, constraints, decisions, and action items. Be concise and neutral.' }] },
      { role: 'user', parts: [{ text: transcript }] }
    ]
  };
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) {
    const errText = await res.text();
    console.warn('Summarization failed', res.status, errText);
    return '(summary unavailable)';
  }
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '(summary unavailable)';
  return text;
}

function showTyping(container) {
  const holder = document.createElement('div');
  holder.className = 'msg ai typing';
  const dots = document.createElement('div');
  dots.className = 'typing';
  dots.innerHTML = '<span class="dot"></span><span class="dot"></span><span class="dot"></span>';
  holder.appendChild(dots);
  container.appendChild(holder);
  container.scrollTop = container.scrollHeight;
  return holder;
}

window.addEventListener('load', init);


