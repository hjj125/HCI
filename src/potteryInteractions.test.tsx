// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// 可控的假感知层（与 platformPerception.test.tsx 同一接法）：语音直接驱动命令回调，手部只暴露采样回调。
const hand = vi.hoisted(() => ({ emit: null as null | ((sample: unknown) => void), start: vi.fn() }));
vi.mock('./core/useHandInput', () => ({
  useHandInput: (callback: (sample: unknown) => void) => {
    hand.emit = callback;
    return {
      video: { current: null }, start: hand.start, stop: vi.fn(), cancel: vi.fn(),
      status: '测试手势输入', enabled: false, loading: false, cursor: null,
    };
  },
}));
const voice = vi.hoisted(() => ({ cb: null as null | ((cmd: unknown, text?: string) => unknown) }));
vi.mock('./core/useVoiceInput', () => ({
  useVoiceInput: (cb: (cmd: unknown, text?: string) => unknown) => {
    voice.cb = cb;
    return { supported: true, enabled: false, status: '测试语音', lastHeard: '', start: vi.fn(), stop: vi.fn(), pauseFor: vi.fn() };
  },
}));
// 三维视图换成可编程的命中结果：彩绘输入的判定只取决于 pick 给不给泥面命中。
const view = vi.hoisted(() => ({
  hit: null as null | { u: number; v: number; py: number; dirSign: 1 | -1; onClay: boolean },
}));
vi.mock('./scenes/art/PotteryView', async () => {
  const React = await import('react');
  return {
    PotteryView: React.forwardRef((_props: unknown, ref: unknown) => {
      React.useImperativeHandle(ref as never, () => ({
        zoom: () => { /* 测试无关 */ }, pick: () => view.hit, snapshot: () => '', exportGLB: async () => new Blob(),
      }), []);
      return null;
    }),
  };
});
import App from './App';

/** 彩绘画布（1024 宽）上的落笔与收笔计数；其余画布（轮廓编辑器等）给空操作上下文。 */
const paint = { fills: 0, reads: 0 };
const notice = () => document.querySelector('div[role="status"].help')?.textContent ?? '';
const section = () => screen.getByRole('heading', { name: '陶艺工坊' }).closest('section') as HTMLElement;
const host = () => section().querySelector('.geo-host') as HTMLElement;
const say = (text: string) => act(() => { voice.cb!(null, text); });
const onClay = { u: 0.3, v: 0.5, py: 0.5, dirSign: 1 as const, onClay: true };

beforeEach(() => {
  paint.fills = 0; paint.reads = 0; view.hit = onClay;
  const clay = {
    fillStyle: '', fillRect() {}, beginPath() {}, arc() {},
    fill() { paint.fills++; },
    getImageData() { paint.reads++; return { data: new Uint8ClampedArray([247, 241, 231, 255]) }; },
  };
  const idle = new Proxy({}, { get: () => () => undefined, set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, type: string) {
    return (type === '2d' ? (this.width === 1024 ? clay : idle) : null) as never;
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  (document as { elementFromPoint?: unknown }).elementFromPoint = vi.fn(() => null);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ features: [] }) })));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); hand.emit = null; voice.cb = null; hand.start.mockClear(); });

const navPottery = () => fireEvent.click(screen.getByRole('button', { name: /∪\s*陶艺工坊/ }));
const move = (x: number, buttons: number) =>
  fireEvent.pointerMove(host(), { button: -1, buttons, clientX: x, clientY: 200, pointerId: 7 });

