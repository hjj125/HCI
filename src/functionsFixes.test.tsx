// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import App from './App';
import { bus, type InteractionEvent } from './core/interaction';
import { B_TARGETS } from './scenes/functions/taskLogic';

const navFn = () => fireEvent.click(screen.getByRole('button', { name: /∿\s*函数绘图/ }));
const notice = () => document.querySelector('div[role="status"].help')?.textContent ?? '';
const section = () => screen.getByRole('heading', { name: '人体函数绘图仪' }).closest('section') as HTMLElement;
const statePanel = () => (section().querySelector('.panel.result') as HTMLElement).textContent ?? '';
const submit = () => section().querySelector<HTMLButtonElement>('.panel.hint button.primary')!;
/** 学生画一笔（与鼠标/手势同一条 drag 通道），沿给定曲线逐点采样。 */
const draw = (f: (x: number) => number, n = 61) => act(() => {
  const pt = (i: number) => { const xm = -1 + (2 * i) / (n - 1); return { x: i / (n - 1), y: (1 - Math.max(-1, Math.min(1, f(xm)))) / 2 }; };
  bus.emit({ scene: 'functions', source: 'mouse', intent: 'drag', phase: 'start', position: pt(0) });
  for (let i = 1; i < n; i++) bus.emit({ scene: 'functions', source: 'mouse', intent: 'drag', phase: 'update', position: pt(i) });
  bus.emit({ scene: 'functions', source: 'mouse', intent: 'drag', phase: 'end' });
});
const drawAgent = (f: (x: number) => number, n = 61) => act(() => {
  const pt = (i: number) => { const xm = -1 + (2 * i) / (n - 1); return { x: i / (n - 1), y: (1 - Math.max(-1, Math.min(1, f(xm)))) / 2 }; };
  bus.emit({ scene: 'functions', source: 'agent', intent: 'drag', phase: 'start', position: pt(0) });
  for (let i = 1; i < n; i++) bus.emit({ scene: 'functions', source: 'agent', intent: 'drag', phase: 'update', position: pt(i) });
  bus.emit({ scene: 'functions', source: 'agent', intent: 'drag', phase: 'end' });
});
const pointer = (type: string, clientX: number, clientY: number) =>
  new PointerEvent(type, { bubbles: true, cancelable: true, clientX, clientY, pointerId: 1, button: 0, isPrimary: true });

