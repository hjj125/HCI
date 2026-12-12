// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// 可控的假感知层：手部输入常开（模拟摄像头已开启），姿态推理只记录“是否被要求推理”，
// 语音只暴露命令回调——三者都不依赖真实摄像头 / 麦克风。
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
const pose = vi.hoisted(() => ({ active: null as boolean | null }));
vi.mock('./core/usePoseInput', () => ({
  usePoseInput: (_video: unknown, _enabled: boolean, active: boolean) => {
    pose.active = active;
    return { status: '测试姿态输入', loading: false };
  },
}));
const voice = vi.hoisted(() => ({
  cb: null as null | ((cmd: unknown, text?: string) => unknown),
  start: vi.fn(),
}));
vi.mock('./core/useVoiceInput', () => ({
  useVoiceInput: (cb: (cmd: unknown, text?: string) => unknown) => {
    voice.cb = cb;
    return { supported: true, enabled: false, status: '测试语音', lastHeard: '', start: voice.start, stop: vi.fn(), pauseFor: vi.fn() };
  },
}));
import App from './App';

const nav = (label: RegExp) => fireEvent.click(screen.getByRole('button', { name: label }));
const notice = () => document.querySelector('div[role="status"].help')?.textContent ?? '';
const transcript = () => document.querySelector('section:not([hidden]) p[style*="min-height"]')?.textContent ?? '';

beforeEach(() => {
  const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) =>
    type === '2d' ? ctx : null) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  (document as { elementFromPoint?: unknown }).elementFromPoint = vi.fn(() => null);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ features: [] }) })));
  voice.start.mockClear();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); hand.emit = null; voice.cb = null; pose.active = null; });

describe('平台感知门控 · 姿态推理', () => {
  it('摄像头开启时，只有生物实验激活才要求姿态推理（其他场景零开销）', () => {
    render(<App />);
    expect(pose.active).toBe(false);                 // 首页：场景常驻挂载已登记过姿态策略，但不该推理
    nav(/⦾\s*运动系统/);
    expect(pose.active).toBe(true);
    nav(/⬡\s*力与运动/);
    expect(pose.active).toBe(false);
    nav(/⦾\s*运动系统/);
    expect(pose.active).toBe(true);
  });
});

describe('平台语音路由 · 场景级短语优先于全局规则', () => {
  it('“搭一个水分子”交给分子场景的灵犀演示，不被全局词“分子”劫持成切换视图', async () => {
    render(<App />);
    nav(/⚛\s*分子搭建/);
    fireEvent.click(screen.getByRole('button', { name: '打开灵犀智能体面板' }));
    // 全局规则对这句话的匹配结果就是“切换到分子搭建”——修复前它会直接吞掉这句话。
    act(() => voice.cb!({ intent: 'switch', value: 'chem-molecule' }, '搭一个水分子'));
    // 语音直通演示走灵犀的统一通道：进入“演示中”，招呼语出现在灵犀气泡（而不是被“画布已清空”顶掉的通知）。
    expect(document.querySelector('.agent-chip')?.textContent).toBe('演示中');
    await waitFor(() => expect(document.querySelector('.agent-bubble')?.textContent).toContain('看灵犀搭一个水分子'));
    // 再次请求：演示进行中不叠第二场（两场会互相删原子）。
    act(() => voice.cb!({ intent: 'switch', value: 'chem-molecule' }, '演示甲烷'));
    expect(notice()).toContain('正在演示');
  });

  it('背诵聆听时，含全局命令词的转写归入背诵内容，而不是被执行成命令', () => {
    render(<App />);
    nav(/文\s*背诵镜/);
    fireEvent.click(screen.getByRole('button', { name: '开始背诵' }));
    expect(voice.start).toHaveBeenCalled();          // 点“开始背诵”即自动开启语音识别
    const line = '开始背诵静夜思';                    // 同时含全局词“开始”与“背诵”
    act(() => voice.cb!({ intent: 'switch', value: 'chinese-recite' }, line));
    expect(transcript()).toBe(line);
    expect(notice()).not.toContain('已切换到');
  });

  it('任何场景都能用“关闭语音”关麦；场景未认领的句子仍执行全局命令', () => {
    render(<App />);
    nav(/文\s*背诵镜/);
    fireEvent.click(screen.getByRole('button', { name: '开始背诵' }));
    act(() => voice.cb!({ intent: 'voice-off' }, '关闭语音'));
    expect(notice()).toContain('语音命令已关闭');
    expect(transcript()).not.toContain('关闭语音');
    nav(/▤\s*课件/);
    act(() => voice.cb!({ intent: 'next' }, '下一页'));
    expect(screen.getByText(/课堂模式 · 2 \/ 3/)).toBeTruthy();
    act(() => voice.cb!({ intent: 'switch', value: 'whiteboard' }, '白板'));
    expect(notice()).toContain('已切换到白板');
    act(() => voice.cb!(null, '随便说说'));
    expect(notice()).toContain('语音未识别命令');
  });
});
