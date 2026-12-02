import { describeTools, type WorldDefinition } from 'cortico/world.ts';
import { KURUMI_DEFAULTS, type KurumiConfigSection } from './config.ts';
import { KURUMI_TOOL_DECLS, KurumiWorld } from './world.ts';

export const KURUMI: WorldDefinition<KurumiConfigSection> = {
  id: 'kurumi',
  label: '久留美模拟器',
  defaults: () => ({ ...KURUMI_DEFAULTS }),
  // `ctx.cfg` 是 `worlds.kurumi` 的活引用:热改的键现读即生效。
  create: (ctx) => new KurumiWorld({ cfg: ctx.cfg, timezone: ctx.timezone, dataDir: ctx.dataDir }),
  // 自描述:可能出现的全部工具与会推出的全部事件,不进提示词。
  describe: {
    tools: describeTools(KURUMI_TOOL_DECLS, {
      kurumi_market: { zh: '看模拟行情:各货币对现价、点差、隔夜利息、市况与最近 K 线。', en: 'Read the virtual market: per-symbol prices, spread, swap, regime and candles.' },
      kurumi_account: { zh: '查账户:现金、持仓(含品种与浮动盈亏)、挂单、净值、保证金率、贷款。', en: 'Read the account: cash, positions, pending orders, equity, margin and loan.' },
      kurumi_open: { zh: '开仓:选品种做多或做空,带仓位、杠杆与可选止盈止损。', en: 'Open a leveraged position on a symbol with optional take-profit / stop-loss.' },
      kurumi_close: { zh: '平仓:按编号全平或部分平仓,把盈亏结算进现金。', en: 'Close a position fully or partially, realizing its P/L.' },
      kurumi_orders: { zh: '挂单:下限价单或止损单、撤单、查挂单列表。', en: 'Pending orders: place limit or stop orders, cancel, or list them.' },
      kurumi_speed: { zh: '调速:暂停、1 倍、2 倍、5 倍(1 倍时一天 10 秒)。', en: 'Set speed: pause, 1x, 2x or 5x (10s per day at 1x).' },
      kurumi_bank: { zh: '银行:贷款报价、借款、还款、学习提升能力。', en: 'Bank: quote or take a loan, repay, or learn an ability.' },
      kurumi_forecast: { zh: '读事件预告与待落地新闻(方向未知)。', en: 'Read event forecasts and pending news (direction unknown).' },
      kurumi_goal: { zh: '通关后选择结束游戏或继续玩。', en: 'After winning, finish the game or keep playing.' },
      kurumi_game: { zh: '会话管理:查状态、存档(0 自动档按间隔覆盖,1-9 手动位保存了才作数)、读档、新开局(standard 冲目标 / survival 洪福齐天,按玩家指示)。', en: 'Session: status, save (slot 0 autosave on interval; manual slots 1-9 count only when saved), load, or start a new game (standard or survival mode, on request).' },
    }),
    events: [
      { type: 'kurumi.started', description: { zh: '模拟交易挂载,提示开局或读档。', en: 'Simulation mounted; start a new game or load a save.' } },
      { type: 'kurumi.candle', description: { zh: '新一天收盘:各品种价格与净值。', en: 'A new day closed: per-symbol prices and equity.' } },
      { type: 'kurumi.margin_call', description: { zh: '保证金率跌破追缴线。', en: 'Margin level fell below the call line.' } },
      { type: 'kurumi.liquidation', description: { zh: '保证金率跌破强平线,持仓被强平。', en: 'Positions force-closed below the liquidation line.' } },
      { type: 'kurumi.news', description: { zh: '突发新闻宣布:明天某品种跳空,方向未知。', en: 'News announced: a symbol gaps tomorrow, direction unknown.' } },
      { type: 'kurumi.forecast', description: { zh: '事件触发:预告某品种未来 1-3 天走势与可信度。', en: 'An event fired: a 1-3 day forecast with credibility.' } },
      { type: 'kurumi.won', description: { zh: '达成通关目标,等待玩家选结束或继续。', en: 'Goal reached; waiting to finish or continue.' } },
      { type: 'kurumi.bankrupt', description: { zh: '破产:连续负资产或贷款逾期,游戏结束。', en: 'Bankrupt: sustained negative equity or overdue loan.' } },
    ],
  },
};
