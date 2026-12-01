/**
 * 久留美 FX 面板：左上角时间/银行/学习按钮 + 行情图 + 账户 + 持仓 + 预告。
 * 对 cortico/* 只允许 import type；运行时由包自带。
 */
import type { WebUiPanelContext } from 'cortico/web/shared/client-panel.ts';

interface Position {
  id: number; side: 'long' | 'short'; size: number; leverage: number; openPrice: number;
}
interface Loan {
  id: number; principal: number; rate: number; dueDay: number;
}
interface Forecast {
  id: number; day: number; direction: 'up' | 'down'; credibility: number; issuedDay: number;
}
interface BankEventView {
  id: number; kind: 'rateDown' | 'limitUp' | 'termUp'; title: string;
  desc: string; issuedDay: number; untilDay: number;
}
interface AbilityView {
  id: string; level: number; title: string; desc: string;
}
interface Snapshot {
  day: number; phase: 'running' | 'won' | 'over'; speed: 0 | 1 | 2 | 5;
  cash: number; positions: Position[]; negativeDays: number;
  loan: Loan | null; repaymentTotal: number | null; abilities: AbilityView[];
  forecasts: Forecast[]; bankEvents: BankEventView[];
  candles: Array<{ open: number; high: number; low: number; close: number }>;
  price: number; wonKeptPlaying: boolean;
  goal: number; loanLimit: number; loanTerm: number; loanRate: number; minLoanRate: number;
  credibility: number; bankruptLimit: number; dayIntervalMs: number;
}
interface ActionResult { ok?: boolean; message?: string; state?: Snapshot }

function el<K extends keyof HTMLElementTagNameMap>(
  ctx: WebUiPanelContext, tag: K, cls?: string, text?: string,
): HTMLElementTagNameMap[K] {
  const node = ctx.ui.h(tag, cls ?? null, text ?? null);
  return node;
}

function money(n: number): string {
  return n.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

/** 迷你 K 线图：用内联 SVG 画最近 n 根，涨跌用红绿（A 股习惯：涨红跌绿）。 */
function candleChart(candles: Snapshot['candles'], ctx: WebUiPanelContext): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 600 180');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.style.width = '100%';
  svg.style.height = '180px';
  const list = candles.slice(-40);
  if (!list.length) return svg;
  const highs = list.map((c) => c.high);
  const lows = list.map((c) => c.low);
  const max = Math.max(...highs);
  const min = Math.min(...lows);
  const span = max - min || 1;
  const w = 600 / list.length;
  const y = (v: number) => 170 - ((v - min) / span) * 160;
  list.forEach((c, i) => {
    const x = i * w + w / 2;
    const up = c.close >= c.open;
    const color = up ? '#c0392b' : '#1e8449';
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', String(x)); line.setAttribute('x2', String(x));
    line.setAttribute('y1', String(y(c.high))); line.setAttribute('y2', String(y(c.low)));
    line.setAttribute('stroke', color); line.setAttribute('stroke-width', '1');
    svg.append(line);
    const body = document.createElementNS(ns, 'rect');
    const top = Math.min(y(c.open), y(c.close));
    body.setAttribute('x', String(x - w * 0.3));
    body.setAttribute('y', String(top));
    body.setAttribute('width', String(Math.max(2, w * 0.6)));
    body.setAttribute('height', String(Math.max(1.5, Math.abs(y(c.open) - y(c.close)))));
    body.setAttribute('fill', up ? '#c0392b' : '#1e8449');
    svg.append(body);
  });
  return svg;
}

