const arrays = value => Array.isArray(value) ? value : [];
const endpoints = edge => [edge.source ?? edge.from, edge.target ?? edge.to];

export function graphLayout(graph, focusId) {
  const nodes = arrays(graph?.nodes).filter(node => node?.id);
  const edges = arrays(graph?.edges);
  const index = new Map(nodes.map(node => [node.id, node]));
  const links = new Map(nodes.map(node => [node.id, []]));
  for (const edge of edges) {
    const [source, target] = endpoints(edge);
    if (links.has(source) && links.has(target) && source !== target) {
      links.get(source).push(target);
      links.get(target).push(source);
    }
  }
  const ranked = [...nodes].sort((a, b) => links.get(b.id).length - links.get(a.id).length);
  const focus = index.get(focusId) ?? ranked[0];
  if (!focus) return { nodes: [], edges: [] };
  const neighbors = [...new Set(links.get(focus.id))];
  const ids = [...new Set([focus.id, ...neighbors, ...neighbors.flatMap(id => links.get(id)), ...ranked.map(node => node.id)])].slice(0, 9);
  const arranged = ids.map((id, i) => {
    if (!i) return { ...index.get(id), x: 50, y: 45 };
    const theta = -Math.PI / 2 + (i - 1) * Math.PI * 2 / (ids.length - 1);
    return { ...index.get(id), x: 50 + 35 * Math.cos(theta), y: 45 + 33 * Math.sin(theta) };
  });
  return { nodes: arranged, edges: edges.filter(edge => endpoints(edge).every(id => ids.includes(id))) };
}

export function connectGraphCanvases(root) {
  const observers = [];
  for (const board of root.querySelectorAll('.graph-board')) {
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

export function graphEdges(graph) {
  return arrays(graph?.edges).map(endpoints);
}
