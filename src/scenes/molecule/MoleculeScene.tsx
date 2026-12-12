import { useEffect, useMemo, useRef, useState } from 'react';
import { bus } from '../../core/interaction';
import { useWheel } from '../../core/useWheel';
import type { SceneProps } from '../types';
import { speak, useSceneAgent, useScenePolicy, useSceneSnapshot, useSceneVoicePolicy, useServices } from '../../core/services';
import { sleep } from '../../core/agent/scheduler';
import { MoleculeView, type MoleculeHandle } from './MoleculeView';
import { MOLECULE_DEMOS, matchMoleculeDemo } from './agentAdapter';
import { goalFromSpec, planBuild, predictState, type BuildAction } from './buildPlanner';
import { geometryLabels, vseprLayout } from './vsepr';
import {
  bondKey, freeValenceHint, fullValenceIds, isCompleteMolecule, isomerDifferent, molecularFormula, moleculeName, validateMolecule,
  ELEMENT_ZH, VALENCE,
  type Atom, type Bond, type Element,
} from './molecule';

type Task = 'free' | 'A' | 'B' | 'C';
type Snapshot = { atoms: Atom[]; bonds: Bond[] };
/** 任务 C 保存的对比结构：formula/name 在保存那一刻定格。 */
type SavedC = Snapshot & { formula: string; name: string };
/** 任务 C 的目标化学式：同分异构体案例固定为丁烷的两种连法。 */
const C_FORMULA = 'C4H10';

/** 任务 C 的结构还差什么才合格（空串 = 合格）：4 个碳 + 10 个氢、合法（无超价、整体连通）且全部满价。
 *  碎片、没连完的半成品不能充当“同分异构体”的对比对象。 */
function cIssueOf(s: Snapshot, formula: string): string {
  if (formula !== C_FORMULA) return `当前是 ${formula}——要用 4 个碳和 10 个氢（${C_FORMULA}）`;
  const v = validateMolecule(s.atoms, s.bonds);
  if (!v.ok) return v.errors[0].detail;
  if (fullValenceIds(s.atoms, s.bonds).length < s.atoms.length) return '还有原子没连满价键';
  return '';
}

const ELEMENTS: Element[] = ['H', 'C', 'N', 'O'];
/** 任务 A 价键预测题库。 */
export const A_QUIZ: { el: Element; ans: number }[] = [
  { el: 'O', ans: 2 }, { el: 'N', ans: 3 }, { el: 'C', ans: 4 }, { el: 'H', ans: 1 },
];
/** 任务 B 目标分子（判题：完整分子——合法、整体连通、全部满价——且化学式一致）。 */
export const B_TARGETS: { formula: string; zh: string }[] = [
  { formula: 'H2O', zh: '水' }, { formula: 'O2', zh: '氧气' }, { formula: 'CO2', zh: '二氧化碳' },
  { formula: 'NH3', zh: '氨' }, { formula: 'CH4', zh: '甲烷' },
];

