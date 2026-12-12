// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

// 可控的假语音：直接驱动命令回调（场景语音策略在聆听时接收原文）。
const voice = vi.hoisted(() => ({ cb: null as null | ((cmd: unknown, text?: string) => unknown) }));
vi.mock('./core/useVoiceInput', () => ({
  useVoiceInput: (cb: (cmd: unknown, text?: string) => unknown) => {
    voice.cb = cb;
    return { supported: true, enabled: true, status: '测试语音', lastHeard: '', start: vi.fn(), stop: vi.fn(), pauseFor: vi.fn() };
  },
}));
import App from './App';
import { POEMS, poemText } from './scenes/recite/poems';

const navRecite = () => fireEvent.click(screen.getByRole('button', { name: /文\s*背诵镜/ }));
const notice = () => document.querySelector('div[role="status"].help')?.textContent ?? '';
const section = () => screen.getByRole('heading', { name: '古诗词背诵镜' }).closest('section') as HTMLElement;
const say = (text: string) => act(() => { voice.cb!(null, text); });
const submit = () => section().querySelector<HTMLButtonElement>('.panel.hint button.primary')!;
/** 背一遍（把原文喂给识别）并结束，返回“保存本次结果”按钮。 */
const reciteOnce = (now: { t: number }, text: string) => {
  fireEvent.click(screen.getByRole('button', { name: '开始背诵' }));
  say(text);
  now.t += 2000;
  fireEvent.click(screen.getByRole('button', { name: '结束背诵' }));
  return within(section()).getByRole('button', { name: /保存本次结果/ }) as HTMLButtonElement;
};

beforeEach(() => {
  const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) => (type === '2d' ? ctx : null)) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ features: [] }) })));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); voice.cb = null; });

describe('语文 · 背诵镜（错字对比的正确口径）', () => {
  it('两轮都是同一个字出问题（先听错、后漏读）时不会误报“已改正”', () => {
    const now = { t: 1_000_000 };
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now.t);
    render(<App />);
    navRecite();
    fireEvent.click(screen.getByRole('button', { name: /任务 C/ }));
    const full = poemText(POEMS[0]);                       // 静夜思
    // 第一轮：把「霜」听成「双」；第二轮：直接漏掉「霜」
    const first = reciteOnce(now, full.replace('霜', '双'));
    fireEvent.click(first);
    const second = reciteOnce(now, full.replace('霜', ''));
    fireEvent.click(second);
    expect(notice()).toContain('已保存本次结果');
    // 修复前：第一次的问题字键是「双」、第二次是「霜」，于是判成“新出现：霜；已改正：双”
    const text = section().textContent ?? '';
    expect(text).toContain('新出现的错字：无');
    expect(text).toContain('已改正：无');
    spy.mockRestore();
  });

  it('同一次背诵不能存两遍（双击不等于背了两次）', () => {
    const now = { t: 1_000_000 };
    vi.spyOn(Date, 'now').mockImplementation(() => now.t);
    render(<App />);
    navRecite();
    fireEvent.click(screen.getByRole('button', { name: /任务 C/ }));
    const save = reciteOnce(now, poemText(POEMS[0]).replace('霜', '双'));
    fireEvent.click(save);
    expect(within(section()).getByText(/已存 1\/2 次/)).toBeTruthy();
    const again = within(section()).getByRole('button', { name: /保存本次结果/ }) as HTMLButtonElement;
    expect(again.disabled).toBe(true);                     // 修复前：同一次结果可以再存一次，直接凑成“两次”
    fireEvent.click(again);
    expect(within(section()).getByText(/已存 1\/2 次/)).toBeTruthy();
    expect((submit() as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('语文 · 背诵镜（重置 / 换篇目 / 离开场景）', () => {
  it('重置任务会清空错字本，任务 C 可以再做一遍', () => {
    const now = { t: 1_000_000 };
    vi.spyOn(Date, 'now').mockImplementation(() => now.t);
    render(<App />);
    navRecite();
    fireEvent.click(screen.getByRole('button', { name: /任务 C/ }));
    fireEvent.click(reciteOnce(now, poemText(POEMS[0])));
    fireEvent.click(screen.getByRole('button', { name: '重置任务' }));
    expect(within(section()).getByText(/已存 0\/2 次/)).toBeTruthy();   // 修复前：错字本永远不清，重新来过也无处保存
  });

  it('换篇目会清掉上一篇的听写作答与错字本', async () => {
    render(<App />);
    navRecite();
    fireEvent.click(screen.getByRole('button', { name: /任务 A/ }));
    fireEvent.click(screen.getByRole('button', { name: '开始听写' }));
    await act(async () => { await new Promise(r => setTimeout(r, 550)); });   // 等“上句”播报完进入等待
    say(POEMS[0].sentences[1]);                            // 接下句 → 1 联已作答
    expect(section().textContent).toContain('✓');
    fireEvent.change(screen.getByLabelText('选择篇目'), { target: { value: '1' } });
    // 修复前：换篇目后上一篇的对勾还在，可能把没背过的篇目凑成“达成”
    expect(section().textContent).not.toContain('1/2 联通过');
    expect(section().textContent).toContain(`共 ${Math.floor(POEMS[1].sentences.length / 2)} 联`);
  });

  it('切到别的场景就结束聆听，回来不再处于“请接下句”状态', () => {
    render(<App />);
    navRecite();
    fireEvent.click(screen.getByRole('button', { name: /任务 A/ }));
    fireEvent.click(screen.getByRole('button', { name: '开始听写' }));
    expect(section().textContent).toContain('上句：');
    fireEvent.click(screen.getByRole('button', { name: /✎\s*白板/ }));
    fireEvent.click(screen.getByRole('button', { name: /文\s*背诵镜/ }));
    // 修复前：listening 一直是 true，回来仍写着“请接下句……”，在别的场景说的话也会被当成答案
    expect(section().textContent).toContain('点“开始听写”。');
    expect(section().textContent).not.toContain('请接下句');
  });
});
