// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

// 可控的假姿态输入：直接驱动 usePoseInput 的采样回调（姿态只在场景激活时推理）。
const pose = vi.hoisted(() => ({ emit: null as null | ((sample: unknown) => void) }));
vi.mock('./core/usePoseInput', () => ({
  usePoseInput: (_video: unknown, _enabled: boolean, _active: boolean, onSample: (sample: unknown) => void) => {
    pose.emit = onSample;
    return { status: '测试姿态', loading: false };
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
import { A_OPTIONS } from './scenes/biomotion/BioMotionScene';
import { POSE, type PosePoint } from './scenes/biomotion/bioMotion';

const navBio = () => fireEvent.click(screen.getByRole('button', { name: /⦾\s*运动系统/ }));
const notice = () => document.querySelector('div[role="status"].help')?.textContent ?? '';
const section = () => screen.getByRole('heading', { name: '关节与骨骼肌' }).closest('section') as HTMLElement;
const mainPanel = () => (section().querySelector('.panel.prediction') as HTMLElement).textContent ?? '';
const toolbar = () => section().querySelector('.toolbar') as HTMLElement;
const say = (text: string) => act(() => { voice.cb!(null, text); });

/** 造一具上半身骨架：肘关节夹角为 deg（肩、肘、腕三点确定一个角），其余关键点可见即可。 */
const poseAt = (deg: number): PosePoint[] => {
  const pts: PosePoint[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0.95 }));
  const rad = (deg * Math.PI) / 180, r = 0.12;
  const elbow = { x: 0.5, y: 0.55 };
  // 以肘为顶点：腕沿一条臂方向，肩沿另一条臂方向，夹角 = deg。
  pts[POSE.LEFT_ELBOW] = { ...elbow, visibility: 0.95 };
  pts[POSE.LEFT_WRIST] = { x: elbow.x + r, y: elbow.y, visibility: 0.95 };
  pts[POSE.LEFT_SHOULDER] = { x: elbow.x + r * Math.cos(rad), y: elbow.y - r * Math.sin(rad), visibility: 0.95 };
  // 右臂摆成更大的角，保证“弯得更多的那条手臂”是左臂（bestElbowAngle 取更弯的一侧）。
  pts[POSE.RIGHT_ELBOW] = { x: 0.8, y: 0.55, visibility: 0.05 };   // 右臂不可见
  return pts;
};
const sample = (deg: number) => act(() => { pose.emit!({ landmarks: poseAt(deg) }); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) => (type === '2d' ? ctx : null)) as never);
  (document as { elementFromPoint?: unknown }).elementFromPoint = vi.fn(() => null);
  const originalError = console.error;
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    if (String(args.join(' ')).includes('THREE.WebGLRenderer')) return;
    originalError(...args);
  });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ features: [] }) })));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); pose.emit = null; voice.cb = null; });

describe('生物 · 运动系统（读数与任务流程）', () => {
  it('人离开画面后读数作废，不再把最后一帧当成实时读数', () => {
    render(<App />);
    navBio();
    sample(45);
    expect(mainPanel()).toContain('肘关节 45.0°');
    act(() => { vi.advanceTimersByTime(700); });          // 追踪断流：姿态回调不再来
    expect(mainPanel()).toContain('等待入镜');            // 修复前：45.0° 一直挂着，像还在实时测量
    sample(120);
    expect(mainPanel()).toContain('肘关节 120.0°');
  });

  it('任务 A：答错后可以“再答一次”，不必重置整个任务', () => {
    render(<App />);
    navBio();
    fireEvent.click(screen.getByRole('button', { name: /任务 A/ }));
    const wrong = within(section()).getByRole('button', { name: A_OPTIONS[1] });
    fireEvent.click(wrong);
    fireEvent.click(screen.getByRole('button', { name: '提交预测' }));
    expect(mainPanel()).toContain('✗ 正确答案是');
    // 修复前：四个选项与提交键全禁用，解释框却还在邀请输入，唯一出路是“重置任务”（连解释一起清掉）
    const again = within(section()).getByRole('button', { name: '再答一次' });
    fireEvent.click(again);
    expect((within(section()).getByRole('button', { name: A_OPTIONS[0] }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(within(section()).getByRole('button', { name: A_OPTIONS[0] }));
    fireEvent.click(screen.getByRole('button', { name: '提交预测' }));
    expect(mainPanel()).toContain('✓ 正确！');
  });

  it('任务 C：半屈（100°–160°）不能存成快照，并说明怎么改；屈/伸两态才达成', () => {
    render(<App />);
    navBio();
    fireEvent.click(screen.getByRole('button', { name: /任务 C/ }));
    sample(130);
    fireEvent.click(screen.getByRole('button', { name: '锁定读数' }));
    const save = () => within(toolbar()).getByRole('button', { name: '保存当前状态快照' }) as HTMLButtonElement;
    // 修复前：半屈也能存，存满 2 个后按钮禁用、判题永远不达成，也没有删除入口——任务卡死
    expect(save().disabled).toBe(true);
    expect(toolbar().textContent).toContain('半屈（100°–160°）不计入对比');
    fireEvent.click(screen.getByRole('button', { name: '解锁读数' }));
    sample(60);
    fireEvent.click(screen.getByRole('button', { name: '锁定读数' }));
    fireEvent.click(save());
    expect(mainPanel()).toContain('屈肘（60°）');
    fireEvent.click(screen.getByRole('button', { name: '解锁读数' }));
    sample(175);
    fireEvent.click(screen.getByRole('button', { name: '锁定读数' }));
    fireEvent.click(save());
    expect(mainPanel()).toContain('屈/伸两态已就绪');
  });

  it('没有摄像头时面板里就能开摄像头；锁定/读数语音仍然可用', () => {
    render(<App />);
    navBio();
    expect(within(toolbar()).getByRole('button', { name: '开启摄像头' })).toBeTruthy();
    sample(100);
    say('读数');
    expect(notice().length).toBeGreaterThan(0);
  });
});