beforeEach(() => {
  const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) => (type === '2d' ? ctx : null)) as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(
    ({ left: 0, top: 0, width: 1200, height: 560, right: 1200, bottom: 560, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect);
  (document as { elementFromPoint?: unknown }).elementFromPoint = vi.fn(() => null);
  const originalError = console.error;
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    if (String(args.join(' ')).includes('THREE.WebGLRenderer')) return;
    originalError(...args);
  });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ features: [] }) })));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('数学 · 函数绘图（输入归属与换题）', () => {
  it('鼠标只是划过画布，不会混进灵犀的示范笔迹', () => {
    render(<App />);
    navFn();
    const seen: InteractionEvent[] = [];
    const off = bus.subscribe(e => seen.push(e));
    const canvas = screen.getByLabelText('函数画布');
    act(() => {
      bus.emit({ scene: 'functions', source: 'agent', intent: 'drag', phase: 'start', position: { x: 0, y: 0.5 } });
    });
    // 没有在本画布按下：不应产生任何鼠标续笔（修复前只看 drag.scene，划过就续上了）
    fireEvent(canvas, pointer('pointermove', 600, 500));
    expect(seen.filter(e => e.intent === 'drag' && e.source === 'mouse' && e.phase === 'update')).toHaveLength(0);
    act(() => { bus.emit({ scene: 'functions', source: 'agent', intent: 'drag', phase: 'end' }); });
    off();
  });

  it('右键按下不起笔', () => {
    render(<App />);
    navFn();
    const canvas = screen.getByLabelText('函数画布');
    fireEvent(canvas, new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 100, clientY: 500, pointerId: 1, button: 2, isPrimary: true }));
    expect(statePanel()).toContain('画一笔后');            // 没起笔：拟合面板还是空状态
    expect(notice()).not.toContain('识别成功');
    draw(x => 0.5 * x);                                   // 画布仍可正常接收左键/合成长笔画
    expect(notice()).toContain('识别成功：直线');
  });

  it('任务 A：换一题后可以继续作答与提交，“任务已完成”不再卡住后续题目', () => {
    render(<App />);
    navFn();
    fireEvent.click(screen.getByRole('button', { name: /任务 A/ }));
    const pick = (label: string) => fireEvent.click(screen.getByRole('button', { name: label }));
    pick('直线');                                          // A_TARGETS[0] 是直线
    fireEvent.click(screen.getByRole('button', { name: '提交预测' }));
    expect(notice()).toContain('✓ 正确');
    fireEvent.change(screen.getByLabelText('函数观察解释'), { target: { value: '一直升，斜率不变。' } });
    fireEvent.click(submit());
    expect(submit().textContent).toBe('任务已完成 ✓');
    fireEvent.click(screen.getByRole('button', { name: '换一题' }));
    // 修复前：下一题的按钮仍是禁用的“任务已完成 ✓”、解释框还留着上一题的答案
    expect(submit().textContent).toBe('提交观察解释');
    expect((screen.getByLabelText('函数观察解释') as HTMLTextAreaElement).value).toBe('');
    expect((screen.getByRole('button', { name: '抛物线' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('任务 B：可以换目标，不再永远停在第一个指令', () => {
    render(<App />);
    navFn();
    fireEvent.click(screen.getByRole('button', { name: /任务 B/ }));
    expect(section().textContent).toContain(B_TARGETS[0].zh);
    fireEvent.click(screen.getByRole('button', { name: '换一个目标' }));
    expect(section().textContent).toContain(B_TARGETS[1].zh);
    expect(notice()).toContain(B_TARGETS[1].zh);
  });
});

describe('数学 · 函数绘图（读数口径）', () => {
  it('直线：一个画布宽内的变化量是斜率的 2 倍（横轴 −1…1）', () => {
    render(<App />);
    navFn();
    draw(x => 0.5 * x);
    // 修复前：写着“每扫过一个画布宽，高度变化 0.50”，实际是 1.00
    expect(statePanel()).toMatch(/每扫过一个画布宽，高度变化 1\.\d\d/);
  });

  it('正弦：周期按画布宽计＝周期单位值的一半', () => {
    render(<App />);
    navFn();
    draw(x => 0.4 * Math.sin(2 * Math.PI * x / 2));        // 周期 2 个横轴单位 = 1 个画布宽
    expect(statePanel()).toMatch(/周期 1\.\d\d 个画布宽/);
  });
});

describe('数学 · 函数绘图（撤销与对比）', () => {
  it('撤销灵犀的示范不会抹掉学生自己的识别结果', () => {
    render(<App />);
    navFn();
    draw(x => 0.5 * x);
    expect(statePanel()).toContain('直线');
    drawAgent(x => 0.4 * Math.sin(2 * Math.PI * x / 2));
    expect(statePanel()).toContain('正弦');
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(notice()).toContain('已擦掉灵犀的示范笔迹');
    expect(statePanel()).toContain('直线');                // 修复前：学生自己那一笔的识别结果也被清空
    expect(statePanel()).not.toContain('正弦');
  });

  it('任务 C：同一形状画两遍不算一次对比', () => {
    render(<App />);
    navFn();
    fireEvent.click(screen.getByRole('button', { name: /任务 C/ }));
    draw(x => 0.5 * x + 0.1);
    draw(x => 0.5 * x + 0.1);
    expect(notice()).toContain('几乎是同一个形状');
    expect(section().textContent).not.toContain('对比2'); // 同一形状不入对比
    fireEvent.change(screen.getByLabelText('函数观察解释'), { target: { value: '形状相同，没有差异。' } });
    expect(submit().disabled).toBe(true);                 // 一笔凑不成对比
    draw(x => 0.4 * Math.sin(2 * Math.PI * x / 2));
    expect(section().textContent).toContain('✓ 两笔已就绪');
    expect(submit().disabled).toBe(false);
  });
});
