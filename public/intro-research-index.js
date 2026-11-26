// Each window in the approved illustration opens its corresponding seeded record.
export function renderResearchIndex(t) {
  const records = [
    ['bob:study', 399, t('研究笔记', 'Notebook'), t('披露预览研究', 'Disclosure preview study')],
    ['bob:trip-suzhou', 614, t('火车票', 'Train ticket'), t('苏州出差', 'Suzhou work trip')],
    ['bob:home-riverwalk', 828, t('家门钥匙', 'House key'), t('滨河公寓', 'Riverwalk flat')],
    ['bob:pet-doudou', 1025, t('猫豆豆', 'Doudou'), t('猫豆豆', 'Doudou the cat')],
  ];
  return `<section class="research-index" aria-labelledby="research-index-title">
    <header class="research-index-heading">
      <h2 id="research-index-title">${t('Bob 的', 'Bob’s')} <span>${t('研究档案', 'Research Index')}</span></h2>
      <p>${t('100 多条互相关联的虚构记录', '100+ linked fictional records')}</p>
    </header>
    <ul class="research-index-items">
      ${records.map(([id, x, caption, name]) => `<li><a href="/demo?tab=knowledge&amp;record=${encodeURIComponent(id)}#agent-title-Bob"
        aria-label="${t('探索 Bob 图谱中的', 'Explore Bob’s graph · ')}${name}" title="${name}">
        <svg class="research-index-art" aria-hidden="true" focusable="false" viewBox="${x} 795 210 146">
          <image href="/intro-art/dialogue-board.png" width="1672" height="941"/>
        </svg><span class="research-index-caption">${caption}</span>
      </a></li>`).join('')}
    </ul>
    <a class="research-index-link" href="/demo?tab=knowledge#agent-title-Bob"><span>${t('探索 Bob 的数据', 'Explore Bob’s data')}</span> <span aria-hidden="true">→</span></a>
  </section>`;
}
