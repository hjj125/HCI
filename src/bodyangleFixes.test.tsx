// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

// 用可控的假手部输入替代摄像头：测试直接驱动 useHandInput 的采样回调。
const hand = vi.hoisted(() => ({ emit: null as null | ((sample: unknown) => void) }));
vi.mock('./core/useHandInput', () => ({
  useHandInput: (callback: (sample: unknown) => void) => {
    hand.emit = callback;
    return {
      video: { current: null }, start: vi.fn(), stop: vi.fn(), cancel: vi.fn(),
      status: '测试手势输入', enabled: true, loading: false, cursor: null,
    };
  },
}));
const voice = vi.hoisted(() => ({ cb: null as null | ((cmd: unknown, text?: string) => unknown) }));
vi.mock('./core/useVoiceInput', () => ({
  useVoiceInput: (cb: (cmd: unknown, text?: string) => unknown) => {
    voice.cb = cb;
    return { supported: true, enabled: true, status: '测试语音', lastHeard: '', start: vi.fn(), stop: vi.fn(), pauseFor: vi.fn() };
  },
}));
import App from './App';
import { TARGETS } from './scenes/bodyangle/AngleScene';

/** 量角器刻度盘上写过的文字（只记录刻度盘这一块画布）。 */
const discTexts: string[] = [];
const navAngle = () => fireEvent.click(screen.getByRole('button', { name: /∠\s*身体量角器/ }));
const notice = () => document.querySelector('div[role="status"].help')?.textContent ?? '';
const section = () => screen.getByRole('heading', { name: '身体量角器' }).closest('section') as HTMLElement;
const mainPanel = () => (section().querySelector('.panel.prediction') as HTMLElement).textContent ?? '';
const submit = () => section().querySelector<HTMLButtonElement>('.panel.hint button.primary')!;
const say = (text: string) => act(() => { voice.cb!(null, text); });
const setAngle = (deg: number) => fireEvent.change(screen.getByLabelText('鼠标调角'), { target: { value: String(deg) } });
const explain = (text: string) => fireEvent.change(screen.getByLabelText('角度观察解释'), { target: { value: text } });
/** 单手关键点：拇指掌根(2) 为顶点，拇指尖(4) 与食指尖(8) 张成 deg 度（其余点堆在掌根）。 */
const handPose = (deg: number) => {
  const rad = (deg * Math.PI) / 180, cx = 0.5, cy = 0.5, r = 0.2;
  const at = (sign: number) => ({ x: cx + Math.sin((rad / 2) * sign) * r, y: cy - Math.cos((rad / 2) * sign) * r });
  return Array.from({ length: 21 }, (_, i) => (i === 4 ? at(-1) : i === 8 ? at(1) : { x: cx, y: cy }));
};
const sample = (s: Record<string, unknown>) => act(() => { hand.emit!({ x: 0.5, y: 0.5, pinching: false, ...s }); });

beforeEach(() => {
  discTexts.length = 0;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, type: string) {
    if (type !== '2d') return null;
    const disc = this.getAttribute('aria-label') === '量角器刻度盘';
    return new Proxy({}, {
      get: (_t, key) => (...args: unknown[]) => { if (disc && key === 'fillText') discTexts.push(String(args[0])); },
      set: () => true,
    }) as never;
  });
  const originalError = console.error;
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    if (String(args.join(' ')).includes('THREE.WebGLRenderer')) return;
    originalError(...args);
  });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ features: [] }) })));
  // 捏合开始时平台会查指针下方是不是按钮（jsdom 没有这个 API）。
  (document as { elementFromPoint?: unknown }).elementFromPoint = vi.fn(() => null);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); hand.emit = null; voice.cb = null; });

