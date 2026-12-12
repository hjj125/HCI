// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// 可控的假感知层：手部暴露采样回调与“开启摄像头”探针，语音直接驱动命令回调。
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
// 三维视图换成探针：场景通过 drive ref 驱动视图，测试直接读这份驾驶状态。
const view = vi.hoisted(() => ({ drive: null as null | { current: Record<string, unknown> } }));
vi.mock('./scenes/art/BloomVerseView', async () => {
  const React = await import('react');
  const actual = await vi.importActual<typeof import('./scenes/art/BloomVerseView')>('./scenes/art/BloomVerseView');
  return {
    ...actual,
    BloomVerseView: React.forwardRef((props: { drive: { current: unknown } }, ref) => {
      view.drive = props.drive as never;
      React.useImperativeHandle(ref, () => ({ getBloom: () => 0, snapshot: () => '' }), []);
      return null;
    }),
  };
});
import App from './App';

type Drive = { bloomTarget: number; spinTarget: number; scaleTarget: number; sea: boolean; seaHold: boolean; handCount: number; gesture: string; present: boolean };
const drive = () => view.drive!.current as unknown as Drive;
const notice = () => document.querySelector('div[role="status"].help')?.textContent ?? '';
const say = (text: string) => act(() => { voice.cb!(null, text); });

beforeEach(() => {
  const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) => type === '2d' ? ctx : null) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  (document as { elementFromPoint?: unknown }).elementFromPoint = vi.fn(() => null);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ features: [] }) })));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); hand.emit = null; voice.cb = null; hand.start.mockClear(); view.drive = null; });

/** 进入 BloomVerse 并返回舞台元素（带确定的尺寸，供拖动判定使用）。
 *  开场遮罩在 jsdom 里不拦截合成事件；越过遮罩的路径单独在“开启摄像头”用例里验证。 */
function enter() {
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: /✿\s*手势开花/ }));
  const stage = document.querySelector('.bloom-stage') as HTMLElement;
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
  return stage;
}
const down = (el: Element, x: number) => fireEvent.pointerDown(el, { button: 0, buttons: 1, clientX: x, clientY: 200, pointerId: 3, bubbles: true });
const up = (el: Element, x: number) => fireEvent.pointerUp(el, { button: 0, buttons: 0, clientX: x, clientY: 200, pointerId: 3, bubbles: true });
const handAt = (x: number) => act(() => hand.emit!({ x, y: 0.5, phase: 'update', pinching: false, landmarks: [Array.from({ length: 21 }, () => ({ x: 1 - x, y: 0.5 }))] }));

describe('美术 · BloomVerse（舞台输入、手势丢失与语音）', () => {
  it('点面板按钮不算舞台操作：换花种不会让花开合', () => {
    const stage = enter();
    const lotus = within(stage).getByRole('button', { name: '莲花' });
    down(lotus, 100);
    up(lotus, 100);
    fireEvent.click(lotus);
    expect(drive().bloomTarget).toBe(0);                                   // 修复前：pointerdown 冒泡到舞台 → 开花
    expect(lotus.className).toContain('selected');
  });

  it('鼠标：单击切换绽放；悬停与拖动旋转互不干扰（拖动不顺带开合）', () => {
    const stage = enter();
    fireEvent.pointerMove(stage, { buttons: 0, clientX: 320, clientY: 220, pointerId: 3 });
    expect(drive().spinTarget).toBe(0);                                    // 修复前：悬停移动即产生旋转
    down(stage, 300); up(stage, 300);
    expect(drive().bloomTarget).toBe(1);
    down(stage, 300);
    fireEvent.pointerMove(stage, { buttons: 1, clientX: 420, clientY: 260, pointerId: 3 });
    up(stage, 420);
    expect(drive().bloomTarget).toBe(1);                                   // 拖动只旋转，绽放度不变
    expect(Math.abs(drive().spinTarget)).toBeGreaterThan(0.3);
    down(stage, 300); up(stage, 300);
    expect(drive().bloomTarget).toBeLessThan(0.1);                         // 再单击 → 收拢
  });

  it('手势追踪丢失后进入“空闲呼吸”：手数归零，而不是冻在丢手前的最后一帧', async () => {
    enter();
    handAt(0.4);
    expect(drive().handCount).toBe(1);
    expect(drive().present).toBe(true);
    act(() => hand.emit!({ x: 0, y: 0, phase: 'cancel', pinching: false }));
    await waitFor(() => expect(drive().gesture).toBe('idle'), { timeout: 3000 });
    expect(drive().handCount).toBe(0);
    expect(drive().present).toBe(false);
  });

  it('语音：色盘全名优先于花名，花种可用简称；花海被语音锁定后不因丢手收起', async () => {
    const stage = enter();
    say('鎏金玫瑰');
    expect(stage.querySelector('.bloom-dot[aria-label="鎏金玫瑰"]')?.className).toContain('selected');   // 修复前：被当成花种“玫瑰”
    expect(notice()).toContain('切换到鎏金玫瑰');
    say('玫瑰');                                                            // 单说花名 → 花种
    expect(notice()).toContain('切换到玫瑰');
    expect(notice()).not.toContain('鎏金');
    say('幻想');
    expect(within(stage).getByRole('button', { name: '幻想之花' }).className).toContain('selected');
    say('花海');
    expect(drive().sea).toBe(true);
    handAt(0.4);
    act(() => hand.emit!({ x: 0, y: 0, phase: 'cancel', pinching: false }));
    await waitFor(() => expect(drive().gesture).toBe('idle'), { timeout: 3000 });
    expect(drive().sea).toBe(true);
  });

  it('开场邀请的“开启摄像头”直接走平台开关（不再去找一个不存在的按钮）', () => {
    vi.useFakeTimers();                                                    // 开场 3.4 秒后才出现邀请按钮
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /✿\s*手势开花/ }));
    act(() => vi.advanceTimersByTime(4000));
    fireEvent.click(screen.getByRole('button', { name: '开启摄像头' }));
    expect(hand.start).toHaveBeenCalledTimes(1);
    expect(notice()).toContain('正在请求摄像头');
  });
});
