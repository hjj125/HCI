import { useEffect, useRef, type RefObject } from 'react';

/** 非被动 wheel 监听：React 的 onWheel 以被动方式注册，回调里的 preventDefault() 不生效
 *  （三维视图用滚轮缩放时页面照常滚动）。需要接管滚轮的视图用它：deltaY 交给调用方，
 *  默认滚动被阻止；active=false（视图隐藏）期间不监听。 */
export function useWheel(
  ref: RefObject<HTMLElement | null>,
  onWheel: (deltaY: number, event: WheelEvent) => void,
  active = true,
) {
  const latest = useRef(onWheel);
  latest.current = onWheel;
  useEffect(() => {
    const el = ref.current;
    if (!el || !active) return;
    const handler = (event: WheelEvent) => { event.preventDefault(); latest.current(event.deltaY, event); };
    el.addEventListener('wheel', handler, { passive: false });
    return () => el.removeEventListener('wheel', handler);
  }, [ref, active]);
}
