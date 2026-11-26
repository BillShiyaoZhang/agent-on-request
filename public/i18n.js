import { messages as appMessages, patterns as appPatterns } from './locales/app.js';
import { messages as configMessages, patterns as configPatterns } from './locales/config.js';
import { messages as stateMessages, patterns as statePatterns } from './locales/states.js';
import { messages as commonMessages, patterns as commonPatterns } from './locales/common.js';
import { messages as hierarchyAppMessages, patterns as hierarchyAppPatterns } from './locales/hierarchy-app.js';
import { messages as hierarchyConditionsMessages, patterns as hierarchyConditionsPatterns } from './locales/hierarchy-conditions.js';
import { messages as hierarchyBobMessages, patterns as hierarchyBobPatterns } from './locales/hierarchy-bob.js';
import { messages as hierarchyModelMessages, patterns as hierarchyModelPatterns } from './locales/hierarchy-models.js';
import { messages as experienceParticipantMessages, patterns as experienceParticipantPatterns } from './locales/experience-participant.js';
import { messages as experienceOperatorMessages, patterns as experienceOperatorPatterns } from './locales/experience-operator.js';
import { messages as experienceUnderstandingMessages, patterns as experienceUnderstandingPatterns } from './locales/experience-understanding.js';
import { messages as experienceResearchMessages, patterns as experienceResearchPatterns } from './locales/experience-research.js';
import { messages as refinementMessages, patterns as refinementPatterns } from './locales/refinement.js';
import { messages as ontologyMessages, patterns as ontologyPatterns } from './locales/ontology.js';
import { messages as recoveryMessages, patterns as recoveryPatterns } from './locales/recovery.js';

const messages = { ...commonMessages, ...appMessages, ...configMessages, ...stateMessages, ...hierarchyAppMessages, ...hierarchyConditionsMessages, ...hierarchyBobMessages, ...hierarchyModelMessages, ...experienceParticipantMessages, ...experienceOperatorMessages, ...experienceUnderstandingMessages, ...experienceResearchMessages, ...refinementMessages, ...ontologyMessages, ...recoveryMessages };
const reverse = new Map();
for (const [en, zh] of Object.entries(messages)) if (!reverse.has(zh)) reverse.set(zh, en);
const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function compileTemplate(source, target) {
  const names = [];
  let expression = '^', offset = 0;
  for (const match of source.matchAll(/\{([a-zA-Z]\w*)\}/g)) {
    expression += escapeRegex(source.slice(offset, match.index)) + '([\\s\\S]*?)';
    names.push(match[1]); offset = match.index + match[0].length;
  }
  expression += escapeRegex(source.slice(offset)) + '$';
  return { expression: new RegExp(expression), names, target, weight: source.replace(/\{\w+\}/g, '').length };
}
const templates = [...commonPatterns, ...appPatterns, ...configPatterns, ...statePatterns, ...hierarchyAppPatterns, ...hierarchyConditionsPatterns, ...hierarchyBobPatterns, ...hierarchyModelPatterns, ...experienceParticipantPatterns, ...experienceOperatorPatterns, ...experienceUnderstandingPatterns, ...experienceResearchPatterns, ...refinementPatterns, ...ontologyPatterns, ...recoveryPatterns];
const han = /\p{Script=Han}/u;
const compiled = {
  zh: templates.map(([en, zh]) => compileTemplate(en, zh)).sort((a, b) => b.weight - a.weight),
  en: templates.map(([en, zh]) => compileTemplate(zh, en)).sort((a, b) => b.weight - a.weight)
};

