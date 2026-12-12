// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { useWheel } from './useWheel';

function Probe({ active = true, onWheel }: { active?: boolean; onWheel: (deltaY: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useWheel(ref, onWheel, active);
  return <div ref={ref} data-testid="host" />;
}

const wheel = (el: Element, deltaY: number) => {
  const event = new WheelEvent('wheel', { deltaY, cancelable: true, bubbles: true });
  act(() => { el.dispatchEvent(event); });
  return event;
};

describe('非被动 wheel 监听（三维视图滚轮缩放）', () => {
  afterEach(() => cleanup());

  it('以 passive:false 注册：preventDefault 真正生效，deltaY 原样交给调用方', () => {
    const add = vi.spyOn(HTMLElement.prototype, 'addEventListener');
    const seen: number[] = [];
    const { rerender } = render(<Probe onWheel={d => seen.push(d)} />);
    expect(add).toHaveBeenCalledWith('wheel', expect.any(Function), { passive: false });
    const host = screen.getByTestId('host');
    expect(wheel(host, 120).defaultPrevented).toBe(true);
    expect(seen).toEqual([120]);
    // 始终用最新的回调（场景每次渲染都会给出新闭包）
    rerender(<Probe onWheel={d => seen.push(-d)} />);
    wheel(host, 40);
    expect(seen).toEqual([120, -40]);
  });

  it('视图隐藏时不监听，重新激活后续上，卸载时移除', () => {
    const seen: number[] = [];
    const onWheel = (d: number) => seen.push(d);
    const { rerender, unmount } = render(<Probe active={false} onWheel={onWheel} />);
    const host = screen.getByTestId('host');
    expect(wheel(host, 10).defaultPrevented).toBe(false);
    rerender(<Probe onWheel={onWheel} />);
    wheel(host, 20);
    expect(seen).toEqual([20]);
    const remove = vi.spyOn(host, 'removeEventListener');
    unmount();
    expect(remove).toHaveBeenCalledWith('wheel', expect.any(Function));
  });
});
