/** WebGL 不可用时的降级提示：往视图容器里追加一行文字，而不是改写容器的 textContent——
 *  容器里通常还有 React 管理的子节点（覆盖层、面板等），直接改写会把它们从 DOM 摘掉，
 *  后续更新或卸载时 React 找不到自己的节点就会抛 removeChild 错误。 */
export function showGlFallback(el: HTMLElement, text: string): void {
  if (el.querySelector('.gl-fallback')) return;
  const p = document.createElement('p');
  p.className = 'gl-fallback';
  p.setAttribute('role', 'status');
  p.textContent = text;
  el.appendChild(p);
}
