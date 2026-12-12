// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

// 可控的假语音：直接驱动命令回调（场景级语音策略在激活场景上解释原文）。
const voice = vi.hoisted(() => ({ cb: null as null | ((cmd: unknown, text?: string) => unknown) }));
vi.mock('./core/useVoiceInput', () => ({
  useVoiceInput: (cb: (cmd: unknown, text?: string) => unknown) => {
    voice.cb = cb;
    return { supported: true, enabled: true, status: '测试语音', lastHeard: '', start: vi.fn(), stop: vi.fn(), pauseFor: vi.fn() };
  },
}));
import App from './App';
import { bus, type InteractionEvent } from './core/interaction';

const navMol = () => fireEvent.click(screen.getByRole('button', { name: /⚛\s*分子搭建/ }));
const notice = () => document.querySelector('div[role="status"].help')?.textContent ?? '';
/** 分子画布的语义操作事件（灵犀靠它感知学生插手）。 */
const ops = (seen: InteractionEvent[]) => seen.filter(e => e.scene === 'chem-molecule' && e.intent === 'point').map(e => `${e.source}:${e.value}`);
const say = (text: string, cmd: unknown = null) => act(() => { voice.cb!(cmd, text); });

beforeEach(() => {
  const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) =>
    type === '2d' ? ctx : null) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ features: [] }) })));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); voice.cb = null; });

describe('化学 · 分子搭建场景（画布事件与语音）', () => {
  it('画布操作发语义事件供灵犀感知；空画布上的清空不算操作', () => {
    render(<App />);
    navMol();
    const seen: InteractionEvent[] = [];
    const off = bus.subscribe(e => seen.push(e));
    fireEvent.click(screen.getByRole('button', { name: '添加氧' }));
    fireEvent.click(screen.getByRole('button', { name: '添加氢' }));
    expect(ops(seen)).toEqual(['mouse:add:O', 'mouse:add:H']);
    fireEvent.click(screen.getByRole('button', { name: '清空画布' }));
    expect(ops(seen).at(-1)).toBe('mouse:clear');
    fireEvent.click(screen.getByRole('button', { name: '清空画布' }));
    expect(ops(seen).filter(x => x.endsWith(':clear'))).toHaveLength(1);
    off();
  });

  it('语音“添加氧”“清除”走同一入口，事件如实标注 voice 来源', () => {
    render(<App />);
    navMol();
    const seen: InteractionEvent[] = [];
    const off = bus.subscribe(e => seen.push(e));
    say('添加氧');
    say('清除画布');
    expect(ops(seen)).toEqual(['voice:add:O', 'voice:clear']);
    off();
  });

  it('灵犀已关闭时，语音“搭一个水分子”如实提示而不是悄悄没反应；重新开启后可演示', async () => {
    render(<App />);
    navMol();
    fireEvent.click(screen.getByRole('button', { name: '灵犀智能体开关' }));     // ✦ 关闭
    say('搭一个水分子', { intent: 'switch', value: 'chem-molecule' });
    expect(notice()).toContain('灵犀已关闭');
    fireEvent.click(screen.getByRole('button', { name: '灵犀智能体开关' }));     // ✦ 重新开启
    fireEvent.click(screen.getByRole('button', { name: '打开灵犀智能体面板' }));
    say('演示甲烷', null);
    const { waitFor } = await import('@testing-library/react');
    await waitFor(() => expect(document.querySelector('.agent-bubble')?.textContent).toContain('看灵犀搭甲烷'));
    // “停下”能叫停进行中的演示
    say('停下');
    expect(notice()).toContain('灵犀已停手');
    expect(document.querySelector('.agent-chip')?.textContent).toBe('待命');
  });
});
