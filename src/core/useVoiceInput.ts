import { useCallback, useEffect, useRef, useState } from 'react';
import { matchVoiceCommand, type VoiceIntent } from './interaction';

/**
 * 有限语音命令：浏览器 Web Speech API（Edge/Chrome），中文连续识别。
 * 识别文本先匹配全局命令短语（matchVoiceCommand）；未命中时把原文交给回调
 * （cmd 为 null），由激活场景的场景级语音策略自行解释（如地理的国名定位）。
 * 语音为显式启用；识别服务由浏览器提供，本应用不保存任何音频或转写。
 */
/** onCommand 返回 true 表示激活场景的场景级策略已认领这句话（用于状态栏如实提示）。返回 void 视为未认领。 */
export function useVoiceInput(onCommand: (cmd: VoiceIntent | null, heard: string) => boolean | void) {
  const callback = useRef(onCommand); callback.current = onCommand;
  const recognition = useRef<{ start(): void; stop(): void; abort(): void } | null>(null);
  const enabled = useRef(false);
  const [supported, setSupported] = useState(false);
  const [active, setActive] = useState(false);
  const [status, setStatus] = useState('未启用');
  const [lastHeard, setLastHeard] = useState('');
  // TTS 播报期间暂停识别（喇叭声音会被麦克风听回去造成误识别循环）；暂停期结束后自动恢复。
  // 浏览器在 stop() 之后一定触发 onend，而 onend 的“自动续听”必须尊重暂停期——
  // 否则刚停下就在 onend 里被立刻重启，暂停形同虚设（自激循环照旧）。
  const pausedUntil = useRef(0);
  const resumeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearResume = () => { if (resumeTimer.current) { clearTimeout(resumeTimer.current); resumeTimer.current = null; } };
  const restart = useCallback(() => {
    const r = recognition.current;
    if (!r || !enabled.current) return;
    clearResume();
    const wait = pausedUntil.current - Date.now();
    if (wait > 0) { resumeTimer.current = setTimeout(restart, wait); return; }
    try { r.start(); } catch { /* 上一次尚未触发 end：等 onend 再续 */ }
  }, []);
  const pauseFor = useCallback((ms: number) => {
    const r = recognition.current;
    if (!r || !enabled.current) return;
    // 多次播报叠加时取最晚的恢复时刻，而不是被后一次较短的播报提前放行。
    pausedUntil.current = Math.max(pausedUntil.current, Date.now() + ms);
    try { r.stop(); } catch { /* 已停止 */ }
  }, []);
  const stop = useCallback(() => {
    enabled.current = false; pausedUntil.current = 0; clearResume();
    try { recognition.current?.stop(); } catch { /* 已停止 */ }
    recognition.current = null;
    setActive(false); setStatus('已关闭'); setLastHeard('');
  }, []);
  const start = useCallback(() => {
    const w = window as unknown as { SpeechRecognition?: new () => any; webkitSpeechRecognition?: new () => any };
    const SR = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!SR || enabled.current) return;
    const r: any = new SR();
    r.lang = 'zh-CN'; r.continuous = true; r.interimResults = true;
    r.onresult = (event: any) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i], text = String(res[0].transcript).trim();
        if (res.isFinal) {
          if (!text) continue;
          setLastHeard(text);
          // 全局规则与识别原文一并交给回调裁决：回调先让激活场景的场景级短语认领，
          // 未认领才执行全局命令（避免“搭一个水分子”被全局词“分子”劫持成切换视图）。
          const cmd = matchVoiceCommand(text);
          const sceneTook = !!callback.current(cmd, text);
          setStatus(cmd ? `已执行：${text}` : sceneTook ? `转交场景：${text}` : `未识别：${text}`);
        } else interim += text;
      }
      if (interim.trim()) setLastHeard(interim.trim());
    };
    r.onerror = (event: any) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        enabled.current = false; pausedUntil.current = 0; clearResume(); setActive(false); setStatus('麦克风权限被拒绝，请在浏览器地址栏允许后重试');
      } else if (event.error !== 'no-speech') setStatus(`语音识别异常：${event.error}`);
    };
    // 续听只认当前这一个是识别器实例：被 stop() 淘汰的旧实例迟到的 end 事件不得重启识别。
    r.onend = () => { if (enabled.current && recognition.current === r) restart(); };
    recognition.current = r; enabled.current = true;
    setActive(true); setStatus('聆听中… 可说：下一页 / 上一页 / 白板 / 课件 / 几何 / 撤销 / 重置 / 提示 / 激光笔 / 关闭语音');
    try { r.start(); } catch { /* 已在运行 */ }
  }, []);
  useEffect(() => {
    const w = window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };
    setSupported(!!(w.SpeechRecognition ?? w.webkitSpeechRecognition));
    return () => { enabled.current = false; try { recognition.current?.abort(); } catch { /* 忽略 */ } };
  }, []);
  return { supported, enabled: active, status, lastHeard, start, stop, pauseFor };
}
