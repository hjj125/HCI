import type { InteractionEvent, SceneId } from '../interaction';
import { cooledDown, decideRules } from './brain';
import type { AgentLlmStatus, AgentOp, AgentPerception, AgentPhase, AgentPlan, SceneAgentAdapter } from './types';

/**
 * 灵犀的运行时核心（框架无关，便于单测）：感知轮询 → 规则决策 → 执行行动。
 * React 层（useAgentRuntime）只负责把总线/服务/状态接进来，不包含决策逻辑。
 * 取消模型：gen 代际计数——打断或切换场景时自增，进行中的异步流程发现代际不符即退出。
 */

export type { AgentLlmStatus };

export type AgentControllerDeps = {
  scene: () => SceneId;
  getSnapshot: (scene: SceneId) => Record<string, unknown> | undefined;
  getAdapter: (scene: SceneId) => SceneAgentAdapter | undefined;
  /** 气泡说话（是否 TTS 由 React 层决定；传空串表示清空气泡）。
   *  silent=true 只改气泡不出声——LLM 改写期间先用模板文案占位，最终读的是改写后的那一句。 */
  say: (text: string, opts?: { silent?: boolean }) => void;
  /** 只出声不改气泡：LLM 改写完成后朗读气泡里的最终文案（未提供 = 不出声）。 */
  speak?: (text: string) => void;
  /** 流式追加到气泡（LLM 增量）。 */
  appendDelta: (delta: string) => void;
  /** 发出总线事件（学习记录 / 复用 hint 通道 / 记录 agent 演示）。 */
  emit: (e: InteractionEvent) => void;
  /** LLM 把规则计划的事实文案改写成口语引导；未提供表示关闭 LLM 层。signal 中止时不再产生增量。 */
  narratePlan?: (perception: AgentPerception, plan: AgentPlan, onDelta: (d: string) => void, signal?: AbortSignal) => Promise<AgentLlmStatus>;
  /** 学生自由提问（流式）；perception 供 LLM 上下文使用。 */
  askStream?: (question: string, history: { role: 'user' | 'assistant'; content: string }[], perception: AgentPerception, onDelta: (d: string) => void, signal?: AbortSignal) => Promise<AgentLlmStatus>;
  /** 状态变化回调（React 层镜像到 state）。 */
  onStateChange?: (s: { phase: AgentPhase; offer: { label: string } | null }) => void;
  now?: () => number;
  cooldownMs?: number;
};

export type DemoRequest = 'started' | 'busy' | 'off' | 'unavailable';

export type AgentController = {
  poll: () => Promise<void>;
  onBusEvent: (e: { scene: SceneId; source: string; intent: string; phase: string; value?: string }) => void;
  acceptOffer: () => Promise<void>;
  dismissOffer: () => void;
  ask: (question: string) => Promise<void>;
  setEnabled: (on: boolean) => void;
  /** 中止进行中的演示并复位（场景切换时由 React 层调用）。 */
  onSceneChange: () => void;
  /** 场景主动请求演示（语音直通等入口）：与规则触发的演示走同一通道——记录 agent·run、占用演示态、可被取消。
   *  灵犀关闭或正在演示时拒绝；正在改写/回答时让位（学生开口优先于主动解说）。 */
  requestDemo: (scene: SceneId, script: string, param?: string) => DemoRequest;
  /** 学生要求灵犀停手：硬取消进行中的演示与思考。 */
  cancelActing: () => void;
};

