import { describe, it, expect } from 'vitest';
import { latLonToVector3, vector3ToLatLon, raySphere, pointInRing, pointInRegion, findRegion, type RegionFeature } from './geoMath';

describe('经纬度与三维向量换算', () => {
  it('往返一致（含极点、日期变更线、悉尼）', () => {
    const cases: [number, number][] = [[0, 0], [90, 0], [-90, 0], [0, 180], [0, -180], [51.5, -0.12], [-33.87, 151.21], [39.9, 116.4]];
    for (const [lat, lon] of cases) {
      const v = latLonToVector3(lat, lon);
      const back = vector3ToLatLon(v);
      expect(Math.abs(back.lat - lat)).toBeLessThan(1e-9);
      const lonDiff = Math.abs(back.lon - lon);
      expect(Math.min(lonDiff, 360 - lonDiff)).toBeLessThan(1e-9);
    }
  });
  it('北京在单位球上模长为 1', () => {
    const v = latLonToVector3(39.9, 116.4);
    expect(Math.hypot(...v)).toBeCloseTo(1, 12);
  });
});

describe('射线与球求交', () => {
  it('从球外正面命中', () => {
    const hit = raySphere([0, 0, 3], [0, 0, -1], [0, 0, 0], 1);
    expect(hit).not.toBeNull();
    expect(hit![2]).toBeCloseTo(1, 12);
  });
  it('偏离球心时未命中返回 null', () => {
    expect(raySphere([0, 5, 5], [0, 0, -1], [0, 0, 0], 1)).toBeNull();
  });
  it('球在射线背后返回 null', () => {
    expect(raySphere([0, 0, 3], [0, 0, 1], [0, 0, 0], 1)).toBeNull();
  });
});

describe('点在多边形内判定', () => {
  const square = [[[100, 20], [110, 20], [110, 30], [100, 30], [100, 20]]];
  it('方形区域内外判定', () => {
    expect(pointInRing(105, 25, square[0])).toBe(true);
    expect(pointInRing(115, 25, square[0])).toBe(false);
    expect(pointInRing(105, 35, square[0])).toBe(false);
  });
  it('Polygon 类型含外环与洞', () => {
    const withHole = [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]];
    expect(pointInRegion(2, 2, { type: 'Polygon', coordinates: withHole })).toBe(true);
    expect(pointInRegion(5, 5, { type: 'Polygon', coordinates: withHole })).toBe(false); // 在洞里
  });
  it('MultiPolygon 任一部分命中即命中', () => {
    const mp = { type: 'MultiPolygon' as const, coordinates: [[square[0]], [[[120, 0], [130, 0], [130, 10], [120, 10], [120, 0]]]] };
    expect(pointInRegion(105, 25, mp)).toBe(true);
    expect(pointInRegion(125, 5, mp)).toBe(true);
    expect(pointInRegion(105, 5, mp)).toBe(false);
  });
});

describe('区域查找', () => {
  const fixture: RegionFeature[] = [{
    properties: { NAME: 'Testland', NAME_ZH: '测试国', CONTINENT: 'Asia' },
    geometry: { type: 'MultiPolygon', coordinates: [[[[100, 20], [110, 20], [110, 30], [100, 30], [100, 20]]]] },
  }];
  it('命中返回区域，海洋返回 null', () => {
    expect(findRegion(fixture, 105, 25)?.properties.NAME).toBe('Testland');
    expect(findRegion(fixture, 0, 0)).toBeNull();
  });
});

