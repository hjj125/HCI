// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import App from './App';

// 途经点固定在“起点 → 终点”的对角线上：恒力沿对角线一路加速就能依次收集并进终点，通关路径可复现。
vi.mock('./scenes/physics/mechanics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./scenes/physics/mechanics')>()),
  makeWaypoints: () => [[6.85, 4.45], [10.475, 6.075], [14.1, 7.7]] as [number, number][],
}));

/** 推进仿真：定时器与 performance.now() 一起走（仿真循环按真实时间差累加步长）。
 *  按 16ms 一步逐拍推进、每拍都让 React 落定——仿真循环每步读的是渲染时镜像的 body，
 *  一次性推进几百毫秒会让所有拍都从同一个旧位置算起（真实浏览器里每拍之间都有渲染）。 */
const tick = (ms: number) => { for (let t = 0; t < ms; t += 16) act(() => { vi.advanceTimersByTime(16); }); };
const notice = () => document.querySelector('div[role="status"].help')?.textContent ?? '';
const section = () => screen.getByRole('heading', { name: '探测器与力矢量' }).closest('section') as HTMLElement;
const readout = () => section().querySelector('.big-number')?.textContent ?? '';
const position = () => (within(section()).getByText(/位置 x=/).textContent ?? '').split('；')[0];
const clock = () => parseFloat(readout());
const submit = () => within(section()).getByRole('button', { name: /提交观察解释|任务已完成/ }) as HTMLButtonElement;
const navPhysics = () => fireEvent.click(screen.getByRole('button', { name: /⬡\s*力与运动/ }));
const enterGame = () => fireEvent.click(screen.getByRole('button', { name: /挑战 · 星际巡游/ }));
/** 合成指针事件：主指针（真实浏览器里鼠标/第一根手指的 isPrimary 恒为 true）。 */
const mkPointer = (type: string, px: number, py: number, button = 0) =>
  new PointerEvent(type, { bubbles: true, cancelable: true, clientX: px, clientY: py, pointerId: 1, button, isPrimary: true });
/** 拖动力矢量：从箭头头部附近按下，拖到目标点松开（画布内部坐标 960×560，物体在挑战起点约 (157,388)）。 */
const dragForce = (x: number, y: number, pressX = 157, pressY = 387) => {
  const c = screen.getByLabelText('力与运动仿真视图');
  fireEvent(c, mkPointer('pointerdown', pressX, pressY));
  fireEvent(c, mkPointer('pointermove', x, y));
  fireEvent(c, mkPointer('pointerup', x, y));
};
const explain = (text: string) => fireEvent.change(screen.getByLabelText('物理观察解释'), { target: { value: text } });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] });
  const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) => (type === '2d' ? ctx : null)) as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(
    ({ left: 0, top: 0, width: 960, height: 560, right: 960, bottom: 560, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect);
  const originalError = console.error;
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    if (String(args.join(' ')).includes('THREE.WebGLRenderer')) return;
    originalError(...args);
  });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ features: [] }) })));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('物理 · 仿真循环与输入', () => {
  it('场景切到后台后仿真停摆（位置冻结），回来接着走', () => {
    render(<App />);
    navPhysics();
    const sec = section();                                // 场景隐藏后按无障碍角色查不到，先抓住节点
    const pos = () => (within(sec).getByText(/位置 x=/).textContent ?? '').split('；')[0];
    const atStart = pos();
    fireEvent.click(screen.getByRole('button', { name: '开始' }));
    tick(500);
    const moved = pos();
    expect(moved).not.toBe(atStart);                      // 1.5 m/s 向右：0.5 秒走了约 0.75 m
    fireEvent.click(screen.getByRole('button', { name: /✎\s*白板/ }));
    tick(1500);
    expect(pos()).toBe(moved);                            // 修复前：隐藏场景的定时器照跑
    fireEvent.click(screen.getByRole('button', { name: /⬡\s*力与运动/ }));
    tick(500);
    expect(pos()).not.toBe(moved);
  });

  it('任务 B 一进来就是静止出发（初速 0），不再显示演示模式的 1.5 m/s', () => {
    render(<App />);
    navPhysics();
    fireEvent.click(screen.getByRole('button', { name: /任务 B/ }));
    expect(readout()).toBe('0.0m/s 当前速率');
    expect(position()).toBe('位置 x=3.0 m, y=5.0 m');
  });

  it('空格键在焦点落于按钮上时不再触发开始/暂停（交给控件自己的默认动作）', () => {
    render(<App />);
    navPhysics();
    fireEvent.click(screen.getByRole('button', { name: /任务 A/ }));
    const reset = screen.getByRole('button', { name: '重置任务' });
    reset.focus();
    fireEvent.keyDown(reset, { code: 'Space' });
    expect(notice()).not.toContain('先提交预测');         // 焦点在按钮上：场景不接管
    fireEvent.keyDown(document.body, { code: 'Space' });
    expect(notice()).toContain('先提交预测');             // 焦点在页面上：空格照常是“开始”
  });

  it('右键按下不拖动力矢量', () => {
    render(<App />);
    navPhysics();
    const c = screen.getByLabelText('力与运动仿真视图');
    const mk = (type: string, x: number, y: number) => mkPointer(type, x, y, 2);
    fireEvent(c, mk('pointerdown', 180, 280));
    fireEvent(c, mk('pointermove', 600, 130));
    fireEvent(c, mk('pointerup', 600, 130));
    expect(within(section()).getByText(/力：0\.0 N @ 90°/)).toBeTruthy();
  });
});

