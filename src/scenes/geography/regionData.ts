import { findRegion, type RegionFeature } from './geoMath';

/** 区域数据：离线 GeoJSON 边界 + 内置资料卡 + 任务 A 线索库。
 *  有网时可用 DeepSeek 增强（见 llm.ts），离线时以下内容即完整保底。
 */
let cache: Promise<RegionFeature[]> | null = null;
export function loadWorld(): Promise<RegionFeature[]> {
  cache ??= fetch('/assets/world-110m.geojson')
    .then(r => r.json())
    .then((d: { features: RegionFeature[] }) => d.features);
  return cache;
}

export const regionName = (f: RegionFeature) => f.properties.NAME_ZH || f.properties.NAME;

export type RegionCard = { 区位: string; 地形地貌: string; 人文特征: string };

/** 内置资料卡（离线保底，覆盖重点区域；未收录区域用大洲模板）。 */
export const BUILTIN_CARDS: Record<string, RegionCard> = {
  'China': { 区位: '位于东亚、太平洋西岸，陆上邻国 14 个，绝大部分位于北温带，南部少部分位于热带。', 地形地貌: '地势西高东低呈三级阶梯：青藏高原→云贵高原和黄土高原→东部平原；长江、黄河自西向东入海。', 人文特征: '世界人口大国，汉字文化圈发源地；东部沿海城市密集、西部人口稀疏，高铁网连接主要城市群。' },
  'India': { 区位: '位于南亚次大陆，三面临海（阿拉伯海、孟加拉湾、印度洋），北部以喜马拉雅山与中国相隔。', 地形地貌: '北为喜马拉雅山地，中部为恒河平原，南部为德干高原；热带季风气候，雨季与旱季分明。', 人文特征: '世界人口最多的国家之一，官方语言众多；恒河平原农业密集，软件服务业集中在班加罗尔等南部城市。' },
  'Russia': { 区位: '横跨欧亚大陆北部，是世界面积最大的国家，东西跨越 11 个时区，北临北冰洋。', 地形地貌: '以乌拉尔山为界分东欧平原与西伯利亚；自西向东为平原—高原—山地，针叶林（泰加林）广布。', 人文特征: '人口主要集中在欧洲部分；石油天然气资源丰富，西伯利亚大铁路横贯东西连接远东。' },
  'United States of America': { 区位: '位于北美洲中部，东临大西洋、西临太平洋，本土横跨 4 个时区，另有阿拉斯加与夏威夷。', 地形地貌: '西部为落基山等高大山系，中部为广阔大平原，东部为阿巴拉契亚山地与低山平原。', 人文特征: '移民国家，多元文化；密西西比河纵贯大平原农业带，东西海岸城市带发达。' },
  'Brazil': { 区位: '位于南美洲东部，东临大西洋，是南美洲面积与人口最大的国家，赤道横贯北部。', 地形地貌: '北部为亚马孙平原（世界最大的热带雨林区），中部为巴西高原，南部有拉普拉塔平原。', 人文特征: '官方语言为葡萄牙语；亚马孙雨林被称为"地球之肺"，里约热内卢与圣保罗是两大都市。' },
  'Egypt': { 区位: '地跨亚非两洲（西奈半岛属亚洲），北临地中海、东临红海，苏伊士运河沟通两洋。', 地形地貌: '大部分为沙漠，尼罗河自南向北纵贯全境，两岸形成绿色走廊并在河口冲积出三角洲。', 人文特征: '文明古国，金字塔与狮身人面像位于尼罗河西岸；全国 90% 以上人口集中在尼罗河谷与三角洲。' },
  'Australia': { 区位: '独占澳大利亚大陆，位于南半球、印度洋与太平洋之间，南回归线横贯中部。', 地形地貌: '东部为大分水岭，中部为低平盆地（大自流盆地），西部为广阔高原，中西部多沙漠。', 人文特征: '地广人稀，人口集中在东南沿海；特有动物（袋鼠、考拉）众多，大堡礁位于东北海域。' },
  'Japan': { 区位: '东亚岛国，位于太平洋西北、亚洲大陆东侧，由北海道、本州、四国、九州四个大岛及数千小岛组成。', 地形地貌: '山地丘陵约占国土四分之三，多火山地震（富士山为著名活火山），海岸线曲折多良港。', 人文特征: '人口稠密，首都东京为世界最大都市圈之一；地震防灾体系与精密制造业发达。' },
  'France': { 区位: '位于西欧，西临大西洋、东南临地中海，本土呈六边形，与多国接壤。', 地形地貌: '西北为丘陵平原（巴黎盆地），中部为中央高原，东南边境耸立阿尔卑斯山与比利牛斯山。', 人文特征: '塞纳河穿过首都巴黎；农业发达（欧洲重要粮食生产国），旅游业位居世界前列。' },
  'Indonesia': { 区位: '世界最大的群岛国家，一万七千多个岛屿跨越赤道，位于印度洋与太平洋之间。', 地形地貌: '地处环太平洋火山地震带，多火山（爪哇岛火山密集），岛屿多为山地与丘陵。', 人文特征: '世界人口第四大国，数百个民族与语言；首都雅加达位于爪哇岛（新首都迁往加里曼丹）。' },
  'Canada': { 区位: '位于北美洲北部，东临大西洋、西临太平洋、北临北冰洋，与美国接壤的边界为世界最长。', 地形地貌: '西部为落基山地，中部为大平原与加拿大地盾，北部为极地群岛，湖泊数量居世界首位。', 人文特征: '地广人稀，人口集中在南部加美边境地带；森林与淡水资源极为丰富，常见极光。' },
  'Argentina': { 区位: '位于南美洲南部，东临大西洋，西以安第斯山与智利为界，南端逼近南极。', 地形地貌: '西部为安第斯山地，中部为潘帕斯草原，南部为巴塔哥尼亚高原荒漠。', 人文特征: '以农牧业闻名（潘帕斯草原的牛肉与小麦），布宜诺斯艾利斯为南美重要港口都市。' },
};

