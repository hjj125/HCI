// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

// 假的三维视图：不建 WebGL，只把“指针落在第几个原子”翻译成点选——测试由此走完整的成键流程。
vi.mock('./scenes/molecule/MoleculeView', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  let pressed: number | null = null;
  return {
    MoleculeView: forwardRef<unknown, { atoms: { id: number }[]; onAtomClick: (id: number) => void }>(function FakeMoleculeView(props, ref) {
      useImperativeHandle(ref, () => ({
        pointer(phase: string, nx: number) {
          const { atoms, onAtomClick } = props;
          if (!atoms.length) return;
          if (phase === 'start') pressed = atoms[Math.min(atoms.length - 1, Math.max(0, Math.floor(nx * atoms.length)))].id;
          if (phase === 'end' && pressed != null) onAtomClick(pressed);
        },
        zoom() {}, handToAtom() {}, handToFree() {}, handPinch() {}, handShow() {}, nudgeAtom() {},
      }));
      return null;
    }),
  };
});

// 可控的假语音：直接驱动命令回调。
const voice = vi.hoisted(() => ({ cb: null as null | ((cmd: unknown, text?: string) => unknown) }));
vi.mock('./core/useVoiceInput', () => ({
  useVoiceInput: (cb: (cmd: unknown, text?: string) => unknown) => {
    voice.cb = cb;
    return { supported: true, enabled: true, status: '测试语音', lastHeard: '', start: vi.fn(), stop: vi.fn(), pauseFor: vi.fn() };
  },
}));
import App from './App';
import { A_QUIZ, B_TARGETS } from './scenes/molecule/MoleculeScene';
import { bus, type InteractionEvent } from './core/interaction';

const navMol = () => fireEvent.click(screen.getByRole('button', { name: /⚛\s*分子搭建/ }));
const notice = () => document.querySelector('div[role="status"].help')?.textContent ?? '';
const section = () => screen.getByRole('heading', { name: '分子搭建' }).closest('section') as HTMLElement;
const mainPanel = () => within(section().querySelector('.panel.prediction') as HTMLElement);
const statePanel = () => (section().querySelector('.panel.result') as HTMLElement).textContent ?? '';
const say = (text: string) => act(() => { voice.cb!(null, text); });
const submit = () => section().querySelector<HTMLButtonElement>('.panel.hint button.primary')!;
/** 画布宽 1000：第 i 个原子（共 n 个）的中心在第 (i+0.5)/n 处。 */
const clickAtom = (i: number, n: number) => {
  const init = { bubbles: true, cancelable: true, clientX: (1000 * (i + 0.5)) / n, clientY: 100, pointerId: 1, button: 0, isPrimary: true };
  const host = screen.getByLabelText('分子画布');
  fireEvent(host, new PointerEvent('pointerdown', init));
  fireEvent(host, new PointerEvent('pointerup', init));
};
const bond = (a: number, b: number, n: number) => { clickAtom(a, n); clickAtom(b, n); };
const add = (zh: string, times: number) => { for (let i = 0; i < times; i++) fireEvent.click(screen.getByRole('button', { name: `添加${zh}` })); };
/** 推进灵犀演示：每 20ms 一拍并让微任务落定（演示里的 sleep 逐段续上）。 */
const advance = async (ms: number) => { for (let t = 0; t < ms; t += 20) await act(async () => { vi.advanceTimersByTime(20); }); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] });
  const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) => (type === '2d' ? ctx : null)) as never);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    ({ left: 0, top: 0, width: 1000, height: 500, right: 1000, bottom: 500, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect);
  const originalError = console.error;
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    if (String(args.join(' ')).includes('THREE.WebGLRenderer')) return;
    originalError(...args);
  });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ features: [] }) })));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); voice.cb = null; });

