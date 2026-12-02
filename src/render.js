/**
 * Puts the stats into the page as JSON the slides read at load.
 * @param {string} template
 * @param {unknown} stats
 */
export function renderHtml(template, stats) {
  // Escaping "<" keeps a PR title like "</script>" from ending the data block early.
  const json = JSON.stringify(stats).replace(/</g, '\\u003c');
  return template.replace('/*__WRAPPED_DATA__*/null', () => json);
}