/** 未收录区域的通用资料卡（按大洲模板生成，保证任何选择都有内容）。 */
export function cardFor(f: RegionFeature): RegionCard {
  const c = BUILTIN_CARDS[f.properties.NAME];
  if (c) return c;
  const continent = f.properties.CONTINENT ?? '该大洲';
  const sub = f.properties.SUBREGION ?? '';
  return {
    区位: `位于${continent}${sub ? '的' + sub : ''}，可通过旋转地球观察它与海陆、邻国的相对位置。`,
    地形地貌: `${continent}区域，地形与气候的详细资料可通过"AI 讲解"获取（需联网配置 DeepSeek）。`,
    人文特征: `人口约 ${formatPopulation(f.properties.POP_EST)}，更多信息可用"AI 讲解"获取。`,
  };
}

/** 人口数 → 中文习惯读法：1 亿以上用“亿”，否则用“万”（GeoJSON 的 POP_EST 单位是“人”）。 */
export function formatPopulation(pop: unknown): string {
  if (typeof pop !== 'number' || !isFinite(pop) || pop <= 0) return '未知';
  return pop >= 1e8 ? `${(pop / 1e8).toFixed(2)} 亿` : `${Math.round(pop / 1e4)} 万`;
}

/** 任务 A 线索库：target 为 GeoJSON 的 NAME 字段。 */
export type Clue = { target: string; clue: string; hints: [string, string] };
export const CLUES: Clue[] = [
  { target: 'Brazil', clue: '这个国家拥有世界上面积最大的热带雨林，官方语言是葡萄牙语，国土大部分位于南半球。', hints: ['它位于南美洲东部，东临大西洋。', '亚马孙河横贯其北部，首都为巴西利亚。'] },
  { target: 'Egypt', clue: '这个国家地跨亚非两大洲，一条自南向北的大河纵贯全境，河谷两侧是金色沙漠。', hints: ['苏伊士运河位于其东北部。', '尼罗河在此汇入地中海，金字塔就在河西岸。'] },
  { target: 'Japan', clue: '东亚岛国，由四个大岛组成，多火山地震，有一座著名的圆锥形活火山。', hints: ['它与中国隔东海、日本海相望。', '富士山位于本州岛，首都东京。'] },
  { target: 'Australia', clue: '这个国家独占一整块大陆，南回归线穿过中部，特有动物多为有袋类。', hints: ['它位于南半球，印度洋与太平洋之间。', '东北部海域有大堡礁。'] },
  { target: 'Russia', clue: '世界面积最大的国家，横跨 11 个时区，北部濒临北冰洋。', hints: ['它地跨欧亚两洲，乌拉尔山是洲界。', '西伯利亚大铁路东抵太平洋沿岸。'] },
  { target: 'India', clue: '南亚大国，一条大河自喜马拉雅山流向孟加拉湾，软件服务业享誉世界。', hints: ['它位于南亚次大陆，三面临海。', '恒河平原是其人口最密集的农业区。'] },
  { target: 'Indonesia', clue: '世界上最大的群岛国家，一万多个岛屿跨越赤道，地处火山地震带。', hints: ['它位于印度洋与太平洋之间。', '首都所在的爪哇岛火山密集。'] },
  { target: 'Canada', clue: '北美洲面积最大的国家，湖泊数量居世界首位，北部常见极光。', hints: ['它与美国有世界最长的陆上边界。', '哈德逊湾深入其北部。'] },
  { target: 'Argentina', clue: '南美洲南部国家，中部的潘帕斯草原一望无际，西邻高耸的安第斯山。', hints: ['它东临大西洋，首都在拉普拉塔河畔。', '南部的巴塔哥尼亚高原逼近南极。'] },
  { target: 'China', clue: '位于东亚，地势西高东低成三级阶梯，两条大河自西向东流入大海。', hints: ['它的东部濒临太平洋。', '长江与黄河都发源于青藏高原。'] },
  { target: 'United States of America', clue: '北美大国，一条大河纵贯中部大平原，东海岸与西海岸各有一条城市带。', hints: ['它东临大西洋、西临太平洋。', '密西西比河自北向南注入墨西哥湾。'] },
  { target: 'France', clue: '西欧国家，本土呈六边形，塞纳河穿过其首都。', hints: ['它西北临大西洋、东南临地中海。', '首都巴黎，阿尔卑斯山在其东南边境。'] },
];