describe('物理 · 挑战模式（星际巡游）', () => {
  it('暂停后“继续”是原地接着跑：已用时间不清零、不回起点', () => {
    render(<App />);
    navPhysics();
    enterGame();
    fireEvent.click(screen.getByRole('button', { name: '开始' }));
    tick(1000);
    const first = clock();
    expect(first).toBeGreaterThan(0.8);
    fireEvent.click(screen.getByRole('button', { name: '暂停' }));
    expect(within(section()).getByRole('button', { name: '继续' })).toBeTruthy();   // 修复前：按钮变回“开始”，再按就重跑
    tick(1000);
    expect(clock()).toBeCloseTo(first, 5);                // 暂停期间不计时
    fireEvent.click(screen.getByRole('button', { name: '继续' }));
    tick(500);
    const resumed = clock();
    expect(resumed).toBeGreaterThan(first + 0.3);         // 计时从暂停处累加（“计时从首次开始累计”）
    expect(resumed).toBeLessThan(first + 0.7);
  });

  it('冲出观测区 = 本局失败：不会显示“任务已完成”，也不能提交解释', () => {
    render(<App />);
    navPhysics();
    enterGame();
    explain('力让探测器加速，冲得太快就停不下来。');
    expect(submit().textContent).toBe('提交观察解释');
    expect(submit().disabled).toBe(true);                 // 修复前：挑战模式下只要写了文字就能“完成任务”
    dragForce(600, 387);                                  // 恒力朝右 → 一路冲出观测区
    fireEvent.click(screen.getByRole('button', { name: '开始' }));
    tick(4000);
    expect(notice()).toContain('挑战失败');
    expect(submit().textContent).toBe('提交观察解释');     // 修复前：失败后也显示“任务已完成 ✓”
    expect(submit().disabled).toBe(true);
    expect(within(section()).getByRole('button', { name: /再试一次（同一星图）/ })).toBeTruthy();
  });

  it('通关后才解锁解释提交；提交后才显示“任务已完成”', () => {
    render(<App />);
    navPhysics();
    enterGame();
    explain('先加速再借惯性滑行，可以少施力。');
    expect(submit().disabled).toBe(true);                 // 还没通关
    dragForce(431, 264);                                  // 沿起点→终点对角线的恒力
    fireEvent.click(screen.getByRole('button', { name: '开始' }));
    tick(3400);
    expect(notice()).toContain('挑战成功');
    expect(submit().textContent).toBe('提交观察解释');     // 修复前：一通关就变成禁用的“任务已完成 ✓”，解释根本交不了
    expect(submit().disabled).toBe(false);
    fireEvent.click(submit());
    expect(submit().textContent).toBe('任务已完成 ✓');
    expect(submit().disabled).toBe(true);
  });
});

describe('物理 · 任务 C 轨迹对比', () => {
  it('同一条轨迹不能存两遍充当对比；快照标签写的是起跑时的力', () => {
    render(<App />);
    navPhysics();
    fireEvent.click(screen.getByRole('button', { name: /任务 C/ }));
    const save = (name: string) => within(section()).getByRole('button', { name }) as HTMLButtonElement;
    fireEvent.click(screen.getByRole('button', { name: '开始' }));
    tick(300);
    fireEvent.click(screen.getByRole('button', { name: '暂停' }));
    expect(save('保存当前轨迹 0/2').disabled).toBe(false);
    fireEvent.click(save('保存当前轨迹 0/2'));
    expect(notice()).toContain('已保存轨迹 1：F=0.0N@90°');
    // 跑完之后把力拖走再保存：标签必须仍是这一轮实际用的力（0 N），不是保存那一刻的力
    const c = screen.getByLabelText('力与运动仿真视图');
    const mk = (type: string, x: number, y: number) => mkPointer(type, x, y);
    fireEvent(c, mk('pointerdown', 200, 280));            // 物体已移到 x≈3.45 m（画布约 198,280）
    fireEvent(c, mk('pointermove', 900, 130));
    fireEvent(c, mk('pointerup', 900, 130));
    expect(within(section()).getByText(/力：4\.0 N @ \d+°/)).toBeTruthy();
    expect(within(section()).getByText(/1 · F=0\.0N@90°/)).toBeTruthy();
    // 同样的力再跑一遍 → 轨迹相同，不能当第二条
    fireEvent.click(save('保存当前轨迹 1/2'));
    expect(notice()).toContain('这条轨迹与轨迹 1 相同');
    expect(within(section()).queryByRole('button', { name: '已保存 2 条轨迹' })).toBeNull();
  });
});
