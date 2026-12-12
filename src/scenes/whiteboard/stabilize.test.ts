import { describe, it, expect } from 'vitest';
import { stabilizePoint, moved, JITTER_GATE, FC_MIN, FC_BETA, type Pt } from './stabilize';

const DT = 0.024;   // 手部采样间隔 ~24ms

/** 合成信号：沿 y=0.5 的水平直线从 x=0.2 写到 x=0.8（40 帧匀速），
 *  叠加 10Hz 正弦手抖（幅值 amp，法向）。 */
function jitteredLine(frames: number, amp: number) {
  const out: Pt[] = [];
  for (let i = 0; i < frames; i++) {
    out.push({ x: 0.2 + (0.6 * i) / (frames - 1), y: 0.5 + amp * Math.sin((i * 10 * 2 * Math.PI) / 40) });
  }
  return out;
}

/** 完整两级级联管线（与 WhiteboardScene 接入方式一致）。 */
function pipeline(raw: Pt[]) {
  let s1: Pt | null = null, s2: Pt | null = null;
  const out: Pt[] = [];
  for (const t of raw) {
    s1 = stabilizePoint(s1, t, DT);
    s2 = stabilizePoint(s2, s1, DT);
    out.push(s2);
  }
  return out;
}

const dev = (pts: Pt[]) => Math.max(...pts.map(p => Math.abs(p.y - 0.5)));

describe('白板稳定内核 · 单级滤波', () => {
  it('起笔首点直通原始位置（不偏移起笔点）', () => {
    const p = stabilizePoint(null, { x: 0.3, y: 0.4 }, DT);
    expect(p).toEqual({ x: 0.3, y: 0.4 });
  });
  it('dt 异常值受保护（0/负值不产生除零与跳变）', () => {
    const prev = { x: 0.3, y: 0.5 };
    const p = stabilizePoint(prev, { x: 0.32, y: 0.5 }, 0);
    expect(Number.isFinite(p.x)).toBe(true);
    expect(p.x).toBeGreaterThan(prev.x);           // 仍向目标平滑靠近
  });
});

describe('白板稳定内核 · 两级级联（场景实际管线）', () => {
  it('慢速书写：手抖抑制到原始的 25% 以内', () => {
    const raw = jitteredLine(40, 0.006);
    const filtered = pipeline(raw);
    expect(dev(filtered)).toBeLessThan(dev(raw) * 0.25);
  });
  it('端点跟随：滤波末端仍接近书写终点（不丢收笔位置）', () => {
    const raw = jitteredLine(40, 0.006);
    const filtered = pipeline(raw);
    const last = filtered[filtered.length - 1], target = raw[raw.length - 1];
    expect(Math.hypot(last.x - target.x, last.y - target.y)).toBeLessThan(0.08);
  });
  it('快速移动：稳态滞后有界（快段不拖尾）', () => {
    let s1: Pt | null = null, s2: Pt | null = null;
    let target = { x: 0.2, y: 0.5 };
    let maxLag = 0;
    for (let i = 0; i < 30; i++) {                 // 快速横移：每帧 0.02（≈0.85 单位/秒）
      target = { x: target.x + 0.02, y: 0.5 };
      s1 = stabilizePoint(s1, target, DT);
      s2 = stabilizePoint(s2, s1, DT);
      if (i > 6) maxLag = Math.max(maxLag, Math.hypot(target.x - s2.x, target.y - s2.y));
    }
    expect(maxLag).toBeLessThan(0.09);             // 两级级联的主动权衡：快段允许稍大滞后
  });
  it('停笔收敛：目标不动时滤波点收敛到目标', () => {
    let s1: Pt | null = { x: 0.2, y: 0.5 }, s2: Pt | null = { x: 0.2, y: 0.5 };
    const target = { x: 0.35, y: 0.5 };
    for (let i = 0; i < 90; i++) { s1 = stabilizePoint(s1, target, DT); s2 = stabilizePoint(s2, s1, DT); }
    expect(Math.hypot(s2.x - target.x, s2.y - target.y)).toBeLessThan(1e-3);
  });
});

describe('白板稳定内核 · 落点门限', () => {
  it('门限常数在亚像素量级（不吞正常笔迹细节）', () => {
    expect(JITTER_GATE).toBeGreaterThan(0.001);
    expect(JITTER_GATE).toBeLessThan(0.008);
  });
  it('moved：门限内抖动不落点，门限外正常记录', () => {
    const a = { x: 0.5, y: 0.5 };
    const jitter = { x: 0.5 + 0.001, y: 0.5 };     // < JITTER_GATE
    const real = { x: 0.5 + 0.01, y: 0.5 };        // > JITTER_GATE
    expect(moved(a, jitter)).toBeLessThan(JITTER_GATE);
    expect(moved(a, real)).toBeGreaterThan(JITTER_GATE);
  });
  it('滤波 + 门限串联（完整管线）：记录点连成的笔迹不再波浪', () => {
    const raw = jitteredLine(40, 0.006);
    let s1: Pt | null = null, s2: Pt | null = null;
    let last: Pt | null = null;
    const recorded: Pt[] = [];
    for (const t of raw) {
      s1 = stabilizePoint(s1, t, DT);
      s2 = stabilizePoint(s2, s1, DT);
      if (!last || moved(last, s2) >= JITTER_GATE) { last = s2; recorded.push(s2); }
    }
    // 用户看到的是「记录点连成的线」：其法向波浪必须显著小于原始抖动
    expect(dev(recorded)).toBeLessThan(dev(raw) * 0.25);
    expect(recorded.length).toBeGreaterThan(5);    // 仍保留笔迹形状
  });
  it('参数可调：截止下限与速度增益导出为常量（便于现场调节）', () => {
    expect(FC_MIN).toBeGreaterThan(1.5);           // 慢写不发飘
    expect(FC_BETA).toBeGreaterThan(1);            // 快写不拖尾
  });
});
