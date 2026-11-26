import { connectGraphCanvases } from './experience-graph.js';
import { ROLES, SCENARIOS, arr, esc, scenarioPrompt, strings, landing, agentPanel, skillFacilities, sharedFacilities, approvalPanel, selectedFields, timeline } from './experience-view.js';

const main = document.getElementById('experience-main');
const nav = document.getElementById('experience-nav');
const announcer = document.getElementById('experience-announcement');
const params = new URLSearchParams(location.search);
const route = location.pathname.replace(/\/$/, '') || '/';
const view = route === '/demo/bob' ? 'bob' : route === '/demo' ? 'demo' : 'intro';
document.body.classList.toggle('intro-page', view === 'intro');
const projectTitle = document.title;
if (view !== 'intro') {
  const projectHeading = document.querySelector('.project-heading');
  projectHeading.replaceWith(projectHeading.querySelector('.brand'));
}
const role = view === 'bob' ? 'Bob' : 'Alice';
const bobInitialTab = params.get('tab') === 'knowledge' ? 'knowledge' : 'chat';
let openBobGraph = view === 'demo' && params.get('mode') !== 'replay'
  && bobInitialTab === 'knowledge' && location.hash === '#agent-title-Bob';
const workspaceId = /^[a-f0-9-]{36}$/i.test(params.get('workspace') ?? '') ? params.get('workspace') : null;
const aliceKey = 'experience:alice';
const bobKey = id => `experience:bob:${id}`;
const contextKey = id => `experience:view:${id}`;
const get = (storage, key) => { try { return storage.getItem(key); } catch { return null; } };
const set = (storage, key, value) => { try { storage.setItem(key, value); } catch { /* Current tab remains usable. */ } };
const unset = (storage, key) => { try { storage.removeItem(key); } catch { /* Active data is still cleared locally. */ } };
function cache(key) {
  try { return JSON.parse(get(sessionStorage, key)); } catch { return null; }
}

const previous = role === 'Bob' ? cache(bobKey(workspaceId)) : cache(aliceKey);
const saved = previous && (!workspaceId || workspaceId === previous.id) ? previous : null;
const ui = {
  id: workspaceId ?? saved?.id,
  token: saved?.token,
  tabs: { Alice: 'chat', Bob: 'knowledge' },
  graphFocus: {},
  graphFilter: {},
  selections: new Map(),
  openDetails: new Set(),
  draft: '',
  draftScenario: '',
  live: null,
  chat: null,
  replay: null,
  replays: [],
  cursor: 0,
  replayMode: view === 'demo' && params.get('mode') === 'replay',
  eventId: params.get('event') ?? null,
  ready: view === 'intro',
  busy: false,
};
const lex = () => strings('en');
const base = () => `/api/research/workspaces/${encodeURIComponent(ui.id)}`;
const url = (pathname, id, event = '', tab = '') => {
  const query = new URLSearchParams();
  if (id) query.set('workspace', id);
  if (event) query.set('event', event);
  if (tab) query.set('tab', tab);
  return pathname + (query.size ? '?' + query : '');
};
const playback = () => ui.replay?.frames?.[ui.cursor];
const asOf = () => ui.replayMode ? playback()?.state : ui.live;
const findEvent = (state, eventId) => [...arr(state?.timeline), ...arr(state?.activity), ...ROLES.flatMap(roleName => arr(state?.agents?.[roleName]?.activity))]
  .find(entry => entry.id === eventId || entry.eventId === eventId);
const pendingRequests = () => arr(ui.live?.ownerState?.authorizations?.requests).filter(item => item.status === 'pending');
const currentTask = state => arr(state?.tasks).findLast(task => ['running', 'needs_owner'].includes(task.status)) ?? arr(state?.tasks).at(-1);
const modelLocked = state => ui.busy || ui.chat?.status === 'running'
  || arr(state?.tasks).some(task => ['running', 'needs_owner', 'waiting_peer'].includes(task.status));
const storageKey = () => role === 'Bob' ? bobKey(ui.id) : aliceKey;
const lostIdentity = error => error.status === 401 || ['RESEARCH_NOT_FOUND', 'RESEARCH_ENDED'].includes(error.code);
let destroyGraphs = () => {};
let poll;
let player;
let fetching = false;
let revision = 0;
let pollDigest = '';
let composing = false;
let deferredRender = false;

