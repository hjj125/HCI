// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// 可控的假手部输入：摄像头未开启（没有手势光标）。
const hand = vi.hoisted(() => ({ emit: null as null | ((sample: unknown) => void), start: vi.fn() }));
vi.mock('./core/useHandInput', () => ({
  useHandInput: (callback: (sample: unknown) => void) => {
    hand.emit = callback;
    return {
      video: { current: null }, start: hand.start, stop: vi.fn(), cancel: vi.fn(),
      status: '摄像头未启用', enabled: false, loading: false, cursor: null,
    };
  },
}));
import App from './App';

const nav = (label: RegExp) => fireEvent.click(screen.getByRole('button', { name: label }));
const notice = () => document.querySelector('div[role="status"].help')?.textContent ?? '';
const peek = (canvas: Element, type: string, x: number, y: number) =>
  fireEvent(canvas, new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }));

/** 记录型 2D 上下文：白板笔迹的路径操作按顺序入队，供断言“第二根手指没有混进笔迹”。 */
const ops: string[] = [];

beforeEach(() => {
  ops.length = 0;
  const ctx = new Proxy({}, {
    get: (_t, key: string) => (...args: unknown[]) => {
      if (['moveTo', 'lineTo', 'quadraticCurveTo', 'arc', 'stroke', 'fill', 'clearRect'].includes(key))
        ops.push(`${key}(${args.map(a => Math.round(Number(a))).join(',')})`);
    },
    set: () => true,
  });
  const idle = new Proxy({}, { get: () => () => undefined, set: () => true });
  // 只记录白板画布：其他场景（函数图像、轮廓编辑器等）挂载时也会画自己的 2D 画布。
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, type: string) {
    return (type === '2d' ? (this.getAttribute('aria-label') === '绘图白板' ? ctx : idle) : null) as never;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(
    { left: 0, top: 0, width: 1200, height: 650, right: 1200, bottom: 650, x: 0, y: 0, toJSON() {} } as DOMRect);
  Element.prototype.scrollIntoView = vi.fn();
  Object.assign(URL, { createObjectURL: vi.fn((f: File) => `blob:${f.name}`), revokeObjectURL: vi.fn() });
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    if (!String(args.join(' ')).includes('THREE.WebGLRenderer')) console.info(...args);   // 其余错误留痕但不淹没输出
  });
  (document as { elementFromPoint?: unknown }).elementFromPoint = vi.fn(() => null);
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ features: [] }) })));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); hand.emit = null; document.documentElement.scrollTop = 0; });

describe('课件 · 导入与连接提示', () => {
  it('导入图片课件：非图片文件被拒收；导入后可翻页并可恢复内置课件', () => {
    render(<App />);
    nav(/▤\s*课件/);
    fireEvent.click(screen.getByRole('button', { name: /下一页/ }));
    const input = screen.getByLabelText('导入图片课件');
    fireEvent.change(input, { target: { files: [new File(['x'], '讲义.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })] } });
    expect(screen.getByText(/课堂模式 · 2 \/ 3/)).toBeTruthy();      // 内置课件与页码都不受影响
    expect(notice()).toContain('不是图片');
    fireEvent.change(input, { target: { files: [new File(['a'], 'p1.png', { type: 'image/png' }), new File(['b'], 'p2.jpg', { type: 'image/jpeg' })] } });
    expect(screen.getByText(/课堂模式 · 1 \/ 2/)).toBeTruthy();
    expect(screen.getByRole('img', { name: '课件第 1 页' }).getAttribute('src')).toBe('blob:p1.png');
    fireEvent.click(screen.getByRole('button', { name: /下一页/ }));
    expect(screen.getByRole('img', { name: '课件第 2 页' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '恢复内置课件' }));
    expect(screen.getByText(/课堂模式 · 1 \/ 3/)).toBeTruthy();
    expect(screen.queryByRole('img', { name: /课件第/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '恢复内置课件' })).toBeNull();   // 修复前：导入后内置课件永远回不来
  });

  it('PowerPoint 未打开时提示先打开 PowerPoint，而不是一串 COM 报错', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      json: async () => ({ connected: false, presenting: false, error: 'PowerPoint 连接或控制失败：0x80080005 服务器运行失败' }),
    })));
    render(<App />);
    nav(/▤\s*课件/);
    fireEvent.click(screen.getByRole('button', { name: '本机 PowerPoint' }));
    await screen.findByText(/未检测到正在运行的 PowerPoint/);
    expect(screen.queryByText(/0x80080005/)).toBeNull();
  });

  it('未开摄像头时，激光笔红点跟随鼠标（不再“已开启却什么都看不到”）', () => {
    render(<App />);
    nav(/▤\s*课件/);
    expect(document.querySelector('.laser-dot')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '激光笔' }));
    const dot = document.querySelector('.laser-dot') as HTMLElement | null;
    expect(dot).toBeTruthy();
    fireEvent.mouseMove(window, { clientX: 320, clientY: 210 });
    expect(dot!.style.left).toBe('320px');
    expect(dot!.style.top).toBe('210px');
    fireEvent.keyDown(window, { key: 'l' });
    expect(document.querySelector('.laser-dot')).toBeNull();
  });
});