/** 大白话教程：用生活类比解释术语，按「先懂玩法 → 再懂交易 → 最后懂银行与事件」排。 */
function showTutorial(ctx: WebUiPanelContext): void {
  const box = el(ctx, 'div', 'kurumi-tutorial');
  const sections: Array<{ title: string; lines: string[] }> = [
    {
      title: '这个游戏在玩什么',
      lines: [
        '你拿着一笔虚拟资金，在一条自动生成的 K 线行情里低买高卖，把小钱滚成大钱。',
        '一开始 30 万，目标 2000 万。达到了可以选择收手过关，也可以继续玩。',
        '时间会自动往前走：默认一天 10 秒。左上角可以暂停，或者开 2 倍、5 倍速。',
      ],
    },
    {
      title: 'K 线、做多、做空',
      lines: [
        'K 线就是一天的价格记录：红柱表示这天涨了，绿柱表示跌了（跟 A 股一样，红涨绿跌）。',
        '做多 = 赌涨价：低价买入，涨价后卖掉赚差价。',
        '做空 = 赌跌价：先按现价卖出，跌了再买回还上，差价就是你的利润。',
      ],
    },
    {
      title: '杠杆、保证金、强平',
      lines: [
        '杠杆让你用少量本钱控制更大的仓位。比如 5 倍杠杆 = 出 1 块钱能撬动 5 块钱的交易。',
        '赚的时候杠杆放大收益，亏的时候也放大亏损——这是它最危险的地方。',
        '保证金 = 开仓时押上的本钱。保证金率 = 账户净值 ÷ 占用的保证金，越低越危险。',
        '跌破追缴线会提醒你补钱或减仓；跌破强平线，系统会自动卖掉你的仓位止损（爆仓）。',
      ],
    },
    {
      title: '净收益与持仓',
      lines: [
        '持仓 = 你还没平掉的仓位。净收益是按当前价算出来的浮动盈亏，还没真正落袋。',
        '净收益是红色 = 这笔现在赚着；绿色 = 这笔现在亏着；普通颜色 = 不赚不亏。',
        '只有点了「平仓」，浮动盈亏才会真正结算进你的现金。',
      ],
    },
    {
      title: '银行：借钱要还',
      lines: [
        '钱不够时可以点「银行」借钱。借得越多利率反而越低（借满额度 5%，借得少 10%）。',
        '贷款有 7 天期限，到期必须连本带利还清；没还上就直接破产，游戏结束。',
        '还没还清时不能再借新的。也可以提前还，利息不会多收。',
        '注意：银行偶尔会出利好（降息、提额、延期），只在活动期间新借的贷款才享受，已经借到的条件不变。',
      ],
    },
    {
      title: '事件预告与可信度',
      lines: [
        '每天有小概率触发事件，没触发的话概率会一点点累积，所以迟早会来。',
        '事件会预告未来 1–3 天是涨还是跌，但可信度只有 60%–90%——它可能会说错。',
        '可信度会随预告一起显示，你自己判断要不要信。',
      ],
    },
    {
      title: '学习板块',
      lines: [
        '赚到钱后可以在「学习」里花资金升级能力，永久有效。',
        '研读财报 = 事件预告更准；信用养成 = 能借更多；银行关系 = 还款期更长；',
        '议价技巧 = 利息更低；风险准备 = 能扛更多天负资产才破产。',
      ],
    },
    {
      title: '什么时候会输',
      lines: [
        '连续 5 天资产是负数，破产。',
        '贷款到期没还上，破产。',
        '除此之外都可以一直玩下去，慢慢把 30 万滚成 2000 万。',
      ],
    },
  ];
  for (const sec of sections) {
    const card = el(ctx, 'div', 'kurumi-tut-section');
    card.append(el(ctx, 'div', 'kurumi-tut-title', sec.title));
    for (const line of sec.lines) card.append(el(ctx, 'div', 'kurumi-tut-line', line));
    box.append(card);
  }
  ctx.ui.drawer('久留美 · 新手教程', box);
}

