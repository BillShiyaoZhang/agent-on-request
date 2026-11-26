import { describeActivity, describeAgentState } from './research-conversation.js';
import { displayText } from './i18n.js';

export const ROLES = ['Alice', 'Bob'];
export const SCENARIOS = ['schedule', 'select_presentation', 'prepare_discussion'];
export const arr = value => Array.isArray(value) ? value : [];
export const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]));

const labels = {
  schedule: ['约讨论', 'Find a time'],
  select_presentation: ['选报告', 'Choose a talk'],
  prepare_discussion: ['筹备讨论', 'Prepare a discussion'],
  capability_inquiry: ['能力询问', 'Capability inquiry'],
  general: ['协作请求', 'Collaboration request'],
  research_work: ['研究任务', 'Research task'],
  chat: ['对话', 'Chat'],
  ontology: ['本体', 'Ontology'],
  knowledge: ['知识图谱', 'Knowledge graph'],
  skills: ['技能', 'Skills'],
  'coordinate-calendar': ['日历', 'Calendar'],
  'agent-collaboration': ['发起协作与联系对端', 'Agent collaboration'],
  'workspace-evidence': ['查阅工作区证据', 'Workspace evidence'],
  authorization: ['授权', 'Permissions'],
  history: ['历史', 'History'],
  pending: ['待决定', 'Pending'],
  allowed: ['已允许', 'Allowed'],
  approved: ['已批准', 'Approved'],
  denied: ['已拒绝', 'Declined'],
  active: ['有效', 'Active'],
  expired: ['已过期', 'Expired'],
  revoked: ['已撤销', 'Revoked'],
  exhausted: ['已用尽', 'Exhausted'],
  confirmed: ['已确认', 'Confirmed'],
  succeeded: ['执行成功', 'Succeeded'],
  failed: ['失败', 'Failed'],
  received: ['已收到', 'Received'],
  closed: ['已关闭', 'Closed'],
  equivalent: ['等价', 'Equivalent'],
  close: ['近似', 'Close match'],
  related: ['相关', 'Related'],
  conditional: ['有条件成立', 'Conditional'],
  summary: ['摘要', 'Summary'],
  method: ['研究方法', 'Method'],
  results: ['研究结果', 'Results'],
  note: ['内部备注', 'Internal notes'],
  title: ['主题', 'Title'],
  day: ['日期', 'Day'],
  time: ['时间', 'Time'],
  attendees: ['参加人数', 'Participants'],
  agenda: ['议程', 'Agenda'],
  venueId: ['场地', 'Venue'],
  slots: ['空闲时段', 'Available slots'],
  reportIds: ['报告', 'Talks'],
  interests: ['研究兴趣', 'Research interests'],
  'academic_coordination': ['学术协作', 'Academic coordination'],
  'conference-reservations': ['会议场地预约服务', 'Conference reservation service'],
};

const prompts = {
  schedule: ['请和 Bob 找到双方方便的时间，约一次 30 分钟的学术讨论。', 'Find a 30-minute slot that works for both of us and arrange a research discussion with Bob.'],
  select_presentation: ['请和 Bob 一起选一场双方都想参加的会议报告，告诉我选哪一场和理由。', 'Ask Bob to help choose a conference talk that we both want to attend. Give me the recommendation and a short explanation of why it fits us both.'],
  prepare_discussion: ['请和 Bob 筹备一场研究讨论，拟定有来源的议程，并预约一个合适的场地。未公开资料由各自的主人决定分享范围，提交预约前请我确认。', 'Book a room for a two-person research discussion with Bob. Ask Bob for the summary of his unpublished research brief, subject to his owner’s approval, and cite the summary he sends in a short agenda. Get my approval before submitting the room reservation. Return the agenda and the confirmed booking.'],
};

const defaultChinese = {
  'Calendar': '日历',
  'Coordinate academic calendars': '日历',
  'Plan conference attendance': '规划会议参与',
  'Prepare a research discussion': '筹备研究讨论',
  'Share selected research materials': '分享选定研究材料',
  'Retrieve and request authorization': '查询与请求授权',
  'Coordinate rooms and resources': '协调场地与资源',
  'Maintain research and literature lineage': '维护研究与文献脉络',
  'Review semantic models and mappings': '审查语义模型与映射',
  'Compare experiments and trace claims': '比较实验并追溯结论',
  'Prepare a sourced research brief': '编写带来源的研究简报',
  'Organize user-study evidence': '整理用户研究证据',
  'Review interaction alternatives': '审查交互备选方案',
  'Synthesize scoped research findings': '综合指定范围的研究发现',
  'Prepare cross-domain collaboration briefs': '编写跨领域协作简报',
  'Look up personal records': '查阅个人记录',
  'Coordinate everyday plans': '统筹日常安排',
  'Review upcoming commitments': '梳理近期承诺',
  'Find current personal records and trace changes to their sources.': '查找当前有效的个人记录，并追溯变更依据。',
  'Plan around household, travel, and personal commitments using verified records.': '根据已核验的记录，统筹家庭、出行与个人安排。',
  'Find deadlines, recurring commitments, and items that need the owner’s attention.': '查找期限、例行事项和需要主人跟进的安排。',
  'Personal records and commitments': '个人记录与承诺',
  'Household and relationships': '家庭与人际关系',
  'Home and belongings': '居家与物品',
  'Travel and mobility': '出行与旅行',
  'Meals and shopping': '饮食与采购',
  'Health, exercise and care': '健康、运动与照护',
  'Bills and personal administration': '账单与个人行政',
  'Learning and creative projects': '学习与创作',
  'Leisure and community': '兴趣、休闲与社区',
  'Knowledge graphs and semantic technologies': '知识图谱与语义技术',
  'Human-computer interaction': '人机交互',
  'A researcher who connects semantic models, mappings and experimental evidence to research questions.': '将语义模型、映射和实验依据联系到研究问题。',
  'A researcher who links user needs, interaction designs, observations and findings to supported design decisions.': '将用户需求、交互设计、观察和研究发现联系到有依据的设计决定。',
  'An assistant for a human-computer interaction researcher, with source-backed work and everyday records.': '人机交互研究者的助理，持有可追溯的工作与日常记录。',
  'Find a mutually offered interval using only scoped availability and actual peer receipts.': '依据限定范围内的空闲时间与实际回执，找出双方均可参加的时段。',
  'Look up calendar entries and find times that fit verified availability.': '查阅日历记录，根据已核验的空闲信息寻找合适的时间。',
  'Use research questions, topic meanings and individually identified presentations to plan learning.': '依据研究问题、主题含义与具体报告，规划会议学习。',
  'Prepare a sourced discussion agenda from own knowledge and actual received material, then explicitly deliver approved drafts when peer review is needed.': '根据本方知识与实际收到的材料准备带来源的议程，并在需要对方审阅时交付获准草稿。',
  'Prepare an exact versioned projection, obtain current permission and send only approved fields.': '准备确切的版本化分享内容，获得当前许可，并发送批准的字段。',
  'Explain current permissions in a sourced owner-only brief, propose future rules for owner confirmation, and verify current authority before an external effect.': '向主人说明当前权限，提议由主人确认的长期规则，并在执行外部动作前核验授权。',
  "Coordinate suitable resources and approved draft handoffs; only the task's designated organizer submits an independently authorized local reservation form.": '协调合适的资源和已批准的草稿交付，由本任务指定的组织者提交单独获准的本地预约表单。',
  'Connect papers, notes, methods and datasets to research questions while preserving source and version evidence.': '将论文、笔记、方法和数据集联系到研究问题，保留来源与版本证据。',
  'Inspect researched ontology artifacts and mapping candidates; retain definitions, counterexamples and review scope.': '检查本体工件和候选映射，保留定义、反例和审阅范围。',
  'Trace a claim to metrics, experiment inputs and exact ontology versions; compare like-for-like configurations.': '将研究结论追溯到指标、实验输入和确切本体版本，并在一致条件下进行比较。',
  'Prepare a concise account of research questions, methods, evidence and limitations from explicit source versions.': '依据明确的来源版本概述研究问题、方法、证据和局限。',
  'Connect research questions, protocols, sessions, observations and findings without treating interpretations as observations.': '连接研究问题、方案、场次、观察与发现，保留观察事实与解释的区别。',
  'Compare prototypes and design alternatives against user needs, use contexts and supported findings.': '根据用户需求、使用情境和有依据的发现比较原型与设计方案。',
  'Trace observations supporting findings and summarize design implications with context and limitations.': '追溯支撑发现的观察，并归纳设计启示、适用情境和局限。',
  'Translate HCI research into partner-facing questions and design suggestions without equating unrelated domain terms.': '将人机交互研究转化为便于合作方理解的问题与设计建议，保留领域术语间的区别。',
  'User study': '用户研究',
  'Observation': '观察',
  'Finding': '研究发现',
  'Design implication': '设计启示',
  'Design alternative': '备选设计',
  'Research claim': '研究结论',
  'Metric observation': '指标观察',
  'Experiment run': '实验运行',
  'Mapping set': '映射集',
  'Ontology artifact version': '本体工件版本',
  'receivedFrom': '接收自',
};
const defaultEnglish = {
  '知识图谱与语义技术': 'Knowledge graphs and semantic technologies',
  '人机交互': 'Human-computer interaction',
  'Coordinate academic calendars': 'Calendar',
};

