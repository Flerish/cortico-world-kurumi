/**
 * 久留美 FX 面板：主菜单（新开局/读档/规则）+ 品种页签 + 行情图 + 权益曲线
 * + 挂单 + 部分平仓 + 银行 + 学习。对 cortico/* 只允许 import type。
 */
import type { Disposable, WebUiPanelContext } from 'cortico/web/shared/client-panel.ts';

interface Position {
  id: number; symbol: string; side: 'long' | 'short'; size: number;
  leverage: number; openPrice: number; tp: number | null; sl: number | null;
}
interface PendingOrder {
  id: number; symbol: string; side: 'long' | 'short'; size: number;
  leverage: number; kind: 'limit' | 'stop'; price: number;
}
interface Loan { id: number; principal: number; rate: number; dueDay: number }
interface Forecast {
  id: number; symbol: string; day: number; direction: 'up' | 'down';
  credibility: number; issuedDay: number;
}
interface BankEventView {
  id: number; kind: 'rateDown' | 'limitUp' | 'termUp'; title: string;
  desc: string; issuedDay: number; untilDay: number;
}
interface NewsView { id: number; symbol: string; title: string; day: number; magnitude: number; label: string }
interface AbilityView { id: string; level: number; title: string; desc: string; maxLevel: number; baseCost: number }
interface SymbolView {
  id: string; label: string; price: number; buy: number; sell: number;
  spreadRate: number; swapLong: number; swapShort: number; regime: string;
}
interface SlotMeta { slot: number; day: number; equity: number; savedAt: string }
interface Snapshot {
  screen: 'game';
  day: number; phase: 'running' | 'won' | 'over'; speed: 0 | 1 | 2 | 5;
  cash: number; positions: Position[]; orders: PendingOrder[]; negativeDays: number;
  loan: Loan | null; repaymentTotal: number | null; abilities: AbilityView[];
  forecasts: Forecast[]; bankEvents: BankEventView[]; news: NewsView[];
  equityHistory: Array<{ day: number; equity: number }>;
  price: number; wonKeptPlaying: boolean;
  overReason: 'negative' | 'loan' | 'tribute' | 'finished' | null;
  symbols: SymbolView[];
  candlesBy: Record<string, Array<{ open: number; high: number; low: number; close: number }>>;
  goal: number; loanLimit: number; loanTerm: number; loanRate: number; minLoanRate: number;
  credibility: number; bankruptLimit: number; dayIntervalMs: number; hasSave: boolean;
  savedSlot: number | null; saves: Array<SlotMeta | null>;
  mode: 'standard' | 'survival';
  tribute: { week: number; day: number; amount: number } | null;
}
interface MenuSnapshot { screen: 'menu'; hasSave: boolean; hasActive: boolean; saves: Array<SlotMeta | null> }
type SnapshotOrMenu = Snapshot | MenuSnapshot;
interface ActionResult { ok?: boolean; message?: string; state?: SnapshotOrMenu }

function el<K extends keyof HTMLElementTagNameMap>(
  ctx: WebUiPanelContext, tag: K, cls?: string, text?: string,
): HTMLElementTagNameMap[K] {
  return ctx.ui.h(tag, cls ?? null, text ?? null);
}

