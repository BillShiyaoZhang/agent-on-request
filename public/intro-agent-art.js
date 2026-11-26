// The portrait silhouettes are clipped in the coordinate system of the approved 1672 × 941 design.
const portraits = {
  Alice: {
    viewBox: '17 246 456 346',
    outline: 'M141 590v-7h32c7-47 40-91 99-107q-3-2-3-8v-16c0-34 28-62 64-65v-22c-14-4-13-23 3-25 16-1 20 21 6 25v22c34 3 62 30 63 63v19q0 8-9 8h-75c22 4 44 16 58 36l5-4h85l-27 74h12v7z',
    plate: [221, 511, 136, 61], labelX: 289,
  },
  Bob: {
    viewBox: '1181 246 469 346',
    outline: 'M1182 507h85l2 2q18-24 50-33h-49q-16 0-16-16v-55q0-16 15-16h60v-24c-16-6-12-29 5-28 16 0 21 23 4 28v24h37q16 0 16 16v56q0 14-13 16h-10q75 11 96 107h30v6h-298v-6h8z',
    plate: [1287, 510, 135, 62], labelX: 1354.5,
  },
};

function localOntology(alice, t) {
  const color = alice ? 'blue' : 'orange';
  const midX = alice ? 173 : 1502;
  const domain = alice ? t('知识图谱', 'Knowledge Graphs') : t('人机交互', 'HCI');
  const background = alice
    ? 'M22 383c8-68 82-124 152-125 73-2 128 41 133 100 6 65-62 117-135 129-83 15-157-24-150-104z'
    : 'M1361 350c0-60 58-101 125-101 80 0 153 51 160 116 9 70-59 126-141 126-81 0-147-62-144-141z';
  const graph = alice
    ? `<g stroke="#091c45" stroke-width="3.5"><path d="m97 365 64 33 55-46m-120 86 65-40 58 34" fill="none"/></g>
       <g fill="#0344c3"><ellipse cx="98" cy="365" rx="13" ry="12"/><ellipse cx="216" cy="352" rx="13" ry="12"/>
       <ellipse cx="96" cy="438" rx="13" ry="12"/><circle cx="219" cy="432" r="14.5"/><ellipse cx="161" cy="398" rx="22.5" ry="20"/></g>`
    : `<path d="M1510 364v20m-58 19v-14q0-5 5-5h105q5 0 5 5v14m-58-19v19" fill="none" stroke="#17162d" stroke-width="3.3"/>
       <g fill="#f36a00"><rect x="1467" y="337" width="84" height="29" rx="7"/><rect x="1430" y="402" width="39" height="38" rx="8"/>
       <rect x="1490" y="402" width="38" height="38" rx="8"/><rect x="1549" y="402" width="39" height="38" rx="8"/></g>`;
  return `<path d="${background}" fill="url(#portrait-wash-${color})"/>
    <g class="portrait-ontology-label" text-anchor="middle"><text x="${midX}" y="${alice ? 296 : 294}">${t('本体', 'Ontology')}</text>
      <text class="portrait-domain" x="${midX}" y="321">(${domain})</text></g>
    <g class="portrait-ontology-graph">${graph}</g>`;
}

export function renderAgentArt(role, t) {
  const alice = role === 'Alice';
  const { viewBox, outline, plate: [x,y,width,height], labelX } = portraits[role];
  const color = alice ? 'blue' : 'orange';
  const kind = t('Hermes 助理', 'Hermes Agent');
  const domain = alice ? t('知识图谱', 'Knowledge graphs') : t('人机交互', 'Human–computer interaction');
  const label = t(`${role} 的独立 Hermes 助理，本方本体领域为${domain}。`, `${role}’s independent Hermes agent with a local ontology for ${domain.toLowerCase()}.`);
  const signal = alice ? 'm356 327 6-30 11 4-17 26zm11 8 23-29 9 8-32 21zm8 10 25-12 4 10-29 4z'
    : 'm1311 330-19-21 9-6 12 26zm-9 11-32-13 5-9 28 20zm-5 11-28 5 1-10 27 4z';
  return `<figure class="intro-agent-portrait">
    <h2 class="sr-only">${role} · ${kind}</h2>
    <svg class="portrait-drawing" viewBox="${viewBox}" role="img" aria-label="${label}" focusable="false" xmlns="http://www.w3.org/2000/svg">
      <defs><clipPath id="portrait-silhouette-${role}"><path d="${outline}"/></clipPath>
        <linearGradient id="portrait-wash-${color}" x2="1" y2="1" gradientUnits="objectBoundingBox">
          <stop stop-color="${alice ? '#dce7f8' : '#fce0ce'}"/><stop offset="1" stop-color="${alice ? '#e4ebf8' : '#ffe5d1'}"/></linearGradient></defs>
      ${localOntology(alice, t)}
      <path d="${signal}" fill="#ed6106"/>
      <image href="/intro-art/dialogue-board.png" width="1672" height="941" clip-path="url(#portrait-silhouette-${role})"/>
      <rect x="${x}" y="${y}" width="${width}" height="${height}" rx="10" fill="#fff9ef"/>
      <g text-anchor="middle"><text class="portrait-plate-name" x="${labelX}" y="541">${role}</text>
        <text class="portrait-plate-kind" x="${labelX}" y="563">${kind}</text></g>
    </svg>
    <figcaption class="portrait-mobile-caption" aria-hidden="true">${kind}<br>${domain}</figcaption>
  </figure>`;
}
