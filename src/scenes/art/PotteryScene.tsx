import { useEffect, useMemo, useRef, useState } from 'react';
import { bus } from '../../core/interaction';
import { useWheel } from '../../core/useWheel';
import type { SceneProps } from '../types';
import { useSceneAgent, useScenePolicy, useSceneSnapshot, useSceneVoicePolicy, useServices } from '../../core/services';
import { sleep } from '../../core/agent/scheduler';
import { SwipeDetector } from '../slides/pptGesture';
import { PotteryView, type PotteryHandle } from './PotteryView';
import { fixProfileToward } from './shapeFix';
import {
  BASE_CLAY, classifyShape, clipProfile, coverageRatio, defaultProfile, pinchProfile, potMetrics, scaleRadius,
  smoothProfile, stretchProfile, strokeSegments, symmetricStamps,
  type Profile, type TexPoint,
} from './pottery';

type Task = 'free' | 'A' | 'B' | 'C';
type Mode = 'throw' | 'paint';

export const GLAZES: { name: string; rgb: string }[] = [
  { name: '青花', rgb: '#1e4b8f' }, { name: '釉里红', rgb: '#a0342c' }, { name: '豆青', rgb: '#7a9a7e' },
  { name: '赭石', rgb: '#8c5a2b' }, { name: '天青', rgb: '#7fb3c8' }, { name: '钴蓝', rgb: '#2b3f8c' },
  { name: '姜黄', rgb: '#c8912e' }, { name: '黑釉', rgb: '#1c1c22' }, { name: '珊瑚', rgb: '#d4674f' },
  { name: '白釉', rgb: '#e8e2d4' },
];
const BRUSH_PX = [10, 18, 30];
export const B_TARGETS: { zh: string; check: (m: ReturnType<typeof potMetrics>) => boolean }[] = [
  { zh: '高瘦的瓶', check: m => m.aspect >= 1.4 },
  { zh: '宽扁的碗', check: m => m.aspect <= 0.85 && m.maxRy <= 0.45 },
];
const TEX_W = 1024, TEX_H = 512;
/** 任务 A 选项（正确答案固定为第 0 项——真实拉坯规律：向上提拉，器壁变高变薄）。 */
export const A_OPTIONS = ['变高变薄', '变矮变厚', '基本不变'];

/** 侧栏轮廓编辑器：陶坯侧影 + 可拖控制点（鼠标完整备用路径）。 */
function ProfileEditor({ profile, onChange }: { profile: Profile; onChange: (p: Profile) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drag = useRef<number | null>(null);
  const W = 220, H = 170, cx = W / 2, rScale = 82, hTop = 12, hScale = 138;
  const ptXY = (p: { y: number; r: number }) => ({ x: cx + p.r * rScale, y: H - hTop - p.y * hScale });
  useEffect(() => {
    const c = ref.current; if (!c) return;
    const ctx = c.getContext('2d'); if (!ctx) return;
    ctx.fillStyle = '#0c1727'; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#182740'; ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, H); ctx.stroke();
    // 轮盘基线
    ctx.strokeStyle = '#26394f'; ctx.beginPath(); ctx.moveTo(20, H - 14); ctx.lineTo(W - 20, H - 14); ctx.stroke();
    const sorted = [...profile].sort((a, b) => a.y - b.y);
    // 陶坯侧影：填充陶土色，一眼读出"这是个器物"
    ctx.fillStyle = '#f7f1e7'; ctx.beginPath();
    sorted.forEach((p, i) => { const q = ptXY(p); if (i === 0) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y); });
    for (let i = sorted.length - 1; i >= 0; i--) { const q = ptXY({ ...sorted[i], r: -sorted[i].r }); ctx.lineTo(q.x, q.y); }
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#b8a184'; ctx.lineWidth = 2; ctx.stroke(); ctx.lineWidth = 1;
    ctx.fillStyle = '#f4c784';
    for (const p of sorted) { const q = ptXY(p); ctx.beginPath(); ctx.arc(q.x, q.y, 4, 0, Math.PI * 2); ctx.fill(); }
  }, [profile]);
  const nearest = (x: number, y: number): number | null => {
    let best: number | null = null, bestD = 18;
    profile.forEach((p, i) => {
      const q = ptXY(p);
      const d = Math.hypot(q.x - x, q.y - y);
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  };
  const local = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (W / r.width), y: (e.clientY - r.top) * (H / r.height) };
  };
  return <canvas ref={ref} width={W} height={H} className="profile-editor" aria-label="轮廓编辑器"
    onPointerDown={e => {
      drag.current = nearest(local(e).x, local(e).y);
      // 捕获指针：拖出画布再松手也能收到 up，不会出现“手已松开、控制点还跟着鼠标走”。
      if (drag.current != null) { try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 合成事件没有活动指针 */ } }
    }}
    onPointerMove={e => {
      const i = drag.current; if (i == null) return;
      if (e.pointerType === 'mouse' && e.buttons === 0) { drag.current = null; return; }   // 松键发生在画布外且未被捕获
      const p = local(e);
      const next = profile.map((q, k) => k === i ? {
        y: Math.max(0.02, Math.min(1.2, (H - hTop - p.y) / hScale)),
        r: Math.max(0.05, Math.min(1, Math.abs(p.x - cx) / rScale)),
      } : q);
      onChange(next);
    }}
    onPointerUp={() => { if (drag.current != null) onChange([...profile].sort((a, b) => a.y - b.y)); drag.current = null; }}
    onPointerCancel={() => { drag.current = null; }} />;
}