export function lookupByLatLon(features: RegionFeature[], lat: number, lon: number) {
  return findRegion(features, lon, lat);
}


/** 常用国家简称 → GeoJSON 正式中文名（NAME_ZH）。匹配时先用别名展开再查；正式名在数据里叫法不同时回退到简称本身。 */
const ALIASES: Record<string, string> = {
  '中国': '中华人民共和国', '美国': '美国', '英国': '英国', '法国': '法国', '德国': '德国',
  '韩国': '大韩民国', '朝鲜': '朝鲜民主主义人民共和国', '南非': '南非', '新西兰': '新西兰', '澳洲': '澳大利亚',
  '俄罗斯': '俄罗斯', '印度': '印度', '埃及': '埃及', '巴西': '巴西', '阿根廷': '阿根廷',
  '加拿大': '加拿大', '墨西哥': '墨西哥', '日本': '日本', '意大利': '意大利', '西班牙': '西班牙',
  '荷兰': '荷兰', '瑞士': '瑞士', '瑞典': '瑞典', '挪威': '挪威', '芬兰': '芬兰',
  '波兰': '波兰', '土耳其': '土耳其', '希腊': '希腊', '葡萄牙': '葡萄牙', '泰国': '泰国',
  '越南': '越南', '缅甸': '缅甸', '印尼': '印度尼西亚', '菲律宾': '菲律宾', '马来西亚': '马来西亚',
  '沙特': '沙特阿拉伯', '伊朗': '伊朗', '伊拉克': '伊拉克', '以色列': '以色列', '智利': '智利',
  '秘鲁': '秘鲁', '哥伦比亚': '哥伦比亚', '古巴': '古巴', '乌克兰': '乌克兰', '捷克': '捷克',
  '匈牙利': '匈牙利', '奥地利': '奥地利', '比利时': '比利时', '丹麦': '丹麦', '爱尔兰': '爱尔兰',
  '冰岛': '冰岛', '摩洛哥': '摩洛哥', '阿尔及利亚': '阿尔及利亚', '利比亚': '利比亚', '苏丹': '苏丹',
  '埃塞俄比亚': '埃塞俄比亚', '肯尼亚': '肯尼亚', '尼日利亚': '尼日利亚', '坦桑尼亚': '坦桑尼亚',
  '蒙古': '蒙古国', '巴基斯坦': '巴基斯坦', '孟加拉国': '孟加拉国', '斯里兰卡': '斯里兰卡', '尼泊尔': '尼泊尔',
  '哈萨克斯坦': '哈萨克斯坦', '阿富汗': '阿富汗', '新加坡': '新加坡', '柬埔寨': '柬埔寨', '老挝': '老挝',
};