export function createAgentController(deps: AgentControllerDeps): AgentController {
  const now = () => deps.now?.() ?? Date.now();
  let phase: AgentPhase = 'idle';
  let gen = 0;
  let lastEventAt = now();
  let offer: AgentPlan['offer'] | null = null;
  /** 提议对应的触发键：学生点“看灵犀…”时重新核对前提（已经自己做到了就不再清空重搭）。 */
  let offerKey: string | null = null;
  /** 正在演示的场景——取消必须找“发起演示的那个场景”的适配器，而不是切换后的当前场景。 */
  let actingScene: SceneId | null = null;
  /** 进行中的 LLM 流（改写 / 回答）：切换场景或有新请求时中止，旧流不得写进新场景的气泡。 */
  let stream: AbortController | null = null;
  const ring: AgentPerception['events'] = [];
  const cooldowns = new Map<string, number>();
  const history: { role: 'user' | 'assistant'; content: string }[] = [];

  const setPhase = (p: AgentPhase) => { phase = p; notify(); };
  const setOffer = (o: AgentPlan['offer'] | null) => { offer = o; notify(); };
  const notify = () => deps.onStateChange?.({ phase, offer: offer ? { label: offer.label } : null });
  const busy = () => phase === 'thinking' || phase === 'acting';
  const abortStream = () => { stream?.abort(); stream = null; };

  function perceive(): AgentPerception {
    const scene = deps.scene();
    return {
      scene,
      snapshot: deps.getSnapshot(scene) ?? {},
      events: ring.slice(-20),
      idleMs: Math.max(0, now() - lastEventAt),
    };
  }

  /** 硬取消进行中的演示与思考：找发起场景的适配器收尾，并作废所有进行中的异步续体。 */
  const cancelActing = () => {
    if (!busy()) return;
    gen++;
    abortStream();
    const scene = actingScene ?? deps.scene();
    actingScene = null;
    deps.getAdapter(scene)?.cancel();
    setOffer(null); offerKey = null;
    if (phase !== 'off') setPhase('idle');
  };

  /** LLM 把模板文案改写成口语引导：失败回退模板。说的和气泡里的始终是同一句——
   *  改写期间气泡先显示模板（不出声），改写成功后朗读改写结果，失败才朗读模板。 */
  async function narrate(p: AgentPerception, plan: AgentPlan, myGen: number): Promise<void> {
    // 上一次明确拿到“未配置”后 5 分钟内不再逐次请求（省掉每次改写的等待与一次额度）。
    const unconfAt = cooldowns.get('llm-unconfigured');
    if (!deps.narratePlan || (unconfAt !== undefined && now() - unconfAt < 300_000)) { deps.say(plan.say); return; }
    setPhase('thinking');
    deps.say(plan.say, { silent: true });
    abortStream();
    const ctl = new AbortController(); stream = ctl;
    let replaced = false, full = '';
    const status = await deps.narratePlan(p, plan, d => {
      if (myGen !== gen || ctl.signal.aborted) return;
      if (!replaced) { replaced = true; deps.say(''); }
      full += d;
      deps.appendDelta(d);
    }, ctl.signal);
    if (stream === ctl) stream = null;
    if (myGen !== gen) return;
    if (status !== 'ok') {
      deps.say(plan.say);
      if (status === 'unconfigured') cooldowns.set('llm-unconfigured', now());
    } else if (full.trim()) {
      deps.speak?.(full);
    } else {
      deps.say(plan.say);
    }
    if (phase === 'thinking') setPhase('idle');
  }

  /** 顺序执行行动算子；say/hint 即时完成，demo 等待适配器脚本演完。返回是否完整执行。 */
  async function executeSteps(steps: AgentOp[], scene: SceneId, myGen: number): Promise<boolean> {
    for (const step of steps) {
      if (myGen !== gen) return false;
      if (step.op === 'say') { deps.say(step.text); continue; }
      if (step.op === 'hint') { deps.emit({ scene, source: 'agent', intent: 'hint', phase: 'end' }); continue; }
      const adapter = deps.getAdapter(scene);
      if (!adapter) continue;
      setPhase('acting');
      actingScene = scene;
      deps.emit({ scene, source: 'agent', intent: 'run', phase: 'start', value: step.script });
      try { await adapter.run(step.script, step.param, (text: string) => deps.say(text)); }
      catch { if (myGen === gen) deps.say('这一步演示出了点问题——灵犀先停一下，你可以自己动手试试。'); }
      finally {
        if (myGen === gen) {
          deps.emit({ scene, source: 'agent', intent: 'run', phase: 'end', value: step.script });
          actingScene = null;
        }
      }
      if (myGen !== gen) return false;
    }
    if (myGen === gen) setPhase('idle');
    return myGen === gen;
  }

  return {
    /** 周期轮询（约 2s）：仅在已启用、空闲且当前场景登记了适配器时决策。 */
    async poll() {
      if (phase === 'off' || busy()) return;
      // 场景在决策那一刻定格：随后的 await 期间即使切走，行动也只落在做出决策的那个场景。
      const scene = deps.scene();
      if (!deps.getAdapter(scene)) return;
      const t = now();
      const plan = decideRules(perceive());
      if (!plan || !cooledDown(plan.key, cooldowns, t, plan.cooldownMs ?? deps.cooldownMs ?? 90_000)) return;
      cooldowns.set(plan.key, t);
      const myGen = gen;
      const p = perceive();
      if (plan.offer) {
        setOffer(plan.offer); offerKey = plan.key;
        await narrate(p, plan, myGen);
        return;
      }
      await narrate(p, plan, myGen);
      if (myGen !== gen) return;
      await executeSteps(plan.steps, scene, myGen);
    },

    onBusEvent(e) {
      if (e.phase === 'update') return;
      lastEventAt = now();
      ring.push({ scene: e.scene, source: e.source, intent: e.intent, phase: e.phase, value: e.value });
      if (ring.length > 40) ring.splice(0, ring.length - 40);
      // 场景切换由 onSceneChange 统一硬取消（那时才知道发起演示的是哪个场景）。
      if (e.intent === 'switch') return;
      // 学生的操作打断正在进行的演示：适配器实现 disturb → 软打断（自行暂停-重感知-自适应继续）；
      // 未实现 → 硬取消（智能体不与学生抢画面）。智能体自己的动作（source=agent）不算打断。
      if (e.source !== 'agent' && phase === 'acting') {
        const adapter = deps.getAdapter(actingScene ?? deps.scene());
        if (adapter?.disturb) adapter.disturb();
        else cancelActing();
      }
    },

    async acceptOffer() {
      if (!offer || busy()) return;
      const steps = offer.steps;
      const key = offerKey;
      const scene = deps.scene();
      setOffer(null); offerKey = null;
      // 提议挂出后学生可能已经自己做到了（或画布变了）：执行前重新核对前提，不再清空重搭。
      if (key !== null) {
        const again = decideRules(perceive());
        if (!again || again.key !== key || !again.offer) {
          const construct = again == null ? perceive().snapshot.construct : null;
          const done = !!construct && typeof construct === 'object' && (construct as { satisfied?: unknown }).satisfied === true;
          deps.say(done ? '灵犀看到你已经自己做到了——不需要我演示啦。' : '情况有变化——灵犀先不演示，等一下再看看你的进度。');
          return;
        }
      }
      await executeSteps(steps, scene, gen);
    },

    dismissOffer() { setOffer(null); offerKey = null; },

    async ask(question) {
      const q = question.trim();
      if (!deps.askStream || !q) return;
      const scene = deps.scene();
      // 提问优先：中止进行中的演示与上一条未完成的回答（两条流交错会写坏气泡与历史）。
      cancelActing();
      const myGen = gen;
      setPhase('thinking');
      const entry = { role: 'user' as const, content: q };
      const payloadHistory = history.slice();
      history.push(entry);
      deps.say('');
      let text = '';
      abortStream();
      const ctl = new AbortController(); stream = ctl;
      const status = await deps.askStream(q, payloadHistory, perceive(), d => {
        if (myGen !== gen || ctl.signal.aborted) return;
        text += d;
        deps.appendDelta(d);
      }, ctl.signal);
      if (stream === ctl) stream = null;
      if (myGen !== gen) {
        // 被切换场景 / 新提问打断：这一问没有配对的回答，从历史里撤掉，避免留下悬空的用户消息。
        const i = history.indexOf(entry); if (i >= 0) history.splice(i, 1);
        return;
      }
      if (status !== 'ok') {
        const i = history.indexOf(entry); if (i >= 0) history.splice(i, 1);
        // 大模型未配置时规则助手仍然在线：能演示的场景把这句话当演示请求来办，办不到就如实说明。
        const demo = status === 'unconfigured' ? deps.getAdapter(scene)?.matchDemo?.(q) : null;
        if (demo) {
          setPhase('idle');
          await executeSteps([{ op: 'demo', script: demo.script, param: demo.announce }], scene, myGen);
          return;
        }
        deps.say(status === 'unconfigured'
          ? '灵犀的大模型还没有配置，回答不了自由问题：在项目根目录 .env 填入 DEEPSEEK_API_KEY 并重启服务即可开启。现在规则助手仍然在线——可以点“请求提示”，能演示的实验直接说“搭一个水分子”就行。'
          : status === 'busy'
            ? 'AI 接口正忙，或者今天的提问额度用完了（与地理讲解共用每日 300 次）。规则提示和演示不受影响，稍后再问。'
            : '这次没能连上 AI，稍后再问一次试试。');
      } else {
        history.push({ role: 'assistant', content: text });
        if (history.length > 10) history.splice(0, history.length - 10);
      }
      setPhase('idle');
    },

    setEnabled(on) {
      if (on && phase === 'off') { setPhase('idle'); return; }
      if (!on && phase !== 'off') {
        cancelActing();
        setOffer(null); offerKey = null;
        setPhase('off');
      }
    },

    onSceneChange() {
      cooldowns.clear();
      // 演示、改写、回答一律作废：旧场景的流与演示不得延续到新场景。
      cancelActing();
      setOffer(null); offerKey = null;
      ring.length = 0;
      if (phase !== 'off') setPhase('idle');
    },

    requestDemo(scene, script, param) {
      if (phase === 'off') return 'off';
      if (phase === 'acting') return 'busy';
      if (!deps.getAdapter(scene)) return 'unavailable';
      if (phase === 'thinking') cancelActing();
      void executeSteps([{ op: 'demo', script, param }], scene, gen);
      return 'started';
    },

    cancelActing,
  };
}
