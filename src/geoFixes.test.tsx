// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// 可控的假感知层：语音直接驱动命令回调；手部记录“摄像头是否被关闭”。
const hand = vi.hoisted(() => ({ stop: vi.fn(), cancel: vi.fn() }));
vi.mock('./core/useHandInput', () => ({
  useHandInput: (_callback: (sample: unknown) => void) => ({
    video: { current: null }, start: vi.fn(), stop: hand.stop, cancel: hand.cancel,
    status: '测试手势输入', enabled: true, loading: false, cursor: null,
  }),
}));
const voice = vi.hoisted(() => ({ cb: null as null | ((cmd: unknown, text?: string) => unknown) }));
vi.mock('./core/useVoiceInput', () => ({
  useVoiceInput: (cb: (cmd: unknown, text?: string) => unknown) => {
    voice.cb = cb;
    return { supported: true, enabled: true, status: '测试语音', lastHeard: '', start: vi.fn(), stop: vi.fn(), pauseFor: vi.fn() };
  },
}));
// AI 讲解流换成可编排的假流：测试决定每一段增量何时到达、何时结束。
const chat = vi.hoisted(() => ({ calls: [] as { onDelta: (d: string) => void; signal?: AbortSignal; resolve: (r: string) => void }[] }));
vi.mock('./scenes/geography/llm', () => ({
  streamRegionChat: (_region: string, _continent: string, _history: unknown[], onDelta: (d: string) => void, signal?: AbortSignal) =>
    new Promise<string>(resolve => { chat.calls.push({ onDelta, signal, resolve }); }),
}));
import App from './App';
import { lunarDayToAge, moonAgeToElongation, phaseFromElongation } from './scenes/geography/moonMath';

const feature = (NAME: string, NAME_ZH: string, LABEL_X: number, LABEL_Y: number) => ({
  type: 'Feature',
  properties: { NAME, NAME_ZH, LABEL_X, LABEL_Y, CONTINENT: 'Asia', POP_EST: 100000000 },
  geometry: { type: 'MultiPolygon', coordinates: [[[[LABEL_X - 5, LABEL_Y - 5], [LABEL_X + 5, LABEL_Y - 5], [LABEL_X + 5, LABEL_Y + 5], [LABEL_X - 5, LABEL_Y], [LABEL_X - 5, LABEL_Y - 5]]]] },
});
const WORLD = { features: [feature('Japan', '日本', 138.4, 36.1), feature('Vietnam', '越南', 105.4, 21.7)] };

const nav = (label: RegExp) => fireEvent.click(screen.getByRole('button', { name: label }));
const notice = () => document.querySelector('div[role="status"].help')?.textContent ?? '';
const say = (text: string) => act(() => { voice.cb!(null, text); });
const sectionOf = (title: string) => screen.getByText(title).closest('section') as HTMLElement;
const textOf = (title: string) => sectionOf(title).textContent ?? '';
/** 等待边界数据（fetch）等异步加载落定。 */
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 40)); });
const submit = () => screen.getByRole('button', { name: /提交观察解释|任务已完成/ }) as HTMLButtonElement;

beforeEach(() => {
  chat.calls.length = 0; hand.stop.mockClear();
  const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) => type === '2d' ? ctx : null) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  (document as { elementFromPoint?: unknown }).elementFromPoint = vi.fn(() => null);
  // 边界数据给两个国家；/api/llm/capital 一律“查不到”（模拟未配置 AI），其余接口返回空对象。
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
    ok: true, json: async () => (String(url).includes('world-110m') ? WORLD : {}),
  })));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); voice.cb = null; });