const tabs = ['chat', 'ontology', 'knowledge', 'skills', 'authorization', 'history'];
const suffix = value => typeof value === 'string' ? value.split(':').at(-1) : '';
const roleClass = role => role === 'Bob' ? 'bob' : 'alice';
const timeValue = value => value ? new Date(value) : null;
const compact = value => typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value);
export const choose = (lang, pair) => pair?.[lang === 'en' ? 1 : 0];
export const scenarioPrompt = (lang, scenario) => choose(lang, prompts[scenario]) ?? '';

export function strings(lang) {
  const zh = lang === 'zh';
  const t = (cn, en) => zh ? cn : en;
  const term = value => labels[value] ? choose(lang, labels[value]) : value ?? '';
  const content = value => {
    if (value && typeof value === 'object') return value[lang] ?? value.en ?? value.zh ?? compact(value);
    const original = compact(value);
    const translated = (zh ? defaultChinese : defaultEnglish)[original];
    return typeof translated === 'string' ? translated : displayText(original, lang);
  };
  const time = value => {
    const date = timeValue(value);
    return date && Number.isFinite(+date)
      ? new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(date)
      : '';
  };
  return { lang, t, term, content, time };
}

function avatar(role) {
  return `<span class="avatar ${roleClass(role)}" aria-hidden="true">${role[0]}</span>`;
}

function samples(i18n) {
  const { t } = i18n;
  return {
    Alice: [t('研究问题', 'Research question'), t('语义模型', 'Semantic model'), t('实验', 'Experiment'), t('有证据的结论', 'Supported claim')],
    Bob: [t('使用情境', 'Use context'), t('交互方案', 'Interaction design'), t('观察', 'Observation'), t('研究发现', 'Research finding')],
  };
}

function landingGraph(role, i18n) {
  const { t } = i18n;
  const [a, b, c, d] = samples(i18n)[role];
  const nodes = [
    { id: 'context', label: a, x: 20, y: 58 },
    { id: 'work', label: b, x: 46, y: 26 },
    { id: 'evidence', label: c, x: 59, y: 70 },
    { id: 'finding', label: d, x: 84, y: 39 },
  ];
  const edges = [['context', 'work'], ['work', 'evidence'], ['work', 'finding'], ['evidence', 'finding']];
  return `<article class="overview-agent ${roleClass(role)}">
    <div class="owner-person"><span class="person-icon" aria-hidden="true"></span><span>${role}<small>${t('主人', 'Owner')}</small></span></div>
    <div class="agent-name">${avatar(role)}<span><strong>${role}</strong><small>${t('个人 Hermes 助理', 'Personal Hermes assistant')}</small></span></div>
    <div class="overview-knowledge">
      <div class="overview-legend"><span class="legend-open" aria-hidden="true"></span><strong>${t('本体', 'Ontology')}</strong><small>${t('概念与关系', 'Concepts and relationships')}</small></div>
      <div class="schema-example" aria-hidden="true"><span>${a}</span><span>→</span><span>${b}</span></div>
      <div class="overview-legend"><span class="legend-full" aria-hidden="true"></span><strong>${t('知识图谱', 'Knowledge graph')}</strong><small>${t('事实与来源', 'Facts and sources')}</small></div>
      <div class="graph-board intro-graph" data-edges="${esc(JSON.stringify(edges))}"><canvas aria-hidden="true"></canvas>
      ${nodes.map(node => `<span class="graph-node" style="--x:${node.x}%;--y:${node.y}%" data-graph-node data-id="${node.id}"><i class="graph-dot"></i><span>${node.label}</span></span>`).join('')}</div>
    </div>
  </article>`;
}

export function landing(i18n) {
  const { t } = i18n;
  return `<section class="landing-grid">
    <div class="landing-lead">
      <h1>${t('各有知识，<br>如何一起工作？', 'Separate knowledge.<br>Shared work.')}</h1>
      <p>${t('观察两位研究者的 Hermes 助理如何理解彼此、交换信息，并在需要时请主人决定。', 'Follow two researchers’ Hermes assistants as they make sense of each other’s knowledge, exchange information and ask their owners to decide.')}</p>
      <div class="actions"><a class="button primary" href="/demo">${t('进入演示', 'Enter the demo')} <span aria-hidden="true">↗</span></a>
      <a class="text-link" href="/demo?mode=replay">${t('观看回放', 'Watch a replay')}</a></div>
    </div>
    <div class="architecture" aria-label="${t('独立的主人、助理和知识空间，通过有限的信息交换协作', 'Independent owners, assistants and knowledge spaces connected by scoped exchange')}">
      ${landingGraph('Alice', i18n)}
      <div class="architecture-bridge"><span aria-hidden="true">⟷</span><small>${t('定义与获准信息', 'Definitions and permitted data')}</small></div>
      ${landingGraph('Bob', i18n)}
    </div>
  </section>
  <section class="storyboard" aria-label="${t('协作过程示意', 'How the collaboration works')}">
    <div><span class="story-symbol" aria-hidden="true">◇↔◇</span><h2>${t('读懂术语', 'Compare meanings')}</h2><p>${t('对照两边的定义和适用范围。', 'Compare definitions and where they apply.')}</p></div>
    <div><span class="story-symbol human" aria-hidden="true">◎ ⨯ ✓</span><h2>${t('主人决定', 'Ask the owner')}</h2><p>${t('检查接收方与字段，按需收窄。', 'Review the recipient and the exact fields.')}</p></div>
    <div><span class="story-symbol" aria-hidden="true">□→✓</span><h2>${t('确认交付', 'Verify delivery')}</h2><p>${t('沿回执找到图谱中新增的记录。', 'Follow the receipt to a new graph record.')}</p></div>
  </section>`;
}

function statusOf(agent, state, chat, i18n) {
  const { t, lang } = i18n;
  const pending = agent.authorization?.pending ?? agent.authorization?.pendingCount;
  if (typeof pending === 'number' && pending > 0 || arr(agent.authorization?.requests).some(item => item.status === 'pending')) {
    return { tone: 'approval', label: t('等待主人决定', 'Waiting for owner'), body: t('分享或执行范围需要主人确认。', 'The owner needs to confirm the scope of this action.') };
  }
  if (chat?.status === 'running') return { tone: 'working', label: t('正在处理消息', 'Working on a message') };
  const tasks = arr(state.tasks);
  const task = tasks.findLast(item => ['running', 'needs_owner'].includes(item.status)) ?? tasks.at(-1);
  return describeAgentState({ role: agent.role, task, entries: arr(state.activity), owner: state.owner,
    requests: state.ownerState?.authorizations?.requests, policyCandidates: state.ownerState?.policyCandidates, lang });
}

function scheduleDate(value, lang) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(+date)
    ? new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en-GB', { dateStyle: 'medium', timeZone: 'UTC' }).format(date)
    : '';
}

function scheduleDateRange(timeWindow, lang) {
  const start = scheduleDate(timeWindow?.startDate, lang);
  const end = scheduleDate(timeWindow?.endDate, lang);
  return start && end ? (start === end ? start : `${start} – ${end}`) : '';
}

