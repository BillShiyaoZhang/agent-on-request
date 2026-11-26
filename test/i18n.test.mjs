import test from 'node:test';
import assert from 'node:assert/strict';
import { displayText, translateText } from '../public/i18n.js';
import { describeActivity } from '../public/research-conversation.js';
import { MODEL_OUTPUT_DIAGNOSTICS } from '../src/model-provider.mjs';

test('English presentation uses the English part of bilingual graph data', () => {
  assert.equal(displayText('个人计划与承诺记事本 / Owner’s planner', 'en'), 'Owner’s planner');
  assert.equal(displayText('林美 (Mei Lin)', 'en'), 'Mei Lin');
  assert.equal(displayText('Owner’s planner / Archive', 'en'), 'Owner’s planner / Archive');
  assert.equal(translateText('我的备忘 / Archive', 'en'), '我的备忘 / Archive');
});

test('English narration uses the known English name of a talk recorded with its old title', () => {
  const title = '让用户理解并审阅 Agent 的语义映射';
  const report = { id: 'R3', title };
  const entry = { kind: 'result', details: { outcome: 'presentation_selected', report } };
  const presentation = describeActivity(entry, { lang: 'en' });
  assert.match(presentation.body, /R3: Helping Users Understand and Review Agent Semantic Mappings/);
  const share = { kind: 'message', name: 'peer_send', from: 'Bob', to: 'Alice',
    details: { resourceId: 'report-interests', payload: { reportIds: ['R3'] } } };
  assert.match(describeActivity(share, { lang: 'en', conference: { reports: [report] } }).body,
    /R3: Helping Users Understand and Review Agent Semantic Mappings/);
  assert.equal(report.title, title);
});

test('static and dynamic UI strings translate in both directions', () => {
  for (const text of ['Researcher sign in', 'Test saved Alice configuration', 'Draft edit 3', 'Both agents confirmed the fictional meeting: Thu 15:00–15:30.']) {
    const chinese = translateText(text, 'zh');
    assert.notEqual(chinese, text);
    assert.equal(translateText(chinese, 'en'), text);
  }
  assert.equal(translateText('  Researcher sign in\n', 'zh'), '  研究者登录\n');
  assert.equal(translateText('Mon, Tue, Wed', 'zh'), '周一, 周二, 周三');
});

test('Chinese source text is readable in English while unknown user content stays exact', () => {
  assert.equal(translateText('请先在管理员模型配置中保存 Token Plan 专用 Key。', 'en'), 'Save a Token Plan API key in the researcher model configuration first.');
  assert.equal(translateText('My private custom value <keep> 中文', 'en'), 'My private custom value <keep> 中文');
  assert.equal(translateText('My private custom value <keep> 中文', 'zh'), 'My private custom value <keep> 中文');
  for (const label of ['constructor', 'toString', '__proto__']) assert.equal(translateText(label, 'zh'), label);
  const disclosure = '本轮 Alice 使用 MiniMax-M3，Bob 使用 MiniMax-M3，模型服务地址为 https://api.minimax.cn/v1。Live 会把虚构日历发给 Alice 的模型；Bob 的模型只收到实际授权传送给 Bob 的日历投影，以及 Bob 自己的模拟信息。服务商可能按照其政策处理和保留输入；模型错误会明确显示。';
  const english = translateText(disclosure, 'en');
  assert.match(english, /^In this round, Alice uses MiniMax-M3/);
  assert.match(english, /https:\/\/api.minimax.cn\/v1/);
  assert.equal(translateText(english, 'zh'), disclosure);
});

test('joined validation messages translate without rewriting property paths', () => {
  const errors = '$.agents.Alice.temperature: Must be a number from 0 to 2. $.agents.Bob.retryLimit: Must be an integer from 0 to 3.';
  const translated = translateText(errors, 'zh');
  assert.match(translated, /\$\.agents\.Alice\.temperature：必须是/);
  assert.match(translated, /\$\.agents\.Bob\.retryLimit：必须是/);
  assert.equal(translateText(translated, 'en'), errors);
});

test('free-time confirmation uses plain language and preserves sharing as a separate decision', () => {
  assert.equal(translateText('Confirm how the two assistants understand free time', 'zh'), '确认两位助理对空闲时间的理解');
  assert.equal(translateText('Agree to use this rule to find a meeting time', 'zh'), '同意按这条规则寻找会议时间');
  for (const text of [
    'This agrees how to search for a time. You will choose what calendar information to share next.',
    'The recovery outcome needs verification. Check the current step before choosing another retry. No changed sharing decision was sent.',
    'This round remains in Live model mode.',
    'Retrying keeps the sharing boundary. It does not approve extra fields or change the mode.'
  ]) {
    const chinese = translateText(text, 'zh');
    assert.notEqual(chinese, text);
    assert.equal(translateText(chinese, 'en'), text);
  }
});

test('every controller-defined model output diagnostic is readable in Chinese', () => {
  for (const [code, diagnostic] of Object.entries(MODEL_OUTPUT_DIAGNOSTICS)) {
    const translated = translateText(diagnostic.message, 'zh');
    assert.notEqual(translated, diagnostic.message, code);
    assert.match(translated, /[\u4e00-\u9fff]/, code);
    assert.equal(translateText(translated, 'en'), diagnostic.message, code);
  }
  assert.equal(translateText('INCOMPLETE_MAPPING', 'zh'), 'INCOMPLETE_MAPPING');
});
