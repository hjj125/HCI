/** 古诗词背诵镜内核：ASR 转写与原文的字符级对齐（Wagner-Fischer 编辑距离 + 回溯）。
 *  定位为形成性工具：ASR 的同音转写无法区分"读错"与"听错"，因此不匹配项一律
 *  标注"与原文不符（可能同音）"，不做判分性评价。
 */

export type AlignStatus = 'match' | 'wrong' | 'missing' | 'extra';
export type AlignUnit = { expected: string | null; heard: string | null; status: AlignStatus; index: number };

/** 阿拉伯数字 → 汉字读法（最多到亿）：语音识别常把“三千尺”转写成“3000尺”“九天”转写成“9天”，
 *  不归一化的话，一字不差地背下来也会被判成漏字/错字。 */
function intToHan(n: number): string {
  const digits = '零一二三四五六七八九';
  const units = ['', '十', '百', '千'];
  const group = (p: number) => {
    let s = '', zero = false, pos = 0;
    while (p > 0) {
      const d = p % 10;
      if (d === 0) { if (s) zero = true; } else { s = digits[d] + units[pos] + (zero ? '零' : '') + s; zero = false; }
      p = Math.floor(p / 10); pos++;
    }
    return s.startsWith('一十') ? s.slice(1) : s;
  };
  if (n === 0) return '零';
  if (n < 10_000) return group(n);
  if (n < 100_000_000) {
    const low = n % 10_000;
    return `${group(Math.floor(n / 10_000))}万${low ? (low < 1_000 ? '零' : '') + group(low) : ''}`;
  }
  const low = n % 100_000_000;
  return `${group(Math.floor(n / 100_000_000))}亿${low ? (low < 10_000_000 ? '零' : '') + intToHan(low) : ''}`;
}

/** 去空白与中英文标点（篇目内置固定版本），并把转写里的阿拉伯数字读成汉字。 */
export function normalize(text: string): string {
  return text
    .replace(/[\s，。！？；：、‘’“”《》〈〉（）()\[\]【】,.;:!?'"<>…·\-—_]/g, '')
    .replace(/\d+/g, run => intToHan(Number(run)));
}

/** 字符级对齐：返回按原文顺序排列的逐字单元。
 *  status：match=正确；wrong=与原文不符（可能同音）；missing=漏字；extra=多出的字。 */
export function alignTexts(expected: string, heard: string): AlignUnit[] {
  const e = [...normalize(expected)];
  const h = [...normalize(heard)];
  const m = e.length, n = h.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (e[i - 1] === h[j - 1] ? 0 : 1),
      );
    }
  }
  const units: AlignUnit[] = [];
  let i = m, j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + (e[i - 1] === h[j - 1] ? 0 : 1)) {
      units.push({ expected: e[i - 1], heard: h[j - 1], status: e[i - 1] === h[j - 1] ? 'match' : 'wrong', index: i - 1 });
      i--; j--;
    } else if (i > 0 && dp[i][j] === dp[i - 1][j] + 1) {
      units.push({ expected: e[i - 1], heard: null, status: 'missing', index: i - 1 });
      i--;
    } else {
      units.push({ expected: null, heard: h[j - 1], status: 'extra', index: m });
      j--;
    }
  }
  return units.reverse();
}

/** 完整度与错字清单。 */
export function score(units: AlignUnit[]): {
  total: number; matched: number; completeness: number;
  wrong: string[]; missing: string[]; extra: string[];
} {
  const total = units.filter(u => u.expected != null).length;
  const matched = units.filter(u => u.status === 'match').length;
  const wrong = units.filter(u => u.status === 'wrong').map(u => `${u.heard}（应为「${u.expected}」）`);
  const missing = units.filter(u => u.status === 'missing').map(u => `${u.expected}`);
  const extra = units.filter(u => u.status === 'extra').map(u => `${u.heard}`);
  const completeness = total === 0 ? 1 : matched / total;
  return { total, matched, completeness, wrong, missing, extra };
}

/** 问题字（按原文的字归集）：漏字与听错用同一个键——否则“第一次听错、第二次漏读”会被当成
 *  “新出现了一个错字”，同一个字在两轮里的键不同，进步/退步都判错。 */
export function mistakeChars(units: AlignUnit[]): string[] {
  return [...new Set(units.filter(u => u.status !== 'match' && u.expected != null).map(u => u.expected!))];
}