/** 化学实验一 · 分子搭建：捏合点选原子成键，搭出分子模型（价键规则确定性判题）。 */
export function MoleculeScene({ active }: SceneProps) {
  const { notify, pauseRecognition, requestAgentDemo, cancelAgentDemo } = useServices();
  const [task, setTask] = useState<Task>('free');
  const [atoms, setAtoms] = useState<Atom[]>([]);
  const [bonds, setBonds] = useState<Bond[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  /** 灵犀“指向”的原子：与学生的选中分开——指向只借 1.8 秒的高亮与键数徽标，不占用选中状态。 */
  const [focusId, setFocusId] = useState<number | null>(null);
  const [aIndex, setAIndex] = useState(0);
  const [pred, setPred] = useState<0 | 1 | 2 | 3 | 4>(0);
  const [verdictA, setVerdictA] = useState<null | boolean>(null);
  const [bIndex, setBIndex] = useState(0);
  const [savedC, setSavedC] = useState<SavedC[]>([]);
  const [explanation, setExplanation] = useState('');
  const [completed, setCompleted] = useState(false);
  const [hint, setHint] = useState(0);
  const [startedAt, setStartedAt] = useState(Date.now());
  const [stalled, setStalled] = useState(false);
  const lastActivity = useRef(Date.now());
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<MoleculeHandle>(null);
  const nextId = useRef(1);
  const live = useRef({ selected, task });
  live.current = { selected, task };
  const aQuiz = A_QUIZ[aIndex];
  const bTarget = B_TARGETS[bIndex];
  const validation = useMemo(() => validateMolecule(atoms, bonds), [atoms, bonds]);
  const formula = useMemo(() => molecularFormula(atoms), [atoms]);
  const nameZh = useMemo(() => moleculeName(atoms, bonds), [atoms, bonds]);
  const complete = isCompleteMolecule(atoms, bonds);
  // 任务 B：化学式一致还不够——必须是完整分子（O–C–O 单键不是 CO2，没连满的碎片也不算达成）。
  const bSatisfied = atoms.length > 0 && complete && formula === bTarget.formula;
  // 任务 C：两份都合格（保存时已把关，这里再核一次）且连接方式不同。
  const cSatisfied = savedC.length === 2 && savedC.every(s => !cIssueOf(s, s.formula))
    && isomerDifferent(savedC[0].atoms, savedC[0].bonds, savedC[1].atoms, savedC[1].bonds);
  // 撤销栈：学生每次改动画布前压一份快照（灵犀的演示动作不入栈——它的“撤销”是说“停下”）。
  const undoRef = useRef<(Snapshot & { selected: number | null })[]>([]);
  const pushUndo = (source: OpSource) => {
    if (source === 'agent') return;
    undoRef.current.push({ atoms, bonds, selected });
    if (undoRef.current.length > 40) undoRef.current.shift();
  };
  // VSEPR 理想几何：targets 为理想坐标（null = 自由摆放走弹簧物理）；fullIds 为满价原子（灰调）。
  const [geoMode, setGeoMode] = useState<'vsepr' | 'free'>('vsepr');
  const targets = useMemo(() => (geoMode === 'vsepr' ? vseprLayout(atoms, bonds) : null), [geoMode, atoms, bonds]);
  const fullIds = useMemo(() => new Set(fullValenceIds(atoms, bonds)), [atoms, bonds]);
  const geoLines = useMemo(
    () => geometryLabels(atoms, bonds).map(({ id, el, info }) => `${ELEMENT_ZH[el]}#${id}：${info.zh}${info.angle != null ? `，键角约 ${info.angle}°` : ''}`),
    [atoms, bonds],
  );

  const emit = (intent: Parameters<typeof bus.emit>[0]['intent'], value?: string, source: Parameters<typeof bus.emit>[0]['source'] = 'mouse') =>
    bus.emit({ scene: 'chem-molecule', source, intent, phase: 'end', value });

  /** 画布操作统一发语义事件（point / “操作:对象”）：灵犀靠它感知学生插手（软打断）与“还在操作”，
   *  否则清空画布、连错键这类纯画布动作它一概看不见。agent 来源是灵犀自己的动作，不算学生插手。 */
  type OpSource = 'mouse' | 'voice' | 'agent';
  const emitOp = (op: string, source: OpSource = 'mouse') => emit('point', op, source);
  const addAtom = (el: Element, source: OpSource = 'mouse') => {
    pushUndo(source);
    setAtoms(v => [...v, { id: nextId.current++, el }]);
    emitOp(`add:${el}`, source);
    notify(`已添加一个${ELEMENT_ZH[el]}原子。`);
  };
  const removeSelected = (source: OpSource = 'mouse') => {
    if (selected == null) { notify('先点选一个原子再删除。'); return; }
    pushUndo(source);
    setAtoms(v => v.filter(a => a.id !== selected));
    setBonds(v => v.filter(b => b.a !== selected && b.b !== selected));
    setSelected(null);
    emitOp(`remove:#${selected}`, source);
    notify('已删除选中的原子及其键。');
  };
  // quiet：智能体/语音演示开场的清空不播“画布已清空”，否则会把刚刚那句“看灵犀搭…”立刻顶掉。
  // 空画布上的清空是空操作，不发事件（否则灵犀会把“什么都没变”当成学生插手）。
  const clearAll = (quiet = false, source: OpSource = 'mouse') => {
    if (!atoms.length && !bonds.length) {
      if (!quiet) notify('画布已经是空的。');
      setSelected(null); return;
    }
    pushUndo(source);
    emitOp('clear', source);
    setAtoms([]); setBonds([]); setSelected(null);
    if (!quiet) notify('画布已清空。');
  };

  // 灵犀演示：按脚本数据逐个添加原子、逐对成键（不经过点选 UI，用 updater 读最新状态）。
  const agentBond = (a: number, b: number, order: 1 | 2) => {
    const key = bondKey(a, b);
    // 状态更新器必须是纯函数（开发模式下会被调用两次）：事件依据当前快照在外层发。
    const existing = molRef.current.bonds.find(x => bondKey(x.a, x.b) === key);
    if (!existing || existing.order !== order) emitOp(`bond:#${a}-#${b}:${order}`, 'agent');
    setBonds(v => {
      const existing = v.find(x => bondKey(x.a, x.b) === key);
      if (existing && existing.order === order) return v;
      if (existing) return v.map(x => (bondKey(x.a, x.b) === key ? { ...x, order } : x));
      return [...v, { a: Math.min(a, b), b: Math.max(a, b), order }];
    });
  };
  const demoCancel = useRef(false);
  // 每次演示的代际：旧演示的异步续体发现代际不符即退出。只靠共享的 demoCancel 不够——
  // 新演示一开始就会把它复位，旧演示里睡着的 sleep 醒来一看标志是 false，就跟着继续跑，两套动作交错。
  const demoRun = useRef(0);
  /** 开始一次演示：作废更早的演示续体；返回“本次演示是否仍然有效”。 */
  const beginDemo = () => {
    const run = ++demoRun.current;
    demoCancel.current = false;
    return () => demoRun.current === run && !demoCancel.current;
  };
  /** 演示续体的统一退场：仍有效的演示才收起灵犀的手（被新演示接替时，手归新演示管）。 */
  const exitDemo = (alive: () => boolean) => { if (alive()) view.current?.handShow(false); };
  // 学生插手的时间戳（软打断）：闭环搭建器等安静 1.2 秒后重新感知、自适应继续。
  const disturbRef = useRef(0);
  // 每渲染刷新的画布快照——闭环搭建器的"眼睛"。
  const molRef = useRef({ atoms, bonds });
  molRef.current = { atoms, bonds };
  // 最近一次演示的脚本："再来一遍"语音直通用。
  const lastDemo = useRef<{ script: string; zh: string } | null>(null);
  // 卸载时叫停进行中的演示（场景常驻挂载，正常不会走到；热更新/测试卸载时避免残留定时器继续改状态）。
  useEffect(() => () => { demoCancel.current = true; }, []);

  // 指向：把出事原子高亮 + 显示键数徽标（"键 5/4（超价！）"）+ 手指点过去，就是灵犀的身体指示。
  // 指向不改学生的选中：原先直接 setSelected，几秒后学生点下一对原子时会误跟出事原子成键。
  const highlightError = () => {
    const err = validation.errors[0];
    if (!err?.atoms.length) return;
    const id = err.atoms[0];
    setFocusId(id);
    view.current?.handShow(true);
    view.current?.handToAtom(id);
    notify(`灵犀帮你指出来了：${err.detail}`);
    setTimeout(() => {
      view.current?.handShow(false);
      setFocusId(f => (f === id ? null : f));
    }, 1800);
  };

  // 就地修复：不重搭，在学生的分子上动手——优先拆一个多余的末端氢，其次降双键为单键。
  // 行动前用世界模型预测结果，行动后核对："预测-行动-观察"，和任务卡教学生的方法论一致。
  const repairOvervalence = async (voice: (text: string) => void = notify) => {
    const err = validation.errors.find(e => e.kind === 'overvalence');
    if (!err) { voice('现在没有超价的原子——没什么要修的。'); return; }
    const alive = beginDemo();
    await sleep(350); if (!alive()) return;
    const u = err.atoms[0];
    const atom = atoms.find(a => a.id === u);
    if (!atom) { voice('出错的原子已经不在画布上了。'); return; }
    const atomZh = ELEMENT_ZH[atom.el];
    const touching = bonds.filter(b => b.a === u || b.b === u);
    const usedNow = touching.reduce((s, b) => s + b.order, 0);
    const extraH = [...touching].reverse().find(b => {
      if (b.order !== 1) return false;
      const other = b.a === u ? b.b : b.a;
      const neighbor = atoms.find(a => a.id === other);
      const deg = bonds.filter(x => x.a === other || x.b === other).reduce((s, x) => s + x.order, 0);
      return neighbor?.el === 'H' && deg === 1;
    });
    view.current?.handShow(true);
    if (extraH) {
      const hid = extraH.a === u ? extraH.b : extraH.a;
      const pred = predictState(atoms, bonds, { kind: 'remove', id: hid });
      voice(`灵犀先预测：拆掉 #${hid} 后，${atomZh}#${u} 键数 ${usedNow} → ${usedNow - 1}，分子${pred.valid ? '仍然合法' : '可能还有别的问题'}——看好了。`);
      view.current?.handToAtom(hid);
      await sleep(420); if (!alive()) { exitDemo(alive); return; }
      view.current?.handPinch(true);
      await sleep(180); if (!alive()) { exitDemo(alive); return; }
      setAtoms(v => v.filter(a => a.id !== hid));
      setBonds(v => v.filter(b => b !== extraH));
      setSelected(u);
      await sleep(160);
      view.current?.handPinch(false);
      await sleep(600); if (!alive()) { exitDemo(alive); return; }
      const usedAfter = molRef.current.bonds.filter(b => b.a === u || b.b === u).reduce((s, b) => s + b.order, 0);
      voice(`${usedAfter === usedNow - 1 ? '预测应验了' : '实际和预测有出入——看②面板重新判一判'}：键数 ${usedNow} → ${usedAfter}。想一想：为什么拆氢而不是拆碳？可以打字告诉灵犀。`);
    } else {
      const dbl = [...touching].reverse().find(b => b.order === 2);
      if (dbl) {
        voice(`没有多余的氢可拆——灵犀预测：把一根双键降为单键，${atomZh}#${u} 键数 ${usedNow} → ${usedNow - 1}。`);
        view.current?.handToAtom(u);
        await sleep(380); if (!alive()) { exitDemo(alive); return; }
        view.current?.handPinch(true);
        await sleep(180); if (!alive()) { exitDemo(alive); return; }
        setBonds(v => v.map(b => (b === dbl ? { ...b, order: 1 as const } : b)));
        setSelected(u);
        await sleep(160);
        view.current?.handPinch(false);
        await sleep(600); if (!alive()) { exitDemo(alive); return; }
        voice(`修好了：键数 ${usedNow} → ${usedNow - 1}。想一想：什么时候该降键级、什么时候该拆原子？`);
      } else {
        voice('这个超价没法只靠拆键修复——试试清空后按价数重新搭，或者直接问灵犀为什么。');
      }
    }
    exitDemo(alive);
  };

  /** 语音直通演示的统一入口：经平台控制器发起（记入 agent·run、占用演示态、可被打断/“停下”），
   *  并记住脚本供“再来一遍”。灵犀关闭或正忙时如实提示。 */
  const requestDemo = (script: string, zh: string) => {
    if (!MOLECULE_DEMOS[script] && script !== 'demo-springback') { notify('这个演示灵犀还不会。'); return false; }
    lastDemo.current = { script, zh };
    const announce = `好——看灵犀${script === 'demo-springback' ? '推氢回弹' : `搭${zh}`}。`;
    const r = requestAgentDemo('chem-molecule', script, announce);
    if (r === 'started') return true;
    notify(r === 'off' ? '灵犀已关闭——点右上角的 ✦ 开启后，就能让灵犀演示。'
      : r === 'busy' ? '灵犀正在演示——等它演完，或者说“停下”。' : '当前没有可演示的内容。');
    return false;
  };
  useSceneAgent('chem-molecule', {
    run: async (script, param, say) => {
      const voice = say ?? notify; // 灵犀的声音：气泡打字机 + TTS；缺省回退顶部通知
      // 开口前的招呼（“好——看灵犀搭一个水分子。”）。搭建演示会先清空画布：画布上有东西时提前说明，不悄悄抹掉学生的作品。
      const clears = script in MOLECULE_DEMOS && molRef.current.atoms.length > 0;
      if (param) voice(clears ? `${param.replace(/。$/, '')}——先清空画布。` : param);
      if (script === 'highlight-error') highlightError();
      else if (script === 'repair-overvalence') await repairOvervalence(voice);
      else if (script === 'demo-springback') await runSpringback(voice);
      else await runBuildLoop(script, voice);
    },
    // 打字请求（“搭一个水分子”）与语音共用同一张词表：大模型未配置时也能办成事。
    matchDemo: text => { const d = matchMoleculeDemo(text); return d ? { script: d.script, announce: `好——看灵犀搭${d.zh}。` } : null; },
    disturb: () => { disturbRef.current = Date.now(); },
    cancel: () => { demoCancel.current = true; },
  });

  // 手的动作编排：每个动作都"手先到 → 捏合 → 执行"——身体可见。alive = 本次演示仍有效。
  const performAction = async (act: BuildAction, alive: () => boolean) => {
    if (act.kind === 'add') {
      view.current?.handToFree();
      view.current?.handPinch(true);
      await sleep(240); if (!alive()) return;
      addAtom(act.el, 'agent');
      await sleep(160);
      view.current?.handPinch(false);
    } else if (act.kind === 'remove') {
      view.current?.handToAtom(act.id);
      await sleep(240); if (!alive()) return;
      view.current?.handPinch(true);
      await sleep(150);
      setAtoms(v => v.filter(a => a.id !== act.id));
      setBonds(v => v.filter(b => b.a !== act.id && b.b !== act.id));
      emitOp(`remove:#${act.id}`, 'agent');
      await sleep(140);
      view.current?.handPinch(false);
    } else if (act.kind === 'unbond') {
      // 拆掉目标里没有的键（学生插手连错的）：手从一端捏到另一端。
      view.current?.handToAtom(act.a);
      await sleep(220); if (!alive()) return;
      view.current?.handPinch(true);
      view.current?.handToAtom(act.b);
      await sleep(280); if (!alive()) return;
      setBonds(v => v.filter(b => bondKey(b.a, b.b) !== bondKey(act.a, act.b)));
      emitOp(`unbond:#${act.a}-#${act.b}`, 'agent');
      await sleep(150);
      view.current?.handPinch(false);
    } else {
      view.current?.handToAtom(act.a);
      await sleep(220); if (!alive()) return;
      view.current?.handPinch(true);
      view.current?.handToAtom(act.b);
      await sleep(280); if (!alive()) return;
      agentBond(act.a, act.b, act.order);
      await sleep(150);
      view.current?.handPinch(false);
    }
  };

  /**
   * 闭环搭建器：感知（molRef 最新原子/键）→ 规划（planBuild 求差）→ 预测（世界模型 = 判题内核）
   * → 手到位执行 → 复核（实际 vs 预测，不符就解释并在下一轮重规划）→ 达成后收尾 + 苏格拉底反问。
   * 学生插手（disturb）不取消演示：等安静 1.2 秒后重新感知、自适应继续；清空画布则优雅收场。
   */
  const runBuildLoop = async (script: string, voice: (text: string) => void = notify) => {
    const spec = MOLECULE_DEMOS[script];
    if (!spec) return;
    const alive = beginDemo();
    disturbRef.current = 0;
    view.current?.handShow(true);
    view.current?.handToFree();
    // 来源必须标 agent：标成 mouse 的话控制器会把它当成学生清空画布（软打断），
    // 循环一看画布空了就“优雅收场”——画布上只要有东西，演示就必被打断。
    clearAll(true, 'agent');
    await sleep(480); if (!alive()) { exitDemo(alive); return; }
    const goal = goalFromSpec(spec);
    let seenDisturb = 0;
    for (let guard = 0; guard < 220; guard++) {
      if (!alive()) return;
      if (disturbRef.current && Date.now() - disturbRef.current < 1200) { await sleep(180); continue; }
      if (disturbRef.current !== seenDisturb) {
        seenDisturb = disturbRef.current;
        if (!molRef.current.atoms.length) {
          voice('好，画布空了——想再看一遍就说"搭一个"分子名。');
          view.current?.handShow(false);
          return;
        }
        voice('灵犀注意到你动了画布——重新看一眼，接着搭。');
      }
      const { atoms: curAtoms, bonds: curBonds } = molRef.current;
      const actions = planBuild(goal, curAtoms, curBonds);
      if (!actions.length) break;
      const act = actions[0];
      const pred = predictState(curAtoms, curBonds, act);
      await performAction(act, alive);
      if (!alive()) { exitDemo(alive); return; }
      await sleep(320);
      if (!alive()) { exitDemo(alive); return; }
      if (pred.formula !== molecularFormula(molRef.current.atoms)) {
        voice('和你动手的时候撞上了——没关系，灵犀重新看一眼，接着搭。');
      }
    }
    if (!alive()) return;
    view.current?.handShow(false);
    const f = molecularFormula(molRef.current.atoms);
    const ok = validateMolecule(molRef.current.atoms, molRef.current.bonds).ok;
    const name = moleculeName(molRef.current.atoms, molRef.current.bonds);
    voice(ok
      ? `搭好了：${f}${name ? `（${name}）` : ''}。${spec.summary}${spec.quiz ? ` 想一想：${spec.quiz}` : ''}`
      : `这一轮搭到接近了——当前是 ${f}。哪里不对，可以问灵犀，或者说"再来一遍"。`);
  };

  /** 推氢回弹：把一个末端氢拖离理想位、松手——理想几何缓动把它弹回 VSEPR 的位置。 */
  const runSpringback = async (voice: (text: string) => void = notify) => {
    if (geoMode !== 'vsepr') { voice('推氢回弹要在「理想 VSEPR」几何下看——先在工具栏切过去。'); return; }
    const target = molRef.current.atoms.find(a => a.el === 'H'
      && molRef.current.bonds.filter(b => b.a === a.id || b.b === a.id).reduce((s, b) => s + b.order, 0) === 1);
    if (!target) { voice('画布上还没有带氢的分子——先搭一个再试。'); return; }
    const alive = beginDemo();
    view.current?.handShow(true);
    view.current?.handToAtom(target.id);
    await sleep(420); if (!alive()) { exitDemo(alive); return; }
    view.current?.handPinch(true);
    await sleep(220); if (!alive()) { exitDemo(alive); return; }
    view.current?.nudgeAtom(target.id);
    await sleep(760);
    view.current?.handPinch(false);
    await sleep(950);
    exitDemo(alive);
    if (!alive()) return;
    voice('看——松手后它弹回了理想位置。几何不是灵犀规定的，是 VSEPR 这个"环境的约束"。');
  };

  /** 点选语义：第一个=选中；第二个 → 无键成键、单键升双键、双键断开。 */
  const handleAtomClick = (id: number) => {
    const cur = live.current.selected;
    if (cur == null) { setSelected(id); emitOp(`select:#${id}`); notify(`选中 ${ELEMENT_ZH[atoms.find(a => a.id === id)!.el]} 原子 #${id}——再点另一个原子成键。`); return; }
    if (cur === id) { setSelected(null); emitOp(`deselect:#${id}`); notify('已取消选中。'); return; }
    const key = bondKey(cur, id);
    const existing = bonds.find(b => bondKey(b.a, b.b) === key);
    pushUndo('mouse'); // 只有改动画布的成键/升键/断键可撤销，单纯选中不入栈
    if (!existing) {
      setBonds(v => [...v, { a: Math.min(cur, id), b: Math.max(cur, id), order: 1 }]);
      emitOp(`bond:#${cur}-#${id}:1`);
      notify('已成键（单键）。再对同一对原子点选可升级为双键。');
    } else if (existing.order === 1) {
      setBonds(v => v.map(b => (bondKey(b.a, b.b) === key ? { ...b, order: 2 as const } : b)));
      emitOp(`bond:#${cur}-#${id}:2`);
      notify('已升级为双键。再点选一次则断开。');
    } else {
      setBonds(v => v.filter(b => bondKey(b.a, b.b) !== key));
      emitOp(`unbond:#${cur}-#${id}`);
      notify('已断开该键。');
    }
    setSelected(null);
  };

  // 手势：把捏合/移动换算成画布归一化坐标交给视图（与鼠标同一路径）。
  useScenePolicy('chem-molecule', sample => {
    if (!host.current) return;
    if (sample.phase === 'cancel') { view.current?.pointer('cancel', 0, 0); return; }
    const rect = host.current.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (sample.x * window.innerWidth - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (sample.y * window.innerHeight - rect.top) / rect.height));
    view.current?.pointer(sample.phase, nx, ny);
  });
  // 滚轮缩放画布：非被动监听，缩放时页面不跟着滚动（React 的 onWheel 是被动的，preventDefault 不生效）。
  useWheel(host, d => view.current?.zoom(d > 0 ? 0.2 : -0.2), active);

  // 场景级语音：添加元素 / 删除选中 / 清除重来 / 停手 / 语音直通灵犀演示（"搭一个水分子""演示甲烷"）。
  const lastVoice = useRef({ text: '', at: 0 });
  useSceneVoicePolicy('chem-molecule', text => {
    const t = text.replace(/\s/g, '');
    if (t.includes('停下') || t.includes('停手') || t.includes('别动') || t.includes('停止演示')) {
      cancelAgentDemo(); notify('灵犀已停手。'); return true;
    }
    const el = (['氢', '碳', '氮', '氧'] as const).find(z => t.includes(`添加${z}`) || t.includes(`来一个${z}`));
    if (el) {
      const e = (Object.keys(ELEMENT_ZH) as Element[]).find(k => ELEMENT_ZH[k] === el)!;
      addAtom(e, 'voice');
      const msg = `已添加${el}原子`;
      const now = performance.now();
      if (lastVoice.current.text !== msg || now - lastVoice.current.at > 10000) {
        lastVoice.current = { text: msg, at: now };
        const ms = speak(msg);
        if (ms) pauseRecognition(ms + 800);
      }
      return true;
    }
    // “再来一遍”：搭建收尾语里承诺过的入口（之前没有任何规则认领这句话）。
    if (t.includes('再来一遍') || t.includes('再来一次')) {
      if (lastDemo.current) requestDemo(lastDemo.current.script, lastDemo.current.zh);
      else notify('还没有演示过——可以说“搭一个水分子”。');
      return true;
    }
    if (t.includes('搭') || t.includes('演示')) {
      const demo = matchMoleculeDemo(t);
      if (demo) { requestDemo(demo.script, demo.zh); return true; }
    }
    if (t.includes('推')) { requestDemo('demo-springback', ''); return true; }
    if (t.includes('删除')) { removeSelected('voice'); return true; }
    if (t.includes('清除') || t.includes('重来')) { clearAll(false, 'voice'); return true; }
    return false;
  });

  useEffect(() => bus.subscribe(e => {
    lastActivity.current = Date.now();
    if (e.scene !== 'chem-molecule' && e.intent !== 'switch') return;
    if (e.intent === 'hint') setHint(v => Math.min(2, v + 1));
    if (e.intent === 'reset') {
      setPred(0); setVerdictA(null); setExplanation(''); setCompleted(false); setHint(0); setStartedAt(Date.now());
      setSavedC([]); undoRef.current = [];
    }
    if (e.intent === 'undo') {
      const prev = undoRef.current.pop();
      if (!prev) { notify('没有可撤销的操作。'); return; }
      setAtoms(prev.atoms); setBonds(prev.bonds); setSelected(prev.selected);
      emitOp('undo');
      notify('已撤销上一步。');
    }
    if (e.intent === 'predict' && task === 'A') {
      const ok = pred === aQuiz.ans;
      setVerdictA(ok);
      // 判题后即锁定（对错都锁）：答案已经公布，再让学生“重选”只是把公布答案抄一遍。
      notify(ok ? `✓ 正确！${ELEMENT_ZH[aQuiz.el]}原子的价数是 ${aQuiz.ans}。用托盘搭一下验证吧。`
        : `✗ 不对——${ELEMENT_ZH[aQuiz.el]}原子的价数是 ${aQuiz.ans}。用托盘搭一个含${ELEMENT_ZH[aQuiz.el]}的分子验证，或点“换一题”再练。`);
    }
    if (e.intent === 'submit') { setCompleted(true); notify(`任务已完成，用时 ${Math.round((Date.now() - startedAt) / 1000)} 秒。`); }
  }), [task, pred, aQuiz, startedAt, notify]);

  useEffect(() => {
    if (!active) { setStalled(false); return; }
    lastActivity.current = Date.now(); setStalled(false);
    const timer = setInterval(() => setStalled(Date.now() - lastActivity.current > 60000 && !completed), 5000);
    return () => clearInterval(timer);
  }, [active, completed]);

  useSceneSnapshot('chem-molecule', () => ({
    startedAt: new Date(startedAt).toISOString(), durationSeconds: Math.round((Date.now() - startedAt) / 1000),
    task, geoMode,
    atomCount: atoms.length, bondCount: bonds.length,
    formula, nameZh, valid: validation.ok, errors: validation.errors.map(e => e.detail),
    valenceHint: freeValenceHint(atoms, bonds),
    hints: hint, explanation, completed,
    quiz: task === 'A' ? { element: aQuiz.el, prediction: pred || null, correct: verdictA } : null,
    construct: task === 'B' ? { target: bTarget.formula, satisfied: bSatisfied } : null,
    compare: task === 'C' ? { saved: savedC.map(s => s.formula), satisfied: cSatisfied } : null,
  }));

  const HINTS: Record<Task, string[]> = {
    free: ['从托盘添加几个原子，点选两个原子即可成键。', '同一对原子再点一次升为双键，再点一次断开。', '按住原子拖动可以摆姿势（不影响判题）。'],
    A: ['价数 = 能形成的键数：氢 1、氧 2、氮 3、碳 4。', '想最外层电子：氧有 6 个，还差 2 个凑 8。', '提交后用托盘现场搭一下验证你的答案。'],
    B: ['先摆够原子，再逐对点选成键；每个原子都要连满价键。', '氧气、二氧化碳需要双键：O=O、O=C=O。', '右栏会实时显示化学式和超价/不连通提示。'],
    C: ['用 4 个碳和 10 个氢：先搭一条直链（正丁烷），保存为对比①。', '再搭一个中心碳连三个碳的“叉”（异丁烷），保存为对比②。', '两种结构化学式相同、连接方式不同——这就是同分异构体。'],
  };

  /** 任务 C 保存：先把关（合格的 C4H10 完整分子，且与对比① 连法不同），不合格就说明差在哪。 */
  const saveC = () => {
    const issue = cIssueOf({ atoms, bonds }, formula);
    if (issue) { notify(`还不能保存：${issue}。`); return; }
    if (savedC.length === 1 && !isomerDifferent(savedC[0].atoms, savedC[0].bonds, atoms, bonds)) {
      notify('这个结构与对比① 的连接方式相同——换一种连法再保存。'); return;
    }
    const name = nameZh ?? '';
    setSavedC(v => [...v, { atoms: [...atoms], bonds: bonds.map(b => ({ ...b })), formula, name }].slice(0, 2));
    notify(`已保存为对比${savedC.length + 1}：${name || formula}。`);
  };

  return <section className="panel" hidden={!active}>
    <div className="task-head">
      <div><div className="eyebrow">化学 · 分子与价键</div><h2>分子搭建</h2></div>
      <button onClick={() => emit('reset')}>重置任务</button>
    </div>
    <div className="presets">
      <button className={task === 'free' ? 'selected' : ''} onClick={() => { setTask('free'); emit('reset'); }}>演示模式</button>
      <button className={task === 'A' ? 'selected' : ''} onClick={() => { setTask('A'); emit('reset'); setAIndex(0); }}>任务 A · 价键预测</button>
      <button className={task === 'B' ? 'selected' : ''} onClick={() => { setTask('B'); emit('reset'); setBIndex(0); }}>任务 B · 搭出目标分子</button>
      <button className={task === 'C' ? 'selected' : ''} onClick={() => { setTask('C'); emit('reset'); }}>任务 C · 同分异构体</button>
    </div>
    <div className="task-card">{task === 'free' ? '从托盘添加原子，指向一个原子捏合（或鼠标点击）选中，再点另一个原子即成键；同一对再点升为双键、再点断开。按住原子可拖动摆姿势。'
      : task === 'A' ? `预测：一个${ELEMENT_ZH[aQuiz.el]}原子最多能形成几个键？提交后用托盘现场搭一下验证。`
      : task === 'B' ? `目标：搭出「${bTarget.zh}」（${bTarget.formula}）。要求是完整分子：无超价、整体连通、每个原子都连满价键。达成后补充解释并提交。`
      : '用 4 个碳和 10 个氢搭出两种不同的连接方式（如直链与叉链），分别保存为对比①②——化学式相同而结构不同，即同分异构体。'}</div>
    <div className="toolbar" style={{ marginTop: 12 }}>
      {ELEMENTS.map(el => <button key={el} onClick={() => addAtom(el)}>添加{ELEMENT_ZH[el]}</button>)}
      <button onClick={() => removeSelected()}>删除选中</button>
      <button onClick={() => clearAll()}>清空画布</button>
      <button onClick={() => setGeoMode(m => (m === 'vsepr' ? 'free' : 'vsepr'))}
        title="理想 VSEPR：原子回到价层电子对互斥模型的理想位置（拖动后松手会弹回）；自由摆放保留弹簧布局，可随意摆姿势。">几何：{geoMode === 'vsepr' ? '理想 VSEPR' : '自由摆放'}</button>
      <span className="help">点选两个原子=成键；已键合再点=升双键；再点=断键。Ctrl+Z 可撤销。语音可说“添加氧”“删除”“清除”“搭一个水分子”。</span>
    </div>
    <div className="geo-host" ref={host} role="img" aria-label="分子画布"
      onPointerDown={e => {
        if (e.button !== 0 || e.isPrimary === false) return; // 只认左键/主指针
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 合成事件没有活动指针 */ }
        const r = e.currentTarget.getBoundingClientRect(); view.current?.pointer('start', (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
      }}
      onPointerMove={e => { if (e.isPrimary === false) return; const r = e.currentTarget.getBoundingClientRect(); view.current?.pointer('update', (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height); }}
      onPointerUp={e => { if (e.isPrimary === false) return; const r = e.currentTarget.getBoundingClientRect(); view.current?.pointer('end', (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height); }}
      onPointerCancel={() => view.current?.pointer('cancel', 0, 0)}>
      <MoleculeView hostRef={host} ref={view} atoms={atoms} bonds={bonds} selectedId={selected} focusId={focusId} active={active} onAtomClick={handleAtomClick} targets={targets} fullIds={fullIds} />
    </div>
    <aside className="side" style={{ marginTop: 16 }}>
      <div className="panel prediction">
        <h3>① {task === 'A' ? '价键预测' : task === 'B' ? '构造目标' : task === 'C' ? '异构对比' : '当前分子'}</h3>
        {task === 'A' ? <>
          <p className="help">一个{ELEMENT_ZH[aQuiz.el]}原子最多形成几个键？</p>
          <div className="chips">{[1, 2, 3, 4].map(n => <button key={n} disabled={verdictA !== null} className={pred === n ? 'selected' : ''} onClick={() => setPred(n as 1 | 2 | 3 | 4)}>{n}</button>)}</div>
          <button className="primary" disabled={!pred || verdictA !== null} onClick={() => emit('predict', String(pred))}>提交预测</button>
          {verdictA !== null && <p className="notice">{verdictA ? `✓ 正确！${ELEMENT_ZH[aQuiz.el]}的价数是 ${aQuiz.ans}。` : `✗ ${ELEMENT_ZH[aQuiz.el]}的价数是 ${aQuiz.ans}。`}</p>}
          {/* 换题 = 新的一题：上一题的“已完成”与解释清掉，否则下一题永远提交不了。 */}
          <button onClick={() => { setAIndex((aIndex + 1) % A_QUIZ.length); setPred(0); setVerdictA(null); setHint(0); setCompleted(false); setExplanation(''); notify('已切换到新题目。'); }}>换一题</button>
        </> : task === 'B' ? <>
          <p>目标：<b>{bTarget.zh}（{bTarget.formula}）</b></p>
          <p className={bSatisfied ? 'notice' : 'help'}>{bSatisfied ? `✓ 达成！当前分子 ${formula} 完整且与目标一致。补充解释后提交。` : `当前 ${formula}——还要满足：无超价、整体连通、每个原子都连满价键。`}</p>
          <button onClick={() => { const next = (bIndex + 1) % B_TARGETS.length; setBIndex(next); setCompleted(false); setExplanation(''); setHint(0); notify(`新目标：搭出${B_TARGETS[next].zh}（${B_TARGETS[next].formula}）。`); }}>换一个目标</button>
        </> : task === 'C' ? <>
          {savedC.length === 0 && <p className="help">还没有保存的结构。搭好第一种后保存为对比①。</p>}
          {savedC.map((s, i) => <p key={i} className="help">对比{i + 1}：{s.formula}{s.name ? ` · ${s.name}` : ''}（{s.atoms.length} 个原子，{s.bonds.length} 根键）{' '}
            <button aria-label={`移除对比${i + 1}`} onClick={() => { setSavedC(v => v.filter((_, j) => j !== i)); notify(`已移除对比${i + 1}，可以重新搭一个保存。`); }}>移除</button></p>)}
          <div className="task-actions">
            <button disabled={!atoms.length || savedC.length >= 2} onClick={saveC}>保存为对比{savedC.length + 1}</button>
          </div>
          {savedC.length === 2 && <p className={cSatisfied ? 'notice' : 'help'}>{cSatisfied ? '✓ 两种结构化学式相同、连接方式不同——同分异构体达成！' : '两种结构的连接方式不满足同分异构条件——点“移除”去掉一个，换一种连法重新搭。'}</p>}
        </> : <p>{atoms.length ? `共 ${atoms.length} 个原子、${bonds.length} 根键。` : '画布为空。从上方托盘添加原子开始。'}</p>}
      </div>
      <div className="panel result">
        <h3>② 分子状态</h3>
        <div className="big-number" style={{ fontSize: 30 }}>{formula}</div>
        {nameZh && <p className="help">中文名：{nameZh}</p>}
        {validation.ok
          ? <p className="help">{atoms.length ? '✓ 合法分子：无超价、整体连通。' : '空画布。'}</p>
          : <div>{validation.errors.map((e, i) => <p key={i} className="notice" style={{ marginTop: 8 }}>⚠ {e.detail}</p>)}</div>}
        <p className="help">{freeValenceHint(atoms, bonds)}</p>
        {geoLines.length > 0 && <p className="help">中心原子几何（VSEPR 近似）：{geoLines.slice(0, 3).join('；')}{geoLines.length > 3 ? ' 等' : ''}。</p>}
        <p className="help">判题 = 价键规则 + 连通性 + 分子式（教科书惯例顺序），全部离线确定性计算。</p>
      </div>
      <div className="panel hint">
        <h3>③ 提示与反思</h3>
        <button onClick={() => emit('hint')}>请求提示 {hint}/2</button>
        <p>{HINTS[task][Math.min(hint, 2)]}</p>
        {stalled && <p className="notice">已经停留超过 60 秒没有新操作。可以先自己再试一次，也可以点上面的“请求提示”。</p>}
        <textarea className="reflection" aria-label="分子观察解释" rows={3} value={explanation}
          placeholder={task === 'A' ? '价数和最外层电子有什么关系？' : task === 'B' ? '这个分子的结构是怎样的？' : '两种结构的相同与不同分别是什么？'}
          onChange={e => setExplanation(e.target.value)} />
        {task !== 'free' && <button className="primary" disabled={!explanation.trim() || (task === 'A' ? !verdictA : task === 'B' ? !bSatisfied : !cSatisfied) || completed} onClick={() => emit('submit', explanation)}>{completed ? '任务已完成 ✓' : '提交观察解释'}</button>}
      </div>
    </aside>
  </section>;
}