describe('地理 · 找国家（首都标记、AI 回答流与 Esc）', () => {
  it('换国家后旧首都标记不残留；查不到新首都时如实说明“坐标暂缺”', async () => {
    render(<App />);
    nav(/◉\s*找国家/);
    await settle();
    say('定位日本');
    await waitFor(() => expect(textOf('实验一 · 找国家')).toContain('★ 首都：东京'));
    say('定位越南');                                   // 不在内置表、AI 未配置 → 查不到首都
    await waitFor(() => expect(textOf('实验一 · 找国家')).toContain('首都坐标暂缺（越南）'));
    // 修复前：地球仍高亮日本、面板仍写着“★ 首都：东京”
    expect(textOf('实验一 · 找国家')).not.toContain('东京');
  });

  it('换国家会中止上一轮 AI 回答：旧回答不会写进新国家的对话', async () => {
    render(<App />);
    nav(/◉\s*找国家/);
    await settle();
    say('定位日本');
    await waitFor(() => expect(textOf('实验一 · 找国家')).toContain('已选中 日本'));
    const sec = () => sectionOf('实验一 · 找国家');
    fireEvent.click(within(sec()).getByRole('button', { name: '进入区域详情' }));
    fireEvent.click(within(sec()).getByRole('button', { name: 'AI 问答' }));
    const ask = (q: string) => {
      fireEvent.change(within(sec()).getByLabelText('向 AI 提问'), { target: { value: q } });
      fireEvent.click(within(sec()).getByRole('button', { name: '发送' }));
    };
    ask('日本为什么多火山？');
    expect(chat.calls).toHaveLength(1);
    say('定位越南');                                   // 换国家：第一轮回答必须就此作废
    expect(chat.calls[0].signal?.aborted).toBe(true);
    await waitFor(() => expect(textOf('实验一 · 找国家')).toContain('已选中 越南'));
    fireEvent.click(within(sec()).getByRole('button', { name: 'AI 问答' }));
    ask('越南的气候怎样？');
    expect(chat.calls).toHaveLength(2);
    // 旧流此刻才吐出第一段文字：必须被丢弃；新流照常写入
    act(() => { chat.calls[0].onDelta('日本位于环太平洋火山地震带'); chat.calls[1].onDelta('越南以热带季风气候为主'); });
    const shown = [...sec().querySelectorAll('.chat-msg')].map(n => n.textContent).join('|');
    expect(shown).not.toContain('日本位于');
    expect(shown).toContain('越南以热带季风气候为主');
    act(() => { chat.calls[0].resolve('ok'); });       // 旧流结束：不得改写新对话的进行状态
    expect(sec().querySelector('.chat-cursor')).toBeTruthy();
    act(() => { chat.calls[1].resolve('ok'); });
    fireEvent.change(within(sec()).getByLabelText('向 AI 提问'), { target: { value: '还有呢？' } });
    await waitFor(() => expect(within(sec()).getByRole('button', { name: '发送' }).hasAttribute('disabled')).toBe(false));
  });

  it('区域详情里按 Esc 返回地球，不再连带关闭摄像头', async () => {
    render(<App />);
    nav(/◉\s*找国家/);
    await settle();
    say('定位日本');
    await waitFor(() => expect(textOf('实验一 · 找国家')).toContain('已选中 日本'));
    const sec = () => sectionOf('实验一 · 找国家');
    fireEvent.click(within(sec()).getByRole('button', { name: '进入区域详情' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(within(sec()).queryByRole('button', { name: '返回地球' })).toBeNull();   // 详情已退出
    expect(hand.stop).not.toHaveBeenCalled();                                        // 摄像头保持开启
    fireEvent.keyDown(window, { key: 'Escape' });                                    // 不在详情里时平台行为不变
    expect(hand.stop).toHaveBeenCalledTimes(1);
  });
});

describe('地理 · 换一题与后台计时', () => {
  it('晨昏线任务 A：题面写明春分日；换一题后可继续作答与提交，“已完成”不再卡住后续题目', () => {
    render(<App />);
    nav(/◐\s*晨昏线/);
    fireEvent.click(screen.getByRole('button', { name: /任务 A/ }));
    expect(textOf('实验二 · 晨昏线')).toContain('春分日 UTC 02:00');
    fireEvent.click(screen.getByRole('button', { name: '纽约 · 黑夜' }));
    fireEvent.click(screen.getByRole('button', { name: '提交预测' }));
    expect(textOf('实验二 · 晨昏线')).toContain('✓ 正确！');
    fireEvent.change(screen.getByLabelText('晨昏线观察解释'), { target: { value: '纽约在西五区，UTC 2 点是当地深夜。' } });
    fireEvent.click(submit());
    expect(submit().textContent).toContain('任务已完成');
    fireEvent.click(screen.getByRole('button', { name: '换一题' }));
    expect(textOf('实验二 · 晨昏线')).toContain('东京（图中标记处）');
    expect((screen.getByLabelText('晨昏线观察解释') as HTMLTextAreaElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: '东京 · 白昼' }));
    fireEvent.click(screen.getByRole('button', { name: '提交预测' }));
    expect(textOf('实验二 · 晨昏线')).toContain('✓ 正确！');
    fireEvent.change(screen.getByLabelText('晨昏线观察解释'), { target: { value: '东京在东九区，UTC 0 点是当地上午。' } });
    expect(submit().textContent).toContain('提交观察解释');
    expect(submit().disabled).toBe(false);
  });

  it('月相仪任务 A：换一题后同样可以继续提交', () => {
    render(<App />);
    nav(/☾\s*月相仪/);
    fireEvent.click(screen.getByRole('button', { name: /任务 A/ }));
    const quizPanel = () => within(sectionOf('实验四 · 月相仪').querySelector('.panel.prediction') as HTMLElement);
    const answerOf = (lunarDay: number) => phaseFromElongation(moonAgeToElongation(lunarDayToAge(lunarDay))).name;
    fireEvent.click(quizPanel().getByRole('button', { name: '满月' }));       // 农历 15
    fireEvent.click(screen.getByRole('button', { name: '提交预测' }));
    fireEvent.change(screen.getByLabelText('月相观察解释'), { target: { value: '地球在太阳和月亮中间。' } });
    fireEvent.click(submit());
    expect(submit().textContent).toContain('任务已完成');
    fireEvent.click(screen.getByRole('button', { name: '换一题' }));
    fireEvent.click(quizPanel().getByRole('button', { name: answerOf(8) }));   // 农历 8
    fireEvent.click(screen.getByRole('button', { name: '提交预测' }));
    expect(textOf('实验四 · 月相仪')).toContain('✓ 正确！');
    fireEvent.change(screen.getByLabelText('月相观察解释'), { target: { value: '上弦月时月亮在地球侧面。' } });
    expect(submit().textContent).toContain('提交观察解释');
    expect(submit().disabled).toBe(false);
  });

  it('月相仪语音：“我希望看下弦月”跳到下弦月，不再被单字“望”抢成满月', () => {
    render(<App />);
    nav(/☾\s*月相仪/);
    say('我希望看下弦月');
    expect(notice()).toContain('已调到下弦月');
    expect(textOf('实验四 · 月相仪')).toContain('下弦月 · 照亮');
  });

  it('场景隐藏后“播放”不再推进时间（回来再接着走）', async () => {
    render(<App />);
    nav(/◐\s*晨昏线/);
    const utcText = () => [...sectionOf('实验二 · 晨昏线').querySelectorAll('.eyebrow')].map(e => e.textContent ?? '').find(t => t.startsWith('UTC ')) ?? '';
    expect(utcText()).toBe('UTC 12:00');
    fireEvent.click(within(sectionOf('实验二 · 晨昏线')).getByRole('button', { name: '播放' }));
    await waitFor(() => expect(utcText()).not.toBe('UTC 12:00'));
    nav(/✎\s*白板/);
    const frozen = utcText();
    await new Promise(r => setTimeout(r, 500));
    expect(utcText()).toBe(frozen);                   // 修复前：切走后 setInterval 照跑
  });
});
