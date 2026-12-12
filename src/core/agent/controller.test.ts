import { describe, expect, it, vi } from 'vitest';
import { createAgentController, type AgentControllerDeps } from './controller';
import type { SceneId } from '../interaction';

function makeDeps(over: Partial<AgentControllerDeps> = {}) {
  const say = vi.fn();
  const appendDelta = vi.fn();
  const emit = vi.fn();
  const onStateChange = vi.fn();
  let t = 1_000_000;
  const deps: AgentControllerDeps = {
    scene: () => 'chem-molecule' as SceneId,
    getSnapshot: () => ({}),
    getAdapter: () => undefined,
    say, appendDelta, emit, onStateChange,
    now: () => t,
    ...over,
  };
  return { deps, say, appendDelta, emit, onStateChange, advance: (ms: number) => { t += ms; } };
}

const SNAPSHOT_B = {
  task: 'B', completed: false, atomCount: 1, bondCount: 0, formula: 'H', valid: true, errors: [], hints: 0,
  construct: { target: 'H2O', satisfied: false }, quiz: null, compare: null,
};

describe('灵犀运行时控制器', () => {
  it('未登记适配器的场景不决策', async () => {
    const d = makeDeps();
    const ctl = createAgentController(d.deps);
    await ctl.poll();
    expect(d.say).not.toHaveBeenCalled();
  });

  it('轮询命中规则 → 说话；同一触发键冷却期内不重复', async () => {
    const d = makeDeps({
      getSnapshot: () => ({ task: 'B', completed: false, atomCount: 6, errors: ['碳原子（#3）的键数 5 超过了它的价数 4'], construct: null }),
      getAdapter: () => ({ run: vi.fn(), cancel: vi.fn() }),
    });
    const ctl = createAgentController(d.deps);
    await ctl.poll();
    expect(d.say).toHaveBeenCalledWith(expect.stringContaining('碳原子（#3）的键数 5'));
    d.say.mockClear();
    d.advance(1000);
    await ctl.poll();
    expect(d.say).not.toHaveBeenCalled();
    d.advance(90_000);
    await ctl.poll();
    expect(d.say).toHaveBeenCalledWith(expect.stringContaining('碳原子（#3）的键数 5'));
  });

  it('提议路径：等待确认，acceptOffer 后才执行 say+demo 并记录 agent·run 事件', async () => {
    const run = vi.fn(async () => { /* 演示脚本即刻完成 */ });
    const d = makeDeps({ getSnapshot: () => SNAPSHOT_B, getAdapter: () => ({ run, cancel: vi.fn() }) });
    const ctl = createAgentController(d.deps);
    d.advance(30_000);                              // 任务 B 提议有“停手 20 秒”门控
    await ctl.poll();
    expect(d.onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ offer: { label: expect.stringContaining('水') } }));
    expect(run).not.toHaveBeenCalled();
    await ctl.acceptOffer();
    expect(run).toHaveBeenCalledWith('demo-water', undefined, expect.any(Function));
    const kinds = d.emit.mock.calls.map(c => `${c[0].source}·${c[0].intent}/${c[0].phase}${c[0].value ? ':' + c[0].value : ''}`);
    expect(kinds).toContain('agent·run/start:demo-water');
    expect(kinds).toContain('agent·run/end:demo-water');
  });

  it('学生操作打断演示：调用适配器 cancel、不再发 end、恢复 idle', async () => {
    const gate: { release: (() => void) | null } = { release: null };
    const run = vi.fn(() => new Promise<void>(r => { gate.release = r; }));
    const cancel = vi.fn();
    const d = makeDeps({ getSnapshot: () => SNAPSHOT_B, getAdapter: () => ({ run, cancel }) });
    const ctl = createAgentController(d.deps);
    d.advance(30_000);
    await ctl.poll();
    const accepting = ctl.acceptOffer();
    await Promise.resolve(); // 让 executeSteps 走到 await adapter.run
    expect(d.onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'acting' }));
    ctl.onBusEvent({ scene: 'chem-molecule', source: 'mouse', intent: 'drag', phase: 'end' });
    expect(cancel).toHaveBeenCalledTimes(1);
    gate.release?.();
    await accepting;
    const kinds = d.emit.mock.calls.map(c => `${c[0].intent}/${c[0].phase}`);
    expect(kinds).toContain('run/start');
    expect(kinds).not.toContain('run/end');
    expect(d.onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'idle', offer: null }));
  });

  it('软打断：适配器实现 disturb 时学生操作不取消演示，run/end 正常发出', async () => {
    const gate: { release: (() => void) | null } = { release: null };
    const run = vi.fn(() => new Promise<void>(r => { gate.release = r; }));
    const cancel = vi.fn();
    const disturb = vi.fn();
    const d = makeDeps({ getSnapshot: () => SNAPSHOT_B, getAdapter: () => ({ run, cancel, disturb }) });
    const ctl = createAgentController(d.deps);
    d.advance(30_000);
    await ctl.poll();
    const accepting = ctl.acceptOffer();
    await Promise.resolve();
    ctl.onBusEvent({ scene: 'chem-molecule', source: 'mouse', intent: 'drag', phase: 'end' });
    expect(disturb).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
    expect(d.onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'acting' }));
    gate.release?.();
    await accepting;
    const kinds = d.emit.mock.calls.map(c => `${c[0].intent}/${c[0].phase}`);
    expect(kinds).toContain('run/end');
  });

  it('提问：流式增量写入气泡；unconfigured 回退提示', async () => {
    const d = makeDeps({
      askStream: vi.fn(async (_q, _h, _p, onDelta) => { onDelta('斜率是方向的变化率。'); return 'ok' as const; }),
      getAdapter: () => ({ run: vi.fn(), cancel: vi.fn() }),
    });
    const ctl = createAgentController(d.deps);
    await ctl.ask('什么是斜率？');
    expect(d.say).toHaveBeenCalledWith('');
    expect(d.appendDelta).toHaveBeenCalledWith('斜率是方向的变化率。');
    expect(d.onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'idle' }));

    const d2 = makeDeps({
      askStream: vi.fn(async () => 'unconfigured' as const),
      getAdapter: () => ({ run: vi.fn(), cancel: vi.fn() }),
    });
    await createAgentController(d2.deps).ask('为什么？');
    expect(d2.say.mock.calls.some(c => String(c[0]).includes('.env'))).toBe(true);
  });

  it('关闭后不再轮询；场景切换清冷却并复位', async () => {
    const cancel = vi.fn();
    const gate: { release: (() => void) | null } = { release: null };
    const run = vi.fn(() => new Promise<void>(r => { gate.release = r; }));
    const d = makeDeps({ getSnapshot: () => SNAPSHOT_B, getAdapter: () => ({ run, cancel }) });
    const ctl = createAgentController(d.deps);
    d.advance(30_000);
    await ctl.poll();
    const accepting = ctl.acceptOffer();
    await Promise.resolve();
    ctl.onSceneChange();
    expect(cancel).toHaveBeenCalledTimes(1);
    gate.release?.();
    await accepting;
    ctl.setEnabled(false);
    expect(d.onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'off' }));
    d.say.mockClear();
    await ctl.poll();
    expect(d.say).not.toHaveBeenCalled();
  });

  it('切换场景：取消的是“发起演示的那个场景”的适配器，而不是切换后的当前场景', async () => {
    let current: SceneId = 'chem-molecule';
    const gate: { release: (() => void) | null } = { release: null };
    const molRun = vi.fn(() => new Promise<void>(r => { gate.release = r; }));
    const molCancel = vi.fn();
    const fnCancel = vi.fn();
    const d = makeDeps({
      scene: () => current,
      getSnapshot: s => (s === 'chem-molecule' ? SNAPSHOT_B : {}),
      getAdapter: s => (s === 'chem-molecule' ? { run: molRun, cancel: molCancel } : { run: vi.fn(), cancel: fnCancel }),
    });
    const ctl = createAgentController(d.deps);
    d.advance(30_000);
    await ctl.poll();
    const accepting = ctl.acceptOffer();
    await Promise.resolve();
    expect(molRun).toHaveBeenCalledTimes(1);
    // React 层的真实次序：switch 事件先到，场景切换后 onSceneChange 才被调用。
    ctl.onBusEvent({ scene: 'chem-molecule', source: 'mouse', intent: 'switch', phase: 'end' });
    current = 'functions';
    ctl.onSceneChange();
    expect(molCancel).toHaveBeenCalledTimes(1);
    expect(fnCancel).not.toHaveBeenCalled();
    gate.release?.();
    await accepting;
    expect(d.emit.mock.calls.map(c => `${c[0].intent}/${c[0].phase}`)).not.toContain('run/end');
  });

  it('语音直通演示：与规则触发的演示走同一通道——记录 agent·run、占用演示态、正忙/关闭时拒绝', async () => {
    const gate: { release: (() => void) | null } = { release: null };
    const run = vi.fn(() => new Promise<void>(r => { gate.release = r; }));
    const d = makeDeps({ getAdapter: () => ({ run, cancel: vi.fn() }) });
    const ctl = createAgentController(d.deps);
    expect(ctl.requestDemo('chem-molecule', 'demo-water', '看好了')).toBe('started');
    expect(run).toHaveBeenCalledWith('demo-water', '看好了', expect.any(Function));
    expect(ctl.requestDemo('chem-molecule', 'demo-oxygen')).toBe('busy');   // 演示中不叠第二场（两场会互删原子）
    expect(run).toHaveBeenCalledTimes(1);
    gate.release?.();
    await new Promise(r => setTimeout(r, 0));
    const kinds = d.emit.mock.calls.map(c => `${c[0].source}·${c[0].intent}/${c[0].phase}:${c[0].value}`);
    expect(kinds).toEqual(['agent·run/start:demo-water', 'agent·run/end:demo-water']);
    expect(d.onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'idle' }));
    ctl.setEnabled(false);
    expect(ctl.requestDemo('chem-molecule', 'demo-water')).toBe('off');
  });

  it('学生开口请求演示时，正在进行的主动改写让位', async () => {
    let captured: AbortSignal | undefined;
    let release!: (s: 'ok') => void;
    const run = vi.fn(async () => {});
    const d = makeDeps({
      getSnapshot: () => SNAPSHOT_B, getAdapter: () => ({ run, cancel: vi.fn() }),
      narratePlan: vi.fn((_p, _plan, _cb, signal?: AbortSignal) => { captured = signal; return new Promise<'ok'>(r => { release = r; }); }),
    });
    const ctl = createAgentController(d.deps);
    d.advance(30_000);
    const polling = ctl.poll();
    await Promise.resolve(); await Promise.resolve();
    expect(d.onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'thinking' }));
    expect(ctl.requestDemo('chem-molecule', 'demo-water')).toBe('started');
    expect(captured?.aborted).toBe(true);
    release('ok');
    await polling;
    await new Promise(r => setTimeout(r, 0));
    expect(run).toHaveBeenCalledTimes(1);
    expect(d.appendDelta).not.toHaveBeenCalled();     // 被让位的旧流一个字也没写进气泡
  });

  it('改写进行中切换场景：中止 LLM 流，旧流的增量不再写入新场景', async () => {
    let current: SceneId = 'chem-molecule';
    let captured: AbortSignal | undefined;
    let release!: (s: 'ok') => void;
    const d = makeDeps({
      scene: () => current, getSnapshot: () => SNAPSHOT_B, getAdapter: () => ({ run: vi.fn(), cancel: vi.fn() }),
      narratePlan: vi.fn((_p, _plan, _cb, signal?: AbortSignal) => { captured = signal; return new Promise<'ok'>(r => { release = r; }); }),
    });
    const ctl = createAgentController(d.deps);
    d.advance(30_000);
    const polling = ctl.poll();
    await Promise.resolve(); await Promise.resolve();
    current = 'functions';
    ctl.onSceneChange();
    expect(captured?.aborted).toBe(true);
    expect(d.onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'idle', offer: null }));
    release('ok');
    await polling;
    expect(d.appendDelta).not.toHaveBeenCalled();
  });

  it('改写成功：说的和气泡里的是同一句（出声的是改写结果）；失败才朗读模板，并进入未配置退避', async () => {
    const speak = vi.fn();
    const ok = makeDeps({
      getSnapshot: () => SNAPSHOT_B, getAdapter: () => ({ run: vi.fn(), cancel: vi.fn() }), speak,
      narratePlan: vi.fn(async (_p, _plan, onDelta: (d: string) => void) => { onDelta('先想想'); onDelta('中心原子'); return 'ok' as const; }),
    });
    const okCtl = createAgentController(ok.deps);
    ok.advance(30_000);
    await okCtl.poll();
    expect(ok.appendDelta).toHaveBeenCalledWith('中心原子');
    expect(speak).toHaveBeenCalledWith('先想想中心原子');
    const template = ok.say.mock.calls[0][0];
    // 模板文案只在改写期间静默占位，从不出声
    expect(ok.say.mock.calls.filter(c => c[0] === template).every(c => c[1]?.silent === true)).toBe(true);

    const narrate = vi.fn(async () => 'unconfigured' as const);
    const fail = makeDeps({ getSnapshot: () => SNAPSHOT_B, getAdapter: () => ({ run: vi.fn(), cancel: vi.fn() }), speak, narratePlan: narrate });
    const ctl = createAgentController(fail.deps);
    fail.advance(30_000);
    await ctl.poll();
    expect(fail.say).toHaveBeenCalledWith(fail.say.mock.calls[0][0]);          // 模板照读（不带 silent）
    expect(speak).toHaveBeenCalledTimes(1);
    // 明确“未配置”后的 5 分钟内不再逐次请求：下一次触发直接读模板
    fail.advance(100_000);
    await ctl.poll();
    expect(narrate).toHaveBeenCalledTimes(1);
  });

  it('提议挂出后学生自己已经做到 → 确认时不再清空重搭', async () => {
    let snap: Record<string, unknown> = { ...SNAPSHOT_B };
    const run = vi.fn();
    const d = makeDeps({ getSnapshot: () => snap, getAdapter: () => ({ run, cancel: vi.fn() }) });
    const ctl = createAgentController(d.deps);
    d.advance(30_000);
    await ctl.poll();
    expect(d.onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ offer: expect.any(Object) }));
    snap = { ...SNAPSHOT_B, atomCount: 3, construct: { target: 'H2O', satisfied: true } };
    await ctl.acceptOffer();
    expect(run).not.toHaveBeenCalled();
    expect(d.say).toHaveBeenLastCalledWith(expect.stringContaining('自己做到'));
    expect(d.onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ offer: null, phase: 'idle' }));
  });

  it('大模型未配置：打字的“搭一个水分子”照样能演示；办不到的如实说明；额度用尽单独提示', async () => {
    const run = vi.fn(async () => {});
    const matchDemo = vi.fn((text: string) => (text.includes('水') ? { script: 'demo-water', announce: '看好了' } : null));
    const d = makeDeps({ askStream: vi.fn(async () => 'unconfigured' as const), getAdapter: () => ({ run, cancel: vi.fn(), matchDemo }) });
    const ctl = createAgentController(d.deps);
    await ctl.ask('搭一个水分子');
    expect(run).toHaveBeenCalledWith('demo-water', '看好了', expect.any(Function));
    await ctl.ask('为什么氧是二价');
    expect(d.say).toHaveBeenLastCalledWith(expect.stringContaining('.env'));

    const busy = makeDeps({ askStream: vi.fn(async () => 'busy' as const), getAdapter: () => ({ run: vi.fn(), cancel: vi.fn() }) });
    await createAgentController(busy.deps).ask('为什么');
    expect(busy.say).toHaveBeenLastCalledWith(expect.stringContaining('额度'));
  });

  it('演示脚本抛异常：照常记录 run/end、恢复待命并说明，不卡在“演示中”', async () => {
    const d = makeDeps({ getAdapter: () => ({ run: vi.fn(async () => { throw new Error('boom'); }), cancel: vi.fn() }) });
    const ctl = createAgentController(d.deps);
    ctl.requestDemo('chem-molecule', 'demo-water');
    await new Promise(r => setTimeout(r, 0));
    expect(d.emit.mock.calls.map(c => `${c[0].intent}/${c[0].phase}`)).toEqual(['run/start', 'run/end']);
    expect(d.say).toHaveBeenLastCalledWith(expect.stringContaining('出了点问题'));
    expect(d.onStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'idle' }));
  });

  it('学生的画布操作（point 事件）只软打断实现 disturb 的演示；灵犀自己的动作不算打断', async () => {
    const gate: { release: (() => void) | null } = { release: null };
    const run = vi.fn(() => new Promise<void>(r => { gate.release = r; }));
    const cancel = vi.fn();
    const disturb = vi.fn();
    const d = makeDeps({ getAdapter: () => ({ run, cancel, disturb }) });
    const ctl = createAgentController(d.deps);
    ctl.requestDemo('chem-molecule', 'demo-water');
    await Promise.resolve();
    ctl.onBusEvent({ scene: 'chem-molecule', source: 'mouse', intent: 'point', phase: 'end', value: 'clear' });
    expect(disturb).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
    ctl.onBusEvent({ scene: 'chem-molecule', source: 'agent', intent: 'point', phase: 'end', value: 'add:O' });
    expect(disturb).toHaveBeenCalledTimes(1);
    gate.release?.();
    await new Promise(r => setTimeout(r, 0));
    expect(cancel).not.toHaveBeenCalled();
  });
});
