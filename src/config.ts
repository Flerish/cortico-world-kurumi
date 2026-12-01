import type { ConfigGroup } from 'cortico/core/types.ts';
import type { Language } from 'cortico/core/language.ts';

/** config.json 的 worlds.kurumi 段，默认禁用；bot 或部署可启用。 */
export interface KurumiConfigSection {
  enabled: boolean;
  /** 起始资金（游戏内数字，可负）。 */
  startCash: number;
  /** 目标净资产，达标即通关。 */
  targetEquity: number;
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
  /** 随机种子，同一种子可复现同一段行情（三个品种由它派生）。 */
  seed: number;
  /** 新闻事件概率（宣布后次日跳空）。 */
  newsChance: number;
  /** 自动存档间隔（天）：每推进这么多天写一次自动存档位；0 = 关闭自动存档。 */
  autoSaveDays: number;
  /** 每根 K 线是否推送事件唤醒 AI；关 = 只搭车不触发。 */
  tickEvent: boolean;
}

export const KURUMI_DEFAULTS: KurumiConfigSection = {
  enabled: false,
  startCash: 300000,
  targetEquity: 20000000,
  maxLeverage: 200,
  maintenanceRate: 0.05,
  liquidationRate: 0.02,
  reliefCash: 100000,
  tickMs: 10000,
  seed: 20260101,
  newsChance: 0.05,
  autoSaveDays: 1,
  tickEvent: true,
};

const TEXT = {
  zh: {
    title: '久留美 · FX 模拟交易',
    startCash: { title: '起始资金', description: '开户时的游戏内资金；这不是真钱。' },
    targetEquity: { title: '通关目标', description: '净资产达到这个数即触发通关结算。' },
    maxLeverage: { title: '最大杠杆', description: '开仓允许的最大杠杆倍数。' },
    maintenanceRate: { title: '追缴线', description: '保证金率低于此值时提示追缴，热改。' },
    liquidationRate: { title: '强平线', description: '保证金率低于此值时强制平仓，热改。' },
    reliefCash: { title: '救济金', description: '破产时可领取的游戏内资金，热改。' },
    tickMs: { title: '行情间隔(毫秒)', description: '一倍速下一天的毫秒数；0 = 只手动推进。改动重启生效。' },
    seed: { title: '行情种子', description: '同一种子生成同一段行情（三品种由它派生）；改动重启生效。' },
    newsChance: { title: '新闻概率', description: '每天宣布重大新闻的概率，次日该品种跳空；热改。' },
    autoSaveDays: { title: '自动存档间隔(天)', description: '每推进这么多天自动写一次自动存档位；0 = 关闭自动存档；热改。' },
    tickEvent: { title: '每根K线唤醒AI', description: '开 = 每根 K 线都推事件叫 AI 看盘；关 = 只攒批不单独唤醒。' },
  },
  en: {
    title: 'Kurumi · FX simulation',
    startCash: { title: 'Starting cash', description: 'In-game cash at account opening; not real money.' },
    targetEquity: { title: 'Goal equity', description: 'Net worth reaching this value triggers a win.' },
    maxLeverage: { title: 'Max leverage', description: 'Highest leverage allowed when opening a position.' },
    maintenanceRate: { title: 'Margin call line', description: 'A margin level below this raises a call; hot reload.' },
    liquidationRate: { title: 'Liquidation line', description: 'A margin level below this forces liquidation; hot reload.' },
    reliefCash: { title: 'Relief fund', description: 'In-game cash granted when broke; hot reload.' },
    tickMs: { title: 'Candle interval (ms)', description: 'Milliseconds per day at 1x; 0 = manual only. Restart to apply.' },
    seed: { title: 'Market seed', description: 'Same seed yields the same market (all symbols derived); restart to apply.' },
    newsChance: { title: 'News chance', description: 'Daily probability of a major news announcement; gap next day; hot reload.' },
    autoSaveDays: { title: 'Autosave interval (days)', description: 'Write the autosave slot every N days advanced; 0 = disable; hot reload.' },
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
        'worlds.kurumi.newsChance': {
          type: 'number', title: t.newsChance.title, description: t.newsChance.description,
          'x-hot': true, minimum: 0, maximum: 1,
        },
        'worlds.kurumi.autoSaveDays': {
          type: 'number', title: t.autoSaveDays.title, description: t.autoSaveDays.description,
          'x-hot': true, minimum: 0, maximum: 365,
        },
        'worlds.kurumi.tickEvent': {
          type: 'boolean', title: t.tickEvent.title, description: t.tickEvent.description,
          'x-hot': true,
        },
      },
    },
  };
}