describe('化学 · 任务 C 同分异构体', () => {
  // 4 个碳（下标 0–3）+ 10 个氢（下标 4–13）
  const STRAIGHT = [[0, 1], [1, 2], [2, 3], [0, 4], [0, 5], [0, 6], [1, 7], [1, 8], [2, 9], [2, 10], [3, 11], [3, 12], [3, 13]];

  // 两次各 14 个原子、13 次点选成键：jsdom 里渲染量大，全量并发跑时给足超时。
  it('没连完的碎片不能保存；保存的对比可以移除重来（不再死局）', () => {
    render(<App />);
    navMol();
    fireEvent.click(screen.getByRole('button', { name: /任务 C/ }));
    add('碳', 4); add('氢', 10);
    fireEvent.click(screen.getByRole('button', { name: '保存为对比1' }));
    expect(notice()).toContain('还不能保存');
    expect(notice()).toContain('互不相连');
    expect(screen.getByRole('button', { name: '保存为对比1' })).toBeTruthy();  // 没存进去
    for (const [a, b] of STRAIGHT) bond(a, b, 14);
    fireEvent.click(screen.getByRole('button', { name: '保存为对比1' }));
    expect(mainPanel().getByText(/对比1：C4H10 · 正丁烷（14 个原子，13 根键）/)).toBeTruthy();
    // 修复前：到这里之后保存按钮永久禁用，没有任何办法去掉已保存的结构
    fireEvent.click(mainPanel().getByRole('button', { name: '移除对比1' }));
    expect(mainPanel().queryByText(/对比1：/)).toBeNull();
    expect(screen.getByRole('button', { name: '保存为对比1' })).toBeTruthy();
  }, 30_000);

  it('同一种连法不能存两遍；正丁烷 + 异丁烷才判“同分异构体达成”', () => {
    render(<App />);
    navMol();
    fireEvent.click(screen.getByRole('button', { name: /任务 C/ }));
    add('碳', 4); add('氢', 10);
    for (const [a, b] of STRAIGHT) bond(a, b, 14);
    fireEvent.click(screen.getByRole('button', { name: '保存为对比1' }));
    fireEvent.click(screen.getByRole('button', { name: '保存为对比2' }));
    expect(notice()).toContain('连接方式相同');                               // 画布没变，不算第二种
    expect(mainPanel().queryByText(/同分异构体达成/)).toBeNull();
    // 正丁烷 → 异丁烷：以 C1 为中心——断 C2–C3 与 C1–H9（下标 8），接 C1–C3 与 C2–H9
    // （同一对原子点两次 = 升双键，再点一次 = 断开）。搬一个氢过来是为了给中心碳腾出价键。
    bond(2, 3, 14); bond(2, 3, 14); bond(1, 8, 14); bond(1, 8, 14);
    bond(1, 3, 14); bond(2, 8, 14);
    expect(statePanel()).toContain('✓ 合法分子');
    expect(statePanel()).toContain('中文名：异丁烷（2-甲基丙烷）');
    fireEvent.click(screen.getByRole('button', { name: '保存为对比2' }));
    expect(mainPanel().getByText(/对比2：C4H10 · 异丁烷（2-甲基丙烷）/)).toBeTruthy();
    expect(mainPanel().getByText(/同分异构体达成/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('分子观察解释'), { target: { value: '化学式相同，碳骨架不同。' } });
    expect(submit().disabled).toBe(false);
  }, 30_000);
});

describe('化学 · 任务 A / 任务 B 判题', () => {
  it('任务 A 答错后锁定：答案已公布，不能改选后再交一遍；换题后恢复', () => {
    render(<App />);
    navMol();
    fireEvent.click(screen.getByRole('button', { name: /任务 A/ }));
    const q = mainPanel();
    fireEvent.click(q.getByRole('button', { name: '1' }));                    // 氧的价数是 2
    fireEvent.click(screen.getByRole('button', { name: '提交预测' }));
    expect(q.getByRole('button', { name: '2' })).toBeTruthy();
    // 修复前：!!verdictA 在答错（false）时为假，选项与提交键都还开着
    expect((q.getByRole('button', { name: '2' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: '提交预测' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '换一题' }));
    expect((q.getByRole('button', { name: '2' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(q.getByRole('button', { name: String(A_QUIZ[1].ans) }));
    fireEvent.click(screen.getByRole('button', { name: '提交预测' }));
    expect(mainPanel().getByText(/✓ 正确！/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('分子观察解释'), { target: { value: '价数由最外层电子数决定。' } });
    fireEvent.click(submit());
    expect(submit().textContent).toBe('任务已完成 ✓');
    fireEvent.click(screen.getByRole('button', { name: '换一题' }));
    // 修复前：换题后按钮仍是禁用的“任务已完成 ✓”，下一题永远交不了
    expect(submit().textContent).toBe('提交观察解释');
    expect((screen.getByLabelText('分子观察解释') as HTMLTextAreaElement).value).toBe('');
  });

  it('任务 B：化学式对但没连满不算达成（O–C–O 单键 ≠ CO2）；可换目标', () => {
    render(<App />);
    navMol();
    fireEvent.click(screen.getByRole('button', { name: /任务 B/ }));
    expect(B_TARGETS[2].formula).toBe('CO2');
    fireEvent.click(screen.getByRole('button', { name: '换一个目标' }));
    fireEvent.click(screen.getByRole('button', { name: '换一个目标' }));       // 水 → 氧气 → 二氧化碳
    expect(mainPanel().getByText('二氧化碳（CO2）')).toBeTruthy();
    add('氧', 1); add('碳', 1); add('氧', 1);                                  // 下标 0=O 1=C 2=O
    bond(0, 1, 3); bond(1, 2, 3);
    expect(statePanel()).toContain('CO2');
    expect(mainPanel().queryByText(/✓ 达成/)).toBeNull();                     // 修复前：合法 + 化学式一致就判达成
    expect(mainPanel().getByText(/当前 CO2——还要满足/)).toBeTruthy();
    bond(0, 1, 3); bond(1, 2, 3);                                              // 两根单键各升为双键：O=C=O
    expect(mainPanel().getByText(/✓ 达成！当前分子 CO2 完整且与目标一致/)).toBeTruthy();
  });
});

describe('化学 · 画布输入与灵犀演示', () => {
  it('Ctrl+Z 撤销上一步（添加原子 / 成键都能退回）', () => {
    render(<App />);
    navMol();
    add('氧', 1); add('氢', 2);
    bond(0, 1, 3);
    expect(mainPanel().getByText(/共 3 个原子、1 根键/)).toBeTruthy();
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(mainPanel().getByText(/共 3 个原子、0 根键/)).toBeTruthy();
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(mainPanel().getByText(/共 1 个原子、0 根键/)).toBeTruthy();
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(mainPanel().getByText(/画布为空/)).toBeTruthy();
  });

  it('画布非空时灵犀照样演示：它自己清空画布不算“学生插手”', async () => {
    render(<App />);
    navMol();
    const seen: InteractionEvent[] = [];
    const off = bus.subscribe(e => seen.push(e));
    fireEvent.click(screen.getByRole('button', { name: '添加氧' }));
    say('搭一个水分子');
    const clears = () => seen.filter(e => e.scene === 'chem-molecule' && e.intent === 'point' && e.value === 'clear').map(e => e.source);
    expect(clears()).toEqual(['agent']);                 // 修复前：['mouse'] → 控制器判为学生清空 → 演示当场收场
    await advance(6500);
    expect(statePanel()).toContain('H2O');
    expect(statePanel()).toContain('✓ 合法分子');
    expect(statePanel()).toContain('中文名：水');
    expect(seen.filter(e => e.intent === 'run' && e.phase === 'end')).toHaveLength(1);
    off();
  });
});
