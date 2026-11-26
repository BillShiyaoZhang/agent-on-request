import cytoscape from './vendor/cytoscape.esm.min.js';

const savedGraphs = new Map();
let activeContext;

function connectIntroGraphs(root) {
  const observers = [];
  for (const board of root.querySelectorAll('.intro-graph')) {
    const canvas = board.querySelector('canvas');
    const context = canvas.getContext('2d');
    if (!context) continue;
    const nodes = new Map([...board.querySelectorAll('[data-graph-node]')].map(node => [node.dataset.id, node]));
    const edges = JSON.parse(board.dataset.edges);
    const draw = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const width = board.clientWidth;
      const height = board.clientHeight;
      canvas.width = width * ratio;
      canvas.height = height * ratio;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      const rect = board.getBoundingClientRect();
      const dot = el => {
        const position = el.querySelector('.graph-dot').getBoundingClientRect();
        return [position.left + position.width / 2 - rect.left, position.top + position.height / 2 - rect.top];
      };
      const color = getComputedStyle(board).getPropertyValue('--role-color').trim();
      for (const [a, b] of edges) {
        if (!nodes.has(a) || !nodes.has(b)) continue;
        const [x1, y1] = dot(nodes.get(a));
        const [x2, y2] = dot(nodes.get(b));
        if (Math.hypot(x2 - x1, y2 - y1) < 1) continue;
        const angle = Math.atan2(y2 - y1, x2 - x1);
        const tipX = x2 - Math.cos(angle) * 9;
        const tipY = y2 - Math.sin(angle) * 9;
        context.strokeStyle = color;
        context.globalAlpha = nodes.get(a).classList.contains('selected') || nodes.get(b).classList.contains('selected') ? 0.78 : 0.32;
        context.lineWidth = 1.4;
        context.beginPath();
        context.moveTo(x1, y1);
        context.lineTo(tipX, tipY);
        context.moveTo(tipX - 5 * Math.cos(angle - 0.62), tipY - 5 * Math.sin(angle - 0.62));
        context.lineTo(tipX, tipY);
        context.lineTo(tipX - 5 * Math.cos(angle + 0.62), tipY - 5 * Math.sin(angle + 0.62));
        context.stroke();
      }
    };
    draw();
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(draw);
      observer.observe(board);
      observers.push(observer);
    }
  }
  return () => observers.forEach(observer => observer.disconnect());
}

function graphStyle(viewer) {
  const styles = getComputedStyle(viewer);
  const color = styles.getPropertyValue('--role-color').trim() || '#3c6952';
  const ink = styles.getPropertyValue('--role-ink').trim() || '#274735';
  const paper = styles.getPropertyValue('--paper-light').trim() || '#faf9f3';
  return [
    { selector: 'node', style: {
      width: 18, height: 18, 'background-color': color, 'border-color': paper, 'border-width': 1.5,
      label: 'data(label)', color: ink, 'font-size': 11, 'font-family': styles.fontFamily,
      'text-valign': 'bottom', 'text-margin-y': 4, 'text-wrap': 'ellipsis', 'text-max-width': 140,
      'min-zoomed-font-size': 8, 'text-background-color': paper, 'text-background-opacity': 0.8,
      'text-background-padding': 2, 'text-background-shape': 'roundrectangle',
    } },
    { selector: 'node.sample', style: { 'background-opacity': 0.68 } },
    { selector: 'node.received', style: { shape: 'diamond', width: 19, height: 19 } },
    { selector: 'node.match', style: { 'border-color': ink, 'border-width': 2 } },
    { selector: 'node.focus', style: {
      width: 25, height: 25, 'border-width': 3, 'border-color': ink, 'font-weight': 'bold', 'font-size': 13,
      'min-zoomed-font-size': 0, 'z-index': 10,
    } },
    { selector: 'edge', style: {
      width: 1.2, 'line-color': color, 'target-arrow-color': color, 'target-arrow-shape': 'triangle',
      'curve-style': 'bezier', 'line-opacity': 0.29, 'arrow-scale': 0.7,
    } },
    { selector: 'edge.context', style: {
      label: 'data(label)', 'font-family': styles.fontFamily, 'font-size': 10, 'min-zoomed-font-size': 8,
      color: ink, 'text-background-color': paper, 'text-background-opacity': 0.82, 'text-background-padding': 2,
      'text-rotation': 'autorotate', 'line-opacity': 0.72, width: 1.6,
    } },
    { selector: '.dimmed', style: { opacity: 0.24 } },
  ];
}

function graphElements(graph, previous) {
  const ids = new Set(graph.nodes.map(node => node.id));
  const matches = new Set(graph.matchIds);
  const edges = graph.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target));
  const related = new Set([graph.focusId, ...matches]);
  for (const { source, target } of edges) {
    if (matches.has(source) || source === graph.focusId) related.add(target);
    if (matches.has(target) || target === graph.focusId) related.add(source);
  }
  const nodes = graph.nodes.map((node, index) => {
    const classes = [node.id === graph.focusId && 'focus', node.received && 'received', node.sample && 'sample',
      matches.has(node.id) && 'match', matches.size && !related.has(node.id) && 'dimmed'].filter(Boolean).join(' ');
    const position = previous?.positions.get(node.id) ?? initialPosition(node.id, edges, previous, index);
    return { group: 'nodes', data: { id: node.id, label: node.label }, classes, ...(position && { position }) };
  });
  return nodes.concat(edges.map(({ source, target, label }) => ({
    group: 'edges', data: { source, target, label: label ?? '' },
    classes: source === graph.focusId || target === graph.focusId ? 'context'
      : matches.size && !(related.has(source) && related.has(target)) ? 'dimmed' : '',
  })));
}