function announce(message) { announcer.textContent = message ?? ''; }

async function api(path, data, token = ui.token, timeoutMs = 20000) {
  const request = data === undefined ? { method: 'GET' } : { method: 'POST', body: JSON.stringify(data) };
  const response = await fetch(path, { ...request, signal: AbortSignal.timeout(timeoutMs),
    headers: { ...(request.body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  const reply = await response.json();
  if (!response.ok) {
    const error = new Error(reply.error?.message ?? `HTTP ${response.status}`);
    error.code = reply.error?.code;
    error.status = response.status;
    throw error;
  }
  return reply;
}

function rememberIdentity(result) {
  ui.id = result.workspaceId;
  ui.token = result.token;
  set(sessionStorage, storageKey(), JSON.stringify({ id: ui.id, token: ui.token }));
}

function restoreContext() {
  if (role === 'Bob') {
    ui.tabs.Bob = bobInitialTab;
    return;
  }
  const context = cache(contextKey(ui.id));
  if (context?.tabs) ui.tabs = { ...ui.tabs, ...context.tabs };
  if (openBobGraph) ui.tabs.Bob = 'knowledge';
  else ui.eventId ??= context?.eventId ?? null;
  if (context?.focus) ui.graphFocus = context.focus;
}

function rememberContext() {
  if (role === 'Alice' && ui.id && !ui.replayMode) set(sessionStorage, contextKey(ui.id), JSON.stringify({
    tabs: ui.tabs, eventId: ui.eventId, focus: ui.graphFocus,
  }));
}

function navigation(i18n) {
  const { t } = i18n;
  return view === 'intro' ? `<a class="intro-replay" href="/demo?mode=replay">${t('观看回放', 'Watch a replay')}</a>
    <a class="intro-enter" href="/demo">${t('进入演示', 'Enter demo')}</a>`
    : view === 'bob' ? `<a class="masthead-link" href="${esc(url('/demo', ui.id, ui.eventId))}">← ${t('返回演示', 'Back to demo')}</a>`
    : `${ui.id && ui.live && !ui.replayMode ? `<a class="masthead-link bob-entry" href="${esc(url('/demo/bob', ui.id, ui.eventId))}"><span aria-hidden="true">B</span>${t('Bob 主人视角', 'Bob’s owner view')}</a>` : ''}
    <button type="button" class="masthead-link leave" data-action="end" ${ui.busy ? 'disabled' : ''}>${t('结束演示', 'End the demo')}</button>`;
}

function access(i18n) {
  const { t } = i18n;
  const credentialNote = bobInitialTab === 'knowledge'
    ? t('使用主持人凭证查看 Bob 本场的完整图谱。', 'Use the operator credential to open Bob’s full graph for this experience.')
    : t('使用主持人凭证进入 Bob 的对话与决定。', 'Use the operator credential to open Bob’s conversations and decisions.');
  return `<section class="access-panel"><div class="avatar bob" aria-hidden="true">B</div>
    <h1>${t('Bob 主人视角', 'Bob’s owner view')}</h1>
    <p>${ui.id ? credentialNote
      : t('请从演示页打开本场的 Bob 主人视角。', 'Open Bob’s owner view from the active demo.')}</p>
    ${ui.id ? `<form data-form="claim"><label for="host-pin">${t('主持人 PIN', 'Operator PIN')}</label>
      <input id="host-pin" name="pin" type="password" required autocomplete="current-password" minlength="6" maxlength="128">
      <button type="submit" class="button primary" ${ui.busy ? 'disabled' : ''}>${t('进入 Bob 视角', 'Enter Bob’s view')}</button></form>`
      : `<a class="button primary" href="/demo">${t('返回演示', 'Back to demo')}</a>`}
  </section>`;
}

function replayBar(i18n) {
  const { t, content, term } = i18n;
  if (!ui.replays.length) return `<div class="replay-empty"><h1>${t('真实运行回放', 'Recorded runs')}</h1><p>${t('当前没有已发布的回放。', 'No recorded runs have been published yet.')}</p>
    <button type="button" class="button primary" data-action="live">${t('进入现场演示', 'Enter live demo')}</button></div>`;
  const source = ui.replay?.source;
  const at = source?.capturedAt ? new Date(source.capturedAt) : null;
  const date = at && Number.isFinite(+at) ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' }).format(at) : '';
  const max = Math.max(0, arr(ui.replay?.frames).length - 1);
  return `<section class="replay-bar" aria-label="${t('回放控制', 'Replay controls')}">
    <div class="replay-pick"><label class="sr-only" for="replay-select">${t('选择录制场景', 'Choose a recording')}</label>
      <select id="replay-select" ${ui.busy ? 'disabled' : ''}>${ui.replays.map(item => `<option value="${esc(item.id)}" ${ui.replay?.id === item.id ? 'selected' : ''}>${esc(content(item.title) ?? term(item.taskType))}</option>`).join('')}</select>
      <small>${t('真实 Hermes 运行 · 只读回放', 'Recorded Hermes run · read-only')}${date ? ' · ' + esc(date) : ''}</small></div>
    ${ui.replay ? `<div class="transport"><button type="button" data-action="previous" aria-label="${t('上一步', 'Previous step')}" ${ui.cursor === 0 ? 'disabled' : ''}>‹</button>
      <button type="button" data-action="play" aria-label="${player ? t('暂停回放', 'Pause replay') : t('播放回放', 'Play replay')}">${player ? 'Ⅱ' : '▶'}</button>
      <button type="button" data-action="next" aria-label="${t('下一步', 'Next step')}" ${ui.cursor >= max ? 'disabled' : ''}>›</button>
      <label class="sr-only" for="replay-position">${t('回放进度', 'Replay position')}</label>
      <input id="replay-position" type="range" min="0" max="${max}" value="${ui.cursor}" aria-valuetext="${ui.cursor + 1} / ${max + 1}"><span>${ui.cursor + 1}<small> / ${max + 1}</small></span></div>` : ''}
    ${ui.catalog?.chatCollaborationAvailable ? `<button type="button" class="button secondary" data-action="try-recording" ${ui.busy ? 'disabled' : ''}>${t('现场试试', 'Try it live')} <span aria-hidden="true">↗</span></button>` : ''}
  </section>
  ${ui.replay ? `<ol class="replay-milestones" aria-label="${t('录制中的关键步骤', 'Milestones in the recording')}">
    ${ui.replay.frames.map((frame, index) => `<li><button type="button" data-action="frame" data-id="${index}" ${ui.cursor === index ? 'aria-current="step"' : ''}>
      <span aria-hidden="true">${index < ui.cursor ? '✓' : frame.milestone === 'waiting' ? '!' : '●'}</span> ${esc(content(frame.label))}
    </button></li>`).join('')}</ol>` : ''}`;
}

function modelPicker(state) {
  const models = arr(ui.catalog?.models);
  const available = models.some(model => model.available);
  const currentListed = models.some(model => model.id === state.model);
  return `<div class="model-picker"><label for="experience-model">Model</label>
    <select id="experience-model" ${!available || modelLocked(state) ? 'disabled' : ''}>
      ${currentListed ? '' : `<option value="" selected disabled>${available ? 'Choose a model' : 'Live models unavailable'}</option>`}
      ${models.map(model => `<option value="${esc(model.id)}" ${model.id === state.model ? 'selected' : ''} ${model.available ? '' : 'disabled'}>${esc(model.label)}${model.available ? '' : ' (unavailable)'}</option>`).join('')}
    </select></div>`;
}

function workbench(state, i18n) {
  const { t, term, content } = i18n;
  const task = currentTask(state);
  const selected = findEvent(state, ui.eventId);
  const chatAvailable = ui.catalog?.chatAvailable === true;
  const collaborationAvailable = ui.catalog?.chatCollaborationAvailable === true;
  const facilities = skillFacilities(state, ui.replayMode);
  const settings = { ...ui, chatAvailable, collaborationAvailable, event: selected, replay: ui.replayMode, facilities,
    bobHref: url('/demo/bob', ui.id, ui.eventId),
    bobKnowledgeHref: ui.id && !ui.replayMode && state.owner === 'Alice' ? url('/demo/bob', ui.id, '', 'knowledge') : null };
  const approvals = approvalPanel(state, settings, i18n);
  const emptyAgent = person => ({ role: person, field: '', activity: [], knowledge: { nodes: [], edges: [] } });
  const renderAgent = person => agentPanel(state.agents?.[person] ?? emptyAgent(person), state, settings, i18n);
  const displayedRoles = view === 'bob' ? ['Bob'] : ROLES;
  const shared = displayedRoles.some(person => ui.tabs[person] === 'skills') ? sharedFacilities(facilities, i18n) : '';
  const headTitle = ui.replayMode ? content(ui.replay?.title) || t('真实运行回放', 'Recorded run')
    : task?.type && task.type !== 'research_work' ? term(task.type) : t('协作演示', 'Collaboration demo');
  if (view === 'bob') return `<section class="workbench-head"><h1>${t('Bob 主人视角', 'Bob’s owner view')}</h1></section>
    <div class="workbench-grid owner-grid">${renderAgent('Bob')}<div class="owner-aside${approvals ? ' has-approval' : ''}">${approvals}${timeline(state, settings, i18n)}</div></div>
    ${shared}`;
  return `<section class="workbench-head"><h1>${esc(headTitle)}</h1>
    <div class="mode-switch" role="group" aria-label="${t('演示模式', 'Demo mode')}">
      <button type="button" data-action="live" aria-pressed="${!ui.replayMode}" ${ui.busy ? 'disabled' : ''}>${t('现场运行', 'Live')}</button>
      <button type="button" data-action="replay" aria-pressed="${ui.replayMode}" ${ui.busy ? 'disabled' : ''}>${t('回放', 'Replay')}</button></div>
    ${ui.replayMode ? '' : modelPicker(state)}
    ${!ui.replayMode && collaborationAvailable ? `<div class="scenario-pick" role="group" aria-label="${t('示例提示', 'Example prompts')}">
      ${SCENARIOS.map(scenario => `<button type="button" data-action="scenario" data-id="${scenario}" aria-pressed="${ui.draftScenario === scenario}">${term(scenario)}</button>`).join('')}
      <button type="button" data-action="explore" aria-pressed="${!ui.draftScenario}">${t('自由探索', 'Explore freely')}</button></div>` : ''}
  </section>
  ${ui.replayMode ? replayBar(i18n) : ''}
  ${ui.replayMode && !ui.replay ? '' : `<nav class="role-quick-links" aria-label="${t('跳转到助理', 'Jump to an assistant')}">
    <a href="#agent-title-Alice">Alice ↓</a><a href="#agent-title-Bob">Bob ↓</a></nav>
    <div class="workbench-grid">${renderAgent('Alice')}${renderAgent('Bob')}</div>
    ${shared}
    ${!ui.replayMode && task && ['paused', 'partial'].includes(task.status) && !(task.type === 'capability_inquiry' && task.result) ? `<div class="resume-line"><span>${t('任务已暂停', 'Task paused')}</span>
      <button type="button" class="button secondary" data-action="resume" data-id="${esc(task.id)}" ${ui.busy ? 'disabled' : ''}>${t('核验并继续', 'Verify and resume')}</button></div>` : ''}
    ${approvals}${timeline(state, settings, i18n)}`}`;
}

function contents(i18n) {
  const { t } = i18n;
  if (view === 'intro') return landing(i18n);
  if (!ui.ready) return `<section class="opening"><span aria-hidden="true"></span><p>${t('正在打开演示…', 'Opening the demo…')}</p></section>`;
  if (view === 'bob' && !ui.token) return access(i18n);
  const state = asOf();
  if (ui.replayMode && !state) return replayBar(i18n);
  if (state) return workbench(state, i18n);
  return `<section class="access-panel"><h1>${t('打开演示', 'Open the demo')}</h1>
    <button type="button" class="button primary" data-action="retry" ${ui.busy ? 'disabled' : ''}>${t('再试一次', 'Try again')}</button></section>`;
}

function controlKey(element) {
  if (!element) return null;
  const selector = element.id ? '#' + CSS.escape(element.id)
    : element.matches('summary') && element.parentElement.dataset.details
      ? `[data-details="${CSS.escape(element.parentElement.dataset.details)}"] > summary`
      : element.dataset.action ? `button${['action', 'role', 'tab', 'id'].filter(key => element.dataset[key] !== undefined)
        .map(key => `[data-${key}="${CSS.escape(element.dataset[key])}"]`).join('')}` : null;
  return selector ? { selector, start: element.selectionStart, end: element.selectionEnd } : null;
}

function render() {
  if (composing || main.querySelector('[data-graph-active]')) { deferredRender = true; return; }
  deferredRender = false;
  const i18n = lex();
  const { t } = i18n;
  if (view !== 'intro') {
    document.title = `${view === 'bob' ? t('Bob 主人视角', 'Bob’s owner view') : t('协作演示', 'Collaboration demo')} · ${projectTitle}`;
  }
  const focus = controlKey(document.activeElement);
  const waitPin = main.querySelector('#host-pin')?.value;
  const scrolls = new Map([...main.querySelectorAll('[data-chat-scroll], [data-lens-scroll], [data-timeline-scroll]')].map(el => [
    el.dataset.chatScroll ?? el.dataset.lensScroll ?? 'timeline',
    { top: el.scrollTop, left: el.scrollLeft, end: el.scrollHeight - el.clientHeight - el.scrollTop < 38 },
  ]));
  for (const element of main.querySelectorAll('details[data-details]')) {
    if (element.open) ui.openDetails.add(element.dataset.details); else ui.openDetails.delete(element.dataset.details);
  }
  destroyGraphs();
  nav.innerHTML = navigation(i18n);
  const enteringBobGraph = openBobGraph && ui.ready && ui.live && !ui.replayMode;
  if (enteringBobGraph) {
    const record = params.get('record');
    ui.graphFocus.Bob = arr(ui.live.agents?.Bob?.knowledge?.nodes).find(node => node.id === record)?.id;
  }
  main.innerHTML = `${ui.error ? `<p class="notice" role="alert">${esc(localError(ui.error, i18n))}</p>` : ''}${contents(i18n)}`;
  if (waitPin && main.querySelector('#host-pin')) main.querySelector('#host-pin').value = waitPin;
  for (const element of main.querySelectorAll('details[data-details]')) {
    if (ui.openDetails.has(element.dataset.details)) element.open = true;
  }
  for (const element of main.querySelectorAll('[data-chat-scroll], [data-lens-scroll], [data-timeline-scroll]')) {
    const old = scrolls.get(element.dataset.chatScroll ?? element.dataset.lensScroll ?? 'timeline');
    if ('chatScroll' in element.dataset && (!old || old.end)) element.scrollTop = element.scrollHeight;
    else if (old) element.scrollTop = old.top;
    if (old) element.scrollLeft = old.left;
  }
  if (focus) {
    const element = document.querySelector(focus.selector);
    if (element && !element.disabled) {
      element.focus({ preventScroll: true });
      if (typeof focus.start === 'number' && element.setSelectionRange) element.setSelectionRange(focus.start, focus.end);
    }
  }
  const graphContext = ui.replayMode ? ['replay', ui.replay?.id] : ['live', ui.id, ui.live?.owner];
  destroyGraphs = connectGraphCanvases(main, selectGraphNode, JSON.stringify(graphContext));
  if (enteringBobGraph) {
    openBobGraph = false;
    rememberContext();
    history.replaceState(null, '', url('/demo', ui.id, ui.eventId));
    main.querySelector('[data-action="agent-tab"][data-role="Bob"][data-tab="knowledge"]')?.focus({ preventScroll: true });
    main.querySelector('#agent-title-Bob')?.scrollIntoView({ block: 'start' });
  }
}

function localError(error, { t }) {
  if (error.code === 'PIN_INVALID') return t('主持人 PIN 不正确。', 'The operator PIN is incorrect.');
  if (error.code === 'RESEARCH_BUSY') return t('这个场景正在处理任务。请先完成主人决定，或在自由对话中继续。', 'This scenario is still working. Complete the owner decision or continue in free chat.');
  if (view === 'demo' && !ui.token && lostIdentity(error)) return 'This demo session is no longer available. Try again to open a new session.';
  if (error.status === 401 || error.status === 403) return t('需要当前场次或主持人的有效凭证。', 'A valid credential for this experience or operator is needed.');
  if (error.name === 'TimeoutError' || error instanceof TypeError) return t('连接暂时不可用，请再试一次。', 'The connection is temporarily unavailable. Please try again.');
  return error.message || t('操作未完成，请再试一次。', 'The action could not finish. Please try again.');
}

async function refresh(force = false) {
  if (!ui.id || !ui.token || ui.replayMode || fetching && !force || ui.busy && !force) return;
  const current = ++revision;
  fetching = true;
  try {
    const [state, chat] = await Promise.all([
      api(`${base()}/audience`),
      api(`${base()}/chat`).catch(error => error.status === 401 ? Promise.reject(error) : null),
    ]);
    if (current !== revision || ui.replayMode) return;
    if (state.endedAt && role === 'Alice') {
      unset(sessionStorage, aliceKey);
      unset(sessionStorage, bobKey(ui.id));
      unset(sessionStorage, contextKey(ui.id));
      location.replace('/');
      return;
    }
    const digest = JSON.stringify([state, chat]);
    if (force || digest !== pollDigest) {
      const firstApproval = arr(state.ownerState?.authorizations?.requests).find(item => item.status === 'pending');
      const previousApproval = pendingRequests()[0];
      if (!ui.live) ui.error = null;
      ui.live = state;
      ui.chat = chat;
      pollDigest = digest;
      if (firstApproval?.id && previousApproval?.id !== firstApproval.id) {
        announce(role === 'Bob' ? lex().t('Bob 有待决定的操作。', 'Bob has a pending decision.') : lex().t('Alice 有待决定的操作。', 'Alice has a pending decision.'));
      }
      render();
    }
  } catch (error) {
    if (current !== revision) return;
    if (lostIdentity(error)) {
      unset(sessionStorage, storageKey());
      ui.token = null;
      ui.live = null;
      ui.chat = null;
      if (!force || role === 'Bob') { ui.error = error; render(); return; }
    }
    if (force) throw error;
  } finally {
    if (current === revision) fetching = false;
  }
}

async function run(fn) {
  if (ui.busy) return;
  ui.busy = true;
  ui.error = null;
  render();
  try { await fn(); }
  catch (error) { ui.error = error; }
  finally { ui.busy = false; ui.ready = true; render(); }
}

async function changeModel(select) {
  const model = arr(ui.catalog?.models).find(item => item.id === select.value && item.available);
  if (view !== 'demo' || ui.replayMode || modelLocked(ui.live) || !model || model.id === ui.live?.model) return;
  const keepFocus = document.activeElement === select;
  await run(async () => {
    ++revision;
    fetching = false;
    ui.live = await api(`${base()}/model`, { model: model.id });
    announce(`Model switched to ${model.label}.`);
  });
  if (keepFocus && document.activeElement === document.body) main.querySelector('#experience-model')?.focus({ preventScroll: true });
}

async function enterLive() {
  stopPlayer();
  ui.replayMode = false;
  ui.eventId = null;
  if (!ui.token) {
    rememberIdentity(await api('/api/experience/workspaces', {}, null, 60000));
    ui.tabs = { Alice: 'chat', Bob: 'knowledge' };
  }
  history.replaceState(null, '', url('/demo', ui.id));
  await refresh(true);
}

function setReplayUrl(id) {
  const query = new URLSearchParams({ mode: 'replay' });
  if (id) query.set('recording', id);
  history.replaceState(null, '', `/demo?${query}`);
}

async function loadReplay(id) {
  stopPlayer();
  ui.replay = await api(`/api/research/replays/${encodeURIComponent(id)}`, undefined, null);
  ui.cursor = 0;
  ui.eventId = null;
  setReplayUrl(ui.replay.id);
}

async function enterReplay() {
  ++revision;
  fetching = false;
  ui.replayMode = true;
  const requested = ui.replay?.id ?? new URLSearchParams(location.search).get('recording');
  setReplayUrl(requested);
  if (ui.replay) return;
  ui.replays = arr(await api('/api/research/replays', undefined, null)).filter(item => typeof item?.id === 'string' && item.id);
  const recording = ui.replays.find(item => item.id === requested) ?? ui.replays[0];
  if (recording) await loadReplay(recording.id);
  else setReplayUrl();
}

async function openExperience() {
  ui.catalog = await api('/api/research/catalog', undefined, null);
  restoreContext();
  if (ui.replayMode) return enterReplay();
  if (!ui.token) {
    if (view === 'demo') await enterLive();
    return;
  }
  try { await refresh(true); }
  catch (error) {
    if (view !== 'demo' || ui.token || !lostIdentity(error)) throw error;
    await enterLive();
  }
}

function focusComposer() {
  render();
  main.querySelector('#experience-message')?.focus();
}

function setScenario(scenario) {
  if (!SCENARIOS.includes(scenario)) return;
  ui.draftScenario = scenario;
  ui.draft = scenarioPrompt('en', scenario);
  ui.tabs.Alice = 'chat';
  focusComposer();
}

function stopPlayer() {
  clearInterval(player);
  player = null;
}

function setCursor(index, renderNow = true) {
  const max = (ui.replay?.frames?.length ?? 1) - 1;
  ui.cursor = Math.max(0, Math.min(index, max));
  ui.eventId = playback()?.eventId ?? null;
  const entry = findEvent(asOf(), ui.eventId);
  if (entry) focusEvent(entry);
  if (ui.cursor === max) stopPlayer();
  if (renderNow) render();
}

function focusEvent(entry) {
  const receiver = ROLES.includes(entry.to) ? entry.to : null;
  const roleName = receiver ?? entry.role;
  if (!ROLES.includes(roleName)) return;
  if (entry.kind === 'approval') ui.tabs[entry.role] = 'authorization';
  else if ((entry.resourceId === 'working-ontology' || /ontology|alignment/.test(entry.name ?? '') || arr(entry.details?.mappings).length)) {
    ui.tabs[roleName] = 'ontology';
  } else if (entry.graphNodeId) {
    ui.tabs[roleName] = 'knowledge';
    ui.graphFocus[roleName] = entry.graphNodeId;
  }
}

function selectEvent(id) {
  const state = asOf();
  const entry = findEvent(state, id);
  if (!entry) return;
  if (ui.replayMode) {
    const index = arr(ui.replay?.frames).findIndex(frame => frame.eventId === id);
    if (index >= 0 && index !== ui.cursor) {
      setCursor(index, false);
    }
  }
  ui.eventId = id;
  focusEvent(entry);
  rememberContext();
  render();
}

function selectGraphNode(person, id) {
  ui.graphFocus[person] = id;
  rememberContext();
  render();
}

function setGraphFilter(person, value) {
  if (ui.graphFilter[person] !== value) {
    ui.graphFilter[person] = value;
    delete ui.graphFocus[person];
  }
}

async function action(button) {
  const { action: name, id, role: person } = button.dataset;
  if (name === 'agent-tab') {
    ui.tabs[person] = button.dataset.tab;
    rememberContext();
    render(); return;
  }
  if (name === 'scenario') { setScenario(id); return; }
  if (name === 'explore' || name === 'clear-scenario') {
    if (ui.draftScenario && ui.draft === scenarioPrompt('en', ui.draftScenario)) ui.draft = '';
    ui.draftScenario = '';
    ui.tabs.Alice = 'chat';
    focusComposer(); return;
  }
  if (name === 'event' || name === 'receipt') {
    selectEvent(id);
    if (name === 'receipt') main.querySelector('.event-inspection')?.focus();
    return;
  }
  if (name === 'clear-event') {
    ui.eventId = null;
    rememberContext(); render(); return;
  }
  if (name === 'toggle-history') { ui.showHistory = !ui.showHistory; render(); return; }
  if (name === 'frame') { stopPlayer(); setCursor(Number(id)); return; }
  if (name === 'next' || name === 'previous') { stopPlayer(); setCursor(ui.cursor + (name === 'next' ? 1 : -1)); return; }
  if (name === 'play') {
    if (player) stopPlayer();
    else if (ui.replay?.frames?.length > 1) {
      if (ui.cursor >= ui.replay.frames.length - 1) setCursor(0, false);
      player = setInterval(() => setCursor(ui.cursor + 1), 2100);
    }
    render(); return;
  }
  await run(async () => {
    if (name === 'retry') { await openExperience(); return; }
    if (name === 'open' || name === 'live' || name === 'try-recording') {
      const scenario = name === 'try-recording' ? ui.replay?.taskType : null;
      await enterLive();
      if (scenario) setScenario(scenario);
      return;
    }
    if (name === 'replay') { await enterReplay(); return; }
    if (name === 'end') {
      stopPlayer();
      if (ui.id && ui.token) {
        await api(`${base()}/end`, {});
        unset(sessionStorage, aliceKey);
        unset(sessionStorage, bobKey(ui.id));
        unset(sessionStorage, contextKey(ui.id));
      }
      location.assign('/');
      return;
    }
    if (name === 'approve' || name === 'deny') {
      const request = pendingRequests().find(item => item.id === id);
      if (!request) throw new Error(lex().t('这项请求已更新，请重新审阅。', 'This request changed. Review the latest version.'));
      const key = `${request.id}:${request.revision}`;
      await api(`${base()}/decisions/${encodeURIComponent(request.id)}`, {
        decision: name === 'approve' ? 'allow' : 'deny',
        ...(name === 'approve' ? { fields: [...selectedFields(request, ui.selections)] } : {}),
        expectedRevision: request.revision, expectedPayloadHash: request.payloadHash,
      });
      ui.selections.delete(key);
    }
    if (name === 'allow-policy' || name === 'deny-policy') {
      const candidate = arr(ui.live?.ownerState?.policyCandidates).find(item => item.id === id);
      if (!candidate) throw new Error(lex().t('这条规则已更新，请重新审阅。', 'This rule changed. Review the latest version.'));
      await api(`${base()}/policy-candidates/${encodeURIComponent(candidate.id)}/decision`, {
        decision: name === 'allow-policy' ? 'allow' : 'deny', expectedHash: candidate.hash,
      });
    }
    if (name === 'resume') await api(`${base()}/tasks/${encodeURIComponent(id)}/resume`, {});
    if (name === 'revoke') await api(`${base()}/revoke`, { id });
    await refresh(true);
  });
}

document.addEventListener('click', event => {
  const button = event.target.closest('button[data-action]');
  if (button && !button.disabled) void action(button);
  const link = event.target.closest('a[href^="/demo/bob"]');
  if (link) rememberContext();
});

main.addEventListener('input', event => {
  const { target } = event;
  if (target.id === 'experience-message') {
    ui.draft = target.value;
    return;
  }
  if (target.dataset.graphFilter) {
    setGraphFilter(target.dataset.graphFilter, target.value);
    render();
    return;
  }
  if (target.id === 'replay-position') {
    stopPlayer();
    setCursor(Number(target.value));
  }
});

main.addEventListener('compositionstart', () => { composing = true; });
main.addEventListener('compositionend', event => {
  if (event.target.id === 'experience-message') ui.draft = event.target.value;
  const person = event.target.dataset.graphFilter;
  if (person) setGraphFilter(person, event.target.value);
  composing = false;
  if (deferredRender || person) render();
});

main.addEventListener('graph-gesture-end', () => {
  if (deferredRender) render();
});

main.addEventListener('change', event => {
  const { target } = event;
  if (target.dataset.graphSelect) selectGraphNode(target.dataset.graphSelect, target.value);
  if (target.id === 'replay-select') void run(() => loadReplay(target.value));
  if (target.id === 'experience-model') void changeModel(target);
  if (target.dataset.requestField) {
    const request = pendingRequests().find(item => item.id === target.dataset.id);
    if (!request) return;
    const key = `${request.id}:${request.revision}`;
    const fields = selectedFields(request, ui.selections);
    if (target.checked) fields.add(target.dataset.requestField);
    else fields.delete(target.dataset.requestField);
    ui.selections.set(key, fields);
    render();
  }
});

main.addEventListener('submit', event => {
  const form = event.target;
  const data = new FormData(form);
  event.preventDefault();
  if (form.dataset.form === 'claim') {
    const pin = data.get('pin');
    void run(async () => {
      const admin = await api('/api/admin/login', { pin }, null);
      rememberIdentity(await api(`/api/experience/workspaces/${encodeURIComponent(ui.id)}/bob`, {}, admin.token));
      ui.tabs.Bob = bobInitialTab;
      await refresh(true);
    });
  }
  if (form.dataset.form === 'message' && !ui.replayMode && ui.catalog?.chatAvailable && ui.chat?.available && ui.chat?.status !== 'running') {
    const text = String(data.get('message') ?? '').trim();
    if (!text) return;
    void run(async () => {
      await api(`${base()}/chat`, { text, locale: 'en', requestId: crypto.randomUUID() });
      ui.draft = '';
      ui.draftScenario = '';
      ui.eventId = null;
      await refresh(true);
    });
  }
});

window.addEventListener('pagehide', () => {
  clearInterval(poll);
  stopPlayer();
  destroyGraphs();
  destroyGraphs = () => {};
});
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  render();
  if (view !== 'intro') poll = setInterval(() => void refresh(), 1400);
});

async function boot() {
  render();
  if (view === 'intro') return;
  try { await openExperience(); }
  catch (error) { ui.error = error; }
  finally {
    ui.ready = true;
    render();
    poll = setInterval(() => void refresh(), 1400);
  }
}

void boot();