function scheduleScope({ durationMinutes, timeWindow } = {}, { lang, t }) {
  const dates = scheduleDateRange(timeWindow, lang);
  return [Number.isSafeInteger(durationMinutes) && durationMinutes > 0 ? t(`${durationMinutes} 分钟`, `${durationMinutes} min`) : '',
    dates, dates ? timeWindow.timeZone : ''].filter(Boolean).join(' · ');
}

const receivedCollaboration = entry => entry.kind === 'message' && (entry.name === 'collaboration_request'
  || entry.name === 'peer_send' && ['collaboration_request', 'peer_request'].includes(entry.details?.requestKind))
  && entry.status === 'received' && ROLES.includes(entry.from) && ROLES.includes(entry.to);
const receivedInquiry = entry => entry.kind === 'message' && entry.name === 'capability_inquiry'
  && entry.status === 'received' && ROLES.includes(entry.from) && ROLES.includes(entry.to);
const inquiryReply = entry => entry.kind === 'result' && ROLES.includes(entry.details?.from)
  && ['capabilities_received', 'capability_inquiry_declined'].includes(entry.details?.outcome);

function capabilityList(result, { content }) {
  const skills = arr(result?.skills);
  return skills.length ? `<ul class="inquiry-skills">${skills.map(({ id, label, description }) =>
    `<li><strong>${esc(content(label ?? id))}</strong>${description ? `<span>${esc(content(description))}</span>` : ''}</li>`).join('')}</ul>` : '';
}

function collaborationLabel(entry, { t }) {
  const peer = ROLES.includes(entry.recipient) ? entry.recipient : t('对方助理', 'the other assistant');
  const pendingOwners = arr(entry.pendingOwners).filter(role => ROLES.includes(role));
  if (entry.phase === 'accepted' && entry.initialRequestId) {
    return { body: t(`已发给 ${peer}，正在协调。`, `Delivered to ${peer}. Coordination is underway.`) };
  }
  const statuses = {
    starting: t(`已启动与 ${peer} 的协作任务。`, `Started a collaboration task with ${peer}.`),
    running: entry.phase === 'accepted' ? t(`已向 ${peer} 发起协作，正在协调。`, `The collaboration with ${peer} has started.`)
      : t(`正在继续与 ${peer} 协作。`, `The collaboration with ${peer} is in progress.`),
    waiting_peer: t(`正在等待 ${peer} 的回复。`, `Waiting for a reply from ${peer}.`),
    needs_owner: pendingOwners.length
      ? t(`正在等待 ${pendingOwners.join('、')} 的主人决定。`, `Waiting for an owner decision from ${pendingOwners.join(', ')}.`)
      : t('协作正在等待主人决定。', 'The collaboration is waiting for an owner decision.'),
    paused: t('协作已暂停，可以继续处理。', 'The collaboration is paused and can be resumed.'),
    completed: t('协作已完成。', 'The collaboration is complete.'),
    partial: t('协作已结束，部分工作已完成。', 'The collaboration ended with a partial result.'),
    cancelled: t('协作已停止。', 'The collaboration has stopped.'),
  };
  return { body: statuses[entry.status] ?? entry.text };
}

function activityLabel(entry, state, i18n) {
  const { lang, content, t, term } = i18n;
  if (entry.title || entry.label) return {
    title: content(entry.title ?? entry.label), body: content(entry.description ?? entry.body ?? entry.summary),
  };
  if (entry.kind === 'chat') return { title: t('Hermes 对话', 'Hermes conversation'), body: entry.text };
  if (entry.kind === 'collaboration_status') return collaborationLabel(entry, i18n);
  const task = arr(state.tasks).find(item => item.id === entry.taskId);
  if (receivedCollaboration(entry)) {
    const details = entry.details ?? {};
    if (entry.name === 'peer_send') return describeActivity(entry, { lang });
    const workflow = details.workflow ?? task?.type;
    const schedule = workflow === 'schedule' ? scheduleScope({ ...task, ...details }, i18n) : '';
    return {
      title: t(`${entry.from} 助理请求 ${entry.to} 协作`, `${entry.from}’s agent requested help from ${entry.to}`),
      body: [workflow && term(workflow), schedule,
        t(`${entry.to} 按本方权限处理这条请求。`, `${entry.to} handles the request under its owner’s permissions.`)].filter(Boolean).join(' · '),
    };
  }
  const narrative = describeActivity(entry, { lang, task, conference: state.ownerState?.conference ?? state.conference });
  const timeWindow = entry.timeWindow ?? task?.timeWindow;
  if (entry.kind === 'result' && (entry.details?.outcome ?? task?.result?.outcome) === 'no_common_time') {
    const dates = scheduleDateRange(timeWindow, lang);
    if (dates) return { ...narrative, body: t(`已核验双方在 ${dates} 的空档，范围内没有符合要求的未来时段。`,
      `Both offers were verified. No future shared interval in ${dates} meets the request.`) };
  }
  const meeting = entry.kind === 'result' ? (entry.details?.meeting ?? task?.result?.meeting) : null;
  const date = scheduleDate(meeting?.date, lang);
  if (!date || !meeting.time) return narrative;
  const zone = entry.phase ? timeWindow?.timeZone : null;
  const time = zone ? `${meeting.time} (${zone})` : meeting.time;
  return { ...narrative, body: t(`双方交换的空闲时间支持 ${date} ${time} 的讨论。`,
    `The exchanged availability supports a discussion on ${date} at ${time}.`) };
}

function timelineLabel(entry, state, i18n) {
  const { t, term } = i18n;
  const narrative = activityLabel(entry, state, i18n);
  if (entry.kind === 'approval') {
    if (entry.status === 'pending') return { ...narrative, title: t(`等待 ${entry.role} 主人决定`, `Waiting for ${entry.role}’s owner`) };
    if (entry.status === 'approved') {
      const fields = arr(entry.fields ?? entry.details?.approvedIntent?.fields);
      return { ...narrative, title: fields.length === 1 && fields[0] === 'summary'
        ? t('已批准 · 仅摘要', 'Approved · summary only')
        : t('主人已批准', 'Owner approved') };
    }
    if (entry.status === 'denied') return { ...narrative, title: t('主人已拒绝', 'Owner declined') };
  }
  if (entry.receipt && entry.resourceId === 'working-ontology') return { ...narrative, title: t('交换本体定义', 'Exchange ontology definitions') };
  if (entry.receipt && entry.name === 'peer_send' && arr(entry.fields).some(field => ['summary', 'method', 'results', 'note'].includes(field))) {
    const scope = arr(entry.fields).map(term).join(t('、', ', '));
    return { ...narrative, title: t(`已送达 · ${scope}`, `Delivered · ${scope}`) };
  }
  return narrative;
}

function eventBody(entry, state, i18n) {
  const { t } = i18n;
  if (entry.kind === 'approval' && entry.status === 'approved') return t('主人已决定批准范围，后续交付将单独核验。', 'The owner approved a scope. Delivery is verified separately.');
  if (entry.kind === 'approval' && entry.status === 'denied') return t('主人拒绝了这次请求。', 'The owner declined this request.');
  return activityLabel(entry, state, i18n).body;
}

function chatSpeaker(entry, role, t) {
  const reply = inquiryReply(entry);
  const sender = reply ? entry.details.from : entry.from;
  if (ROLES.includes(sender) && sender !== role && (reply || entry.to === role || entry.direction === 'incoming')) {
    return { source: 'peer', author: t(`${sender} 助理`, `${sender}’s agent`) };
  }
  if (entry.source === 'platform' || sender === 'controller' || entry.kind === 'collaboration_status'
      || entry.name === 'verified_result' || entry.kind === 'result' && entry.phase === 'result') {
    return { source: 'platform', author: t('协作服务', 'Collaboration service') };
  }
  if (sender === `owner:${role}` || entry.source === 'user'
      || entry.kind === 'chat' && entry.role === 'user' || entry.kind === 'command' && !sender) {
    return { source: 'owner', author: t('主人', 'Owner') };
  }
  return { source: 'agent', author: role };
}