function money(n: number): string {
  return n.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

function px(n: number): string {
  return n >= 10 ? n.toFixed(2) : n.toFixed(4);
}

/** 存档位一行摘要：0 号是自动存档；空位或「第 X 天 · 净值 · 时间」。 */
function slotLabel(s: SlotMeta | null, index: number): string {
  const name = index === 0 ? '自动存档' : `存档位 ${index}`;
  if (!s) return `${name}：空`;
  const t = new Date(s.savedAt);
  const when = Number.isNaN(t.getTime()) ? '' : ` · ${t.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}`;
  return `${name}：第 ${s.day} 天 · 净值 ${money(s.equity)}${when}`;
}

// ── SVG 图表基元（蜡烛图与权益曲线共用） ──────────────────────────────
const SVG_NS = 'http://www.w3.org/2000/svg';
const CHART_W = 760;
const CHART_H = 240;
const AXIS_COLOR = 'var(--color-border-tertiary, #d4d4d4)';
const LABEL_COLOR = 'var(--color-text-secondary, #8a8a8a)';
/** 红涨绿跌（A 股习惯）。 */
const UP_COLOR = '#c0392b';
const DOWN_COLOR = '#1e8449';

/** 统一画布：等比缩放（不再用 none 拉伸，文字与描边不会变形）。 */
function svgBase(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${CHART_W} ${CHART_H}`);
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  svg.style.width = '100%';
  svg.style.height = 'auto';
  svg.style.display = 'block';
  return svg;
}

function svgChild(svg: SVGSVGElement, tag: 'line' | 'rect' | 'text' | 'polyline' | 'path'): SVGElement {
  const n = document.createElementNS(SVG_NS, tag);
  svg.append(n);
  return n;
}

/** 价格图坐标系统：8% 上下留白防顶格；平盘时用微小量程兜底不塌线。 */
function priceScale(hi: number, lo: number): {
  y: (v: number) => number;
  vAt: (py: number) => number;
  padL: number; padTop: number; plotW: number; plotH: number; plotBottom: number;
} {
  const padL = 12, padR = 72, padTop = 16, padB = 16;
  const plotW = CHART_W - padL - padR;
  const plotH = CHART_H - padTop - padB;
  const raw = hi - lo;
  const pad = raw > 0 ? raw * 0.08 : Math.max(Math.abs(hi) * 0.002, 1e-6);
  const top = hi + pad, bot = lo - pad;
  return {
    y: (v: number) => padTop + (1 - (v - bot) / (top - bot)) * plotH,
    vAt: (py: number) => bot + (1 - (py - padTop) / plotH) * (top - bot),
    padL, padTop, plotW, plotH, plotBottom: padTop + plotH,
  };
}

/** 三档虚线网格 + 右侧价格标签；skipY 附近的标签省略，让位给最新价标签。 */
function drawGrid(
  svg: SVGSVGElement,
  scale: ReturnType<typeof priceScale>,
  fmt: (v: number) => string,
  skipY?: number,
): void {
  const { y, vAt, padL, padTop, plotW, plotH, plotBottom } = scale;
  for (const gy of [padTop, padTop + plotH / 2, plotBottom]) {
    const ln = svgChild(svg, 'line');
    ln.setAttribute('x1', String(padL));
    ln.setAttribute('x2', String(padL + plotW));
    ln.setAttribute('y1', gy.toFixed(1));
    ln.setAttribute('y2', gy.toFixed(1));
    ln.setAttribute('stroke', AXIS_COLOR);
    ln.setAttribute('stroke-width', '1');
    ln.setAttribute('stroke-dasharray', '3 4');
    if (skipY != null && Math.abs(gy - skipY) < 11) continue; // 位置让给最新价标签
    const t = svgChild(svg, 'text');
    t.setAttribute('x', String(padL + plotW + 6));
    t.setAttribute('y', (gy + 4).toFixed(1));
    t.setAttribute('fill', LABEL_COLOR);
    t.setAttribute('font-size', '11');
    t.textContent = fmt(vAt(gy));
  }
}

/** 最新价参考线 + 右侧加色标签。 */
function lastPriceMark(
  svg: SVGSVGElement, padL: number, plotW: number,
  yv: number, text: string, color: string,
): void {
  const ln = svgChild(svg, 'line');
  ln.setAttribute('x1', String(padL));
  ln.setAttribute('x2', String(padL + plotW));
  ln.setAttribute('y1', yv.toFixed(1));
  ln.setAttribute('y2', yv.toFixed(1));
  ln.setAttribute('stroke', color);
  ln.setAttribute('stroke-width', '1');
  ln.setAttribute('stroke-dasharray', '5 3');
  ln.setAttribute('opacity', '0.7');
  const t = svgChild(svg, 'text');
  t.setAttribute('x', String(padL + plotW + 6));
  t.setAttribute('y', (yv + 4).toFixed(1));
  t.setAttribute('fill', color);
  t.setAttribute('font-size', '11');
  t.setAttribute('font-weight', '600');
  t.textContent = text;
}

/**
 * K 线图：最近 40 根，红涨绿跌。
 * 影线用细矩形而非描边（等比画布下不再变形）；有网格价格轴与最新价虚线；平盘不会塌线。
 */
function candleChart(candles: Snapshot['candlesBy'][string]): SVGSVGElement {
  const svg = svgBase();
  const list = candles.slice(-40);
  if (!list.length) return svg;
  const hi = Math.max(...list.map((c) => c.high));
  const lo = Math.min(...list.map((c) => c.low));
  const last = list[list.length - 1]!;
  const prev = list.length > 1 ? list[list.length - 2]! : last;
  const lastColor = last.close >= prev.close ? UP_COLOR : DOWN_COLOR;
  const scale = priceScale(hi, lo);
  const { y, padL, plotW } = scale;
  const lastY = y(last.close);
  drawGrid(svg, scale, px, lastY);
  lastPriceMark(svg, padL, plotW, lastY, px(last.close), lastColor);

  // 左上角最新价与日内涨跌幅角标
  const pct = prev.close !== 0 ? ((last.close - prev.close) / prev.close) * 100 : 0;
  const tag = svgChild(svg, 'text');
  tag.setAttribute('x', String(padL + 2));
  tag.setAttribute('y', '13');
  tag.setAttribute('fill', lastColor);
  tag.setAttribute('font-size', '12');
  tag.setAttribute('font-weight', '600');
  tag.textContent = `${px(last.close)}  ${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;

  // K 线主体
  const n = list.length;
  const w = plotW / n;
  const bodyW = Math.max(2, Math.min(14, w * 0.66));
  list.forEach((c, i) => {
    const cx = padL + i * w + w / 2;
    const color = c.close >= c.open ? UP_COLOR : DOWN_COLOR;
    const yh = y(c.high);
    const yl = y(c.low);
    const wick = svgChild(svg, 'rect'); // 影线：细矩形，等比缩放下不变形
    wick.setAttribute('x', (cx - 0.75).toFixed(1));
    wick.setAttribute('y', Math.min(yh, yl).toFixed(1));
    wick.setAttribute('width', '1.5');
    wick.setAttribute('height', Math.max(1, Math.abs(yh - yl)).toFixed(1));
    wick.setAttribute('fill', color);
    wick.setAttribute('opacity', '0.85');
    const top = Math.min(y(c.open), y(c.close));
    const body = svgChild(svg, 'rect');
    body.setAttribute('x', (cx - bodyW / 2).toFixed(1));
    body.setAttribute('y', top.toFixed(1));
    body.setAttribute('width', bodyW.toFixed(1));
    body.setAttribute('height', Math.max(2, Math.abs(y(c.open) - y(c.close))).toFixed(1));
    body.setAttribute('rx', '1');
    body.setAttribute('fill', color);
  });
  return svg;
}

/** 权益曲线：折线 + 同色淡填充，网格与最新净值参考线与蜡烛图同款。 */
function equityChart(history: Snapshot['equityHistory']): SVGSVGElement {
  const svg = svgBase();
  const list = history.slice(-60);
  if (list.length < 2) return svg;
  const values = list.map((p) => p.equity);
  const hi = Math.max(...values, 0);
  const lo = Math.min(...values, 0);
  const last = values[values.length - 1]!;
  const color = last >= values[0]! ? UP_COLOR : DOWN_COLOR;
  const scale = priceScale(hi, lo);
  const { y, padL, plotW, plotBottom } = scale;
  const fy = y(last);
  drawGrid(svg, scale, money, fy);
  lastPriceMark(svg, padL, plotW, fy, money(last), color);
  const x = (i: number) => padL + (i / (list.length - 1)) * plotW;
  const area = svgChild(svg, 'path');
  const linePts = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  area.setAttribute('d', `M ${linePts.join(' L ')} L ${(padL + plotW).toFixed(1)},${plotBottom.toFixed(1)} L ${padL},${plotBottom.toFixed(1)} Z`);
  area.setAttribute('fill', color);
  area.setAttribute('fill-opacity', '0.1');
  const poly = svgChild(svg, 'polyline');
  poly.setAttribute('points', linePts.join(' '));
  poly.setAttribute('fill', 'none');
  poly.setAttribute('stroke', color);
  poly.setAttribute('stroke-width', '2');
  poly.setAttribute('stroke-linejoin', 'round');
  return svg;
}

/** 规则详情：主菜单与游戏内的教程共用，按「玩法 → 交易 → 银行 → 事件 → 输赢」排。 */
function showRules(ctx: WebUiPanelContext): void {
  const box = el(ctx, 'div', 'kurumi-tutorial');
  const sections: Array<{ title: string; lines: string[] }> = [
    {
      title: '这个游戏在玩什么',
      lines: [
        '你拿着一笔虚拟资金，在本地生成的 FX 行情里低买高卖，把小钱滚成大钱。',
        '一开始 30 万，目标 2000 万。达到了可以选择收手过关，也可以继续玩——全看你自己。',
        '行情有三个货币对（USD/JPY、EUR/USD、GBP/USD），波动特征各不相同，可以分散也可以押注。',
        '时间自动往前走：默认一天 10 秒，左上角可暂停或开 2 倍、5 倍速。',
        '存档分两种：自动存档（按设定间隔覆盖写入，防忘记）和 9 个手动存档位（顶栏「存档」按钮自己选位保存，列表可滚动）。',
        '手动存档位只有保存了才作数；对局结束（收手或破产）后，它的自动档和手动位会一起作废。',
        '重启或回主菜单后，点「再接再厉」从自动存档或任一手动存档位接着玩。',
      ],
    },
    {
      title: 'K 线、做多、做空',
      lines: [
        'K 线就是一天的价格记录：红柱涨、绿柱跌（红涨绿跌）。',
        '做多 = 赌涨价；做空 = 赌跌价。两个方向都能赚钱，也都可能亏。',
        '行情会随机切换「趋势 / 震荡 / 剧烈」三种市况：趋势有明确方向，震荡窄幅拉锯，剧烈波动大还可能突然跳空。',
      ],
    },
    {
      title: '点差与隔夜利息：交易的成本',
      lines: [
        '点差 = 买入价和卖出价的微小差距。做多在买入价开仓、卖出价平仓；做空反过来。',
        '也就是说每笔交易一进一出就付了一次点差，来回刷单会被点差慢慢磨掉利润。',
        '隔夜利息：持仓每过一天，按仓位大小收付一次（多头一般付、空头一般收）。',
        '拿久了要留意隔夜利息在吃你多少利润。',
      ],
    },
    {
      title: '杠杆、保证金、强平',
      lines: [
        '杠杆让你用少量本钱控制更大的仓位：5 倍 = 1 块钱撬动 5 块钱的交易。',
        '赚的时候放大收益，亏的时候也放大亏损——这是它最危险的地方。',
        '保证金率 = 净值 ÷ 占用保证金，越低越危险。跌破追缴线会提醒你；跌破强平线自动全平（爆仓）。',
      ],
    },
    {
      title: '挂单与止盈止损：不用盯盘',
      lines: [
        '限价单 = 挂一个比现价更优的价格等成交（比如等回调再买）。到价自动开仓。',
        '止损单 = 突破某个价格才成交，用于追趋势或防踏空。',
        '持仓可以设止盈价和止损价：到价自动平仓锁住利润或截断亏损。',
        '挂单到价时保证金不够会自动撤销；挂单随时可以撤销。',
      ],
    },
    {
      title: '部分平仓与加仓',
      lines: [
        '持仓不用一次全平：可以「平一半」落袋部分利润，剩下的继续拿。',
        '同方向加仓会摊平开仓均价——赚的时候锁更多利润，亏的时候也可能越摊越深，自己掂量。',
        '净收益列：红色 = 这笔现在赚着，绿色 = 亏着，普通颜色 = 不赚不亏。只有平仓才真正落袋。',
      ],
    },
    {
      title: '银行：借钱要还',
      lines: [
        '钱不够可以借钱。借得越多利率反而越低：借满额度 5%，借得少 10%。',
        '贷款 7 天期限，到期必须连本带利还清；没还上直接破产。没还清时不能再借。可提前还，利息不多收。',
        '银行偶尔出利好（降息、提额、延期），只在活动期间新借的贷款享受，已经借到的条件不变。',
      ],
    },
    {
      title: '事件：预告、银行、新闻',
      lines: [
        '走向预告：预告某货币对未来 1-3 天是涨是跌，可信度 60%–90%，可能会说错，自己判断。',
        '新闻事件：今天宣布明天有重大新闻（非农、利率决议等），明天那个货币对会跳空 ±1%~4%——方向不对你公开，提前布局就是赌方向。',
        '银行动态：降息、提额、延期等利好，只对期间新贷款生效。',
      ],
    },
    {
      title: '学习板块',
      lines: [
        '赚到钱后花资金升级能力，永久有效。金融类：研读财报（预告更准）、信用养成（借更多）、',
        '银行关系（还款期更长）、议价技巧（利息更低）、风险准备（能扛更多天负资产）。',
        '科技类：量化建模（点差更窄）、风控算法（追缴强平线更低）、宏观研究（预告更多）、',
        '利息精算（隔夜利息支出更少）、保证金效率（杠杆上限更高）。',
      ],
    },
    {
      title: '什么时候会输',
      lines: [
        '连续 5 天净资产是负数，破产。',
        '贷款到期没还上，破产。',
        '除此之外都可以一直玩下去——快速冲到 2000 万是运气，一夜亏光也是这个游戏的常态。',
      ],
    },
    {
      title: '洪福齐天（生存模式）',
      lines: [
        '主菜单第三个入口。没有 2000 万目标，活多久算多久。',
        '从第 7 天起每 7 天上贡一期：首期 5 万，之后每期递增 40%（5 万 → 7 万 → 9.8 万…）。',
        '上贡日现金不够缴，当场出局；破产规则照常生效。存档通用于两种模式。',
      ],
    },
  ];
  for (const sec of sections) {
    const card = el(ctx, 'div', 'kurumi-tut-section');
    card.append(el(ctx, 'div', 'kurumi-tut-title', sec.title));
    for (const line of sec.lines) card.append(el(ctx, 'div', 'kurumi-tut-line', line));
    box.append(card);
  }
  ctx.ui.drawer('久留美模拟器 · 规则详情', box);
}

export default {
  panels: {
    game: {
      async mount(ctx: WebUiPanelContext): Promise<void> {
        let state: SnapshotOrMenu | null = null;
        let view: 'trade' | 'bank' | 'study' = 'trade';
        let activeSymbol = 'usdjpy';
        let chartMode: 'candles' | 'equity' = 'candles';

        const root = ctx.root;
        root.classList.add('kurumi-root');
        const style = el(ctx, 'style');
        style.textContent = `
.kurumi-root{display:flex;flex-direction:column;gap:12px;max-width:760px}
.kurumi-topbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.kurumi-title{font-size:15px;font-weight:600}
.kurumi-nav{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.kurumi-speeds{display:inline-flex;gap:4px}
.kurumi-speeds .btn.active{outline:2px solid var(--color-border-primary);font-weight:600}
.kurumi-tabs{display:flex;gap:8px;flex-wrap:wrap}
.kurumi-tab{border:1px solid var(--color-border-tertiary);border-radius:var(--border-radius-md);padding:6px 10px;cursor:pointer;font-size:13px;background:var(--color-background-secondary)}
.kurumi-tab.active{outline:2px solid var(--color-border-primary);font-weight:600}
.kurumi-tab .p{font-variant-numeric:tabular-nums}
.kurumi-body{display:flex;flex-direction:column;gap:12px}
.kurumi-chart{border:1px solid var(--color-border-tertiary);border-radius:var(--border-radius-md);overflow:hidden;background:var(--color-background-secondary)}
.kurumi-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px}
.kurumi-stat{border:1px solid var(--color-border-tertiary);border-radius:var(--border-radius-md);padding:8px 10px}
.kurumi-stat .k{font-size:12px;color:var(--color-text-secondary)}
.kurumi-stat .v{font-size:16px;font-weight:600;font-variant-numeric:tabular-nums}
.kurumi-stat.accent .v{color:var(--color-text-info)}
.kurumi-forecast{border:1px solid var(--color-border-info);border-radius:var(--border-radius-md);padding:8px 10px;background:var(--color-background-info)}
.kurumi-news{border:1px solid var(--color-border-warning);border-radius:var(--border-radius-md);padding:8px 10px;background:var(--color-background-warning);font-size:12px;line-height:1.6}
.kurumi-forecast-title{font-size:13px;font-weight:600;margin-bottom:4px}
.kurumi-forecast-line{font-size:12px;line-height:1.6}
.kurumi-tutorial{display:flex;flex-direction:column;gap:14px;max-width:640px}
.kurumi-tut-section{border-left:2px solid var(--color-border-info);padding-left:12px}
.kurumi-tut-title{font-size:14px;font-weight:600;margin-bottom:6px}
.kurumi-tut-line{font-size:13px;line-height:1.7;color:var(--color-text-secondary)}
.kurumi-bank-event{border:1px solid var(--color-border-success);border-radius:var(--border-radius-md);padding:8px 10px;background:var(--color-background-success);font-size:12px;line-height:1.6}
.kurumi-menu{display:flex;flex-direction:column;gap:14px;align-items:center;padding:48px 0}
.kurumi-root.kurumi-menu-mode{max-width:none}
.kurumi-menu-mode .kurumi-menu{padding:72px 24px}
.kurumi-menu-title{font-size:22px;font-weight:700;letter-spacing:2px}
.kurumi-menu-sub{font-size:13px;color:var(--color-text-secondary)}
.kurumi-menu-btns{display:flex;flex-direction:column;gap:10px;width:240px}
.kurumi-slot-list{display:flex;flex-direction:column;gap:8px;min-width:300px;max-height:320px;overflow-y:auto}
`;
        root.append(style);

        const msg = ctx.ui.msgline();
        root.append(msg);
        const bar = el(ctx, 'div', 'kurumi-topbar');
        const body = el(ctx, 'div', 'kurumi-body');
        root.append(bar);
        root.append(body);

        // 表单值跨渲染保留：面板每个收盘广播都会整棵重建 DOM，
        // 不留存的话用户正在输入的仓位/价格会被行情推送周期性冲掉。
        const form: Record<'size' | 'lev' | 'tp' | 'sl' | 'orderPrice' | 'bankAmount', string> = {
          size: '10', lev: '5', tp: '', sl: '', orderPrice: '', bankAmount: '10000',
        };
        function formInput(key: keyof typeof form, placeholder: string): HTMLInputElement {
          const inp = ctx.ui.input({ type: 'number', value: form[key], placeholder });
          inp.addEventListener('input', () => { form[key] = inp.value; });
          return inp;
        }

        async function act(args: Record<string, unknown>): Promise<void> {
          try {
            const r = await ctx.invoke<ActionResult>('action', [args]);
            if (r.message) {
              msg.textContent = r.message;
              msg.classList.toggle('bad', r.ok === false);
            } else {
              msg.textContent = '';
            }
            if (r.state) state = r.state;
            render();
          } catch (err) {
            msg.textContent = err instanceof Error ? err.message : String(err);
            msg.classList.add('bad');
          }
        }

        /** 打开抽屉并把 close() 交给内容构建函数；动作按钮先关抽屉再执行，避免弹窗滞留。 */
        function drawerWithClose(title: string, build: (close: () => void) => HTMLElement): void {
          let close: () => void = () => {};
          const d: Disposable = ctx.ui.drawer(title, build(() => close()));
          close = () => d.dispose();
        }

        // ── 主菜单 ────────────────────────────────────────────────────────
        function renderMenu(m: MenuSnapshot): void {
          bar.replaceChildren();
          body.replaceChildren();
          const menu = el(ctx, 'div', 'kurumi-menu');
          menu.append(el(ctx, 'div', 'kurumi-menu-title', '久留美模拟器'));
          menu.append(el(ctx, 'div', 'kurumi-menu-sub', 'FX 模拟交易 · 一切都是游戏内数字'));
          const btns = el(ctx, 'div', 'kurumi-menu-btns');
          btns.append(ctx.ui.button('放手一搏（开新游戏）', {
            variant: 'primary',
            onClick: () => {
              drawerWithClose('放手一搏', (close) => {
                const confirm = el(ctx, 'div', 'kurumi-tut-line',
                  '开新游戏从零开始。已有的自动存档和 9 个手动存档位不会被覆盖；新局要靠自动存档（按设定间隔）或手动存档才算数。确定？');
                const box = el(ctx, 'div');
                box.append(confirm);
                const row = ctx.ui.actions();
                row.append(
                  ctx.ui.button('确定开新局', { variant: 'primary', onClick: () => { close(); void act({ action: 'newGame', mode: 'standard' }); } }),
                  ctx.ui.button('再想想', { onClick: () => close() }),
                );
                box.append(row);
                return box;
              });
            },
          }));
          btns.append(ctx.ui.button('洪福齐天（生存模式）', {
            onClick: () => {
              drawerWithClose('洪福齐天', (close) => {
                const box = el(ctx, 'div');
                box.append(el(ctx, 'div', 'kurumi-tut-line',
                  '生存模式：没有 2000 万目标，活多久算多久。从第 7 天起每 7 天上贡一期，首期 5 万，之后每期递增 40%；现金缴不上当场出局。'));
                box.append(el(ctx, 'div', 'kurumi-tut-line', '破产规则照旧（连续负资产、贷款逾期）。确定开生存局？'));
                const row = ctx.ui.actions();
                row.append(
                  ctx.ui.button('洪福齐天，开！', { variant: 'primary', onClick: () => { close(); void act({ action: 'newGame', mode: 'survival' }); } }),
                  ctx.ui.button('再想想', { onClick: () => close() }),
                );
                box.append(row);
                return box;
              });
            },
          }));
          const loadBtn = ctx.ui.button(m.hasSave ? '再接再厉（读取存档）' : '再接再厉（暂无存档）', {
            onClick: () => {
              if (!m.hasSave) return;
              drawerWithClose('再接再厉 · 选择存档', (close) => {
                const box = el(ctx, 'div', 'kurumi-slot-list');
                const note = el(ctx, 'div', 'kurumi-tut-line', '自动存档按设定间隔覆盖写入；手动存档位要你在对局里保存过才有内容。');
                box.append(note);
                m.saves.forEach((s, i) => {
                  const btn = ctx.ui.button(slotLabel(s, i), {
                    onClick: () => { close(); void act({ action: 'loadGame', slot: i }); },
                  });
                  if (!s) btn.disabled = true;
                  box.append(btn);
                });
                return box;
              });
            },
          });
          if (!m.hasSave) loadBtn.disabled = true;
          btns.append(loadBtn);
          if (m.hasActive) {
            btns.append(ctx.ui.button('返回对局', { onClick: () => { void act({ action: 'resume' }); } }));
          }
          btns.append(ctx.ui.button('规则详情', { onClick: () => showRules(ctx) }));
          menu.append(btns);
          body.append(menu);
        }

        // ── 游戏内顶栏 ────────────────────────────────────────────────────
        function buildBar(s: Snapshot): void {
          bar.replaceChildren();
          const title = el(ctx, 'div', 'kurumi-title', '久留美模拟器 · FX 模拟交易');
          bar.append(title);
          const nav = el(ctx, 'div', 'kurumi-nav');
          const speedGroup = el(ctx, 'div', 'kurumi-speeds');
          const speeds: Array<{ value: 0 | 1 | 2 | 5; label: string }> = [
            { value: 0, label: '暂停' }, { value: 1, label: '1×' }, { value: 2, label: '2×' }, { value: 5, label: '5×' },
          ];
          const speedButtons = speeds.map((sp) => {
            const b = ctx.ui.button(sp.label, {
              size: 'sm',
              onClick: () => { void act({ action: 'speed', speed: sp.value }); },
            });
            speedGroup.append(b);
            return { value: sp.value, b };
          });
          nav.append(speedGroup);
          const bankBtn = ctx.ui.button('银行', { size: 'sm', onClick: () => { view = 'bank'; render(); } });
          const studyBtn = ctx.ui.button('学习', { size: 'sm', onClick: () => { view = 'study'; render(); } });
          const tradeBtn = ctx.ui.button('交易', { size: 'sm', onClick: () => { view = 'trade'; render(); } });
          const rulesBtn = ctx.ui.button('教程', { size: 'sm', onClick: () => showRules(ctx) });
          const saveBtn = ctx.ui.button(s.savedSlot == null ? '存档（未保存）' : `存档（位 ${s.savedSlot}）`, {
            size: 'sm',
            onClick: () => {
              drawerWithClose('存档 · 选择手动存档位', (close) => {
                const box = el(ctx, 'div', 'kurumi-slot-list');
                box.append(el(ctx, 'div', 'kurumi-tut-line',
                  s.savedSlot == null
                    ? '本局还没保存到任何手动存档位。选一个位保存，进度才会作数；自动存档位由系统按间隔覆盖。'
                    : `本局当前绑定存档位 ${s.savedSlot}；自动存档位按设定间隔自动覆盖，不用手动管。`));
                for (let i = 1; i <= 9; i++) {
                  const sv = s.saves[i] ?? null;
                  const label = sv
                    ? `存到存档位 ${i}（覆盖：第 ${sv.day} 天 · 净值 ${money(sv.equity)}）`
                    : `存到存档位 ${i}（空位）`;
                  box.append(ctx.ui.button(label, {
                    onClick: () => { close(); void act({ action: 'saveGame', slot: i }); },
                  }));
                }
                return box;
              });
            },
          });
          const menuBtn = ctx.ui.button('主菜单', { size: 'sm', onClick: () => { void act({ action: 'toMenu' }); } });
          nav.append(bankBtn, studyBtn, tradeBtn, rulesBtn, saveBtn, menuBtn);
          bar.append(nav);
          for (const { value, b } of speedButtons) b.classList.toggle('active', s.speed === value);
        }

        function statRow(items: Array<{ k: string; v: string; accent?: boolean }>): HTMLElement {
          const grid = el(ctx, 'div', 'kurumi-stats');
          for (const it of items) {
            const box = el(ctx, 'div', `kurumi-stat${it.accent ? ' accent' : ''}`);
            box.append(el(ctx, 'div', 'k', it.k), el(ctx, 'div', 'v', it.v));
            grid.append(box);
          }
          return grid;
        }

        /** 每笔持仓的浮动盈亏：多头按卖出价估、空头按买入价估。 */
        function pnlOf(s: Snapshot, p: Position): number {
          const sym = s.symbols.find((x) => x.id === p.symbol)!;
          const exit = p.side === 'long' ? sym.sell : sym.buy;
          const diff = exit - p.openPrice;
          return (p.side === 'long' ? diff : -diff) * p.size;
        }

        /** 净值 = 现金 + 全部持仓浮动盈亏（面板口径，与服务端 equity 一致）。 */
        function equityOf(s: Snapshot): number {
          return s.cash + s.positions.reduce((sum, p) => sum + pnlOf(s, p), 0);
        }

        function renderTabs(s: Snapshot): void {
          const tabs = el(ctx, 'div', 'kurumi-tabs');
          for (const sym of s.symbols) {
            const tab = el(ctx, 'div', `kurumi-tab${sym.id === activeSymbol ? ' active' : ''}`);
            const last = s.candlesBy[sym.id]?.slice(-1)[0];
            const dayMove = last ? (last.close >= last.open ? ' ↑' : ' ↓') : '';
            tab.append(el(ctx, 'span', '', `${sym.label} · ${sym.regime}市 `));
            const price = el(ctx, 'span', 'p', px(sym.price) + dayMove);
            price.style.color = last && last.close >= last.open ? '#c0392b' : '#1e8449';
            tab.append(price);
            tab.onclick = () => {
              activeSymbol = sym.id;
              form.orderPrice = px(sym.price); // 换品种时触发价默认跟随现价
              render();
            };
            tabs.append(tab);
          }
          body.append(tabs);
        }

        function renderTrade(s: Snapshot): void {
          renderTabs(s);
          body.append(ctx.ui.section(`第 ${s.day} 天`, `目标 ${money(s.goal)} · 一天 ${s.dayIntervalMs / 1000} 秒`));
          const sym = s.symbols.find((x) => x.id === activeSymbol)!;
          const chartBox = el(ctx, 'div', 'kurumi-chart');
          const toggle = ctx.ui.button(chartMode === 'candles' ? '看净值曲线' : '看行情', {
            size: 'sm',
            onClick: () => { chartMode = chartMode === 'candles' ? 'equity' : 'candles'; render(); },
          });
          if (chartMode === 'candles') {
            chartBox.append(candleChart(s.candlesBy[activeSymbol] ?? []));
          } else {
            chartBox.append(equityChart(s.equityHistory));
          }
          const chartCard = ctx.ui.sheet({
            title: chartMode === 'candles' ? `${sym.label} 行情` : '净值曲线',
            en: chartMode === 'candles' ? 'Market' : 'Equity',
            desc: `点差 ${(sym.spreadRate * 100).toFixed(2)}% · 买 ${px(sym.buy)} / 卖 ${px(sym.sell)} · 隔夜利息 多${(sym.swapLong * 100).toFixed(3)}%/空${(sym.swapShort * 100).toFixed(3)}% 每天`,
          });
          chartCard.body.append(chartBox);
          const actions = ctx.ui.actions();
          actions.append(toggle);
          chartCard.body.append(actions);
          body.append(chartCard.el);

          const equity = equityOf(s);
          const stats: Array<{ k: string; v: string; accent?: boolean }> = [
            { k: '现金', v: money(s.cash) },
            { k: '净值', v: money(equity), accent: true },
            { k: '连续负资产', v: `${s.negativeDays} / ${s.bankruptLimit} 天` },
          ];
          if (s.mode === 'survival' && s.tribute) {
            const left = Math.max(0, s.tribute.day - s.day);
            stats.push({ k: '下一期上贡', v: `第 ${s.tribute.day} 天 · ${money(s.tribute.amount)}（剩 ${left} 天）` });
          } else {
            stats.push({ k: '目标', v: money(s.goal) });
          }
          body.append(statRow(stats));

          if (s.mode === 'survival' && s.tribute) {
            const paid = Math.max(0, s.tribute.week - 1);
            const banner = el(ctx, 'div', 'kurumi-news');
            banner.append(el(ctx, 'div', '', `🧧 洪福齐天 · 生存模式，已缴 ${paid} 期上贡；每 7 天一期、逐期递增 40%，缴不上当场出局。`));
            body.append(banner);
          }

          if (s.news.length) {
            const box = el(ctx, 'div', 'kurumi-news');
            for (const n of s.news) {
              box.append(el(ctx, 'div', '', `📰 明日新闻 · 第 ${n.day} 天「${n.title}」冲击 ${n.label}，波动约 ±${(n.magnitude * 100).toFixed(1)}%，方向未知。`));
            }
            body.append(box);
          }

          if (s.forecasts.length) {
            const box = el(ctx, 'div', 'kurumi-forecast');
            box.append(el(ctx, 'div', 'kurumi-forecast-title', '事件预告'));
            for (const f of s.forecasts) {
              const label = s.symbols.find((x) => x.id === f.symbol)?.label ?? f.symbol;
              box.append(el(ctx, 'div', 'kurumi-forecast-line',
                `${label} 第 ${f.day} 天：${f.direction === 'up' ? '上涨' : '下跌'} · 可信度 ${(f.credibility * 100).toFixed(0)}%`));
            }
            body.append(box);
          }

          if (s.bankEvents.length) {
            const box = el(ctx, 'div', 'kurumi-bank-event');
            for (const e of s.bankEvents) {
              box.append(el(ctx, 'div', '', `银行动态 · ${e.title}：${e.desc}（到第 ${e.untilDay} 天，仅新贷款享受）`));
            }
            body.append(box);
          }

          // 持仓表：品种/净收益（红涨绿跌）/平半/全平/止盈止损
          const posCard = ctx.ui.sheet({ title: '持仓', en: 'Positions' });
          const table = ctx.ui.table({ head: ['品种', '编号', '方向', '仓位', '杠杆', '开仓价', '净收益', '止盈/止损', '操作'] });
          for (const p of s.positions) {
            const pnl = pnlOf(s, p);
            const pnlCell = el(ctx, 'span', '', `${pnl >= 0 ? '+' : ''}${money(pnl)}`);
            pnlCell.style.color = pnl > 0 ? '#c0392b' : pnl < 0 ? '#1e8449' : 'var(--color-text-secondary)';
            const exitText = `${p.tp ? `盈${px(p.tp)}` : '—'} / ${p.sl ? `损${px(p.sl)}` : '—'}`;
            const half = ctx.ui.button('平半', { size: 'sm', onClick: () => { void act({ action: 'close', id: p.id, size: p.size / 2 }); } });
            const all = ctx.ui.button('全平', { size: 'sm', onClick: () => { void act({ action: 'close', id: p.id }); } });
            const add = ctx.ui.button('加仓', { size: 'sm', onClick: () => { void act({ action: 'addTo', id: p.id, size: Number(sizeInput.value) || 1 }); } });
            const exitBtn = ctx.ui.button('止盈止损', {
              size: 'sm',
              onClick: () => {
                drawerWithClose(`#${p.id} 止盈止损`, (close) => {
                  const box = el(ctx, 'div');
                  const tpIn = ctx.ui.input({ type: 'number', value: p.tp != null ? String(p.tp) : '', placeholder: '止盈价（留空取消）' });
                  const slIn = ctx.ui.input({ type: 'number', value: p.sl != null ? String(p.sl) : '', placeholder: '止损价（留空取消）' });
                  const row = ctx.ui.actions();
                  row.append(tpIn, slIn);
                  row.append(ctx.ui.button('保存', {
                    variant: 'primary', onClick: () => {
                      close();
                      void act({ action: 'setExit', id: p.id, tp: Number(tpIn.value) || null, sl: Number(slIn.value) || null });
                    },
                  }));
                  box.append(row);
                  return box;
                });
              },
            });
            const ops = el(ctx, 'span');
            ops.style.display = 'inline-flex';
            ops.style.gap = '4px';
            ops.append(half, all, add, exitBtn);
            const label = s.symbols.find((x) => x.id === p.symbol)?.label ?? p.symbol;
            table.addRow([label, String(p.id), p.side === 'long' ? '做多' : '做空', String(p.size), `${p.leverage}×`, px(p.openPrice), pnlCell, exitText, ops]);
          }
          if (!s.positions.length) table.clear('暂无持仓');
          posCard.body.append(table.el);

          // 开仓表单（值跨渲染保留在 form 里）
          const sizeInput = formInput('size', '仓位');
          const levInput = formInput('lev', '杠杆');
          const tpInput = formInput('tp', '止盈价(可选)');
          const slInput = formInput('sl', '止损价(可选)');
          const openActions = ctx.ui.actions();
          openActions.append(
            ctx.ui.button(`做多 ${sym.label}`, { variant: 'primary', size: 'sm', onClick: () => {
              void act({ action: 'open', symbol: activeSymbol, side: 'long', size: Number(sizeInput.value), leverage: Number(levInput.value), tp: Number(tpInput.value) || null, sl: Number(slInput.value) || null });
            } }),
            ctx.ui.button(`做空 ${sym.label}`, { size: 'sm', onClick: () => {
              void act({ action: 'open', symbol: activeSymbol, side: 'short', size: Number(sizeInput.value), leverage: Number(levInput.value), tp: Number(tpInput.value) || null, sl: Number(slInput.value) || null });
            } }),
            sizeInput, levInput, tpInput, slInput,
          );
          posCard.body.append(openActions);

          // 挂单表单
          const kindSel = ctx.ui.select({
            value: 'limit',
            options: [{ value: 'limit', label: '限价单' }, { value: 'stop', label: '止损单' }],
          });
          const priceInput = formInput('orderPrice', '触发价');
          if (!form.orderPrice) priceInput.value = px(sym.price); // 首次落到当前品种现价
          const orderActions = ctx.ui.actions();
          orderActions.append(
            ctx.ui.button('下买单', { size: 'sm', onClick: () => {
              void act({ action: 'order', op: 'place', kind: String((kindSel as HTMLSelectElement).value), symbol: activeSymbol, side: 'long', size: Number(sizeInput.value), leverage: Number(levInput.value), price: Number(priceInput.value) });
            } }),
            ctx.ui.button('下卖单', { size: 'sm', onClick: () => {
              void act({ action: 'order', op: 'place', kind: String((kindSel as HTMLSelectElement).value), symbol: activeSymbol, side: 'short', size: Number(sizeInput.value), leverage: Number(levInput.value), price: Number(priceInput.value) });
            } }),
            kindSel, priceInput,
            ctx.ui.button('推进一天', { size: 'sm', onClick: () => { void act({ action: 'tick' }); } }),
          );
          posCard.body.append(orderActions);

          // 挂单列表
          if (s.orders.length) {
            const oTable = ctx.ui.table({ head: ['编号', '品种', '类型', '方向', '仓位', '杠杆', '触发价', '操作'] });
            for (const o of s.orders) {
              const label = s.symbols.find((x) => x.id === o.symbol)?.label ?? o.symbol;
              oTable.addRow([
                String(o.id), label, o.kind === 'limit' ? '限价' : '止损',
                o.side === 'long' ? '买入' : '卖出', String(o.size), `${o.leverage}×`, px(o.price),
                ctx.ui.button('撤销', { size: 'sm', onClick: () => { void act({ action: 'order', op: 'cancel', id: o.id }); } }),
              ]);
            }
            const oCard = ctx.ui.sheet({ title: '挂单', en: 'Orders' });
            oCard.body.append(oTable.el);
            body.append(oCard.el);
          }
          body.append(posCard.el);
        }

        function renderBank(s: Snapshot): void {
          const card = ctx.ui.sheet({
            title: '银行', en: 'Bank',
            desc: `额度 ${money(s.loanLimit)} · 期限 ${s.loanTerm} 天 · 利率 ${(s.minLoanRate * 100).toFixed(0)}%–${(s.loanRate * 100).toFixed(0)}%（借得越多越低）`,
          });
          if (s.loan) {
            const total = s.repaymentTotal ?? s.loan.principal * (1 + s.loan.rate);
            const interest = total - s.loan.principal;
            card.body.append(ctx.ui.kv([
              { k: '贷款编号', v: `#${s.loan.id}` },
              { k: '本金', v: money(s.loan.principal) },
              { k: '利率', v: `${(s.loan.rate * 100).toFixed(1)}%` },
              { k: '利息', v: money(interest) },
              { k: '到期应还', v: money(total) },
              { k: '到期日', v: `第 ${s.loan.dueDay} 天` },
            ]));
            card.body.append(ctx.ui.button(`还款 ${money(total)}`, {
              variant: 'primary', size: 'sm',
              onClick: () => { void act({ action: 'repay' }); },
            }));
          } else {
            const amount = formInput('bankAmount', '借款金额');
            const quote = ctx.ui.button('查看报价', { size: 'sm', onClick: () => { void act({ action: 'quote', amount: Number(amount.value) }); } });
            const borrow = ctx.ui.button('借款', { variant: 'primary', size: 'sm', onClick: () => { void act({ action: 'borrow', amount: Number(amount.value) }); } });
            const row = ctx.ui.rowbar();
            row.append(amount, quote, borrow);
            card.body.append(row);
          }
          body.append(card.el);
        }

        function renderStudy(s: Snapshot): void {
          const card = ctx.ui.sheet({ title: '学习', en: 'Study', desc: `事件当前可信度 ${(s.credibility * 100).toFixed(0)}% · 花钱提升能力，永久生效` });
          const table = ctx.ui.table({ head: ['能力', '等级', '下一级花费', '效果', '操作'] });
          for (const a of s.abilities) {
            const btn = ctx.ui.button('学习', {
              size: 'sm',
              onClick: () => { void act({ action: 'learn', ability: a.id }); },
            });
            if (a.level >= a.maxLevel) btn.disabled = true;
            table.addRow([a.title, `${a.level} / ${a.maxLevel}`, a.level >= a.maxLevel ? '已满级' : money(a.baseCost * (a.level + 1)), a.desc, btn]);
          }
          card.body.append(table.el);
          body.append(card.el);
        }

        function renderGame(s: Snapshot): void {
          buildBar(s);
          body.replaceChildren();
          if (s.phase === 'won') {
            const card = ctx.ui.sheet({ title: '通关！', en: 'You made it', desc: `第 ${s.day} 天达到目标 ${money(s.goal)}。` });
            const row = ctx.ui.actions();
            row.append(
              ctx.ui.button('结束游戏', { variant: 'primary', onClick: () => { void act({ action: 'finish' }); } }),
              ctx.ui.button('继续玩', { onClick: () => { void act({ action: 'continue' }); } }),
            );
            card.body.append(row);
            body.append(card.el);
            return;
          }
          if (s.phase === 'over') {
            const equity = equityOf(s);
            const title = s.overReason === 'finished' ? '收手 · 游戏结束'
              : s.overReason === 'loan' ? '贷款逾期 · 破产'
              : s.overReason === 'negative' ? '连续负资产 · 破产'
              : s.overReason === 'tribute' ? '上贡缴不上 · 出局'
              : '游戏结束';
            const card = ctx.ui.sheet({
              title, en: 'Game over',
              desc: `第 ${s.day} 天结束。最终净值 ${money(equity)}。`,
            });
            card.body.append(ctx.ui.button('回主菜单', {
              variant: 'primary', onClick: () => { void act({ action: 'toMenu' }); },
            }));
            body.append(card.el);
            return;
          }
          renderTrade(s);
          if (view === 'bank') renderBank(s);
          if (view === 'study') renderStudy(s);
        }

        function render(): void {
          // 主菜单横跨整个面板居中；对局界面恢复常规宽度。
          root.classList.toggle('kurumi-menu-mode', state?.screen === 'menu');
          if (!state) {
            body.replaceChildren();
            body.append(ctx.ui.placeholder('读取中…'));
            return;
          }
          if (state.screen === 'menu') renderMenu(state);
          else renderGame(state);
        }

        ctx.stream({
          message: (text) => {
            try { state = JSON.parse(text) as SnapshotOrMenu; render(); } catch { /* 坏帧忽略 */ }
          },
        });
        try {
          state = await ctx.invoke<SnapshotOrMenu>('state');
          render();
        } catch (err) {
          body.append(ctx.ui.placeholder(err instanceof Error ? err.message : String(err)));
        }
      },
    },
  },
};