describe('首页导航', () => {
  it('顶栏搜索把实验网格滚到眼前；侧栏换学科清掉旧搜索词；进入实验回到页面顶部；“总览”不带旧筛选', async () => {
    render(<App />);
    document.documentElement.scrollTop = 640;                         // 首页顶部之外：网格原本不在视野内
    fireEvent.change(screen.getByLabelText('全局搜索实验'), { target: { value: '月相' } });
    expect((screen.getByLabelText('全局搜索实验') as HTMLInputElement).value).toBe('月相');
    await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    // 搜索“月相”后点侧栏“物理”：修复前两个条件叠加筛出空网格
    fireEvent.click(screen.getByTitle('筛选物理的实验'));
    expect((screen.getByLabelText('全局搜索实验') as HTMLInputElement).value).toBe('');
    await waitFor(() => expect(document.querySelector('.filter.active')?.textContent).toBe('物理'));
    expect(screen.queryByText(/没有找到匹配的实验/)).toBeNull();
    expect(within(document.querySelector('.exp-grid') as HTMLElement).getAllByRole('button').length).toBeGreaterThan(0);
    // 进入实验：页面回到顶部，而不是停在首页的旧滚动位置
    document.documentElement.scrollTop = 900;
    nav(/⬡\s*力与运动/);
    expect(document.documentElement.scrollTop).toBe(0);
    // “总览”就是总览：不带走上一次的学科筛选
    nav(/总览/);
    expect(document.querySelector('.filter.active')?.textContent).toBe('全部探索');
  });
});

describe('白板 · 指针与撤销', () => {
  it('书写中撤销只丢弃未完成的这一笔，不多删已完成的笔迹', () => {
    render(<App />);
    nav(/✎\s*白板/);
    const canvas = screen.getByLabelText('绘图白板');
    const undo = screen.getByRole('button', { name: '撤销' }) as HTMLButtonElement;
    peek(canvas, 'pointerdown', 100, 100); peek(canvas, 'pointermove', 150, 150); peek(canvas, 'pointerup', 150, 150);
    expect(undo.disabled).toBe(false);
    peek(canvas, 'pointerdown', 300, 300);                           // 第二笔写到一半
    fireEvent.click(undo);
    expect(undo.disabled).toBe(false);                               // 修复前：连已完成的第一笔也一起删掉
    peek(canvas, 'pointermove', 360, 360); peek(canvas, 'pointerup', 360, 360);
    ops.length = 0;
    fireEvent.click(undo);                                           // 只剩第一笔可撤
    expect(undo.disabled).toBe(true);
    expect(ops).toContain('clearRect(0,0,1200,650)');
    expect(ops.some(o => o.startsWith('moveTo'))).toBe(false);
  });

  it('第二根手指与右键不起笔、不搅乱主指针的笔迹，抬起也不结束主指针的笔画', () => {
    render(<App />);
    nav(/✎\s*白板/);
    const canvas = screen.getByLabelText('绘图白板');
    const primary = (type: string, x: number, y: number, buttons: number) =>
      fireEvent(canvas, new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0, buttons, pointerId: 1, isPrimary: true, pointerType: 'touch' }));
    const second = (type: string, x: number, y: number, buttons: number) =>
      fireEvent(canvas, new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0, buttons, pointerId: 2, isPrimary: false, pointerType: 'touch' }));
    primary('pointerdown', 100, 100, 1);
    second('pointerdown', 700, 500, 2);
    second('pointermove', 720, 520, 2);
    primary('pointermove', 150, 150, 2);
    second('pointerup', 720, 520, 1);
    primary('pointermove', 200, 200, 1);                             // 第二根手指抬起后主指针仍在写
    primary('pointerup', 200, 200, 0);
    // 每次笔迹变化都会整幅重绘：所有重绘的起点都只能是主指针的起笔点（第二根手指若另起一笔，会出现第二个起点）
    const starts = [...new Set(ops.filter(o => o.startsWith('moveTo')))];
    expect(starts).toEqual(['moveTo(100,100)']);
    expect(ops).toContain('lineTo(200,200)');
    expect(ops.some(o => o.includes('700') || o.includes('720'))).toBe(false);
    // 右键不起笔
    ops.length = 0;
    fireEvent(canvas, new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 50, clientY: 50, button: 2 }));
    expect(ops.some(o => o.startsWith('moveTo') || o.startsWith('arc'))).toBe(false);
  });
});