function transcript(agent, state, chat, i18n) {
  const { t, time } = i18n;
  const recordedResults = arr(agent.activity).filter(entry => entry.kind === 'result' && entry.name === 'verified_result');
  const includedResults = new Set();
  const chatItems = arr(chat?.messages).map(message => {
    if (message.kind !== 'collaboration_status' || message.role !== 'assistant') return { ...message, kind: 'chat' };
    if (message.phase !== 'result' || !message.result?.outcome) return message;
    const event = recordedResults.findLast(entry => entry.taskId === message.taskId && entry.details?.outcome === message.result.outcome);
    if (event) includedResults.add(event);
    return { ...message, kind: 'result', details: event?.details ?? message.result, resultEventId: event?.id };
  });
  const chatCommands = new Set(chatItems.filter(message => message.role === 'user').map(message => message.text));
  const agentTasks = new Set(arr(state.tasks).filter(task => task.origin?.kind === 'agent').map(task => task.id));
  const inquiryReplies = new Set(arr(agent.activity).filter(inquiryReply).flatMap(entry => arr(entry.details.receipts)));
  const activity = arr(agent.activity).filter(entry => ['command', 'response', 'message', 'approval', 'result', 'chat'].includes(entry.kind)
    && !includedResults.has(entry)
    && !(entry.kind === 'message' && inquiryReplies.has(entry.messageId))
    && !(entry.kind === 'command' && agentTasks.has(entry.taskId) && chatCommands.has(entry.text)));
  const entries = [...activity, ...chatItems].sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));
  if (!entries.length) return `<div class="chat-empty">${avatar(agent.role)}<p>${agent.role === 'Alice'
    ? t('输入你想做的事，或选一条示例提示。', 'Describe what you want to do, or use an example prompt.')
    : t('Bob 的对话与协作进展会显示在这里。', 'Bob’s conversation and collaboration updates appear here.')}</p></div>`;
  return entries.map(entry => {
    const { source, author } = chatSpeaker(entry, agent.role, t);
    const reply = inquiryReply(entry);
    const body = eventBody(entry, state, i18n);
    const title = entry.kind === 'chat' || entry.kind === 'command' || entry.kind === 'response' ? '' : activityLabel(entry, state, i18n).title;
    const context = entry.phase && entry.taskId ? ` data-task-id="${esc(entry.taskId)}" data-collaboration-phase="${esc(entry.phase)}" data-request-id="${esc(entry.requestId)}"` : '';
    const receiptEventId = entry.phase ? entry.resultEventId : entry.id;
    return `<article class="chat-message from-${source}${entry.kind === 'approval' && entry.status === 'pending' ? ' chat-approval' : ''}"${context}>
      <div class="message-meta"><strong>${esc(author)}</strong>
      ${entry.at ? `<time datetime="${esc(entry.at)}">${esc(time(entry.at))}</time>` : ''}</div>
      <div class="bubble">${title ? `<strong>${esc(title)}</strong>` : ''}${body ? `<p>${esc(body)}</p>` : ''}
      ${reply ? capabilityList(entry.details, i18n) : ''}
      ${reply && entry.details.receipt && receiptEventId ? `<button type="button" class="text-link" data-action="receipt" data-id="${esc(receiptEventId)}">${t('查看回执', 'View receipt')}</button>`
        : entry.resultEventId ? `<button type="button" class="text-link" data-action="receipt" data-id="${esc(entry.resultEventId)}">${t('查看核验记录', 'View verification')}</button>` : ''}</div>
    </article>`;
  }).join('');
}

function composer(role, settings, i18n) {
  const { t, term } = i18n;
  const scenario = settings.draftScenario;
  const enabled = settings.chatAvailable && settings.chat?.available && settings.chat?.status !== 'running';
  const error = settings.chat?.status === 'failed' ? settings.chat.error : null;
  const timeoutHandled = error?.code === 'HERMES_CHAT_TIMEOUT' && error.taskId && error.requestId
    && arr(settings.chat.messages).some(message => message.role === 'assistant' && message.kind === 'collaboration_status' && message.taskId === error.taskId
      && message.requestId === error.requestId && ['accepted', 'result'].includes(message.phase));
  return `<form class="composer" data-form="message">
    ${scenario ? `<div class="composer-context"><span>${t('示例提示', 'Example prompt')} · ${esc(term(scenario))}</span><button type="button" data-action="clear-scenario" aria-label="${t('清除示例提示', 'Clear example prompt')}">×</button></div>` : ''}
    <label class="sr-only" for="experience-message">${t('发消息给', 'Message')} ${role}</label>
    <div class="composer-field"><textarea id="experience-message" name="message" rows="2" maxlength="4000" required placeholder="${t('发消息给', 'Message')} ${role}…">${esc(settings.draft)}</textarea>
      <button type="submit" class="send-button" aria-label="${t('发送消息', 'Send message')}" title="${t('发送消息', 'Send message')}" ${settings.busy || !enabled ? 'disabled' : ''}>↑</button></div>
    ${!settings.chatAvailable ? `<small>${t('Hermes 暂不可用，可以观看真实运行回放。', 'Hermes is unavailable. Recorded runs are still available.')}</small>`
      : !settings.collaborationAvailable ? `<small>${t('Hermes 聊天可用，跨助理协作暂不可用。', 'Hermes chat is available. Agent collaboration is unavailable.')}</small>` : ''}
    ${error && !timeoutHandled ? `<small class="error-text">${esc(error.message)}</small>` : ''}
  </form>`;
}

function lensHeader(title, note) {
  return `<div class="lens-heading"><h3>${title}</h3>${note ? `<small>${note}</small>` : ''}</div>`;
}

function showValue(value, translate = item => item) {
  const source = typeof value === 'object' && value !== null
    ? JSON.stringify(value, (_, item) => typeof item === 'string' ? translate(item) : item, 2)
    : translate(String(value ?? ''));
  return esc(source);
}

function accordion(id, title, body, open = false) {
  return `<details class="record-details" data-details="${esc(id)}" ${open ? 'open' : ''}><summary>${title}</summary><div class="record-body">${body}</div></details>`;
}

function ontologyPanel(agent, state, settings, i18n) {
  const { t, term, content } = i18n;
  const ontology = agent.ontology ?? {};
  const modules = arr(ontology.modules);
  const task = arr(state.tasks).find(item => item.id === settings.event?.taskId) ?? arr(state.tasks).at(-1);
  const mappings = arr(settings.event?.details?.mappings).length ? settings.event.details.mappings : arr(task?.mappings);
  const working = arr(task?.ontology?.[agent.role]?.modules ?? agent.sharedOntology?.modules);
  const inTask = module => working.some(item => item.id === module.id || item.name === module.name);
  const sorted = [...modules].sort((a, b) => Number(inTask(b)) - Number(inTask(a)));
  return `<div class="lens-content">${lensHeader(t('概念与关系', 'Concepts and relationships'), ontology.version ? 'v' + esc(ontology.version) : '')}
    ${mappings.length ? `<div class="correspondence"><h4>${t('任务中的概念对应', 'Correspondences in this task')}</h4>
      ${mappings.map(mapping => {
        const sourceRole = /(^|:)bob:/i.test(mapping.source ?? '') ? 'bob' : 'alice';
        return `<div class="mapping"><div class="mapping-side ${sourceRole}"><strong>${esc(content(mapping.sourceLabel ?? suffix(mapping.source)))}</strong>
        ${mapping.sourceDefinition ? `<small>${esc(content(mapping.sourceDefinition))}</small>` : ''}</div>
        <div class="mapping-relation"><span aria-hidden="true">↔</span><strong>${esc(term(mapping.relation))}</strong></div>
        <div class="mapping-side ${sourceRole === 'alice' ? 'bob' : 'alice'}"><strong>${esc(content(mapping.targetLabel ?? suffix(mapping.target)))}</strong>
        ${mapping.targetDefinition ? `<small>${esc(content(mapping.targetDefinition))}</small>` : ''}</div>
        ${mapping.condition ? `<small class="mapping-note">${esc(mapping.condition)}</small>` : ''}</div>`;
      }).join('')}</div>` : ''}
    ${sorted.length ? sorted.map(module => accordion(`ontology:${agent.role}:${module.id}`,
      `<strong>${esc(content(module.name ?? suffix(module.id)))}</strong><span>${inTask(module) ? t('本任务', 'In task') + ' · ' : ''}${arr(module.concepts).length} ${t('个概念', 'concepts')}</span>`,
      `<div class="definitions">${arr(module.concepts).map(item => `<article><strong>${esc(content(item.label ?? suffix(item.id)))}</strong><p>${esc(content(item.definition))}</p>
        ${item.parent ? `<small>${t('父类', 'Parent')} · ${esc(suffix(item.parent))}</small>` : ''}</article>`).join('')}
      ${arr(module.relations).map(item => `<article><strong>${esc(content(item.label ?? suffix(item.id)))}</strong><p>${esc(content(item.definition))}</p>
        <small>${esc(arr(item.domain).map(suffix).join(', '))} → ${esc(arr(item.range).map(suffix).join(', '))}</small></article>`).join('')}</div>`)).join('')
      : `<p class="empty-copy">${t('当前视图尚无可查看的定义。', 'No concept definitions are visible in this view yet.')}</p>`}
  </div>`;
}