// Translate presentation strings only. Unknown content (including custom data
// and provider responses) stays verbatim; translations never enter API payloads.
export function translateText(value, language, depth = 0) {
  const text = String(value ?? '');
  if (!text.trim() || depth > 6) return text;
  const source = text.trim();
  const prefix = text.slice(0, text.indexOf(source));
  const suffix = text.slice(prefix.length + source.length);
  const exact = language === 'zh' ? (Object.hasOwn(messages, source) ? messages[source] : undefined) : reverse.get(source);
  if (exact !== undefined) return prefix + exact + suffix;
  if (/\$[\w.[\]-]*[:：] ?/.test(source)) {
    const result = source.replace(/(\$[\w.[\]-]*)[:：] ?([\s\S]*?)(?= \$[\w.[\]-]*[:：] ?|$)/g, (_, path, message) => path + (language === 'zh' ? '：' : ': ') + translateText(message, language, depth + 1));
    if (result !== source) return prefix + result + suffix;
  }
  for (const template of compiled[language] || []) {
    const match = template.expression.exec(source);
    if (!match) continue;
    const values = Object.fromEntries(template.names.map((name, index) => [name, translateText(match[index + 1], language, depth + 1)]));
    const result = template.target.replace(/\{([a-zA-Z]\w*)\}/g, (_, name) => values[name] ?? '');
    return prefix + result + suffix;
  }
  // Lists and validation diagnostics keep their delimiters and JSON paths.
  if (source.includes(' · ') || source.includes(', ')) {
    const result = source.split(/( · |, )/).map(part => /^( · |, )$/.test(part) ? part : translateText(part, language, depth + 1)).join('');
    if (result !== source) return prefix + result + suffix;
  }
  return text;
}

export function displayText(value, language) {
  const text = translateText(value, language);
  if (language !== 'en' || !han.test(text)) return text;
  const divider = text.indexOf(' / ');
  if (divider >= 0) {
    const first = text.slice(0, divider);
    const second = text.slice(divider + 3);
    if (han.test(first) && !han.test(second) && /[a-z]/i.test(second)) return second;
  }
  const name = text.match(/^\p{Script=Han}+ \(([a-z][a-z .’'-]+)\)$/iu);
  return name ? name[1] : text;
}

export function initEnglishPresentation() {
  const excluded = 'script,style,pre,code,textarea,input,[contenteditable],[data-i18n-ignore],[data-config-diff] td:not([colspan]),[data-model-diff] td:not([colspan]),[data-config-profile] option,[data-conditions-bundle] option';
  const translatedAttributes = ['aria-label', 'aria-description', 'aria-valuetext', 'placeholder', 'title', 'alt', 'data-label'];

  function localizeText(node) {
    const parent = node.parentElement;
    if (!parent || parent.closest(excluded)) return;
    const translated = translateText(node.data, 'en');
    if (node.data === translated) return;
    // An option without a value uses its label as submitted data. Freeze its
    // original value before changing the visible label.
    const option = parent.closest('option');
    if (option && !option.hasAttribute('value')) option.setAttribute('value', option.value);
    node.data = translated;
  }
  function localizeAttributes(element) {
    if (element.closest('script,style,[data-i18n-ignore]')) return;
    for (const name of translatedAttributes) {
      if (!element.hasAttribute(name)) continue;
      const value = element.getAttribute(name);
      const translated = translateText(value, 'en');
      if (value !== translated) element.setAttribute(name, translated);
    }
  }
  function localize(root) {
    if (root.nodeType === Node.TEXT_NODE) { localizeText(root); return; }
    if (root.nodeType !== Node.ELEMENT_NODE || root.closest(excluded)) return;
    localizeAttributes(root);
    // Numeric constants also work in browsers that omit NodeFilter globals.
    const walker = document.createTreeWalker(root, 5);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.nodeType === Node.TEXT_NODE) localizeText(node);
      else localizeAttributes(node);
    }
  }
  const observer = new MutationObserver(changes => {
    for (const change of changes) {
      if (change.type === 'childList') change.addedNodes.forEach(localize);
      else if (change.type === 'characterData') localizeText(change.target);
      else localizeAttributes(change.target);
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: translatedAttributes });
  localize(document.body);
}
