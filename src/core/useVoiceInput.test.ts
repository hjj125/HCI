// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useVoiceInput } from './useVoiceInput';

/** 假语音识别器：忠实模拟浏览器的关键行为——stop() 之后会异步触发 end 事件。
 *  连续识别正是靠这个 end 自动续听；它同时也是“播报期间暂停识别”最容易失效的地方。 */
class FakeRecognition {
  static instances: FakeRecognition[] = [];
  lang = ''; continuous = false; interimResults = false;
  onresult: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onend: (() => void) | null = null;
  running = false;
  constructor() { FakeRecognition.instances.push(this); }
  start = vi.fn(() => { this.running = true; });
  stop = vi.fn(() => { if (!this.running) return; this.running = false; setTimeout(() => this.onend?.(), 0); });
  abort = vi.fn(() => { this.running = false; });
  /** 浏览器送来一句最终识别结果。 */
  say(text: string) { this.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: text } }] }); }
}

const latest = () => FakeRecognition.instances.at(-1)!;
/** 推进假时钟并等待其中的异步任务（end 事件、恢复定时器）跑完。 */
const pass = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

function setup(onCommand: (cmd: unknown, text: string) => boolean | void = () => false) {
  const hook = renderHook(() => useVoiceInput(onCommand as never));
  act(() => hook.result.current.start());
  return { hook, r: latest() };
}

beforeEach(() => {
  FakeRecognition.instances = [];
  vi.useFakeTimers();
  vi.stubGlobal('SpeechRecognition', FakeRecognition);
  (window as unknown as { SpeechRecognition: unknown }).SpeechRecognition = FakeRecognition;
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition; });

describe('语音识别钩子 · 连续识别', () => {
  it('识别结束后（浏览器触发 end）自动续听', () => {
    const { r } = setup();
    expect(r.start).toHaveBeenCalledTimes(1);
    act(() => r.onend?.());
    expect(r.start).toHaveBeenCalledTimes(2);
  });

  it('最终结果把全局命令与识别原文一并交给回调，并按回调返回值提示去向', () => {
    const onCommand = vi.fn((_cmd: unknown, text: string) => text === '定位日本');   // 模拟“场景策略认领了这句”
    const { hook, r } = setup(onCommand as never);
    act(() => r.say('下一页'));
    expect(onCommand).toHaveBeenLastCalledWith({ intent: 'next' }, '下一页');
    expect(hook.result.current.status).toContain('已执行');
    act(() => r.say('定位日本'));
    expect(onCommand).toHaveBeenLastCalledWith(null, '定位日本');
    expect(hook.result.current.status).toContain('转交场景');
    act(() => r.say('随便说说'));
    expect(hook.result.current.status).toContain('未识别');
    expect(hook.result.current.lastHeard).toBe('随便说说');
  });
});

describe('语音识别钩子 · 播报期间暂停识别（防自激循环）', () => {
  it('stop 触发的 end 不得立刻续听，暂停期满才恢复', async () => {
    const { hook, r } = setup();
    act(() => hook.result.current.pauseFor(3000));
    expect(r.stop).toHaveBeenCalledTimes(1);
    await pass(0);                                   // 浏览器投递 end 事件
    expect(r.start).toHaveBeenCalledTimes(1);         // 暂停期内没有被 end 续听
    await pass(2999);
    expect(r.start).toHaveBeenCalledTimes(1);
    await pass(2);
    expect(r.start).toHaveBeenCalledTimes(2);         // 暂停期满自动恢复
  });

  it('连续两次播报取最晚的恢复时刻，不被较短的一次提前放行', async () => {
    const { hook, r } = setup();
    act(() => hook.result.current.pauseFor(10000));
    await pass(2000);
    act(() => hook.result.current.pauseFor(3000));   // 第二句较短：若按“本次播报时长”恢复会在第 5 秒放行
    await pass(3000);                                // t = 5000
    expect(r.start).toHaveBeenCalledTimes(1);
    await pass(5001);                                // t = 10001
    expect(r.start).toHaveBeenCalledTimes(2);
  });

  it('暂停期间用户关闭语音后，不得再被恢复定时器重新打开', async () => {
    const { hook, r } = setup();
    act(() => hook.result.current.pauseFor(3000));
    act(() => hook.result.current.stop());
    await pass(10000);
    expect(r.start).toHaveBeenCalledTimes(1);
    expect(hook.result.current.enabled).toBe(false);
  });

  it('关闭后重新开启：旧实例迟到的 end 事件不得重启新实例', () => {
    const { hook } = setup();
    const old = latest();
    act(() => hook.result.current.stop());
    act(() => hook.result.current.start());
    const fresh = latest();
    expect(fresh).not.toBe(old);
    expect(fresh.start).toHaveBeenCalledTimes(1);
    act(() => old.onend?.());                        // 旧实例的 end 迟到
    expect(fresh.start).toHaveBeenCalledTimes(1);
    expect(old.start).toHaveBeenCalledTimes(1);
  });
});
