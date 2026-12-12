import { useEffect, useRef, useState } from 'react';
import { bus } from '../../core/interaction';
import type { SceneProps } from '../types';
import { useScenePolicy, useSceneSettings, useServices } from '../../core/services';
import { SwipeDetector } from './pptGesture';
import { PowerPointPanel } from './PowerPointPanel';

const slideTitles = ['让知识，可以被操作', '先预测，再操作与验证', '一个平面，能切出哪些形状？'];
const slideTexts = [
  '通过身体动作、可见对象和即时反馈，连接课堂讲解与动手探究。',
  '进入白板画一个正方体，再进入几何任务，亲手探索切面变化。',
  '三角形、四边形、五边形、六边形……观察切面经过哪些面，尝试解释变化。',
];

/** 课件场景插件：应用内课件 / 本机 PowerPoint 放映控制 + 挥手翻页 + 激光笔。 */
export function SlidesScene({ active }: SceneProps) {
  const { notify } = useServices();
  const { laser, setLaser, pptMode, setPptMode, backgroundCamera, setBackgroundCamera } = useSceneSettings();
  const [slide, setSlide] = useState(0);
  const [images, setImages] = useState<string[]>([]);
  const [pptStatus, setPptStatus] = useState('尚未连接 PowerPoint');
  const [pptBusy, setPptBusy] = useState(false);
  const pptLock = useRef(false), pptLast = useRef(0);
  const swipe = useRef(new SwipeDetector());
  const urls = useRef<string[]>([]);
  useEffect(() => () => { urls.current.forEach(URL.revokeObjectURL); }, []);

  const emit = (intent: Parameters<typeof bus.emit>[0]['intent'], value?: string, source: Parameters<typeof bus.emit>[0]['source'] = 'mouse') =>
    bus.emit({ scene: 'slides', source, intent, phase: 'end', value });
  const toggleLaser = () => {
    setLaser(!laser);
    notify(laser ? '激光笔已关闭。' : '激光笔已开启 · 移动手指（未开摄像头时移动鼠标）即可指示重点。');
  };
  /** 连接状态文案：先看“连没连上”。服务端在未连接时一定带 error（多为 COM 报错原文），
   *  若先判 error，“连接失败，请先打开 PowerPoint”这句永远走不到，学生只能看到一串 HRESULT。 */
  const pptText = (data: { connected?: boolean; presenting?: boolean; file?: string; current?: number; total?: number; error?: string }) =>
    !data.connected
      ? /连接或控制失败/.test(data.error ?? '')
        ? '未检测到正在运行的 PowerPoint——请先打开 PowerPoint，再点“检测连接”。'
        : data.error ?? '未连接 PowerPoint。'
      : data.error ? '控制未完成：' + data.error
        : !data.presenting ? '已连接 ' + data.file + '；请先按 F5 开始放映'
          : `${data.file} · 第 ${data.current} / ${data.total} 页`;
  const pptControl = async (action: 'status' | 'next' | 'previous') => {
    if (pptLock.current || (action !== 'status' && Date.now() - pptLast.current < 900)) return;
    pptLock.current = true; setPptBusy(true); if (action !== 'status') pptLast.current = Date.now();
    try {
      const r = await fetch('/api/powerpoint?action=' + action, { method: 'POST', headers: { 'X-EmbodiedEdu': 'local-control' } });
      setPptStatus(pptText(await r.json()));
    } catch { setPptStatus('本地控制服务不可用，请在 Windows 上通过 npm run dev 启动。'); }
    finally { pptLock.current = false; setPptBusy(false); }
  };
  /** 导入图片课件：只收图片文件；非图片（改了扩展名的文档等）会变成坏页，直接拒收并说明。 */
  const importImages = (files: File[]) => {
    const images = files.filter(f => f.type.startsWith('image/'));
    if (!images.length) { notify(files.length ? '导入的文件不是图片（支持 PNG / JPEG / WebP），请重新选择。' : '没有读取到文件。'); return; }
    urls.current.forEach(URL.revokeObjectURL);
    urls.current = images.map(f => URL.createObjectURL(f));
    setImages([...urls.current]); setSlide(0);
    notify(`已导入 ${images.length} 页图片课件；可随时恢复内置课件。`);
  };
  const restoreBuiltin = () => {
    urls.current.forEach(URL.revokeObjectURL);
    urls.current = []; setImages([]); setSlide(0);
    notify('已恢复内置课件。');
  };

  // 手势策略：课件视图内左右挥手翻页；比“2”开关激光笔。
  useScenePolicy('slides', sample => {
    // 指令采样（比“2”等）不带位置（x、y 恒为 0）：不能进挥手检测，否则从手的位置跳到原点会被判成一次向左挥。
    if (sample.command) {
      swipe.current.reset();
      if (sample.command === 'laser') toggleLaser();
      return;
    }
    if (sample.phase !== 'cancel') {
      const direction = swipe.current.push(sample.x, sample.y, performance.now(), { pinching: sample.pinching });
      if (direction) emit(direction === 'right' ? 'next' : 'previous', undefined, 'hand');
    } else swipe.current.reset();
  });

  // 语义事件：翻页命令（按钮/键盘/手势/语音共用）与激光笔。
  useEffect(() => bus.subscribe(e => {
    if (e.intent === 'switch') { swipe.current.reset(); return; }
    if (e.scene !== 'slides') return;
    if (e.intent === 'laser') { toggleLaser(); return; }
    if (e.source === 'hand' && e.intent === 'next') notify('已识别向右挥手 · 下一页');
    if (e.source === 'hand' && e.intent === 'previous') notify('已识别向左挥手 · 上一页');
    if (e.intent === 'next' && pptMode) { void pptControl('next'); return; }
    if (e.intent === 'previous' && pptMode) { void pptControl('previous'); return; }
    if (e.intent === 'next') setSlide(v => Math.min((images.length || 3) - 1, v + 1));
    if (e.intent === 'previous') setSlide(v => Math.max(0, v - 1));
  }), [pptMode, laser, images.length, notify]);

  // 键盘：方向键翻页、L 键开关激光笔（仅激活时）。
  useEffect(() => {
    if (!active) return;
    const handler = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowRight') emit('next', undefined, 'keyboard');
      if (e.key === 'ArrowLeft') emit('previous', undefined, 'keyboard');
      if (e.key === 'l' || e.key === 'L') toggleLaser();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [active, laser]);

  return <section className="panel slide-panel" hidden={!active}>
    <div className="toolbar">
      <button className={!pptMode ? 'selected' : ''} onClick={() => setPptMode(false)}>应用内课件</button>
      <button className={pptMode ? 'selected' : ''} onClick={() => { setPptMode(true); void pptControl('status'); }}>本机 PowerPoint</button>
      {pptMode && <button disabled={pptBusy} onClick={() => void pptControl('status')}>检测连接</button>}
    </div>
    {pptMode
      ? <PowerPointPanel backgroundCamera={backgroundCamera} onBackgroundChange={setBackgroundCamera} laser={laser} onToggleLaser={toggleLaser} status={pptStatus} busy={pptBusy} onControl={a => a === 'status' ? void pptControl(a) : emit(a)} />
      : <>
        <div className="eyebrow">课堂模式 · {slide + 1} / {images.length || 3}</div>
        {images.length
          ? <img src={images[slide]} alt={`课件第 ${slide + 1} 页`} style={{ width: '100%', height: 360, objectFit: 'contain', marginTop: 20 }} />
          : slide === 0
            ? <div className="slide-cover">
                <div className="cover-glow g1" /><div className="cover-glow g2" />
                <div className="cover-eyebrow">EMBODIEDEDU · 灵境智学 · 具身学习多模态交互平台</div>
                <h1 className="cover-title">让知识，可以被操作</h1>
                <p className="cover-sub">通过身体动作、可见对象和即时反馈，连接课堂讲解与动手探究。</p>
                <div className="cover-tags">数学 · 物理 · 化学 · 生物 · 美术 · 语文 · 地理 —— 八大学科 · 十五个动手实验</div>
                <p className="help">本页为演示封面；导入图片课件可完全替换。手掌左右挥动即可翻页。</p>
              </div>
            : <><h1>{slideTitles[slide]}</h1><p>{slideTexts[slide]}</p></>}
        <div className="slide-controls">
          <button disabled={slide === 0} onClick={() => emit('previous')}>← 上一页</button>
          <button disabled={slide === (images.length || 3) - 1} onClick={() => emit('next')}>下一页 →</button>
          <button className={laser ? 'selected' : ''} onClick={toggleLaser}>激光笔</button>
          <button onClick={() => emit('switch', 'whiteboard')}>打开白板</button>
        </div>
        <p className="help">手掌向左/向右挥动可翻页；比“2”保持约 0.6 秒开关激光笔（或按 L 键）；也支持方向键，或切换到本机 PowerPoint 控制。</p>
        <div className="task-actions">
          <label className="file-chip">📂 导入图片课件 <input className="file-input" type="file" accept="image/png,image/jpeg,image/webp" multiple
            aria-label="导入图片课件" onChange={e => { importImages(Array.from(e.target.files || [])); e.target.value = ''; }} /></label>
          {images.length > 0 && <button onClick={restoreBuiltin}>恢复内置课件</button>}
        </div>
      </>}
  </section>;
}
