/** AI 讲解（前端）：流式调用本机服务端代理 /api/llm/chat。
 *  DeepSeek key 保存在服务端 .env，对用户完全透明；本模块不接触任何密钥。
 */
export type ChatMessage = { role: 'user' | 'assistant'; content: string };

export type ChatResult = 'ok' | 'unconfigured' | 'error' | 'aborted';

/** 发起一轮对话并流式回调增量文本。
 *  signal 用于中止（换国家、重置）：中止后底层请求一并取消、不再回调 onDelta——
 *  否则旧回答会继续追加到“新对话的最后一条”上。返回 'aborted' 时调用方应当忽略这一轮。 */
export async function streamRegionChat(
  regionZh: string, continent: string, history: ChatMessage[], onDelta: (delta: string) => void, signal?: AbortSignal,
): Promise<ChatResult> {
  if (signal?.aborted) return 'aborted';
  // 统一成一个 AbortController：超时与外部中止都走它（外部中止时记下原因，返回值才能区分）。
  const ctl = new AbortController();
  let aborted = false;
  const onTimeout = () => ctl.abort();
  const onAbort = () => { aborted = true; ctl.abort(); };
  const timeout = AbortSignal.timeout(65000);
  timeout.addEventListener('abort', onTimeout, { once: true });
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetch('/api/llm/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-EmbodiedEdu': 'local-control' },
      body: JSON.stringify({ region: regionZh, continent, messages: history.slice(-10) }),
      signal: ctl.signal,
    });
    if (res.status === 503) return 'unconfigured';
    if (!res.ok || !res.body) return 'error';
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '', received = false;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith('data:')) continue;
        const payload = t.slice(5).trim();
        if (payload === '[DONE]') return 'ok';
        try {
          const data = JSON.parse(payload);
          if (data.delta) { received = true; onDelta(data.delta as string); }
          if (data.error) return received ? 'ok' : 'error';
        } catch { /* 忽略不完整分片 */ }
      }
    }
    return received ? 'ok' : 'error';
  } catch { return aborted ? 'aborted' : 'error'; }
  finally {
    timeout.removeEventListener('abort', onTimeout);
    signal?.removeEventListener('abort', onAbort);
  }
}