/** 各国定位点（供语音定位 flyTo 使用）：优先用数据自带的标注点（LABEL_X / LABEL_Y）。
 *  顶点平均对岛屿多、形状狭长或跨 180° 经线的国家会算偏——斐济被算进印度洋、法国被算到大西洋、美国被拉向西海岸。 */
export function computeCentroids(features: RegionFeature[]): Map<string, { lat: number; lon: number; zh: string }> {
  const map = new Map<string, { lat: number; lon: number; zh: string }>();
  for (const f of features) {
    const zh = regionName(f);
    const { LABEL_X, LABEL_Y } = f.properties as Record<string, unknown>;
    if (typeof LABEL_X === 'number' && typeof LABEL_Y === 'number') {
      map.set(f.properties.NAME, { lat: LABEL_Y, lon: LABEL_X, zh });
      continue;
    }
    let latSum = 0, lonSum = 0, n = 0;
    for (const poly of (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates) as number[][][][])
      for (const ring of poly) for (let i = 0; i < ring.length; i += 4) { latSum += ring[i][1]; lonSum += ring[i][0]; n++; }
    if (n) map.set(f.properties.NAME, { lat: latSum / n, lon: lonSum / n, zh });
  }
  return map;
}

/** 语音国名定位的纯规则匹配（可单测）：
 *  “定位日本 / 去埃及 / 找到巴西 / 看看澳大利亚”与裸国名（含常用简称，如“中国”）均可；
 *  最长名优先，避免“印度尼西亚”被“印度”、“刚果民主共和国”被“刚果”截断；未命中返回 null。 */
export function matchCountry(text: string, countries: { zh: string; name: string }[]): { zh: string; name: string } | null {
  const t = text.replace(/\s/g, '');
  const candidates: { zh: string; name: string }[] = [];
  const push = (s: string) => {
    let best: { zh: string; name: string } | null = null;
    for (const c of countries) if (s.includes(c.zh) && (!best || c.zh.length > best.zh.length)) best = c;
    if (best) candidates.push(best);
  };
  let verbHit = false;
  for (const verb of ['定位', '找到', '去看看', '看看', '飞到', '去', '打开']) {
    const i = t.indexOf(verb);
    if (i >= 0) { verbHit = true; push(t.slice(i + verb.length)); }
  }
  push(t);
  // 常用简称（“中国”→“中华人民共和国”“蒙古”→“蒙古国”等）映射到数据里的正式名。
  for (const [alias, full] of Object.entries(ALIASES)) {
    if (t.includes(alias)) {
      const c = countries.find(x => x.zh === full) ?? countries.find(x => x.zh === alias);
      if (c) candidates.push(c);
    }
  }
  // 最长名优先：正式名与别名命中的候选放在一起比长度（旧实现的条件写反了，反而优先返回别名表里的短名）。
  const best = candidates.slice().sort((a, b) => b.zh.length - a.zh.length)[0];
  if (!best) return null;
  // 没有定位动词时，整句必须基本就是国名——否则“沿海地区”这类普通句子里的“海地”也会被当成定位指令。
  if (!verbHit && t.length - best.zh.length > 3) return null;
  return best;
}