describe('数学 · 身体量角器（任务 A 不泄题）', () => {
  it('预测前题面与刻度盘都不出现度数；提交预测后才标出刻度数字', () => {
    render(<App />);
    navAngle();
    discTexts.length = 0;                                   // 只看切到任务 A 之后的绘制
    fireEvent.click(screen.getByRole('button', { name: /任务 A/ }));
    const card = section().querySelector('.task-card')?.textContent ?? '';
    expect(card).toContain('目标角');
    expect(card).not.toMatch(/\d+°/);                       // 修复前：题面直接写着“有一个 90° 的目标角”
    expect(discTexts.filter(t => /^(0|45|90|135|180)$/.test(t))).toEqual([]);   // 修复前：刻度数字一直在
    fireEvent.click(within(section()).getByRole('button', { name: '直角' }));    // TARGETS[0] = 90
    fireEvent.click(screen.getByRole('button', { name: '提交预测' }));
    expect(discTexts).toContain('90');
    expect(mainPanel()).toContain(`目标角是 ${TARGETS[0]}°`);
  });

  it('换一题后可以继续作答与提交，“任务已完成”不再卡住后续题目', () => {
    render(<App />);
    navAngle();
    fireEvent.click(screen.getByRole('button', { name: /任务 A/ }));
    fireEvent.click(within(section()).getByRole('button', { name: '直角' }));
    fireEvent.click(screen.getByRole('button', { name: '提交预测' }));
    explain('两条边互相垂直。');
    fireEvent.click(submit());
    expect(submit().textContent).toBe('任务已完成 ✓');
    fireEvent.click(screen.getByRole('button', { name: '换一题' }));
    // 修复前：下一题的按钮仍是禁用的“任务已完成 ✓”
    expect(submit().textContent).toBe('提交观察解释');
    expect((screen.getByLabelText('角度观察解释') as HTMLTextAreaElement).value).toBe('');
    expect((within(section()).getByRole('button', { name: '锐角' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('数学 · 身体量角器（没有摄像头也能完成任务 B/C）', () => {
  it('任务 B：鼠标调角 → 锁定 → 判题 → 提交；可换目标', () => {
    render(<App />);
    navAngle();
    fireEvent.click(screen.getByRole('button', { name: /任务 B/ }));
    expect(mainPanel()).toContain('拼出 60°');
    // 修复前：读数只来自摄像头手势，点“锁定读数”只会得到“还没有读数——先让双手入镜”
    setAngle(60);
    fireEvent.click(screen.getByRole('button', { name: '锁定读数' }));
    expect(notice()).toBe('已锁定读数：60.0°');
    expect(mainPanel()).toContain('✓ 达成！锁定读数 60.0°');
    explain('前臂互相垂直是 90°，60° 比它更收拢。');
    expect(submit().disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '换一个目标' }));   // 修复前：目标永远是第一个
    expect(mainPanel()).toContain('拼出 90°');
    expect(screen.getByRole('button', { name: '锁定读数' })).toBeTruthy();
    expect(submit().disabled).toBe(true);
  });

  it('任务 B：偏离目标时如实提示差多少；语音“锁定”播报的是锁定结果', () => {
    render(<App />);
    navAngle();
    fireEvent.click(screen.getByRole('button', { name: /任务 B/ }));
    setAngle(75);
    say('锁定读数');
    expect(notice()).toBe('已锁定读数：75.0°');              // 修复前：被“语音 · 尝试锁定读数”盖掉
    expect(mainPanel()).toContain('还差 15.0°');
  });

  it('任务 C：每次记录后自动解锁——不能把同一次锁定连点三下凑满 180°', () => {
    render(<App />);
    navAngle();
    fireEvent.click(screen.getByRole('button', { name: /任务 C/ }));
    const recordBtn = () => within(section()).getByRole('button', { name: /^记录第 \d 个角$/ }) as HTMLButtonElement;
    expect(recordBtn().disabled).toBe(true);
    setAngle(60);
    fireEvent.click(screen.getByRole('button', { name: '锁定读数' }));
    fireEvent.click(recordBtn());
    expect(notice()).toContain('已记录第 1 个角：60.0°');
    // 修复前：锁定还在，记录键照常可点，同一次锁定点三下 = 180° “达成”
    expect(recordBtn().textContent).toBe('记录第 2 个角');
    expect(recordBtn().disabled).toBe(true);
    expect(screen.getByRole('button', { name: '锁定读数' })).toBeTruthy();  // 已自动解锁
    for (const n of [2, 3]) {
      fireEvent.click(screen.getByRole('button', { name: '锁定读数' }));
      fireEvent.click(recordBtn());
    }
    expect(mainPanel()).toContain('三内角之和 = 180.0°');
    expect(mainPanel()).toContain('偏差在容差内');
  });
});

describe('数学 · 身体量角器（手势读数）', () => {
  it('手离开画面后读数作废，不再把最后一帧当成实时读数', () => {
    render(<App />);
    navAngle();
    fireEvent.click(screen.getByRole('button', { name: '虎口角' }));
    for (let i = 0; i < 12; i++) sample({ phase: 'update', landmarks: [handPose(45)] });
    expect(mainPanel()).toContain('实时读数 45.0°（锐角）');
    sample({ phase: 'cancel' });
    expect(mainPanel()).toContain('等待手部入镜');           // 修复前：45.0° 一直挂着
  });

  it('虎口角模式下捏合锁定的是捏合前的角度，不是被捏合动作合拢的小角', () => {
    render(<App />);
    navAngle();
    fireEvent.click(screen.getByRole('button', { name: '虎口角' }));
    for (let i = 0; i < 16; i++) sample({ phase: 'update', landmarks: [handPose(45)] });
    sample({ phase: 'start', pinching: true, landmarks: [handPose(6)] });
    for (let i = 0; i < 3; i++) sample({ phase: 'update', pinching: true, landmarks: [handPose(5)] });   // 合拢中的几帧
    sample({ phase: 'end', landmarks: [handPose(5)] });
    expect(notice()).toBe('已锁定读数：45.0°');             // 修复前：锁到约 5°，还提示“手还在动”
    expect(screen.getByRole('button', { name: '解锁读数' })).toBeTruthy();
  });
});