const fromPeer = node => Boolean(node?.received || node?.receipt || node?.receiptId || node?.messageId
  || node?.origin === 'received' || node?.type?.endsWith?.('ReceivedMaterial')
  || node?.type?.endsWith?.('ReceivedMessage') || String(node?.source ?? '').startsWith('message:'));

function graphScopeNote(agent, settings, { t }) {
  const scope = agent.knowledge?.scope;
  if (!scope) return '';
  if (scope === 'owner') {
    return `<p class="lens-copy">${t('主人视角 · 本场的私人记录与已核验的接收记录', 'Owner view · Private records and verified deliveries for this experience')}</p>`;
  }
  if (scope === 'demo-full') {
    return `<p class="lens-copy">${t('观众视角 · 完整模拟图谱与已核验的接收记录', 'Audience view · Full synthetic graph and verified deliveries')}</p>`;
  }
  const view = settings.replay ? t('回放图谱', 'Recorded graph') : t('演示视角', 'Demo view');
  const records = scope === 'demo-and-received'
    ? t('公开演示样例和已核验的接收记录', 'Public demo samples and verified deliveries')
    : t('已核验的接收记录', 'Verified deliveries');
  const ownerLink = agent.role === 'Bob' && !settings.replay && settings.bobKnowledgeHref
    ? ` <a class="text-link" href="${esc(settings.bobKnowledgeHref)}">${t('查看 Bob 的完整图谱', 'Open Bob’s full graph')}</a>` : '';
  return `<p class="lens-copy">${view} · ${records}${ownerLink}</p>`;
}

function knowledgePanel(agent, settings, i18n) {
  const { t, content } = i18n;
  const { role } = agent;
  const knowledge = agent.knowledge ?? {};
  const eventAt = timeValue(settings.event?.at);
  const nodes = arr(knowledge.nodes).filter(node => !eventAt || !node.at || timeValue(node.at) <= eventAt || node.id === settings.event?.graphNodeId);
  const visible = new Map(nodes.map(node => [node.id, node]));
  const edges = arr(knowledge.edges).map(edge => ({
    source: edge.source ?? edge.from, target: edge.target ?? edge.to, label: content(suffix(edge.relation ?? edge.type)),
  })).filter(edge => visible.has(edge.source) && visible.has(edge.target));
  const nodeLabel = node => content(fromPeer(node) && arr(node.fields).length === 1 ? i18n.term(node.fields[0]) : node.label ?? suffix(node.id));
  const filterText = settings.graphFilter?.[role] ?? '';
  const filter = filterText.trim().toLocaleLowerCase();
  const matched = filter ? nodes.filter(node => [node.label, nodeLabel(node), suffix(node.type), content(suffix(node.type)), node.id]
    .some(value => compact(value).toLocaleLowerCase().includes(filter))) : nodes;
  const focus = visible.get(settings.graphFocus?.[role])
    ?? matched.find(node => settings.event?.graphNodeId === node.id)
    ?? (filter ? matched[0] : nodes.findLast(fromPeer) ?? visible.get(`${role.toLowerCase()}:self`) ?? nodes[0]);
  const pickerNodes = focus && !matched.includes(focus) ? [focus, ...matched] : matched;
  const graph = {
    nodes: nodes.map(node => ({ id: node.id, label: nodeLabel(node), received: fromPeer(node), sample: Boolean(node.sample) })),
    edges, focusId: focus?.id, ...(filter && { matchIds: matched.map(node => node.id) }),
  };
  const nodeOrigins = node => node?.from ?? node?.source?.label ?? node?.source?.messageId ?? compact(node?.source);
  const zoomButton = (command, label, caption) => `<button type="button" id="graph-${role}-${command}" data-graph-command="${command}" title="${label}" aria-label="${label}">${caption}</button>`;
  return `<div class="lens-content">${lensHeader(t('知识图谱', 'Knowledge graph'), `${nodes.length} ${t('条可见记录', 'visible records')} · ${edges.length} ${t('条关系', 'relationships')}`)}
    ${graphScopeNote(agent, settings, i18n)}
    ${nodes.length ? `<div class="graph-toolbar">
        <label class="sr-only" for="graph-filter-${role}">${t('查找图谱节点', 'Find a graph record')}</label>
        <input class="graph-search" type="search" id="graph-filter-${role}" data-graph-filter="${role}" value="${esc(filterText)}" placeholder="${t('查找图谱节点', 'Find a graph record')}">
        <label class="sr-only" for="graph-select-${role}">${t('选择图谱节点', 'Select a graph record')}</label>
        <select class="graph-select" id="graph-select-${role}" data-graph-select="${role}">
          <option value="" ${focus ? '' : 'selected'} disabled>${t('选择节点', 'Select a record')}</option>
          ${pickerNodes.map(node => `<option value="${esc(node.id)}" ${node === focus ? 'selected' : ''}>${esc(nodeLabel(node))}</option>`).join('')}
        </select>
      </div>
      <div class="graph-stage">
        <div class="graph-viewer" id="graph-viewer-${role}" data-graph-viewer data-role="${role}" data-graph-key="${esc(JSON.stringify([role, knowledge.scope]))}" data-graph="${esc(JSON.stringify(graph))}"
          tabindex="0" role="region" aria-label="${t('交互式知识图谱', 'Interactive knowledge graph')}" aria-describedby="graph-help-${role}"></div>
        <div class="graph-controls">
          ${zoomButton('zoom-out', t('缩小图谱', 'Zoom out'), '−')}
          ${zoomButton('zoom-in', t('放大图谱', 'Zoom in'), '+')}
          ${zoomButton('fit', t('适配全部节点', 'Fit all records'), t('适配', 'Fit'))}
        </div>
      </div>
      <p class="graph-help" id="graph-help-${role}">${t('拖动节点或画布 · 滚轮或双指缩放', 'Drag nodes or the canvas · Scroll or pinch to zoom')}
        <span class="sr-only">${t('使用方向键平移，按加号或减号缩放，按 Home 适配全部节点。', 'Use arrows to pan, plus or minus to zoom, and Home to fit all records.')}</span></p>
      ${filter && !matched.length ? `<p class="empty-copy" role="status">${t('没有匹配的记录。', 'No matching records.')}</p>` : ''}`
      : `<p class="empty-copy">${t('当前视图尚无可查看的知识记录。', 'No knowledge records are visible in this view yet.')}</p>`}
    ${focus ? `<div class="graph-inspection"><div><span class="graph-record-icon" aria-hidden="true">${fromPeer(focus) ? '↙' : '●'}</span><strong>${esc(nodeLabel(focus))}</strong>
        <small>${fromPeer(focus) ? t('对方交付', 'Received from peer') : esc(content(suffix(focus.type)))}</small></div>
        ${nodeOrigins(focus) ? `<p>${t('来源', 'Source')} · ${esc(nodeOrigins(focus))}</p>` : ''}
        ${focus.sample ? `<p>${t('公开演示样例', 'Public demonstration sample')}</p>` : ''}
        ${arr(focus.fields).length ? `<div class="capability-tags">${focus.fields.map(field => `<span>${esc(i18n.term(field))}</span>`).join('')}</div>` : ''}
        ${focus.properties && Object.keys(focus.properties).length ? accordion(`properties:${role}:${focus.id}`, t('内容与来源', 'Content and provenance'),
          `<dl class="properties">${Object.entries(focus.properties).map(([key, value]) => `<dt>${esc(i18n.term(key))}</dt><dd>${showValue(value, content)}</dd>`).join('')}</dl>`) : ''}
        ${edges.filter(edge => edge.source === focus.id || edge.target === focus.id).map(edge =>
          `<div class="relationship"><span>${esc(nodeLabel(visible.get(edge.source)))}</span><small>${esc(edge.label)} →</small><span>${esc(nodeLabel(visible.get(edge.target)))}</span></div>`).join('')}
      </div>` : ''}
  </div>`;
}