/** 美术实验一 · 陶艺工坊：手势拉坯塑形 + 对称纹样彩绘（虚拟陶轮）。 */
export function PotteryScene({ active }: SceneProps) {
  const { notify, requestAgentDemo, cancelAgentDemo } = useServices();
  const [task, setTask] = useState<Task>('free');
  const [mode, setMode] = useState<Mode>('throw');
  const [profile, setProfile] = useState<Profile>(defaultProfile);
  const [glazeIdx, setGlazeIdx] = useState(0);
  const [brush, setBrush] = useState<1 | 2 | 3>(2);
  const [symmetry, setSymmetry] = useState<1 | 2 | 4 | 8>(1);
  const [cutY, setCutY] = useState(0.7);
  const [coverage, setCoverage] = useState(0);
  const [usedGlazeCount, setUsedGlazeCount] = useState(0);
  const [symUsed, setSymUsed] = useState(1);
  const [aIndex, setAIndex] = useState(0);
  const [pred, setPred] = useState<'' | number>('');
  const [verdictA, setVerdictA] = useState<null | boolean>(null);
  const [bIndex, setBIndex] = useState(0);
  const [explanation, setExplanation] = useState('');
  const [completed, setCompleted] = useState(false);
  const [hint, setHint] = useState(0);
  const [startedAt, setStartedAt] = useState(Date.now());
  const [stalled, setStalled] = useState(false);
  const lastActivity = useRef(Date.now());
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<PotteryHandle>(null);
  const tex = useRef<HTMLCanvasElement | null>(null);
  const paintVersion = useRef(0);
  const lastUV = useRef<TexPoint | null>(null);
  const usedGlazes = useRef(new Set<string>());
  const symUsedRef = useRef(1);
  const swipe = useRef(new SwipeDetector());
  const boost = useRef(0);
  const wheelSpeed = (mode === 'paint' ? 0.22 : 1.1) + boost.current;   // 彩绘慢轮上釉；挥手冲量衰减中
  const metrics = useMemo(() => potMetrics(profile), [profile]);
  const shape = useMemo(() => classifyShape(profile), [profile]);
  const bTarget = B_TARGETS[bIndex];
  const bSatisfied = bTarget.check(metrics);
  const cSatisfied = coverage >= 0.06 && usedGlazeCount >= 2 && symUsed >= 2;

  const emit = (intent: Parameters<typeof bus.emit>[0]['intent'], value?: string, source: Parameters<typeof bus.emit>[0]['source'] = 'mouse') =>
    bus.emit({ scene: 'art-pottery', source, intent, phase: 'end', value });

  // 素坯底色（纯色+陶土颗粒，颗粒偏差在覆盖率容差内）填充；创建纹理画布。
  useEffect(() => {
    const c = document.createElement('canvas');
    c.width = TEX_W; c.height = TEX_H;
    const ctx = c.getContext('2d');
    if (ctx) {
      ctx.fillStyle = `rgb(${BASE_CLAY[0]},${BASE_CLAY[1]},${BASE_CLAY[2]})`;
      ctx.fillRect(0, 0, TEX_W, TEX_H);
      for (let i = 0; i < 1500; i++) {   // 陶土颗粒（偏差在覆盖率容差内）
        const a = Math.round(Math.random() * 8 - 4);
        ctx.fillStyle = `rgba(${BASE_CLAY[0] + a},${BASE_CLAY[1] + a},${BASE_CLAY[2] + a},0.55)`;
        ctx.beginPath(); ctx.arc(Math.random() * TEX_W, Math.random() * TEX_H, Math.random() * 1.6 + 0.4, 0, Math.PI * 2); ctx.fill();
      }
    }
    tex.current = c;
  }, []);

  const [paintV, setPaintV] = useState(0);
  const clearPaint = (quiet = false) => {
    const ctx = tex.current?.getContext('2d'); if (!ctx) return;
    ctx.fillStyle = `rgb(${BASE_CLAY[0]},${BASE_CLAY[1]},${BASE_CLAY[2]})`; ctx.fillRect(0, 0, TEX_W, TEX_H);
    paintVersion.current++; setPaintV(v => v + 1); setCoverage(0);
    usedGlazes.current.clear(); setUsedGlazeCount(0);
    symUsedRef.current = 1; setSymUsed(1);   // 对称档位用过的记录随画面一起清零，任务 C 才会重新判定
    if (!quiet) notify('彩绘已清除，回到素坯。');
  };

  /** 落一个釉点。画布左右边缘在陶坯上是同一条接缝：两侧各补画一次，跨缝的笔画才不断开。 */
  const dot = (ctx: CanvasRenderingContext2D, u: number, v: number, radius: number) => {
    const x = u * TEX_W, y = (1 - v) * TEX_H;
    for (const dx of [0, -TEX_W, TEX_W]) { ctx.beginPath(); ctx.arc(x + dx, y, radius, 0, Math.PI * 2); ctx.fill(); }
  };
  const paintStroke = (from: TexPoint | null, to: TexPoint) => {
    const ctx = tex.current?.getContext('2d'); if (!ctx) return;
    const radius = BRUSH_PX[brush - 1];
    ctx.fillStyle = GLAZES[glazeIdx].rgb;
    for (const s of symmetricStamps(from ? strokeSegments(from, to, radius / (TEX_W * 0.5)) : [to], symmetry)) dot(ctx, s.u, s.v, radius);
    usedGlazes.current.add(GLAZES[glazeIdx].name); setUsedGlazeCount(usedGlazes.current.size);
    symUsedRef.current = Math.max(symUsedRef.current, symmetry); setSymUsed(symUsedRef.current);
    lastUV.current = to;
    paintVersion.current++; setPaintV(v => v + 1);
  };

  const endStroke = () => {
    lastUV.current = null;
    const ctx = tex.current?.getContext('2d');
    if (ctx) setCoverage(coverageRatio(ctx.getImageData(0, 0, TEX_W, TEX_H).data, BASE_CLAY));
  };

  // 灵犀适配器：修坯（fix-shape）——检测到任务 B 造型不达标时，从当前轮廓向目标轮廓插值动画。
  const fixCancel = useRef(false);
  const runShapeFix = async (say: (text: string) => void = notify) => {
    if (bTarget.check(metrics)) { say('当前造型已经达标——不用修。'); return; }
    fixCancel.current = false;
    const kind = bTarget.zh.includes('瓶') ? 'taller-thinner' as const : 'flatter-wider' as const;
    const from = profile;
    const to = fixProfileToward(from, kind, bTarget.check);
    const steps = 24;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      setProfile(from.map((p, k) => ({ y: p.y + (to[k].y - p.y) * t, r: p.r + (to[k].r - p.r) * t })));
      await sleep(60); if (fixCancel.current) return;
    }
    setProfile(to);
    const m = potMetrics(to);
    say(bTarget.check(m)
      ? `修好了！「${bTarget.zh}」达成——长宽比 ${m.aspect.toFixed(2)}。摸摸看器壁的变化。`
      : `修到接近了（长宽比 ${m.aspect.toFixed(2)}）——剩下的微妙手感留给你，双手捏合继续调。`);
  };
  useSceneAgent('art-pottery', {
    run: async (script, param, say) => {
      if (script !== 'fix-shape') return;
      const voice = say ?? notify; // 灵犀的声音：气泡打字机 + TTS；缺省回退顶部通知
      if (param) voice(param);     // 开口前的招呼
      await runShapeFix(voice);
    },
    // 打字请求（“帮我修坯”）与语音共用同一组词：大模型未配置时也能办成事。
    matchDemo: text => (/修坯|帮我修/.test(text) ? { script: 'fix-shape', announce: '好——看灵犀把坯修到目标造型。' } : null),
    cancel: () => { fixCancel.current = true; },
  });

  // 手势与鼠标：拉坯（双层）与彩绘统一入口。
  const anchors = useRef<{ d0: number; y0: number; profile: Profile } | null>(null);
  const pinchLastX = useRef<number | null>(null);
  const applyThrow = (sampleX: number, sampleY: number, hands: { x: number; y: number }[] | undefined, start: boolean) => {
    if (start) {
      if (hands && hands.length >= 2) {
        const d = Math.hypot(hands[0].x - hands[1].x, hands[0].y - hands[1].y);
        anchors.current = { d0: d, y0: (hands[0].y + hands[1].y) / 2, profile };
        pinchLastX.current = null;
      } else {
        anchors.current = null;
        pinchLastX.current = sampleX;
      }
      return;
    }
    if (hands && hands.length >= 2 && anchors.current) {
      // 双手整体变形：同向上下=拉长/压缩（从锚点快照出发，避免增量漂移）。
      const d = Math.hypot(hands[0].x - hands[1].x, hands[0].y - hands[1].y);
      const avgY = (hands[0].y + hands[1].y) / 2;
      const base = anchors.current.profile;
      let next = stretchProfile(base, Math.max(0.5, Math.min(1.5, 1 + (anchors.current.y0 - avgY) * 2.2)));
      next = scaleRadius(next, Math.max(0.45, Math.min(1.6, 1 + (d - anchors.current.d0) * 2.6)));
      setProfile(smoothProfile(next, 1));
      return;
    }
    if (pinchLastX.current != null) {
      // 捏泥式：手指"碰哪捏哪"——raycast 命中陶坯取作用高度与内外侧；手在坯附近但没碰到泥时用代理柱，离坯太远退回屏幕映射。
      const hit = view.current?.pick(sampleX, sampleY);
      const yA = Math.max(0.05, Math.min(1.15, hit ? hit.py : 1.1 - sampleY * 1.1));
      const dirSign = hit ? hit.dirSign : (sampleX < 0.5 ? -1 : 1);
      const dx = sampleX - pinchLastX.current;
      pinchLastX.current = sampleX;
      if (Math.abs(dx) > 0.0005) setProfile(p => smoothProfile(pinchProfile(p, yA, dx * dirSign * 1.6), 1));
    }
  };

  const paintAt = (nx: number, ny: number, isStart: boolean) => {
    const hit = view.current?.pick(nx, ny);
    if (!hit || !hit.onClay) { lastUV.current = null; return; }   // 没碰到泥不落笔
    paintStroke(isStart ? null : lastUV.current, hit);
  };

  const canvasPos = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };
  /** 鼠标操作也算“有新操作”：否则纯鼠标塑形/彩绘 60 秒后会被误判为停留而弹提示。 */
  const touch = () => { lastActivity.current = Date.now(); };

  // 手势策略：彩绘=捏合落笔移动；拉坯=双手整体变形，单手捏泥；挥手=转轮加速。
  useScenePolicy('art-pottery', sample => {
    lastActivity.current = Date.now();
    // 追踪丢失：进行中的彩绘笔画要在这里收尾，否则覆盖率停留在旧值，直到下一次落笔才更新。
    if (sample.phase === 'cancel') { anchors.current = null; if (mode === 'paint') endStroke(); else lastUV.current = null; swipe.current.reset(); return; }
    const inCanvas = true; // 画布占主区，采样统一进入；误触由阈值与模式门控约束
    void inCanvas;
    if (mode === 'paint') {
      if (sample.phase === 'start') { const r = host.current?.getBoundingClientRect(); if (r) paintAt((sample.x * window.innerWidth - r.left) / r.width, (sample.y * window.innerHeight - r.top) / r.height, true); return; }
      if (sample.phase === 'update' && sample.pinching && lastUV.current) { const r = host.current?.getBoundingClientRect(); if (r) paintAt((sample.x * window.innerWidth - r.left) / r.width, (sample.y * window.innerHeight - r.top) / r.height, false); return; }
      if (sample.phase === 'end') { endStroke(); return; }
      return;   // 彩绘是慢轮：张开的手在画面里移动不加速转轮，免得笔迹被甩花
    }
    if (mode === 'throw') {
      if (sample.phase === 'start' && sample.pinching) { applyThrow(sample.x, sample.y, sample.hands, true); return; }
      if (sample.phase === 'update' && sample.pinching) { applyThrow(sample.x, sample.y, sample.hands, false); return; }
      if (sample.phase === 'end') { anchors.current = null; setProfile(p => smoothProfile(p, 1)); return; }
    }
    if (!sample.pinching) {
      const dir = swipe.current.push(sample.x, sample.y, performance.now(), { pinching: false });
      if (dir) { boost.current = Math.min(2.4, boost.current + 0.7); notify('挥手 · 陶轮加速'); }
    } else swipe.current.reset();
  });

  // 转速冲量衰减。
  useEffect(() => {
    const timer = setInterval(() => {
      if (boost.current > 0.01) { boost.current *= 0.96; setWheelTick(v => v + 1); }
    }, 120);
    return () => clearInterval(timer);
  }, []);
  const [, setWheelTick] = useState(0);

  // 场景级语音：整体变形口令、模式与釉色。
  useSceneVoicePolicy('art-pottery', text => {
    const t = text.replace(/\s/g, '');
    const act = (msg: string, fn: () => void) => { touch(); fn(); notify(`语音 · ${msg}`); return true; };
    if (/停下|停手|别动|停止演示/.test(t)) { cancelAgentDemo(); notify('语音 · 灵犀已停手。'); return true; }
    if (t.includes('拉长') || t.includes('变高')) return act('拉长', () => setProfile(p => smoothProfile(stretchProfile(p, 1.12), 1)));
    if (t.includes('压缩') || t.includes('变矮')) return act('压缩', () => setProfile(p => smoothProfile(stretchProfile(p, 0.89), 1)));
    if (t.includes('变胖') || t.includes('变粗')) return act('变胖', () => setProfile(p => smoothProfile(scaleRadius(p, 1.12), 1)));
    if (t.includes('变瘦') || t.includes('变细')) return act('变瘦', () => setProfile(p => smoothProfile(scaleRadius(p, 0.89), 1)));
    if (t.includes('修坯') || t.includes('帮我修')) {
      // 与灵犀自己发起的修坯走同一条通道：占用演示态、可被“停下”中止。
      const r = requestAgentDemo('art-pottery', 'fix-shape', '好——看灵犀把坯修到目标造型。');
      notify(r === 'started' ? '语音 · 灵犀修坯'
        : r === 'busy' ? '灵犀正在演示——等它做完，或说“停下”再试。'
          : r === 'off' ? '灵犀已关闭：点右上角开启后再说“修坯”，也可以继续手动拉坯。'
            : '灵犀暂时接不上修坯演示，请手动拉坯。');
      return true;
    }
    if (t.includes('清除彩绘')) return act('清除彩绘', () => clearPaint());
    // 先认釉色再认模式词：“用青花上釉”要同时选中青花并切到彩绘，而不是只切模式。
    const glaze = GLAZES.find(g => t.includes(g.name));
    const toPaint = t.includes('彩绘') || t.includes('上釉');
    if (glaze) {
      setGlazeIdx(GLAZES.indexOf(glaze));
      if (toPaint) setMode('paint');
      return act(`已选${glaze.name}釉${toPaint ? '，切换到彩绘' : ''}`, () => { });
    }
    if (toPaint) { setMode('paint'); return act('切换到彩绘', () => { }); }
    if (t.includes('拉坯') || t.includes('塑形')) { setMode('throw'); return act('切换到拉坯', () => { }); }
    return false;
  });

  useEffect(() => bus.subscribe(e => {
    lastActivity.current = Date.now();
    if (e.scene !== 'art-pottery' && e.intent !== 'switch') return;
    if (e.intent === 'hint') setHint(v => Math.min(2, v + 1));
    if (e.intent === 'reset') {
      setProfile(defaultProfile()); setPred(''); setVerdictA(null); setExplanation(''); setCompleted(false); setHint(0); setStartedAt(Date.now());
      // 任务 C 的达成条件全在画面上：重置就得从素坯重新画，不能带着旧覆盖率直接提交。
      if (task === 'C') clearPaint(true);
    }
    if (e.intent === 'predict' && task === 'A') {
      const ok = pred === 0;   // 真实拉坯规律：向上提拉 → 器壁变高变薄
      setVerdictA(ok);
      notify(ok ? '✓ 正确！向上提拉会让器壁变高、变薄。现场试一试验证。' : '✗ 实际是「变高变薄」——泥料体积不变，拉高必然变薄。现场试一试。');
    }
    if (e.intent === 'submit') { setCompleted(true); notify(`任务已完成，用时 ${Math.round((Date.now() - startedAt) / 1000)} 秒。`); }
  }), [task, pred, startedAt, notify]);

  useEffect(() => {
    if (!active) { setStalled(false); return; }
    lastActivity.current = Date.now(); setStalled(false);
    const timer = setInterval(() => setStalled(Date.now() - lastActivity.current > 60000 && !completed), 5000);
    return () => clearInterval(timer);
  }, [active, completed]);

  useSceneSnapshot('art-pottery', () => ({
    startedAt: new Date(startedAt).toISOString(), durationSeconds: Math.round((Date.now() - startedAt) / 1000),
    task, mode,
    profile: profile.map(p => ({ y: Number(p.y.toFixed(2)), r: Number(p.r.toFixed(2)) })),
    metrics: { height: Number(metrics.height.toFixed(2)), maxR: Number(metrics.maxR.toFixed(2)), aspect: Number(metrics.aspect.toFixed(2)) },
    shape, glaze: GLAZES[glazeIdx].name, symmetry, coverage: Number(coverage.toFixed(3)), usedGlazeCount,
    hints: hint, explanation, completed,
    quiz: task === 'A' ? { prediction: pred === '' ? null : A_OPTIONS[pred as number], correct: verdictA } : null,
    construct: task === 'B' ? { target: bTarget.zh, satisfied: bSatisfied } : null,
    compare: task === 'C' ? { coverage: Number(coverage.toFixed(3)), usedGlazeCount, symmetryUsed: symUsed, satisfied: cSatisfied } : null,
  }));

