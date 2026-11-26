import { renderAgentArt } from './intro-agent-art.js';
import { renderResearchIndex } from './intro-research-index.js';

function skills(role, t) {
  const installed = [
    ['communication', 'agent-collaboration', t('通信', 'Communication'),
      t('向对端发送请求，读取回复，需要时继续追问。', 'Send a request directly to the other agent, read the reply and follow up.')],
    ['memory', 'workspace-evidence', t('基于本体的记忆', 'Ontology-backed Memory'),
      t('用本方本体解释术语，在自己的图谱中查询有来源的记录和已收到的信息。', 'Use local definitions to interpret terms and retrieve sourced records from this agent’s own knowledge graph.')],
    ['approval', 'authorization-memory', t('主人审批', 'Owner Approval'),
      t('在图谱中追溯相关决定，在授权账本中核验权限。需要时由主人批准、收窄范围或拒绝。', 'Trace related decisions in the graph and check permission in the ledger. When needed, the owner approves, narrows the scope or declines.')],
  ];
  return `<section class="portrait-skills" aria-labelledby="skills-${role}">
    <h3 id="skills-${role}"><span class="skill-owner">${t(role + ' 的', role + '’s ')}</span>${t('技能', 'Skills')}</h3>
    ${installed.map(([kind, id, label, detail]) => `<details>
      <summary><span class="skill-pictogram ${kind}" aria-hidden="true"><i>${kind === 'approval' ? t('审阅', 'REVIEW') : ''}</i></span><span>${label}</span></summary>
      <div class="portrait-skill-detail"><code>${id}</code><p>${detail}</p></div>
    </details>`).join('')}
  </section>`;
}

function participant(role, t) {
  return `<section class="dialogue-agent role-${role.toLowerCase()}" aria-label="${t(role + ' 的工作区', role + '’s workspace')}">
    <div class="portrait-art">${renderAgentArt(role, t)}</div>
    ${skills(role, t)}
  </section>`;
}

const envelope = `<svg aria-hidden="true" focusable="false" viewBox="0 0 72 51" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linejoin="round">
  <rect x="2" y="2" width="68" height="47" rx="7" fill="#fffaf1"/><path d="m4 6 29 23q3 2 6 0L68 6"/>
</svg>`;

function conversation(t) {
  const turns = [
    ['Alice', 'Bob', t('提问', 'Ask'), t('询问一个术语的含义', 'Ask what a term means')],
    ['Bob', 'Alice', t('回复', 'Reply'), t('回复本方本体中的定义', 'Reply with a definition from the local ontology')],
    ['Alice', 'Bob', t('澄清', 'Clarify'), t('核对候选映射的适用范围', 'Clarify when a proposed mapping applies')],
  ];
  return `<section class="conversation-score" aria-label="${t('助理之间的逐轮对话', 'Agent dialogue, turn by turn')}"><ol>
    ${turns.map(([from, to, verb, meaning]) => `<li class="score-turn from-${from.toLowerCase()}" data-from="${from}" data-to="${to}" aria-label="${from} → ${to}. ${meaning}." title="${meaning}">
      <span class="turn-party party-${from.toLowerCase()}">${from}</span>
      <span class="turn-envelope"><strong>${verb}</strong>${envelope}</span>
      <i class="turn-arrow" aria-hidden="true"></i><span class="turn-party party-${to.toLowerCase()}">${to}</span>
    </li>`).join('')}
  </ol></section>`;
}

export function landing({ t }) {
  return `<section class="initial-state" aria-labelledby="initial-state-title"><h2 id="initial-state-title">${t('初始状态', 'Initial state')}</h2>
    <ul><li>${t('0 条对端消息', '0 peer messages')}</li><li>${t('0 条跨域映射', '0 cross-domain mappings')}</li></ul>
  </section>
  <div class="dialogue-stage">${participant('Alice', t)}${conversation(t)}${participant('Bob', t)}</div>
  ${renderResearchIndex(t)}`;
}