import { matchCountry } from './regionData';
describe('语音国名定位匹配', () => {
  const list = [
    { zh: '日本', name: 'Japan' }, { zh: '埃及', name: 'Egypt' }, { zh: '巴西', name: 'Brazil' },
    { zh: '澳大利亚', name: 'Australia' }, { zh: '刚果', name: 'Congo' }, { zh: '刚果民主共和国', name: 'Dem. Rep. Congo' },
    { zh: '中华人民共和国', name: 'China' },
  ];
  it('动词前缀与裸国名均可命中', () => {
    expect(matchCountry('定位日本', list)!.name).toBe('Japan');
    expect(matchCountry('我想看看澳大利亚', list)!.name).toBe('Australia');
    expect(matchCountry('埃及', list)!.name).toBe('Egypt');
    expect(matchCountry('请飞到巴西，谢谢', list)!.name).toBe('Brazil');
  });
  it('最长国名优先，未含国名返回 null', () => {
    expect(matchCountry('去刚果民主共和国', list)!.name).toBe('Dem. Rep. Congo');
    expect(matchCountry('定位中国', list)!.name).toBe('China'); // 常用简称经别名表命中
    expect(matchCountry('今天天气不错', list)).toBeNull();
  });
  it('最长名优先不被别名表里的短名截断；别名映射到数据里的正式名；普通句子里的国名不算定位指令', () => {
    const world = [
      { zh: '印度', name: 'India' }, { zh: '印度尼西亚', name: 'Indonesia' },
      { zh: '俄罗斯', name: 'Russia' }, { zh: '白俄罗斯', name: 'Belarus' },
      { zh: '苏丹', name: 'Sudan' }, { zh: '南苏丹', name: 'South Sudan' },
      { zh: '海地', name: 'Haiti' }, { zh: '蒙古国', name: 'Mongolia' }, { zh: '朝鲜民主主义人民共和国', name: 'North Korea' },
    ];
    // 修复前：条件写反，优先返回别名表里的短名——“印度尼西亚”→印度、“白俄罗斯”→俄罗斯、“南苏丹”→苏丹
    expect(matchCountry('定位印度尼西亚', world)!.name).toBe('Indonesia');
    expect(matchCountry('定位白俄罗斯', world)!.name).toBe('Belarus');
    expect(matchCountry('南苏丹', world)!.name).toBe('South Sudan');
    expect(matchCountry('定位蒙古', world)!.name).toBe('Mongolia');      // 别名“蒙古”→ 正式名“蒙古国”
    expect(matchCountry('定位朝鲜', world)!.name).toBe('North Korea');
    expect(matchCountry('我想了解海地的历史', world)).toBeNull();          // 没有定位动词、整句远不止国名
    expect(matchCountry('海地', world)!.name).toBe('Haiti');
  });
});

import { computeCentroids, formatPopulation } from './regionData';
describe('区域数据的定位点与人口格式', () => {
  it('定位点优先用数据自带的标注点（LABEL_X / LABEL_Y），而不是多边形顶点平均', () => {
    // 顶点平均会落在 (150, -10)；跨 180° 经线的岛国（如斐济）按顶点平均甚至算进另一个大洋
    const poly = (lon: number, lat: number): [number, number][][] => [[[lon, lat], [lon + 10, lat], [lon + 10, lat + 10], [lon, lat], [lon, lat]]];
    const fiji = {
      type: 'Feature',
      properties: { NAME: 'Fiji', NAME_ZH: '斐济', LABEL_X: 178, LABEL_Y: -17.8 },
      geometry: { type: 'MultiPolygon', coordinates: [poly(170, -20), poly(-180, -16)] },
    };
    const c = computeCentroids([fiji as never]);
    expect(c.get('Fiji')).toEqual({ lat: -17.8, lon: 178, zh: '斐济' });
  });
  it('人口用“万 / 亿”表述，数量级正确', () => {
    expect(formatPopulation(83132799)).toBe('8313 万');        // 修复前：83.13 千万（大了 10 倍）
    expect(formatPopulation(1366417754)).toBe('13.66 亿');
    expect(formatPopulation(3225167)).toBe('323 万');
    expect(formatPopulation(undefined)).toBe('未知');
    expect(formatPopulation(-1)).toBe('未知');
  });
});