/** 任务 A 选项（正确答案固定为第 0 项——真实拉坯规律）。 */
  const downloadBlob = (blob: Blob, name: string) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const exportPhoto = () => {
    const url = view.current?.snapshot();
    if (!url) { notify('视图未就绪。'); return; }
    const a = document.createElement('a'); a.href = url; a.download = '陶艺作品.png'; a.click();
    notify('作品照片已导出（PNG）。');
  };
  const exportModel = () => {
    view.current?.exportGLB().then(blob => { downloadBlob(blob, '陶艺作品.glb'); notify('3D 模型已导出（GLB，含彩绘贴图）。'); })
      .catch(() => notify('3D 模型导出失败——请确认三维视图已加载。'));
  };
  // 滚轮缩放：React 的 onWheel 是被动监听，preventDefault 不生效，改用非被动监听接管。
  useWheel(host, deltaY => view.current?.zoom(deltaY > 0 ? 0.2 : -0.2));

  const HINTS: Record<Task, string[]> = {
    free: ['单手捏合后左右移动=在对应高度收放器壁；双手捏合同向上下=拉长/压缩。', '切换到彩绘模式，捏合落笔在陶坯上上釉。', '挥手可以让陶轮加速。'],
    A: ['泥料总量不变：拉高时泥去哪里了？', '观察真实拉坯视频：向上提拉时器壁越来越薄。', '提交后现场用双手向上提验证。'],
    B: ['瓶 = 明显瘦高；碗 = 宽扁且最宽处靠下。', '双手捏合同向向上提可以快速拉高。', '看①的长宽比读数，接近目标即可（不用精确）。'],
    C: ['先在工具栏选一种对称（如 4 重），画一条弧线会自动复制成对称纹样。', '换第二种釉色继续装饰，满足“两种釉色”。', '对称与重复是传统纹样（如青花缠枝）的基本骨架。'],
  };

  return <section className="panel" hidden={!active} onPointerDownCapture={touch} onInputCapture={touch}>
    <div className="task-head">
      <div><div className="eyebrow">美术 · 陶艺</div><h2>陶艺工坊</h2></div>
      <button onClick={() => emit('reset')}>重置任务</button>
    </div>
    <div className="presets">
      <button className={task === 'free' ? 'selected' : ''} onClick={() => { setTask('free'); emit('reset'); }}>演示模式</button>
      <button className={task === 'A' ? 'selected' : ''} onClick={() => { setTask('A'); emit('reset'); }}>任务 A · 拉坯规律</button>
      <button className={task === 'B' ? 'selected' : ''} onClick={() => { setTask('B'); emit('reset'); setBIndex(0); }}>任务 B · 造型挑战</button>
      <button className={task === 'C' ? 'selected' : ''} onClick={() => { setTask('C'); clearPaint(true); emit('reset'); setMode('paint'); }}>任务 C · 对称纹样彩绘</button>
    </div>
    <div className="task-card">{task === 'free'
      ? '拉坯：单手捏合后左右移动=在对应高度收放器壁；双手捏合同向上下=拉长/压缩、张合=胖瘦。切到彩绘模式，捏合落笔即可上釉，支持对称纹样。'
      : task === 'A' ? '预测：双手捏住陶坯向上提拉，器壁会发生什么变化？提交后现场操作验证。'
      : task === 'B' ? `造型挑战：拉出「${bTarget.zh}」。长宽比读数在①面板，接近目标即达成。`
      : '选择至少 2 重对称与两种釉色，在陶坯上绘制装饰纹样——覆盖率与颜色种数达标即达成。'}</div>
    <div className="toolbar" style={{ marginTop: 12 }}>
      <span role="group" aria-label="模式">
        <button className={mode === 'throw' ? 'selected' : ''} onClick={() => setMode('throw')}>拉坯</button>
        <button className={mode === 'paint' ? 'selected' : ''} onClick={() => { setMode('paint'); notify('彩绘模式：捏合落笔，转轮已减速。'); }}>彩绘</button>
      </span>
      {mode === 'paint' && <>
        {GLAZES.map((g, i) => <button key={g.name} className={glazeIdx === i ? 'selected' : ''} style={{ padding: '7px 10px' }} onClick={() => setGlazeIdx(i)}>{g.name}</button>)}
        <span role="group" aria-label="笔刷"> {[1, 2, 3].map(b => <button key={b} className={brush === b ? 'selected' : ''} onClick={() => setBrush(b as 1 | 2 | 3)}>笔{b}</button>)} </span>
        <span role="group" aria-label="对称"> {[1, 2, 4, 8].map(n => <button key={n} className={symmetry === n ? 'selected' : ''} onClick={() => setSymmetry(n as 1 | 2 | 4 | 8)}>{n === 1 ? '自由' : `${n}重对称`}</button>)} </span>
        <button onClick={() => clearPaint()}>清除彩绘</button>
      </>}
      {mode === 'throw' && <>
        <span className="eyebrow" style={{ marginRight: 0 }}>高度 {metrics.height.toFixed(2)}</span>
        <input aria-label="陶坯高度" type="range" min={0.1} max={1.2} step={0.02} value={Math.min(metrics.height, 1.2)}
          onChange={e => { const target = Number(e.target.value); setProfile(p => stretchProfile(p, target / Math.max(potMetrics(p).height, 0.02))); }} style={{ width: 120 }} />
        <span className="eyebrow" style={{ marginRight: 0 }}>切割高度 {cutY.toFixed(2)}</span>
        <input aria-label="切割高度" type="range" min={0.1} max={1.1} step={0.05} value={cutY} onChange={e => setCutY(Number(e.target.value))} style={{ width: 120 }} />
        <button onClick={() => {
          const next = clipProfile(profile, cutY);
          if (next === profile) { notify(`切割线在 ${cutY.toFixed(2)}，口沿之上割不到泥——把切割高度调低一点再切。`); return; }
          setProfile(next); notify(`已沿高度 ${cutY.toFixed(2)} 水平切割。`);
        }}>执行切割</button>
      </>}
      <button onClick={exportPhoto}>导出作品照</button>
      <button onClick={exportModel}>导出3D模型</button>
      <span className="help">{mode === 'paint' ? '捏合=落笔，转轮自动减速；对称档位会把笔画复制成环形纹样' : '单手捏合=捏泥塑形；双手捏合=整体拉长/胖瘦；鼠标可用下方轮廓编辑器'}</span>
    </div>
    <div className="geo-host" ref={host}
      onPointerDown={e => {
        if (mode !== 'paint' || e.button !== 0) return;   // 只认左键/触点，右键菜单不落笔
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 合成事件没有活动指针 */ }
        const p = canvasPos(e); paintAt(p.x, p.y, true);
      }}
      onPointerMove={e => {
        // 必须按住左键才画：指针捕获保证移出画面后松键也能收到 up，悬停经过不会留下笔迹。
        if (mode === 'paint' && (e.buttons & 1)) { const p = canvasPos(e); paintAt(p.x, p.y, false); }
      }}
      onPointerUp={() => { if (mode === 'paint') endStroke(); }}
      onPointerCancel={() => { if (mode === 'paint') endStroke(); }}>
      <PotteryView hostRef={host} ref={view} active={active} profile={profile} textureCanvas={tex.current} paintVersion={paintV} speed={wheelSpeed} />
    </div>
    <aside className="side" style={{ marginTop: 16 }}>
      <div className="panel prediction">
        <h3>① {task === 'A' ? '拉坯规律预测' : task === 'B' ? '造型挑战' : task === 'C' ? '纹样彩绘' : '当前造型'}</h3>
        {task === 'A' ? <>
          <p className="help">双手捏住陶坯向上提拉，器壁会？</p>
          <div className="chips" style={{ gridTemplateColumns: '1fr' }}>
            {A_OPTIONS.map((opt, i) => <button key={i} disabled={!!verdictA} className={pred === i ? 'selected' : ''} onClick={() => setPred(i)}>{opt}</button>)}
          </div>
          <button className="primary" disabled={pred === '' || !!verdictA} onClick={() => emit('predict')}>提交预测</button>
          {verdictA !== null && <p className="notice">{verdictA ? '✓ 正确！现场双手向上提拉验证。' : '✗ 实际是「变高变薄」——现场验证。'}</p>}
        </> : task === 'B' ? <>
          <div className="chips" role="group" aria-label="造型目标">
            {B_TARGETS.map((t, i) => <button key={t.zh} className={bIndex === i ? 'selected' : ''} onClick={() => setBIndex(i)}>{t.zh}</button>)}
          </div>
          <p>目标：<b>{bTarget.zh}</b></p>
          <p className={bSatisfied ? 'notice' : 'help'}>{bSatisfied ? `✓ 达成！当前造型长宽比 ${metrics.aspect.toFixed(2)}。补充解释后提交。` : `当前长宽比 ${metrics.aspect.toFixed(2)}——继续调整，或请灵犀帮你修坯。`}</p>
        </> : task === 'C' ? <>
          <p className="help">对称 {symUsed} 重 · 釉色 {usedGlazeCount} 种 · 覆盖率 {(coverage * 100).toFixed(1)}%</p>
          <p className={cSatisfied ? 'notice' : 'help'}>{cSatisfied ? '✓ 达成！纹样、釉色与覆盖率都达标。补充反思后提交。' : '需要：覆盖率 ≥6%、至少 2 种釉色、≥2 重对称。'}</p>
        </> : <>
          <p>形状：<b>{shape}</b> · 长宽比 {metrics.aspect.toFixed(2)}</p>
          <p className="help">高度 {metrics.height.toFixed(2)} · 最大半径 {metrics.maxR.toFixed(2)} · 体积 {metrics.volume.toFixed(3)}</p>
        </>}
      </div>
      <div className="panel result">
        <h3>② 轮廓编辑器（鼠标备用）</h3>
        <ProfileEditor profile={profile} onChange={setProfile} />
        <p className="help" style={{ marginTop: 8 }}>拖动琥珀色控制点调整侧影轮廓；手势不便时用它完成全部造型任务。</p>
      </div>
      <div className="panel hint">
        <h3>③ 提示与反思</h3>
        <button onClick={() => emit('hint')}>请求提示 {hint}/2</button>
        <p>{HINTS[task][Math.min(hint, 2)]}</p>
        {stalled && <p className="notice">已经停留超过 60 秒没有新操作。可以先自己再试一次，也可以点上面的“请求提示”。</p>}
        <textarea className="reflection" aria-label="陶艺观察解释" rows={3} value={explanation}
          placeholder={task === 'A' ? '为什么拉高器壁会变薄？' : task === 'B' ? '你是怎么控制长宽比的？' : '对称与重复在纹样设计里起什么作用？'}
          onChange={e => setExplanation(e.target.value)} />
        {task !== 'free' && <button className="primary" disabled={!explanation.trim() || (task === 'A' ? !verdictA : task === 'B' ? !bSatisfied : !cSatisfied) || completed} onClick={() => emit('submit', explanation)}>{completed ? '任务已完成 ✓' : '提交观察解释'}</button>}
      </div>
    </aside>
  </section>;
}
