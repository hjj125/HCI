/** 手势瞄准点（窗口归一化，与手势光标同基准）→ 画布归一化。
 *  pickAt 的射线以画布为视口，手势采样却是相对整个窗口的：必须先换算，否则选中的位置
 *  会系统性偏移一个「画布在窗口中的偏移量」（侧栏 + 顶栏 + 工具栏）——小国家选偏、甚至选到海洋。
 *  三个地球实验共用；找不到宿主或尺寸为 0（隐藏中）时原样返回。 */
export function aimToCanvas(host: HTMLElement | null, x: number, y: number): { x: number; y: number } {
  const r = host?.getBoundingClientRect();
  if (!r || r.width < 1 || r.height < 1) return { x, y };
  return { x: (x * window.innerWidth - r.left) / r.width, y: (y * window.innerHeight - r.top) / r.height };
}
