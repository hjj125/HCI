// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import App from './App';

const nav = (label: RegExp) => fireEvent.click(screen.getByRole('button', { name: label }));
const big = () => document.querySelector('.big-number')?.textContent ?? '';
const resultText = () => (document.querySelector('.panel.result') as HTMLElement).textContent ?? '';
const undo = () => screen.getByRole('button', { name: '撤销操作' }) as HTMLButtonElement;
const setRange = (el: Element, value: string) => {
  const input = el as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  fireEvent.change(input);
};

beforeEach(() => {
  const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
  // jsdom 没有 WebGL：三维视图走降级分支，2D 面板照常工作。
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) => (type === '2d' ? ctx : null)) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ features: [] }) })));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('空间几何 · 任务 A 不泄题', () => {
  it('提交预测前面板不显示边数与轮廓，提交后才揭晓', () => {
    render(<App />);
    nav(/◇\s*空间几何/);
    fireEvent.click(screen.getByRole('button', { name: /任务 A/ }));
    // 修复前：面板②直接写着“6条边”并画出截面，预测题没有可预测的东西
    expect(big()).toBe('？提交预测后揭晓');
    expect(document.querySelector('.panel.result svg')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '6 边' }));
    fireEvent.click(screen.getByRole('button', { name: /提交预测/ }));
    expect(big()).toBe('6条边');
    expect(document.querySelector('.panel.result svg')).toBeTruthy();
  });
});

describe('空间几何 · 交互细节', () => {
  it('“▲ 新加入”不会只闪一帧：切换预设后仍标着新加入的面', () => {
    render(<App />);
    nav(/◇\s*空间几何/);
    fireEvent.click(screen.getByRole('button', { name: '三边形预设' }));   // 基准 = 六边形（全 6 个面）
    expect(resultText()).not.toContain('▲ 新加入');                       // 只有面退出，没有新面加入
    fireEvent.click(screen.getByRole('button', { name: '六边形预设' }));
    // 修复前：渲染后立刻把当前面集写进对照基准，标记在同一帧里就被抹掉
    expect(resultText()).toContain('▲ 新加入');
    expect(resultText()).toContain('左▲');
    fireEvent.click(screen.getByRole('button', { name: /请求提示/ }));     // 触发一次无关重渲染
    expect(resultText()).toContain('左▲');                                // 标记仍在（直到下一次操作提交新基准）
  });

  it('点一下滑块没改参数，不算一次操作（撤销键保持禁用）', () => {
    render(<App />);
    nav(/◇\s*空间几何/);
    expect(undo().disabled).toBe(true);
    const slider = screen.getByLabelText('切面参数控制');
    fireEvent.pointerDown(slider);
    fireEvent.pointerUp(slider);
    expect(undo().disabled).toBe(true);                    // 修复前：空点击也入历史，撤销变成空操作
    setRange(slider, '0.6');
    fireEvent.pointerUp(slider);
    expect(undo().disabled).toBe(false);                   // 真改了参数才入历史
    fireEvent.click(undo());
    expect(document.querySelector('output')?.textContent).toBe('0.00');
  });

  it('没有 WebGL 时给出可见的降级提示，任务面板照常可用', () => {
    render(<App />);
    nav(/◇\s*空间几何/);
    const tip = document.querySelector('.gl-fallback') as HTMLElement;
    expect(tip?.getAttribute('role')).toBe('status');
    expect(tip?.textContent).toContain('WebGL 不可用');
    fireEvent.click(screen.getByRole('button', { name: '四边形预设' }));
    expect(big()).toBe('4条边');                           // 二维截面与判题不受影响
  });
});