describe('美术 · 陶艺工坊（彩绘输入、造型目标与语音）', () => {
  it('彩绘：必须按住左键才落笔——悬停不留笔迹，拖出画面后松键不再续画', () => {
    render(<App />);
    navPottery();
    fireEvent.click(screen.getByRole('button', { name: '彩绘' }));
    const base = paint.fills;                     // 素坯的陶土颗粒在挂载时画过一次，之后只统计增量
    const fills = () => paint.fills - base;
    move(120, 0);
    expect(fills()).toBe(0);
    fireEvent.pointerDown(host(), { button: 0, buttons: 1, clientX: 120, clientY: 200, pointerId: 7 });
    expect(fills()).toBe(3);                      // 一个釉点 = 接缝两侧各补画一次
    move(160, 1);
    const drawn = fills();
    expect(drawn).toBeGreaterThan(3);             // 按住拖动 → 沿途插值盖章
    fireEvent.pointerUp(host(), { button: 0, buttons: 0, clientX: 160, clientY: 200, pointerId: 7 });
    expect(paint.reads).toBe(1);                  // 收笔即结算覆盖率
    move(240, 0);
    expect(fills()).toBe(drawn);                  // 松键后的移动不再画（修复前会从上一点连出一条线）
    // 手势笔迹在追踪丢失时同样要收尾：覆盖率不能停在下一次落笔才更新
    act(() => hand.emit!({ x: 0.4, y: 0.5, phase: 'start', pinching: true, landmarks: [] }));
    act(() => hand.emit!({ x: 0, y: 0, phase: 'cancel', pinching: false }));
    expect(paint.reads).toBe(2);
  });

  it('任务 B：两个造型目标都能选；切割线高于口沿不落刀', () => {
    render(<App />);
    navPottery();
    fireEvent.click(screen.getByRole('button', { name: /任务 B/ }));
    const group = screen.getByRole('group', { name: '造型目标' });
    expect(within(group).getByRole('button', { name: '高瘦的瓶' }).className).toContain('selected');
    fireEvent.click(within(group).getByRole('button', { name: '宽扁的碗' }));
    expect(within(group).getByRole('button', { name: '宽扁的碗' }).className).toContain('selected');
    expect(within(section()).getByText(/目标：/).textContent).toContain('宽扁的碗');
    // 切割线在口沿（1.00）之上：修复前会凭空补一圈把坯拉高到切割线
    fireEvent.change(screen.getByLabelText('切割高度'), { target: { value: '1.1' } });
    fireEvent.click(screen.getByRole('button', { name: '执行切割' }));
    expect(notice()).toContain('割不到泥');
    expect(within(section()).getByText(/^高度 /).textContent).toBe('高度 1.00');
    fireEvent.change(screen.getByLabelText('切割高度'), { target: { value: '0.7' } });
    fireEvent.click(screen.getByRole('button', { name: '执行切割' }));
    expect(notice()).toContain('已沿高度 0.70 水平切割');
    expect(within(section()).getByText(/^高度 /).textContent).toBe('高度 0.70');
  });

  it('任务 C 的达成条件在画面上：进入任务与“重置任务”都从素坯重新开始', () => {
    render(<App />);
    navPottery();
    fireEvent.click(screen.getByRole('button', { name: '彩绘' }));
    fireEvent.click(screen.getByRole('button', { name: '4重对称' }));
    fireEvent.click(screen.getByRole('button', { name: '青花' }));
    fireEvent.pointerDown(host(), { button: 0, buttons: 1, clientX: 120, clientY: 200, pointerId: 7 });
    fireEvent.pointerUp(host(), { button: 0, buttons: 0, clientX: 120, clientY: 200, pointerId: 7 });
    fireEvent.click(screen.getByRole('button', { name: /任务 C/ }));
    expect(within(section()).getByText(/对称 1 重 · 釉色 0 种/)).toBeTruthy();
    expect((screen.getByRole('button', { name: /提交观察解释/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('陶艺观察解释'), { target: { value: '对称让纹样有秩序感。' } });
    fireEvent.click(screen.getByRole('button', { name: '重置任务' }));
    expect((screen.getByRole('textbox', { name: '陶艺观察解释' }) as HTMLTextAreaElement).value).toBe('');
  });

  it('语音“帮我修坯”走灵犀的演示通道：进入演示中、可被“停下”中止', async () => {
    render(<App />);
    navPottery();
    fireEvent.click(screen.getByRole('button', { name: /任务 B/ }));
    fireEvent.click(screen.getByRole('button', { name: '打开灵犀智能体面板' }));
    say('帮我修坯');
    expect(document.querySelector('.agent-chip')?.textContent).toBe('演示中');
    await waitFor(() => expect(document.querySelector('.agent-bubble')?.textContent).toContain('看灵犀把坯修到目标造型'));
    say('停下');
    expect(document.querySelector('.agent-chip')?.textContent).toBe('待命');
    expect(notice()).toContain('灵犀已停手');
  });

  it('语音“用青花上釉”：同时选中青花并切到彩绘', () => {
    render(<App />);
    navPottery();
    say('用青花上釉');
    expect(within(section()).getByRole('button', { name: '青花' }).className).toContain('selected');
    expect(notice()).toContain('已选青花釉，切换到彩绘');
  });
});
