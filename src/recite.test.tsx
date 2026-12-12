// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import App from './App';
import { POEMS, poemText } from './scenes/recite/poems';

beforeEach(() => {
  const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) =>
    type === '2d' ? ctx : null) as never);
  const originalError = console.error;
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    if (String(args.join(' ')).includes('THREE.WebGLRenderer')) return;
    originalError(...args);
  });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ features: [] }) })));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const navRecite = () => fireEvent.click(screen.getByRole('button', { name: /文\s*背诵镜/ }));
const sceneSection = () => screen.getByRole('heading', { name: '古诗词背诵镜' }).closest('section') as HTMLElement;

describe('语文 · 古诗词背诵镜场景', () => {
  it('场景接入：任务页签、篇目选择与原文显示', () => {
    render(<App />);
    navRecite();
    expect(screen.getByRole('heading', { name: '古诗词背诵镜' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '演示模式' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '任务 A · 听写接句' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '任务 B · 全文背诵' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '任务 C · 错字对比' })).toBeTruthy();
    expect(screen.getByLabelText('选择篇目')).toBeTruthy();
    expect(screen.getByRole('button', { name: '显示原文' })).toBeTruthy();
    expect(screen.queryByText(/床前明月光/)).toBeNull();   // 原文默认隐藏
    fireEvent.click(screen.getByRole('button', { name: '显示原文' }));
    expect(screen.getByText(poemText(POEMS[0]))).toBeTruthy();
  });

  it('任务 B：一句都没识别到时不编造 0% 成绩，而是如实说明没采集到语音', () => {
    render(<App />);
    navRecite();
    fireEvent.click(screen.getByRole('button', { name: /任务 B/ }));
    const submit = screen.getByRole('button', { name: /提交观察解释/ }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    fireEvent.click(screen.getByRole('button', { name: '开始背诵' }));
    now.mockReturnValue(1_002_000);                       // 双击保护窗口 500ms
    fireEvent.click(screen.getByRole('button', { name: '结束背诵' }));
    // 修复前：空转写给出“完整度 0%——不匹配的字可能同音”，把“麦克风没在工作”说成“背错了”
    expect(document.querySelector('div[role="status"].help')?.textContent).toContain('没有采集到语音');
    expect(screen.queryByText(/未达 90%/)).toBeNull();
    expect(screen.queryByRole('button', { name: /保存本次结果/ })).toBeNull();
    expect((screen.getByRole('button', { name: /提交观察解释/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('任务 A：开始听写出现上句提示；任务 C 未达成前锁定提交', () => {
    render(<App />);
    navRecite();
    fireEvent.click(screen.getByRole('button', { name: /任务 A/ }));
    fireEvent.click(screen.getByRole('button', { name: '开始听写' }));
    expect(within(sceneSection()).getByText(/上句：床前明月光/)).toBeTruthy();
    expect(within(sceneSection()).getByText(/共 2 联/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /任务 C/ }));
    expect((screen.getByRole('button', { name: /提交观察解释/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(sceneSection()).getByText(/已存 0\/2 次/)).toBeTruthy();
  });
});
