import type { ConfigGroup } from 'cortico/core/types.ts';
import type { Language } from 'cortico/core/language.ts';

/** config.json 的 worlds.kurumi 段，默认禁用；bot 或部署可启用。 */
export interface KurumiConfigSection {
  enabled: boolean;
  /** 起始资金（游戏内数字，可负）。 */
  startCash: number;
  /** 目标净资产，达标即通关。 */
  targetEquity: number;
  /** 行情起始价。 */
  startPrice: number;
  /** 每根 K 线的最大波动比例，例如 0.02 = ±2%。 */
  volatility: number;
  /** 每根 K 线的漂移比例，正数偏涨、负数偏跌。 */
  drift: number;
  /** 最大杠杆倍数。 */
  maxLeverage: number;
  /** 维持保证金率：保证金率低于它触发追缴通知。 */
  maintenanceRate: number;
  /** 强平线：保证金率低于它触发强制平仓。 */
  liquidationRate: number;
  /** 破产救济金：资金低于一定比例时可领。 */
  reliefCash: number;
  /** 行情推进间隔毫秒数，0 = 只手动推进。 */
  tickMs: number;
  /** 随机种子，同一种子可复现同一段行情。 */
  seed: number;
  /** 每根 K 线是否推送事件唤醒 AI；关 = 只搭车不触发。 */
  tickEvent: boolean;
}

export const KURUMI_DEFAULTS: KurumiConfigSection = {
  enabled: false,
  startCash: 300000,
  targetEquity: 20000000,
  startPrice: 100,
  volatility: 0.02,
  drift: 0,
  maxLeverage: 25,
  maintenanceRate: 0.05,
  liquidationRate: 0.02,
  reliefCash: 100000,
  tickMs: 15000,
  seed: 20260101,
  tickEvent: true,
};

const TEXT = {
  zh: {
    title: '久留美 · FX 模拟交易',
    startCash: { title: '起始资金', description: '开户时的游戏内资金；这不是真钱。' },
    targetEquity: { title: '通关目标', description: '净资产达到这个数即触发通关结算。' },
    startPrice: { title: '行情起始价', description: '本地生成的虚拟行情从哪个价格开始。' },
    volatility: { title: '波动幅度', description: '每根 K 线的最大涨跌比例，0.02 表示 ±2%。' },
    drift: { title: '行情漂移', description: '每根 K 线的额外涨跌偏好，正数偏涨、负数偏跌，0 为中性。' },
    maxLeverage: { title: '最大杠杆', description: '开仓允许的最大杠杆倍数。' },
    maintenanceRate: { title: '追缴线', description: '保证金率低于此值时提示追缴，热改。' },
    liquidationRate: { title: '强平线', description: '保证金率低于此值时强制平仓，热改。' },
    reliefCash: { title: '救济金', description: '破产时可领取的游戏内资金，热改。' },
    tickMs: { title: '行情间隔(毫秒)', description: '自动推进一根 K 线的间隔；0 = 只手动推进。改动重启生效。' },
    seed: { title: '行情种子', description: '同一种子生成同一段行情；改动重启生效。' },
    tickEvent: { title: '每根K线唤醒AI', description: '开 = 每根 K 线都推事件叫 AI 看盘；关 = 只攒批不单独唤醒。' },
  },
  en: {
    title: 'Kurumi · FX simulation',
    startCash: { title: 'Starting cash', description: 'In-game cash at account opening; not real money.' },
    targetEquity: { title: 'Goal equity', description: 'Net worth reaching this value triggers a win.' },
    startPrice: { title: 'Start price', description: 'Price the local virtual market starts from.' },
    volatility: { title: 'Volatility', description: 'Max move per candle; 0.02 means ±2%.' },
    drift: { title: 'Drift', description: 'Extra bias per candle; positive leans up, negative down, 0 neutral.' },
    maxLeverage: { title: 'Max leverage', description: 'Highest leverage allowed when opening a position.' },
    maintenanceRate: { title: 'Margin call line', description: 'A margin level below this raises a call; hot reload.' },
    liquidationRate: { title: 'Liquidation line', description: 'A margin level below this forces liquidation; hot reload.' },
    reliefCash: { title: 'Relief fund', description: 'In-game cash granted when broke; hot reload.' },
    tickMs: { title: 'Candle interval (ms)', description: 'Gap between automatic candles; 0 = manual only. Restart to apply.' },
    seed: { title: 'Market seed', description: 'Same seed yields the same market; restart to apply.' },
    tickEvent: { title: 'Wake AI per candle', description: 'On = push an event for every candle; off = batch only.' },
  },
} as const;

function pick(language: Language): (typeof TEXT)[keyof typeof TEXT] {
  return language === 'en' ? TEXT.en : TEXT.zh;
}

/** World 配置的 JSON Schema 声明；显示文本按请求语言现取。 */
export function kurumiConfigGroup(language: Language): ConfigGroup {
  const t = pick(language);
  return {
    id: 'world:kurumi',
    owner: 'world:kurumi',
    schema: {
      type: 'object',
      title: t.title,
      properties: {
        'worlds.kurumi.startCash': {
          type: 'number', title: t.startCash.title, description: t.startCash.description,
        },
        'worlds.kurumi.targetEquity': {
          type: 'number', title: t.targetEquity.title, description: t.targetEquity.description,
          minimum: 1,
        },
        'worlds.kurumi.startPrice': {
          type: 'number', title: t.startPrice.title, description: t.startPrice.description,
          minimum: 0.01,
        },
        'worlds.kurumi.volatility': {
          type: 'number', title: t.volatility.title, description: t.volatility.description,
          minimum: 0, maximum: 1,
        },
        'worlds.kurumi.drift': {
          type: 'number', title: t.drift.title, description: t.drift.description,
          minimum: -1, maximum: 1,
        },
        'worlds.kurumi.maxLeverage': {
          type: 'number', title: t.maxLeverage.title, description: t.maxLeverage.description,
          minimum: 1, maximum: 1000,
        },
        'worlds.kurumi.maintenanceRate': {
          type: 'number', title: t.maintenanceRate.title, description: t.maintenanceRate.description,
          'x-hot': true, minimum: 0, maximum: 1,
        },
        'worlds.kurumi.liquidationRate': {
          type: 'number', title: t.liquidationRate.title, description: t.liquidationRate.description,
          'x-hot': true, minimum: 0, maximum: 1,
        },
        'worlds.kurumi.reliefCash': {
          type: 'number', title: t.reliefCash.title, description: t.reliefCash.description,
          'x-hot': true, minimum: 0,
        },
        'worlds.kurumi.tickMs': {
          type: 'number', title: t.tickMs.title, description: t.tickMs.description,
          'x-hot': false, minimum: 0,
        },
        'worlds.kurumi.seed': {
          type: 'number', title: t.seed.title, description: t.seed.description,
          'x-hot': false,
        },
        'worlds.kurumi.tickEvent': {
          type: 'boolean', title: t.tickEvent.title, description: t.tickEvent.description,
          'x-hot': true,
        },
      },
    },
  };
}