const skillId = skill => typeof skill === 'string' ? skill : skill?.id ?? skill?.name;
const referenceId = item => typeof item === 'string' ? item : item?.id ?? item?.name;

function visibleSkills(agent, replay) {
  const catalog = new Map();
  for (const skill of [...arr(agent?.skills), ...(replay ? [] : arr(agent?.hermes?.skills))]) {
    const id = skillId(skill);
    if (id && !catalog.has(id)) catalog.set(id, typeof skill === 'string' ? { id } : skill);
  }
  return [...catalog.values()];
}

function roleFacilities(agent, replay) {
  return {
    skills: visibleSkills(agent, replay),
    toolsets: replay ? [] : arr(agent?.hermes?.toolsets),
    capabilities: arr(agent?.capabilities),
  };
}

export function skillFacilities(state, replay) {
  const byRole = Object.fromEntries(ROLES.map(role => [role, roleFacilities(state.agents?.[role], replay)]));
  const shared = {};
  for (const [kind, key, available] of [
    ['skills', skillId, skill => skill.enabled !== false],
    ['toolsets', item => item.name, item => item.configured !== false],
    ['capabilities', referenceId, () => true],
  ]) {
    const entries = role => new Map(byRole[role][kind].filter(item => item && available(item) && key(item)).map(item => [key(item), item]));
    const bob = entries('Bob');
    const matches = [...entries('Alice')].filter(([id]) => bob.has(id));
    shared[kind] = matches.map(([id, Alice]) => ({ Alice, Bob: bob.get(id) }));
    const ids = new Set(matches.map(([id]) => id));
    for (const role of ROLES) byRole[role][kind] = byRole[role][kind].filter(item => item && !ids.has(key(item)));
  }
  return { byRole, shared };
}

const hasFacilities = items => items && Object.values(items).some(list => list.length);
const skillTitle = (skill, { term, content }) => content(skill.label ?? term(skillId(skill)));
const toolsetTitle = (item, { content }) => content(item.label ?? item.name);
const referenceTitle = (item, { content }) => content(item.label ?? referenceId(item));

function skillDetails(skill, { t, content }) {
  const detail = [
    [t('类别', 'Category'), skill.category ? [skill.category] : []],
    [t('适用本体模块', 'Ontology modules'), skill.modules],
    [t('输入', 'Inputs'), skill.inputTypes],
    [t('输出', 'Outputs'), skill.outputTypes],
    [t('可调用工具', 'Tools'), skill.tools],
    [t('配套动作', 'Skill actions'), arr(skill.actions).map(action => action.id)],
    [t('实际影响', 'Effects'), skill.sideEffects],
  ].filter(([, values]) => arr(values).length);
  return `${skill.description ? `<p>${esc(content(skill.description))}</p>` : ''}${detail.length
    ? `<dl class="properties">${detail.map(([label, values]) => `<dt>${label}</dt><dd>${esc(values.map(value => content(value)).join(' · '))}</dd>`).join('')}</dl>` : ''}`;
}

function toolsetDetails(item, { t, content }) {
  return `${item.configured === false ? `<small>${t('尚未配置', 'Setup required')}</small>` : ''}${item.description ? `<p>${esc(content(item.description))}</p>` : ''}`;
}

function pairedDetails(pair, title, details, i18n) {
  const names = ROLES.map(role => title(pair[role], i18n));
  const bodies = ROLES.map(role => details(pair[role], i18n));
  if (names[0] === names[1] && bodies[0] === bodies[1]) return bodies[0];
  return `<div class="shared-facility-details">${ROLES.map((role, index) => `<div><strong>${role}</strong>
    ${names[0] !== names[1] ? `<p>${esc(names[index])}</p>` : ''}${bodies[index]}</div>`).join('')}</div>`;
}

function toolsetAccordion(scope, count, body, { t }) {
  return accordion(`hermes:${scope}`, `<strong>${t('Hermes 对话工具组', 'Hermes chat toolsets')}</strong><span>${t(`${count} 组`, `${count} ${count === 1 ? 'group' : 'groups'}`)}</span>`,
    `<div class="definitions">${body}</div>`);
}

function referenceAccordion(scope, labels, { t }) {
  const count = labels.length;
  return accordion(`capabilities:${scope}`, `<strong>${t('技能引用的工具', 'Tools referenced by skills')}</strong><span>${t(`${count} 项`, `${count} ${count === 1 ? 'tool' : 'tools'}`)}</span>`,
    `<div class="capability-tags">${labels.map(label => `<span>${esc(label)}</span>`).join('')}</div>`);
}

export function sharedFacilities({ shared }, i18n) {
  if (!hasFacilities(shared)) return '';
  const { t } = i18n;
  const { skills, toolsets, capabilities } = shared;
  return `<section class="shared-facilities" id="shared-facilities" aria-labelledby="shared-facilities-title">
    <header class="lens-heading"><h2 id="shared-facilities-title">${t('共享设施', 'Shared facilities')}</h2>
      ${skills.length ? `<small>${t(`${skills.length} 项技能`, `${skills.length} ${skills.length === 1 ? 'skill' : 'skills'}`)}</small>` : ''}</header>
    ${skills.map(pair => accordion(`skill:shared:${skillId(pair.Alice)}`, `<strong>${esc(skillTitle(pair.Alice, i18n))}</strong>`, pairedDetails(pair, skillTitle, skillDetails, i18n))).join('')}
    ${toolsets.length ? toolsetAccordion('shared', toolsets.length, toolsets.map(pair => `<article><strong>${esc(toolsetTitle(pair.Alice, i18n))}</strong>
      ${pairedDetails(pair, toolsetTitle, toolsetDetails, i18n)}</article>`).join(''), i18n) : ''}
    ${capabilities.length ? referenceAccordion('shared', capabilities.map(({ Alice, Bob }) => {
      const alice = referenceTitle(Alice, i18n), bob = referenceTitle(Bob, i18n);
      return alice === bob ? alice : `Alice · ${alice} / Bob · ${bob}`;
    }), i18n) : ''}
  </section>`;
}

function skillsPanel(agent, settings, facilities, i18n) {
  const { t, content } = i18n;
  const { skills, toolsets, capabilities } = facilities;
  const hasShared = hasFacilities(settings.facilities?.shared);
  const working = new Set(arr(agent.sharedOntology?.modules).map(module => module.id));
  const priority = skill => Number(arr(skill.modules).some(module => working.has(module)));
  const extras = Object.entries(agent.capabilities ?? {}).filter(([key, value]) => !Array.isArray(agent.capabilities) && value && key !== 'skills');
  return `<div class="lens-content"><div class="lens-heading"><h3>${hasShared ? t('专属技能', 'Role-specific skills') : t('技能清单', 'Skill list')}</h3>
    ${hasShared ? `<a class="text-link shared-facilities-link" href="#shared-facilities">${t('查看共享设施', 'View shared facilities')} <span aria-hidden="true">↓</span></a>` : ''}</div>
    ${agent.summary ? `<p class="lens-copy">${esc(content(agent.summary))}</p>` : ''}
    ${agent.field ? `<p class="lens-context"><strong>${t('研究领域', 'Research field')}</strong> ${esc(content(agent.field))}</p>` : ''}
    ${extras.length ? `<dl class="properties">${extras.map(([key, item]) => `<dt>${esc(content(key))}</dt><dd>${esc(Array.isArray(item) ? item.map(value => content(value?.label ?? value)).join(' · ') : content(item?.label ?? item))}</dd>`).join('')}</dl>` : ''}
    ${skills.length ? skills.toSorted((a, b) => priority(b) - priority(a)).map(skill => accordion(`skill:${agent.role}:${skillId(skill)}`,
      `<strong>${esc(skillTitle(skill, i18n))}</strong>${skill.enabled === false ? `<span>${t('已停用', 'Disabled')}</span>` : ''}`, skillDetails(skill, i18n))).join('')
      : `<p class="empty-copy">${hasShared ? t('暂无专属技能。', 'No role-specific skills are visible.') : t('当前视图尚无可查看的技能。', 'No configured skills are visible in this view yet.')}</p>`}
    ${toolsets.length || capabilities.length ? lensHeader(t('工具', 'Tools')) : ''}
    ${toolsets.length ? toolsetAccordion(agent.role, toolsets.length, toolsets.map(item => `<article><strong>${esc(toolsetTitle(item, i18n))}</strong>
      ${toolsetDetails(item, i18n)}</article>`).join(''), i18n) : ''}
    ${capabilities.length ? referenceAccordion(agent.role, capabilities.map(item => referenceTitle(item, i18n)), i18n) : ''}
  </div>`;
}