function initialPosition(id, edges, previous, index) {
  if (!previous) return undefined;
  const neighbor = edges.find(({ source, target }) => source === id && previous.positions.has(target)
    || target === id && previous.positions.has(source));
  const center = neighbor ? previous.positions.get(neighbor.source === id ? neighbor.target : neighbor.source) : previous.center;
  const angle = index * 2.39996;
  return { x: center.x + 48 * Math.cos(angle), y: center.y + 48 * Math.sin(angle) };
}

function trackGesture(viewer, signal) {
  const pointers = new Set();
  let releaseFrame;
  viewer.addEventListener('pointerdown', event => {
    cancelAnimationFrame(releaseFrame);
    pointers.add(event.pointerId);
    viewer.dataset.graphActive = '';
  }, { capture: true, signal });
  const release = event => {
    if (!pointers.delete(event.pointerId) || pointers.size) return;
    releaseFrame = requestAnimationFrame(() => {
      delete viewer.dataset.graphActive;
      viewer.dispatchEvent(new Event('graph-gesture-end', { bubbles: true }));
    });
  };
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, release, { capture: true, signal });
  window.addEventListener('blur', () => {
    if (!pointers.size) return;
    pointers.clear();
    delete viewer.dataset.graphActive;
    viewer.dispatchEvent(new Event('graph-gesture-end', { bubbles: true }));
  }, { signal });
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(releaseFrame);
    delete viewer.dataset.graphActive;
  }, { once: true });
}

function attachViewer(viewer, onSelect) {
  const graph = JSON.parse(viewer.dataset.graph);
  const key = viewer.dataset.graphKey;
  const previous = savedGraphs.get(key);
  const controls = new AbortController();
  const { signal } = controls;
  const cy = cytoscape({ container: viewer, elements: graphElements(graph, previous), style: graphStyle(viewer),
    layout: previous ? { name: 'preset', fit: false } : { name: 'cose', animate: false, randomize: true, padding: 28,
      nodeRepulsion: () => 3900, idealEdgeLength: () => 60, componentSpacing: 48 },
    ...(previous && { zoom: previous.zoom, pan: previous.pan }),
    minZoom: 0.08, maxZoom: 2.6, boxSelectionEnabled: false, autounselectify: true,
  });
  const setZoom = level => cy.zoom({ level: Math.min(cy.maxZoom(), Math.max(cy.minZoom(), level)),
    renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
  const matchesKey = graph.matchIds === undefined ? null : JSON.stringify(graph.matchIds);
  let unfilteredViewport = previous?.unfilteredViewport;
  if (matchesKey === null && unfilteredViewport) {
    cy.viewport(unfilteredViewport);
    unfilteredViewport = undefined;
  } else if (matchesKey !== null && matchesKey !== previous?.matchesKey) {
    unfilteredViewport ??= { zoom: cy.zoom(), pan: { ...cy.pan() } };
    const matches = cy.nodes('.match');
    if (matches.length) {
      cy.fit(matches, 55);
      if (cy.zoom() > 1.35) setZoom(1.35);
    }
  }

  const commands = { 'zoom-in': () => setZoom(cy.zoom() * 1.24), 'zoom-out': () => setZoom(cy.zoom() / 1.24),
    fit: () => cy.fit(cy.elements(), 28) };
  for (const button of viewer.parentElement.querySelectorAll('[data-graph-command]')) {
    button.addEventListener('click', () => commands[button.dataset.graphCommand]?.(), { signal });
  }
  const recordPicker = document.getElementById(`graph-select-${viewer.dataset.role}`);
  recordPicker?.addEventListener('change', () => {
    const node = cy.getElementById(recordPicker.value);
    if (node.length) cy.center(node);
  }, { signal });
  viewer.addEventListener('keydown', event => {
    const keyActions = { '+': commands['zoom-in'], '=': commands['zoom-in'], '-': commands['zoom-out'],
      '0': commands.fit, Home: commands.fit,
      ArrowLeft: () => cy.panBy({ x: 34, y: 0 }), ArrowRight: () => cy.panBy({ x: -34, y: 0 }),
      ArrowUp: () => cy.panBy({ x: 0, y: 34 }), ArrowDown: () => cy.panBy({ x: 0, y: -34 }),
    };
    if (event.ctrlKey || event.metaKey || !keyActions[event.key]) return;
    event.preventDefault();
    keyActions[event.key]();
  }, { signal });
  cy.on('tap', 'node', event => {
    const id = event.target.id();
    queueMicrotask(() => { if (viewer.isConnected) onSelect?.(viewer.dataset.role, id); });
  });
  trackGesture(viewer, signal);
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => cy.resize()) : null;
  observer?.observe(viewer);
  return () => {
    const zoom = cy.zoom(), pan = { ...cy.pan() };
    savedGraphs.set(key, { zoom, pan, matchesKey, unfilteredViewport,
      center: { x: (cy.width() / 2 - pan.x) / zoom, y: (cy.height() / 2 - pan.y) / zoom },
      positions: new Map(cy.nodes().map(node => [node.id(), { ...node.position() }])),
    });
    controls.abort();
    observer?.disconnect();
    cy.destroy();
  };
}

export function connectGraphCanvases(root, onSelect, contextKey) {
  if (contextKey !== activeContext) {
    savedGraphs.clear();
    activeContext = contextKey;
  }
  const disconnect = [connectIntroGraphs(root), ...Array.from(root.querySelectorAll('[data-graph-viewer]'), viewer => attachViewer(viewer, onSelect))];
  return () => disconnect.forEach(cleanup => cleanup());
}