export default {
  panels: {
    game: {
      async mount(ctx: WebUiPanelContext): Promise<void> {
        let state: Snapshot | null = null;
        let view: 'trade' | 'bank' | 'study' = 'trade';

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
.kurumi-body{display:flex;flex-direction:column;gap:12px}
.kurumi-chart{border:1px solid var(--color-border-tertiary);border-radius:var(--border-radius-md);overflow:hidden;background:var(--color-background-secondary)}
.kurumi-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px}
.kurumi-stat{border:1px solid var(--color-border-tertiary);border-radius:var(--border-radius-md);padding:8px 10px}
.kurumi-stat .k{font-size:12px;color:var(--color-text-secondary)}
.kurumi-stat .v{font-size:16px;font-weight:600;font-variant-numeric:tabular-nums}
.kurumi-stat.accent .v{color:var(--color-text-info)}
.kurumi-forecast{border:1px solid var(--color-border-info);border-radius:var(--border-radius-md);padding:8px 10px;background:var(--color-background-info)}
.kurumi-forecast-title{font-size:13px;font-weight:600;margin-bottom:4px}
.kurumi-forecast-line{font-size:12px;line-height:1.6}
.kurumi-tutorial{display:flex;flex-direction:column;gap:14px;max-width:640px}
.kurumi-tut-section{border-left:2px solid var(--color-border-info);padding-left:12px}
.kurumi-tut-title{font-size:14px;font-weight:600;margin-bottom:6px}
.kurumi-tut-line{font-size:13px;line-height:1.7;color:var(--color-text-secondary)}
.kurumi-bank-event{border:1px solid var(--color-border-success);border-radius:var(--border-radius-md);padding:8px 10px;background:var(--color-background-success);font-size:12px;line-height:1.6}
`;
        root.append(style);

        const bar = el(ctx, 'div', 'kurumi-topbar');
        const title = el(ctx, 'div', 'kurumi-title', '久留美 · FX 模拟交易');
        bar.append(title);
        const nav = el(ctx, 'div', 'kurumi-nav');
        const speedGroup = el(ctx, 'div', 'kurumi-speeds');
        const speeds: Array<{ value: 0 | 1 | 2 | 5; label: string }> = [
          { value: 0, label: '暂停' }, { value: 1, label: '1×' }, { value: 2, label: '2×' }, { value: 5, label: '5×' },
        ];
        const speedButtons = speeds.map((s) => {
          const b = ctx.ui.button(s.label, {
            size: 'sm',
            onClick: () => { void act({ action: 'speed', speed: s.value }); },
          });
          speedGroup.append(b);
          return { value: s.value, b };
        });
        nav.append(speedGroup);
        const bankBtn = ctx.ui.button('银行', { size: 'sm', onClick: () => { view = 'bank'; render(); } });
        const studyBtn = ctx.ui.button('学习', { size: 'sm', onClick: () => { view = 'study'; render(); } });
        const tradeBtn = ctx.ui.button('交易', { size: 'sm', onClick: () => { view = 'trade'; render(); } });
        const tutorialBtn = ctx.ui.button('教程', { size: 'sm', onClick: () => showTutorial(ctx) });
        nav.append(bankBtn, studyBtn, tradeBtn, tutorialBtn);
        bar.append(nav);
        root.append(bar);

        const msg = ctx.ui.msgline();
        root.append(msg);
        const body = el(ctx, 'div', 'kurumi-body');
        root.append(body);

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

        function statRow(items: Array<{ k: string; v: string; accent?: boolean }>): HTMLElement {
          const grid = el(ctx, 'div', 'kurumi-stats');
          for (const it of items) {
            const box = el(ctx, 'div', `kurumi-stat${it.accent ? ' accent' : ''}`);
            box.append(el(ctx, 'div', 'k', it.k), el(ctx, 'div', 'v', it.v));
            grid.append(box);
          }
          return grid;
        }

        function renderTrade(s: Snapshot): void {
          body.append(ctx.ui.section(`第 ${s.day} 天 · 当前价 ${s.price.toFixed(2)}`, `目标 ${money(s.goal)} · 一天 ${s.dayIntervalMs / 1000} 秒`));
          const chartBox = el(ctx, 'div', 'kurumi-chart');
          chartBox.append(candleChart(s.candles, ctx));
          body.append(chartBox);
          const equity = s.cash + s.positions.reduce((sum, p) => {
            const diff = s.price - p.openPrice;
            return sum + (p.side === 'long' ? diff : -diff) * p.size;
          }, 0);
          body.append(statRow([
            { k: '现金', v: money(s.cash) },
            { k: '净值', v: money(equity), accent: true },
            { k: '连续负资产', v: `${s.negativeDays} / ${s.bankruptLimit} 天` },
            { k: '行情根数', v: `${s.candles.length} 根` },
          ]));

          if (s.forecasts.length) {
            const box = el(ctx, 'div', 'kurumi-forecast');
            box.append(el(ctx, 'div', 'kurumi-forecast-title', '事件预告'));
            for (const f of s.forecasts) {
              box.append(el(ctx, 'div', 'kurumi-forecast-line',
                `第 ${f.day} 天：${f.direction === 'up' ? '上涨' : '下跌'} · 可信度 ${(f.credibility * 100).toFixed(0)}%`));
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

          const posCard = ctx.ui.sheet({ title: '持仓', en: 'Positions' });
          const table = ctx.ui.table({ head: ['编号', '方向', '仓位', '杠杆', '开仓价', '净收益', '操作'] });
          for (const p of s.positions) {
            const closeBtn = ctx.ui.button('平仓', {
              size: 'sm', onClick: () => { void act({ action: 'close', id: p.id }); },
            });
            const diff = s.price - p.openPrice;
            const pnl = (p.side === 'long' ? diff : -diff) * p.size;
            const pnlCell = el(ctx, 'span', '', `${pnl >= 0 ? '+' : ''}${money(pnl)}`);
            pnlCell.style.color = pnl > 0 ? '#c0392b' : pnl < 0 ? '#1e8449' : 'var(--color-text-secondary)';
            table.addRow([String(p.id), p.side === 'long' ? '做多' : '做空', String(p.size), `${p.leverage}×`, p.openPrice.toFixed(2), pnlCell, closeBtn]);
          }
          if (!s.positions.length) table.clear('暂无持仓');
          posCard.body.append(table.el);
          const sizeInput = ctx.ui.input({ type: 'number', value: '10', placeholder: '仓位' });
          const levInput = ctx.ui.input({ type: 'number', value: '5', placeholder: '杠杆' });
          const actions = ctx.ui.actions();
          actions.append(
            ctx.ui.button('做多', { variant: 'primary', size: 'sm', onClick: () => {
              void act({ action: 'open', side: 'long', size: Number(sizeInput.value), leverage: Number(levInput.value) });
            } }),
            ctx.ui.button('做空', { size: 'sm', onClick: () => {
              void act({ action: 'open', side: 'short', size: Number(sizeInput.value), leverage: Number(levInput.value) });
            } }),
            sizeInput, levInput,
            ctx.ui.button('推进一天', { size: 'sm', onClick: () => { void act({ action: 'tick' }); } }),
          );
          posCard.body.append(actions);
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
            const amount = ctx.ui.input({ type: 'number', value: '10000', placeholder: '借款金额' });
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
            const max = a.id === 'credibility' ? 6 : a.id === 'loanLimit' ? 10 : a.id === 'loanTerm' ? 7 : a.id === 'interest' ? 8 : 5;
            const cost = a.id === 'credibility' ? 200000 : a.id === 'loanLimit' ? 300000 : a.id === 'loanTerm' ? 400000 : a.id === 'interest' ? 350000 : 500000;
            const btn = ctx.ui.button('学习', {
              size: 'sm',
              onClick: () => { void act({ action: 'learn', ability: a.id }); },
            });
            if (a.level >= max) btn.disabled = true;
            table.addRow([a.title, `${a.level} / ${max}`, a.level >= max ? '已满级' : money(cost * (a.level + 1)), a.desc, btn]);
          }
          card.body.append(table.el);
          body.append(card.el);
        }

        function render(): void {
          for (const { value, b } of speedButtons) b.classList.toggle('active', state?.speed === value);
          body.replaceChildren();
          if (!state) {
            body.append(ctx.ui.placeholder('读取中…'));
            return;
          }
          const s = state;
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
            body.append(ctx.ui.sheet({
              title: s.loan ? '贷款逾期 · 破产' : '破产 · 游戏结束',
              en: 'Game over',
              desc: `第 ${s.day} 天结束。净值 ${money(s.cash)}。`,
            }).el);
            return;
          }
          renderTrade(s);
          if (view === 'bank') renderBank(s);
          if (view === 'study') renderStudy(s);
        }

        ctx.stream({
          message: (text) => {
            try { state = JSON.parse(text) as Snapshot; render(); } catch { /* 坏帧忽略 */ }
          },
        });
        try {
          state = await ctx.invoke<Snapshot>('state');
          render();
        } catch (err) {
          body.append(ctx.ui.placeholder(err instanceof Error ? err.message : String(err)));
        }
      },
    },
  },
};