function reviewAction(intent, i18n) {
  const { t } = i18n;
  if (intent?.resourceId === 'capabilities') return t('审阅能力回复', 'Review the capability reply');
  return intent?.action === 'reservation.submit' ? t('审阅场地预约', 'Review a room booking') : t('审阅分享请求', 'Review a sharing request');
}

export function selectedFields(request, selections) {
  const fields = arr(request.intent.fields);
  const defaults = request.intent.action !== 'reservation.submit' && fields.includes('summary') ? ['summary'] : fields;
  return selections.get(`${request.id}:${request.revision}`) ?? new Set(defaults);
}

function authorizationPanel(agent, settings, i18n) {
  const { t, term, content } = i18n;
  const authorization = agent.authorization ?? {};
  const policies = arr(authorization.policies);
  const grants = arr(authorization.grants);
  const operations = arr(authorization.operations);
  const requests = arr(authorization.requests);
  const pending = typeof authorization.pending === 'number' ? authorization.pending : authorization.pendingCount ?? arr(authorization.requests).filter(request => request.status === 'pending').length;
  const history = arr(authorization.history);
  const displayed = [
    ...policies.map(policy => [t('长期规则', 'Standing rule'), policy]),
    ...grants.map(grant => [t('具体许可', 'Exact grant'), grant]),
    ...operations.map(operation => [t('执行记录', 'Operation'), operation]),
    ...requests.map(request => [reviewAction(request.intent, i18n), request]),
    ...history.map(item => [t('处理记录', 'Decision history'), item]),
  ];
  return `<div class="lens-content">${lensHeader(t('授权', 'Permissions'), pending ? pending + ' ' + t('项等待决定', 'awaiting a decision') : '')}
    ${pending ? `<p class="lens-copy attention">${t('主人需要决定下一步。', 'The owner needs to decide what happens next.')}</p>` : ''}
    ${displayed.length ? displayed.map(([kind, item], index) => accordion(`authorization:${agent.role}:${item.id ?? index}`,
      `<strong>${esc(content(item.label ?? kind))}</strong><span>${esc(term(item.status))}</span>`,
      `<dl class="properties">${[
        [t('资源', 'Resource'), item.intent?.resourceId ?? item.intent?.resourceClass ?? item.resourceClass ?? arr(item.resources).join(' · ')],
        [t('接收方', 'Recipient'), item.intent?.recipient ?? arr(item.recipients).join(' · ')],
        [t('字段', 'Fields'), arr(item.approvedIntent?.fields ?? item.intent?.fields ?? item.fields).map(term).join(' · ')],
        [t('已使用', 'Uses'), item.uses != null && item.maxUses != null ? `${item.uses} / ${item.maxUses}` : undefined],
        [t('有效期至', 'Valid until'), item.expiresAt ? i18n.time(item.expiresAt) : undefined],
        [t('回执', 'Receipt'), item.receipt?.id ?? item.receiptId],
      ].filter(([, value]) => value).map(([key, value]) => `<dt>${key}</dt><dd>${esc(content(value))}</dd>`).join('')}</dl>
        ${settings.own && !settings.replay && item.status === 'active' && item.id && !operations.includes(item)
          ? `<button class="button secondary" type="button" data-action="revoke" data-id="${esc(item.id)}" ${settings.busy ? 'disabled' : ''}>${t('撤销许可', 'Revoke permission')}</button>` : ''}`)).join('')
      : authorization ? `<p class="empty-copy">${t('暂无可展开的授权记录。', 'There are no visible permission records to expand.')}</p>` : ''}
  </div>`;
}

function historyPanel(agent, state, settings, i18n) {
  const { t, time } = i18n;
  const entries = arr(agent.activity).filter(entry => !['command', 'response'].includes(entry.kind));
  return `<div class="lens-content">${lensHeader(t('工作历史', 'Work history'), entries.length ? String(entries.length) : '')}
    ${entries.length ? `<ol class="history-list">${entries.slice().reverse().map(entry => {
      const label = activityLabel(entry, state, i18n);
      return `<li><button type="button" data-action="event" data-id="${esc(entry.id)}" ${settings.event?.id === entry.id ? 'aria-current="true"' : ''}>
        <span><strong>${esc(label.title)}</strong><small>${esc(label.body)}</small></span><time datetime="${esc(entry.at)}">${esc(time(entry.at))}</time>
      </button></li>`;
    }).join('')}</ol>` : `<p class="empty-copy">${t('实际工作步骤会记录在这里。', 'Actual work steps appear here.')}</p>`}
  </div>`;
}

export function agentPanel(agent, state, settings, i18n) {
  const { t, term, content } = i18n;
  const { role } = agent;
  const panel = settings.tabs?.[role] ?? 'chat';
  const own = state.owner === role && !settings.replay;
  const scoped = { ...settings, own };
  const facilities = settings.facilities?.byRole?.[role] ?? roleFacilities(agent, settings.replay);
  const { skills } = facilities;
  const hasShared = hasFacilities(settings.facilities?.shared);
  const skillNote = t(`${skills.length} 项 ${role} 专属技能`, `${skills.length} ${role} role-specific ${skills.length === 1 ? 'skill' : 'skills'}`);
  const status = statusOf(agent, state, own ? settings.chat : null, i18n);
  const views = { ontology: () => ontologyPanel(agent, state, scoped, i18n),
    knowledge: () => knowledgePanel(agent, scoped, i18n), skills: () => skillsPanel(agent, scoped, facilities, i18n),
    authorization: () => authorizationPanel(agent, scoped, i18n), history: () => historyPanel(agent, state, scoped, i18n) };
  return `<section class="agent-panel ${roleClass(role)}" aria-labelledby="agent-title-${role}">
    <header class="agent-header">${avatar(role)}<div><h2 id="agent-title-${role}">${role}</h2>
      ${agent.field ? `<p>${esc(content(agent.field))}</p>` : ''}</div>
      <span class="agent-status ${esc(status.tone)}" title="${esc(status.body)}"><i aria-hidden="true"></i>${esc(status.label)}</span>
    </header>
    <div class="agent-tabs" aria-label="${role} ${t('详情视图', 'details')}">
      ${tabs.map(tab => `<button type="button" data-action="agent-tab" data-role="${role}" data-tab="${tab}" aria-pressed="${tab === panel}"${tab === 'skills' && hasShared ? ` title="${esc(skillNote)}" aria-label="${esc(`${term(tab)} · ${skillNote}`)}"` : ''}>${term(tab)}${tab === 'skills' && (skills.length || hasShared) ? ` <small>${skills.length}</small>` : ''}</button>`).join('')}
    </div>
    ${panel === 'chat' ? `<div data-chat-scroll="${role}" class="chat-scroll" aria-label="${role} ${t('对话', 'conversation')}" tabindex="0">${transcript(agent, state, own ? settings.chat : null, i18n)}</div>${own ? composer(role, scoped, i18n) : ''}`
      : `<div class="agent-lens" data-lens-scroll="${role}:${panel}">${views[panel]?.() ?? ''}</div>`}
  </section>`;
}

export function approvalPanel(state, settings, i18n) {
  const { t, term, content } = i18n;
  if (settings.replay || !state.ownerState) return '';
  const requests = arr(state.ownerState.authorizations?.requests).filter(item => item.status === 'pending' && item.intent);
  const policies = arr(state.ownerState.policyCandidates).filter(item => item.status === 'pending');
  if (!requests.length && !policies.length) return '';
  return `<aside class="approval-panel" id="approval-panel" aria-label="${t('主人决定', 'Owner decisions')}">
    ${requests.map(request => {
      const intent = request.intent;
      const fields = arr(intent.fields).toSorted((a, b) => Number(b === 'summary') - Number(a === 'summary'));
      const booking = intent.action === 'reservation.submit';
      const selected = selectedFields(request, settings.selections);
      return `<article class="approval-sheet" data-request="${esc(request.id)}"><div class="approval-heading"><span class="attention-icon" aria-hidden="true">!</span><h2>${reviewAction(intent, i18n)}</h2></div>
        <p class="approval-recipient">${esc(content(request.resourceLabel ?? intent.resourceTitle ?? intent.resourceId))} <span aria-hidden="true">→</span> ${esc(term(intent.recipient))}</p>
        <p class="approval-purpose">${t('用途', 'Purpose')} · ${esc(term(intent.purpose))}</p>
        <div class="approval-fields">${fields.map((field, index) => `<label for="field-${esc(request.id)}-${index}">
          <input id="field-${esc(request.id)}-${index}" type="checkbox" data-request-field="${esc(field)}" data-id="${esc(request.id)}" ${booking ? 'disabled' : ''} ${selected.has(field) ? 'checked' : ''}>
          <span><strong>${esc(term(field))}</strong><span class="approval-value">${showValue(intent.values?.[field])}</span></span>
        </label>`).join('')}</div>
        <div class="approval-preview"><strong>${booking ? t('批准后提交', 'Submit after approval') : `${esc(term(intent.recipient))} ${t('将收到', 'will receive')}`}</strong>
          <div>${fields.filter(field => selected.has(field)).map(field => `<span>${esc(term(field))}</span>`).join('') || t('尚未选择字段', 'No fields selected')}</div></div>
        <div class="actions"><button type="button" class="button primary" data-action="approve" data-id="${esc(request.id)}" ${settings.busy || !selected.size ? 'disabled' : ''}>
          ${booking ? t('批准并提交预约', 'Approve and book') : selected.size === 1 && selected.has('summary') ? t('仅分享摘要', 'Share only the summary') : t('批准选中的字段', 'Approve selected fields')}</button>
          <button type="button" class="button quiet" data-action="deny" data-id="${esc(request.id)}" ${settings.busy ? 'disabled' : ''}>${t('拒绝', 'Decline')}</button></div>
      </article>`;
    }).join('')}
    ${policies.map(candidate => `<article class="approval-sheet">
      <div class="approval-heading"><span class="attention-icon" aria-hidden="true">!</span><h2>${t('审阅长期规则', 'Review a standing rule')}</h2></div>
      <pre>${showValue(candidate.policy)}</pre><div class="actions">
      <button type="button" class="button primary" data-action="allow-policy" data-id="${esc(candidate.id)}" ${settings.busy ? 'disabled' : ''}>${t('批准规则', 'Approve rule')}</button>
      <button type="button" class="button quiet" data-action="deny-policy" data-id="${esc(candidate.id)}" ${settings.busy ? 'disabled' : ''}>${t('拒绝', 'Decline')}</button></div>
    </article>`).join('')}
  </aside>`;
}

export function timeline(state, settings, i18n) {
  const { t, time, term } = i18n;
  const all = arr(state.timeline).length ? state.timeline : arr(state.activity).filter(event => ['message', 'approval', 'result', 'checkpoint'].includes(event.kind));
  const activeTask = arr(state.tasks).findLast(task => ['running', 'needs_owner'].includes(task.status)) ?? arr(state.tasks).at(-1);
  const milestones = all.filter(event => event.taskId === activeTask?.id && ['message', 'approval', 'result'].includes(event.kind));
  const recent = (milestones.length ? milestones : all).slice(-8);
  const initiated = milestones.find(event => receivedCollaboration(event) || receivedInquiry(event));
  const visible = settings.showHistory ? all : initiated && !recent.includes(initiated) ? [initiated, ...recent.slice(-7)] : recent;
  const selected = settings.event;
  const eventLabel = selected ? timelineLabel(selected, state, i18n) : null;
  const receipt = selected?.receipt ?? selected?.details?.receipt;
  const receiptId = typeof receipt === 'string' ? receipt : receipt?.operationId ?? receipt?.id;
  const pendingBob = state.owner === 'Alice' && !settings.replay && statusOf(state.agents.Bob ?? { role: 'Bob' }, state, null, i18n).tone === 'approval';
  const origin = activeTask?.origin;
  const agentOrigin = origin?.kind === 'agent' && ROLES.includes(origin.role);
  const scope = activeTask?.type === 'schedule' ? scheduleScope(activeTask, i18n)
    : activeTask?.type === 'capability_inquiry' ? term(activeTask.type) : '';
  return `<section class="timeline" aria-label="${t('协作时间线', 'Collaboration timeline')}">
    <header><div><h2>${t('协作记录', 'Collaboration activity')}</h2>
      ${agentOrigin || scope ? `<p class="collaboration-scope">${[agentOrigin ? t(`由 ${origin.role} 助理发起`, `Started by ${origin.role}’s agent`) : '', scope].filter(Boolean).map(esc).join(' · ')}</p>` : ''}</div>
      <div class="actions">${all.length > visible.length || settings.showHistory ? `<button type="button" class="text-link" data-action="toggle-history">${settings.showHistory ? t('显示最近', 'Show recent') : t('查看全部', 'View all')}${!settings.showHistory ? ` (${all.length})` : ''}</button>` : ''}
        ${pendingBob ? `<a class="button secondary attention" href="${esc(settings.bobHref)}">${t('打开 Bob 主人视角', 'Open Bob’s owner view')} <span aria-hidden="true">→</span></a>` : ''}</div></header>
    ${visible.length ? `<ol data-timeline-scroll>${visible.map(event => {
      const label = timelineLabel(event, state, i18n);
      const isPending = event.kind === 'approval' && event.status === 'pending';
      const resolved = isPending && all.some(other => other.requestId && other.requestId === event.requestId && ['approved', 'denied'].includes(other.status));
      const tone = isPending && !resolved ? 'waiting' : event.status === 'denied' ? 'declined' : event.receipt || event.status === 'approved' ? 'verified' : 'recorded';
      const title = resolved ? t(`${event.role} 请求主人决定`, `${event.role} requested an owner decision`) : label.title;
      const participants = receivedCollaboration(event) || receivedInquiry(event) || inquiryReply(event)
        ? `${event.from} → ${event.to}` : event.role ?? event.from ?? '';
      return `<li><button type="button" class="${tone}" data-action="event" data-id="${esc(event.id)}" ${selected?.id === event.id ? 'aria-current="true"' : ''}>
        <span class="timeline-dot" aria-hidden="true">${tone === 'waiting' ? '!' : tone === 'declined' ? '×' : tone === 'verified' ? '✓' : '·'}</span><span>
          <strong>${esc(title)}</strong><small>${esc(participants)}${event.at ? ' · ' + esc(time(event.at)) : ''}</small></span>
        </button></li>`;
    }).join('')}</ol>` : `<p class="empty-copy">${t('交换定义、主人决定和交付回执会依次出现在这里。', 'Exchanged definitions, owner decisions and delivery receipts appear here in order.')}</p>`}
    ${selected ? `<article class="event-inspection" tabindex="-1"><div><h3>${esc(eventLabel.title)}</h3><button type="button" class="text-link" data-action="clear-event">${t('返回实时视图', 'Return to current view')}</button></div>
      <p>${esc(eventBody(selected, state, i18n))}</p>
      ${inquiryReply(selected) ? capabilityList(selected.details, i18n) : ''}
      ${receipt ? `<p class="receipt-line">✓ ${t('已核验回执', 'Verified receipt')} ${esc(receiptId)}</p>` : ''}
      ${arr(selected.details?.fields ?? selected.fields).length ? `<div class="capability-tags">${arr(selected.details?.fields ?? selected.fields).map(field => `<span>${esc(term(field))}</span>`).join('')}</div>` : ''}</article>` : ''}
  </section>`;
}
