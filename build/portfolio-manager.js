// Nightly AI portfolio manager: keeps a model portfolio of the tracked Nordic bank stocks,
// so the site can show how the LLM's verdicts would have done with real money behind them.
//
// Rules (enforced HERE in code, not only asked for in the prompt):
// - Start: 100 000 SEK, 100% cash. Cash is a real position and earns nothing.
// - Transaction days: at most TRANSACTION_DAYS_PER_YEAR per calendar year; the budget
//   resets on 1 January and unused days are lost (so in late December the manager may
//   spend every day it has left). On a
//   transaction day the manager may make at most ONE transaction (one buy or one sell)
//   per company, in as many companies as it likes. A night with no executed trade costs
//   no day. So one lone trade costs as much budget as a full rebalance — the manager has
//   to decide if a single change is worth a day, or save days for broad moves.
// - Long only, no leverage, whole shares, max MAX_WEIGHT_PCT per company, FEE_RATE
//   brokerage on each trade. Trades fill at the latest close the manager was shown.
// - No trades on days a stock's exchange was closed (weekend or holiday): if a stock's
//   latest price is not from tonight's market date, trades in it are blocked. A night
//   whose market date was already handled (weekends, Swedish/Nordic holidays) makes no
//   decision at all.
//
// Also keeps a log of every verdict analyze-stocks.js has given (analyses.json only keeps
// the latest per stock) and scores each verdict against OMXS30 over the time it stood.
// The score is shown on the site and fed back to the manager, so it can learn how much
// to trust the verdicts.
//
// State lives in build/portfolio.json (committed by the nightly workflow).
//
// Only acts when PORTFOLIO_DECIDE=1 (set by the workflow for scheduled and manual runs,
// not for pushes), so a push during the trading day never trades on intraday prices.
// It also acts at most once per market date, so re-runs on the same night are no-ops.
// Without GEMINI_API_KEY it still marks the portfolio to market and updates the verdict
// log, but makes no trades.
const fs = require('fs');
const path = require('path');
const { GoogleGenAI, Type } = require('@google/genai');
const historyDb = require('./history-db');

const MODEL = 'gemini-3.6-flash';
const STARTING_CASH_SEK = 100000;
const TRANSACTION_DAYS_PER_YEAR = 100;
const MAX_WEIGHT_PCT = 25;
const FEE_RATE = 0.001; // 0.1% brokerage per trade
const MIN_TRADE_SEK = 1000; // smaller changes are noise, not a real decision
const NEUTRAL_BAND_PCT = 5; // a Neutral verdict "hits" if the stock stays within ±5% of OMXS30
const ANALYSIS_TEXT_MAX_CHARS = 1200;

const STATE_PATH = path.join(__dirname, 'portfolio.json');
const COUNTRY_NAME = { SE: 'Sverige', DK: 'Danmark', FI: 'Finland', NO: 'Norge' };

function round(v, d = 2) {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

function fmt(v, d = 1, suffix = '') {
  return v == null || Number.isNaN(v) ? 'okänt' : `${round(v, d)}${suffix}`;
}

function fmtSigned(v, d = 1) {
  return v == null || Number.isNaN(v) ? 'okänt' : `${v > 0 ? '+' : ''}${round(v, d)}%`;
}

function stockholmDate(unixSeconds) {
  return new Date(unixSeconds * 1000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' });
}

function daysBetween(a, b) {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
}

function isoDate(d) {
  return d.toISOString().slice(0, 10);
}

// Easter Sunday (Gregorian), anonymous algorithm. Returns a UTC Date.
function easterSunday(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

// Days Nasdaq Stockholm is closed on a weekday ("röda dagar" plus the eves the exchange
// keeps closed). Used to tell the manager how many trading days are left in the year.
// Other Nordic exchanges have a few other holidays; trades in a stock whose exchange
// was closed are blocked anyway (see executeTrades).
function stockholmHolidays(year) {
  const easter = easterSunday(year);
  const plus = (days) => isoDate(new Date(easter.getTime() + days * 86400000));
  // Midsummer Eve: the Friday between 19 and 25 June.
  let midsummer = new Date(Date.UTC(year, 5, 19));
  while (midsummer.getUTCDay() !== 5) midsummer = new Date(midsummer.getTime() + 86400000);
  return new Set([
    `${year}-01-01`, `${year}-01-06`,
    plus(-2), plus(1), // Good Friday, Easter Monday
    `${year}-05-01`, plus(39), // Ascension Day
    `${year}-06-06`, isoDate(midsummer),
    `${year}-12-24`, `${year}-12-25`, `${year}-12-26`, `${year}-12-31`,
  ]);
}

function isStockholmTradingDay(date) {
  const day = new Date(date + 'T12:00:00Z').getUTCDay();
  return day !== 0 && day !== 6 && !stockholmHolidays(Number(date.slice(0, 4))).has(date);
}

// Trading days in the rest of the year AFTER the given market date.
function tradingDaysLeftInYear(marketDate) {
  const year = marketDate.slice(0, 4);
  let count = 0;
  let d = new Date(marketDate + 'T12:00:00Z');
  for (;;) {
    d = new Date(d.getTime() + 86400000);
    const iso = isoDate(d);
    if (!iso.startsWith(year)) return count;
    if (isStockholmTradingDay(iso)) count += 1;
  }
}

function emptyState() {
  return {
    startingCashSEK: STARTING_CASH_SEK,
    startDate: null,
    startOmx: null,
    lastMarketDate: null,
    cashSEK: STARTING_CASH_SEK,
    holdings: {}, // id -> { name, shares, costSEK, currency, lastPriceLocal }
    transactionDays: [], // market dates on which at least one trade was executed
    decisions: [],
    history: [], // { date, valueSEK, cashSEK, omx }
    verdictLog: [], // { id, name, verdict, date, price, currency, priceTarget }
    verdictStats: null,
    lastDebug: null,
  };
}

function closeOnOrBefore(db, symbol, t) {
  const row = db.prepare('SELECT close FROM prices WHERE symbol = ? AND t <= ? ORDER BY t DESC LIMIT 1').get(symbol, t);
  return row ? row.close : null;
}

// ---------- valuation ----------

function valuePortfolio(state, stocksById, fx) {
  const positions = [];
  let holdingsSEK = 0;
  for (const [id, h] of Object.entries(state.holdings)) {
    const stock = stocksById[id];
    const priceLocal = stock?.price ?? h.lastPriceLocal;
    const rate = fx[h.currency];
    const valueSEK = rate ? h.shares * priceLocal * rate : null;
    if (valueSEK != null) holdingsSEK += valueSEK;
    positions.push({ id, name: h.name, shares: h.shares, currency: h.currency, priceLocal, valueSEK, costSEK: h.costSEK });
  }
  const totalSEK = state.cashSEK + holdingsSEK;
  for (const p of positions) {
    p.weightPct = p.valueSEK != null && totalSEK > 0 ? (p.valueSEK / totalSEK) * 100 : null;
    p.returnPct = p.valueSEK != null && p.costSEK > 0 ? ((p.valueSEK - p.costSEK) / p.costSEK) * 100 : null;
  }
  positions.sort((a, b) => (b.valueSEK || 0) - (a.valueSEK || 0));
  return { totalSEK, cashSEK: state.cashSEK, holdingsSEK, positions };
}

// ---------- dividends ----------

// Credit cash dividends (ex-date counts as pay date) for shares held since the last
// processed market date. Uses the same dividend table fetch-data.js keeps.
function creditDividends(state, db, stocksById, fx, fromDate, toT) {
  if (!fromDate) return [];
  const fromT = Math.floor(Date.parse(fromDate + 'T23:59:59Z') / 1000);
  const credited = [];
  for (const [id, h] of Object.entries(state.holdings)) {
    const stock = stocksById[id];
    if (!stock || !fx[h.currency]) continue;
    const rows = db.prepare('SELECT t, amount FROM dividends WHERE symbol = ? AND t > ? AND t <= ?').all(stock.yahoo, fromT, toT);
    for (const r of rows) {
      const amountSEK = h.shares * r.amount * fx[h.currency];
      state.cashSEK += amountSEK;
      credited.push({ id, name: h.name, date: stockholmDate(r.t), perShare: r.amount, currency: h.currency, amountSEK: round(amountSEK) });
    }
  }
  return credited;
}

// ---------- verdict log and score ----------

function updateVerdictLog(state, analyses) {
  const seen = new Set(state.verdictLog.map((v) => `${v.id}|${v.date}`));
  for (const [id, a] of Object.entries(analyses)) {
    if (!a.generatedAt || a.priceAtAnalysis == null) continue;
    const key = `${id}|${a.generatedAt}`;
    if (seen.has(key)) continue;
    state.verdictLog.push({
      id,
      name: a.name,
      verdict: a.verdict,
      date: a.generatedAt,
      price: a.priceAtAnalysis,
      currency: a.currency,
      priceTarget: a.priceTarget ?? null,
    });
  }
  state.verdictLog.sort((x, y) => x.date.localeCompare(y.date));
}

// Each verdict "stands" from the day it was given until the next verdict for the same
// stock (or today). Its return is the stock's price return in local currency over that
// period, compared with OMXS30 over the same days. Dividends are left out.
function scoreVerdicts(state, db, stocksById, nowT) {
  const byStock = {};
  for (const v of state.verdictLog) (byStock[v.id] ||= []).push(v);

  const scored = [];
  for (const [id, list] of Object.entries(byStock)) {
    const stock = stocksById[id];
    if (!stock) continue;
    list.forEach((v, i) => {
      const next = list[i + 1];
      const startT = Math.floor(Date.parse(v.date) / 1000);
      const endT = next ? Math.floor(Date.parse(next.date) / 1000) : nowT;
      const endPrice = next ? next.price : stock.price;
      const omxStart = closeOnOrBefore(db, '^OMX', startT);
      const omxEnd = closeOnOrBefore(db, '^OMX', endT);
      if (!v.price || !endPrice) return;
      const ret = ((endPrice - v.price) / v.price) * 100;
      const omxRet = omxStart && omxEnd ? ((omxEnd - omxStart) / omxStart) * 100 : null;
      const excess = omxRet != null ? ret - omxRet : null;
      let hit = null;
      if (excess != null) {
        if (v.verdict === 'Buy') hit = excess > 0;
        else if (v.verdict === 'Sell') hit = excess < 0;
        else hit = Math.abs(excess) <= NEUTRAL_BAND_PCT;
      }
      scored.push({ ...v, days: Math.max(0, Math.round((endT - startT) / 86400)), open: !next, returnPct: ret, omxReturnPct: omxRet, excessPct: excess, hit });
    });
  }

  const summary = {};
  for (const verdict of ['Buy', 'Neutral', 'Sell']) {
    const rows = scored.filter((s) => s.verdict === verdict);
    const withExcess = rows.filter((s) => s.excessPct != null);
    const avg = (arr, key) => (arr.length ? arr.reduce((a, s) => a + s[key], 0) / arr.length : null);
    summary[verdict] = {
      count: rows.length,
      avgDays: avg(rows, 'days') != null ? round(avg(rows, 'days'), 0) : null,
      avgReturnPct: avg(rows, 'returnPct') != null ? round(avg(rows, 'returnPct')) : null,
      avgExcessPct: avg(withExcess, 'excessPct') != null ? round(avg(withExcess, 'excessPct')) : null,
      hitRatePct: withExcess.length ? round((withExcess.filter((s) => s.hit).length / withExcess.length) * 100, 0) : null,
    };
  }
  return {
    updatedAt: new Date().toISOString(),
    neutralBandPct: NEUTRAL_BAND_PCT,
    summary,
    // Newest first, rounded, so the page and the prompt can show recent calls.
    recent: scored
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 60)
      .map((s) => ({
        id: s.id, name: s.name, verdict: s.verdict, date: s.date.slice(0, 10), days: s.days, open: s.open,
        returnPct: round(s.returnPct), excessPct: s.excessPct != null ? round(s.excessPct) : null, hit: s.hit,
      })),
  };
}

// ---------- transaction-day budget ----------

// The budget is per calendar year: it resets to TRANSACTION_DAYS_PER_YEAR on 1 January,
// and days not used by 31 December are lost.
function budget(state, marketDate) {
  const year = marketDate.slice(0, 4);
  const used = state.transactionDays.filter((d) => d.startsWith(year)).length;
  const remaining = Math.max(0, TRANSACTION_DAYS_PER_YEAR - used);
  const tradingDaysLeft = tradingDaysLeftInYear(marketDate);
  // Chances left to trade this year: tonight plus every trading day after it.
  const chancesLeft = tradingDaysLeft + 1;
  return { year, used, remaining, tradingDaysLeft, chancesLeft };
}

// ---------- prompt ----------

const DECISION_SCHEMA = (ids) => ({
  type: Type.OBJECT,
  properties: {
    marketView: {
      type: Type.STRING,
      description: 'Din syn på läget för nordiska bankaktier just nu, 2-4 meningar på svenska.',
    },
    reasoning: {
      type: Type.STRING,
      description: 'Ditt resonemang för kvällens beslut på svenska, 3-8 meningar: varför du handlar eller avstår, och varför det är (eller inte är) värt en transaktionsdag.',
    },
    useTransactionDay: {
      type: Type.BOOLEAN,
      description: 'true om du vill handla ikväll (förbrukar en transaktionsdag), annars false.',
    },
    trades: {
      type: Type.ARRAY,
      description: 'Tom lista om du inte handlar. Högst en post per bolag.',
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING, enum: ids },
          targetWeightPct: {
            type: Type.NUMBER,
            description: `Ny målvikt för bolaget i procent av hela portföljens värde (0 = sälj allt, max ${MAX_WEIGHT_PCT}).`,
          },
          reason: { type: Type.STRING, description: 'En mening på svenska om varför.' },
        },
        required: ['id', 'targetWeightPct', 'reason'],
      },
    },
  },
  required: ['marketView', 'reasoning', 'useTransactionDay', 'trades'],
});

function stockLine(stock, analysis, position, fx) {
  const parts = [
    `${stock.id} | ${stock.name} (${COUNTRY_NAME[stock.country] || stock.country})`,
    `kurs ${stock.price} ${stock.currency}${stock.currency !== 'SEK' && fx[stock.currency] ? ` (=${round(stock.price * fx[stock.currency])} SEK)` : ''}`,
    `idag ${fmtSigned(stock.changeToday, 2)}, 3m ${fmtSigned(stock.change3m)}, 12m ${fmtSigned(stock.change12m)}`,
    `P/E ${fmt(stock.trailingPE)}, P/E prognos ${fmt(stock.forwardPE)}, P/B ${fmt(stock.priceToBook, 2)}, ROE ${fmt(stock.returnOnEquity, 1, '%')}, direktavk. ${fmt(stock.dividendYield, 1, '%')}`,
    `konsensus riktkurs ${stock.targetMeanPrice ? Math.round(stock.targetMeanPrice) : 'okänt'} (${fmtSigned(stock.upside)})`,
  ];
  if (analysis) {
    const aiUpside = analysis.priceTarget ? ((analysis.priceTarget - stock.price) / stock.price) * 100 : null;
    parts.push(`AI-betyg ${analysis.verdict} (${analysis.generatedAt.slice(0, 10)}), AI-riktkurs ${analysis.priceTarget ?? 'okänt'} (${fmtSigned(aiUpside)})`);
  } else {
    parts.push('AI-betyg saknas');
  }
  parts.push(position ? `INNEHAV ${round(position.weightPct, 1)}% av portföljen, ${fmtSigned(position.returnPct)} mot anskaffning` : 'ej innehav');
  return `- ${parts.join(' | ')}`;
}

function buildPrompt(ctx) {
  const { data, analyses, state, valuation, budgetInfo, marketDate, verdictStats, omxNow } = ctx;
  const fx = data.fxToSEK;
  const positionsById = Object.fromEntries(valuation.positions.map((p) => [p.id, p]));
  const cashPct = valuation.totalSEK > 0 ? (valuation.cashSEK / valuation.totalSEK) * 100 : 100;
  const daysSinceStart = state.startDate ? daysBetween(state.startDate, marketDate) : 0;
  const totalReturn = ((valuation.totalSEK - STARTING_CASH_SEK) / STARTING_CASH_SEK) * 100;
  const omxReturn = state.startOmx && omxNow ? ((omxNow - state.startOmx) / state.startOmx) * 100 : null;
  const peak = Math.max(STARTING_CASH_SEK, ...state.history.map((h) => h.valueSEK), valuation.totalSEK);
  const drawdown = ((valuation.totalSEK - peak) / peak) * 100;

  const holdingsBlock = valuation.positions.length
    ? valuation.positions
        .map((p) => `- ${p.id} (${p.name}): ${p.shares} st à ${p.priceLocal} ${p.currency}, värde ${Math.round(p.valueSEK)} SEK, vikt ${round(p.weightPct, 1)}%, anskaffning ${Math.round(p.costSEK)} SEK (${fmtSigned(p.returnPct)})`)
        .join('\n')
    : '- Inga aktieinnehav.';

  const recent = state.decisions.slice(-10).reverse();
  const decisionsBlock = recent.length
    ? recent
        .map((d) => {
          const trades = d.executed.length
            ? d.executed.map((t) => `${t.side === 'BUY' ? 'köpte' : 'sålde'} ${t.name} för ${Math.round(t.valueSEK)} SEK`).join(', ')
            : 'inga affärer';
          return `- ${d.marketDate}: ${d.usedTransactionDay ? 'TRANSAKTIONSDAG' : 'ingen transaktionsdag'} — ${trades}. Motivering: ${d.reasoning.slice(0, 300)}`;
        })
        .join('\n')
    : '- Inga tidigare beslut. Detta är portföljens första dag.';

  const vs = verdictStats?.summary || {};
  const verdictLines = ['Buy', 'Neutral', 'Sell']
    .map((v) => {
      const s = vs[v];
      if (!s || !s.count) return `- ${v}: inga betyg än`;
      return `- ${v}: ${s.count} betyg, i snitt ${s.avgDays} dagar, snittavkastning ${fmtSigned(s.avgReturnPct)}, mot OMXS30 ${fmtSigned(s.avgExcessPct)}, träffsäkerhet ${s.hitRatePct ?? 'okänt'}%`;
    })
    .join('\n');

  const stocksBlock = data.stocks.map((s) => stockLine(s, analyses[s.id], positionsById[s.id], fx)).join('\n');

  const analysesBlock = data.stocks
    .filter((s) => analyses[s.id])
    .map((s) => {
      const a = analyses[s.id];
      const text = a.text.length > ANALYSIS_TEXT_MAX_CHARS ? a.text.slice(0, ANALYSIS_TEXT_MAX_CHARS) + '…' : a.text;
      return `### ${s.id} — ${a.verdict} (${a.generatedAt.slice(0, 10)})\n${text}`;
    })
    .join('\n\n');

  const budgetPace = Math.round((TRANSACTION_DAYS_PER_YEAR / 250) * 100);
  const closed = data.stocks.filter((st) => st.asOf && stockholmDate(st.asOf) !== marketDate);
  const closedBlock = closed.length
    ? `\n- Ingen handel idag (börsen var stängd eller aktien handlades inte — senaste kurs är från en tidigare dag, så affärer i dem stoppas ikväll): ${closed.map((st) => `${st.id} (${stockholmDate(st.asOf)})`).join(', ')}`
    : '';

  return `Du är förvaltare av en modellportfölj med nordiska bankaktier. Portföljen startade med ${STARTING_CASH_SEK.toLocaleString('sv-SE')} SEK i kontanter. Ditt mål är bästa möjliga riskjusterade avkastning i SEK över tid, mätt mot OMXS30. Det är kvällen efter börsdagen ${marketDate}. Bestäm om du vill göra några affärer.

## Regler (systemet upprätthåller dem — affärer som bryter mot dem stoppas)
- Transaktionsdagar: högst ${TRANSACTION_DAYS_PER_YEAR} per kalenderår. Budgeten börjar om på ${TRANSACTION_DAYS_PER_YEAR} den 1 januari, och dagar som inte används före nyår försvinner. En transaktionsdag ger dig rätt att göra högst EN transaktion (ett köp eller en försäljning) per bolag, i så många bolag du vill samma dag. En kväll utan affärer kostar ingen dag.
- Det betyder att en enda liten affär i ett bolag kostar lika mycket av budgeten som en stor omviktning av hela portföljen. Fråga dig alltid: är den här förändringen värd en hel transaktionsdag? Enskilda bolagshändelser kan vara det, men ofta är det bättre att samla ihop flera ändringar till samma dag. Vid ett brett kursfall eller ett tydligt skifte i sektorn kan det vara klokt att ta en dag ur bufferten och göra flera affärer på en gång.
- Ett helt år har ungefär 250 börsdagar, så budgeten räcker normalt till att handla ungefär var ${Math.round(250 / TRANSACTION_DAYS_PER_YEAR * 10) / 10}:e börsdag (${budgetPace}% av dagarna). Det som räknas är dock hur många dagar du har kvar jämfört med hur många börsdagar som är kvar av året — se "Läget just nu". Spara inte dagar i onödan, men gör inte heller slut på dem tidigt.
- Affärer görs bara på börsdagar. På helger och röda dagar är börsen stängd och du får inget beslut att fatta. Om ett bolags börs var stängd idag (t.ex. en norsk, dansk eller finsk helgdag) stoppas affärer i det bolaget ikväll — se listan nedan.
- Kassa är en position. Den ger 0% ränta men skyddar mot nedgång. Att behålla eller öka kassan är ett aktivt beslut som ska motiveras, precis som ett köp.
- Endast köp och sälj av aktierna i listan nedan. Ingen blankning, ingen belåning.
- Högst ${MAX_WEIGHT_PCT}% av portföljens värde i ett och samma bolag efter köp.
- Courtage ${FEE_RATE * 100}% per affär. Hela aktier. Affärer görs till senaste stängningskurs som visas nedan. Ändringar mindre än ${MIN_TRADE_SEK} SEK genomförs inte.
- Du anger en målvikt (procent av hela portföljens värde) per bolag du vill ändra. 0 betyder sälj allt. Bolag du inte nämner lämnas orörda. Systemet säljer först och köper sedan; om kassan inte räcker minskas köpen.

## Läget just nu
- Portföljens värde: ${Math.round(valuation.totalSEK).toLocaleString('sv-SE')} SEK (${fmtSigned(totalReturn)} sedan start${daysSinceStart ? ` för ${daysSinceStart} dagar sedan` : ''})
- OMXS30 under samma period: ${fmtSigned(omxReturn)}
- Nedgång från portföljens toppvärde: ${fmtSigned(drawdown)}
- Kassa: ${Math.round(valuation.cashSEK).toLocaleString('sv-SE')} SEK (${round(cashPct, 1)}%)
- Transaktionsdagar ${budgetInfo.year}: ${budgetInfo.used} använda, ${budgetInfo.remaining} kvar
- Tillfällen att handla kvar i år: ${budgetInfo.chancesLeft} (ikväll + ${budgetInfo.tradingDaysLeft} börsdagar till på Stockholmsbörsen före nyår). ${budgetInfo.remaining >= budgetInfo.chancesLeft
    ? `Budgeten räcker till att handla varje börsdag resten av året, så du behöver inte spara dagar i år — men handla ändå bara när det är motiverat. Den 1 januari får du ${TRANSACTION_DAYS_PER_YEAR} nya dagar.`
    : `Du har råd att handla ungefär ${Math.round((budgetInfo.remaining / budgetInfo.chancesLeft) * 100)}% av de återstående börsdagarna i år.`}${closedBlock}
- OMXS30 idag ${fmtSigned(data.omxBenchmark?.changeToday, 2)}, 3 mån ${fmtSigned(data.omxBenchmark?.change3m)}, 12 mån ${fmtSigned(data.omxBenchmark?.change12m)}

## Nuvarande innehav
${holdingsBlock}

## Alla bolag du kan handla (id | namn | kurs | utveckling | värdering | konsensus | AI-analysens betyg och riktkurs | ditt innehav)
${stocksBlock}

## Hur träffsäkra AI-analysernas betyg har varit hittills
Varje betyg mäts från dagen det gavs till nästa betyg för samma aktie (eller idag), jämfört med OMXS30 under samma tid. Köp räknas som träff om aktien slog index, Sälj om den gick sämre än index, Neutral om den hamnade inom ±${NEUTRAL_BAND_PCT} procentenheter från index. Få betyg eller korta perioder säger lite.
${verdictLines}

## Dina senaste beslut
${decisionsBlock}

## AI-analyserna i sin helhet (kan vara upp till en månad gamla — titta på datumet)
${analysesBlock}

## Uppgift
Agera som en erfaren och disciplinerad portföljförvaltare. Väg in värdering, lönsamhet, kursutveckling, analysernas betyg och hur träffsäkra de har varit, riskspridning mellan bolag och länder, valutor, och hur mycket av transaktionsbudgeten som finns kvar. Gör inte affärer bara för att du kan. Om du handlar ikväll, sätt useTransactionDay till true och lista affärerna. Om du avstår, sätt useTransactionDay till false och lämna trades tom. Skriv på svenska, rakt och konkret.`;
}

// ---------- execution ----------

function executeTrades(trades, state, stocksById, fx, valuation, marketDate) {
  const executed = [];
  const rejected = [];
  const seen = new Set();
  const plans = [];

  for (const t of trades) {
    const stock = stocksById[t.id];
    if (!stock) { rejected.push({ id: t.id, reason: 'okänt bolag' }); continue; }
    if (seen.has(t.id)) { rejected.push({ id: t.id, reason: 'mer än en transaktion i samma bolag samma dag' }); continue; }
    seen.add(t.id);
    const rate = fx[stock.currency];
    if (!stock.price || !rate) { rejected.push({ id: t.id, reason: 'kurs eller valutakurs saknas' }); continue; }
    if (marketDate && stock.asOf && stockholmDate(stock.asOf) !== marketDate) {
      rejected.push({ id: t.id, reason: `ingen handel ${marketDate}: börsen stängd eller aktien handlades inte (senaste kurs ${stockholmDate(stock.asOf)})` });
      continue;
    }
    const target = Math.min(MAX_WEIGHT_PCT, Math.max(0, Number(t.targetWeightPct) || 0));
    const priceSEK = stock.price * rate;
    const holding = state.holdings[t.id];
    const currentValue = holding ? holding.shares * priceSEK : 0;
    const delta = (target / 100) * valuation.totalSEK - currentValue;
    if (target === 0 && holding) {
      plans.push({ stock, side: 'SELL', shares: holding.shares, priceSEK, rate, reason: t.reason, target });
    } else if (Math.abs(delta) < MIN_TRADE_SEK) {
      rejected.push({ id: t.id, reason: `förändringen (${Math.round(delta)} SEK) är mindre än ${MIN_TRADE_SEK} SEK` });
    } else {
      const shares = Math.floor(Math.abs(delta) / priceSEK);
      if (shares === 0) { rejected.push({ id: t.id, reason: 'mindre än en aktie' }); continue; }
      plans.push({ stock, side: delta > 0 ? 'BUY' : 'SELL', shares: delta > 0 ? shares : Math.min(shares, holding?.shares || 0), priceSEK, rate, reason: t.reason, target });
    }
  }

  // Sells first so their proceeds can fund the buys.
  plans.sort((a, b) => (a.side === b.side ? 0 : a.side === 'SELL' ? -1 : 1));
  for (const p of plans) {
    const id = p.stock.id;
    if (p.side === 'SELL') {
      const h = state.holdings[id];
      if (!h || p.shares <= 0) { rejected.push({ id, reason: 'inget innehav att sälja' }); continue; }
      const gross = p.shares * p.priceSEK;
      const fee = gross * FEE_RATE;
      const costPart = h.costSEK * (p.shares / h.shares);
      state.cashSEK += gross - fee;
      h.costSEK -= costPart;
      h.shares -= p.shares;
      if (h.shares === 0) delete state.holdings[id];
      executed.push({ id, name: p.stock.name, side: 'SELL', shares: p.shares, priceLocal: p.stock.price, currency: p.stock.currency, fx: p.rate, valueSEK: round(gross), feeSEK: round(fee), realizedSEK: round(gross - fee - costPart), targetWeightPct: p.target, reason: p.reason });
    } else {
      let shares = p.shares;
      const maxAffordable = Math.floor(state.cashSEK / (p.priceSEK * (1 + FEE_RATE)));
      if (shares > maxAffordable) shares = maxAffordable;
      if (shares <= 0) { rejected.push({ id, reason: 'kassan räcker inte' }); continue; }
      const gross = shares * p.priceSEK;
      const fee = gross * FEE_RATE;
      state.cashSEK -= gross + fee;
      const h = (state.holdings[id] ||= { name: p.stock.name, shares: 0, costSEK: 0, currency: p.stock.currency, lastPriceLocal: p.stock.price });
      h.shares += shares;
      h.costSEK += gross + fee;
      executed.push({ id, name: p.stock.name, side: 'BUY', shares, priceLocal: p.stock.price, currency: p.stock.currency, fx: p.rate, valueSEK: round(gross), feeSEK: round(fee), targetWeightPct: p.target, reason: p.reason, ...(shares < p.shares ? { note: `minskat från ${p.shares} st, kassan räckte inte` } : {}) });
    }
  }
  return { executed, rejected };
}

// ---------- main ----------

async function main() {
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, 'data.json'), 'utf8'));
  const analysesPath = path.join(__dirname, 'analyses.json');
  const analyses = fs.existsSync(analysesPath) ? JSON.parse(fs.readFileSync(analysesPath, 'utf8')).analyses || {} : {};
  const state = fs.existsSync(STATE_PATH) ? JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')) : emptyState();

  if (process.env.PORTFOLIO_DECIDE !== '1') {
    console.log('PORTFOLIO_DECIDE is not 1 — portfolio left unchanged (only scheduled/manual runs trade).');
    if (!fs.existsSync(STATE_PATH)) fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
    return;
  }

  const fx = data.fxToSEK || {};
  const stocksById = Object.fromEntries(data.stocks.map((s) => [s.id, s]));
  const latestT = Math.max(...data.stocks.map((s) => s.asOf || 0));
  const marketDate = stockholmDate(latestT);

  if (state.lastMarketDate && marketDate <= state.lastMarketDate) {
    console.log(`Portfolio already processed for market date ${marketDate} — nothing to do.`);
    return;
  }

  const db = historyDb.open();
  const omxNow = closeOnOrBefore(db, '^OMX', latestT + 86400);

  if (!state.startDate) {
    state.startDate = marketDate;
    state.startOmx = omxNow;
  }

  const dividends = creditDividends(state, db, stocksById, fx, state.lastMarketDate, latestT);
  for (const d of dividends) console.log(`Dividend: ${d.name} ${d.amountSEK} SEK`);
  for (const [id, h] of Object.entries(state.holdings)) {
    if (stocksById[id]?.price) h.lastPriceLocal = stocksById[id].price;
  }

  updateVerdictLog(state, analyses);
  state.verdictStats = scoreVerdicts(state, db, stocksById, latestT);
  db.close();

  const missingFx = [...new Set(data.stocks.map((s) => s.currency))].filter((c) => !fx[c]);
  const valuation = valuePortfolio(state, stocksById, fx);
  const budgetInfo = budget(state, marketDate);
  const apiKey = process.env.GEMINI_API_KEY;

  const decision = {
    marketDate,
    decidedAt: new Date().toISOString(),
    valueBeforeSEK: round(valuation.totalSEK),
    usedTransactionDay: false,
    marketView: '',
    reasoning: '',
    executed: [],
    rejected: [],
    dividends,
  };

  let skipReason = null;
  if (!apiKey) skipReason = 'GEMINI_API_KEY saknas';
  else if (missingFx.length) skipReason = `valutakurs saknas för ${missingFx.join(', ')}`;
  else if (valuation.positions.some((p) => p.valueSEK == null)) skipReason = 'ett innehav kunde inte värderas';

  if (skipReason) {
    console.log(`No portfolio decision tonight: ${skipReason}.`);
    decision.reasoning = `Inget beslut: ${skipReason}.`;
    decision.skipped = true;
  } else {
    const prompt = buildPrompt({ data, analyses, state, valuation, budgetInfo, marketDate, verdictStats: state.verdictStats, omxNow });
    const ai = new GoogleGenAI({ apiKey });
    let response, text, parsed;
    try {
      response = await ai.models.generateContent({
        model: MODEL,
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: DECISION_SCHEMA(data.stocks.map((s) => s.id)),
          maxOutputTokens: 16000,
        },
      });
      text = response.text;
      if (!text) throw new Error(`empty response (finishReason: ${response.candidates?.[0]?.finishReason})`);
      parsed = JSON.parse(text);
    } catch (e) {
      // Don't fail the whole site build, and don't save anything: the next run retries
      // this market date from the same state.
      console.log(`Portfolio decision FAILED (${e.message}) — state not saved, will retry next run.`);
      return;
    }
    const usage = response.usageMetadata || {};
    console.log(`Portfolio decision: ${parsed.useTransactionDay ? 'trade' : 'hold'} (${usage.promptTokenCount || 0} in / ${(usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0)} out)`);

    decision.marketView = parsed.marketView || '';
    decision.reasoning = parsed.reasoning || '';
    const trades = parsed.useTransactionDay && Array.isArray(parsed.trades) ? parsed.trades : [];

    if (trades.length && budgetInfo.remaining === 0) {
      decision.rejected = trades.map((t) => ({ id: t.id, reason: 'inga transaktionsdagar kvar' }));
    } else if (trades.length) {
      const { executed, rejected } = executeTrades(trades, state, stocksById, fx, valuation, marketDate);
      decision.executed = executed;
      decision.rejected = rejected;
      if (executed.length) {
        decision.usedTransactionDay = true;
        state.transactionDays.push(marketDate);
      }
    }
    for (const t of decision.executed) console.log(`  ${t.side} ${t.shares} ${t.name} @ ${t.priceLocal} ${t.currency} (${Math.round(t.valueSEK)} SEK)`);
    for (const r of decision.rejected) console.log(`  rejected ${r.id}: ${r.reason}`);

    state.lastDebug = { marketDate, model: MODEL, prompt, rawResponse: text };
  }

  const after = valuePortfolio(state, stocksById, fx);
  decision.valueAfterSEK = round(after.totalSEK);
  state.decisions.push(decision);
  state.history.push({ date: marketDate, valueSEK: round(after.totalSEK), cashSEK: round(after.cashSEK), omx: omxNow });
  state.lastMarketDate = marketDate;

  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
  console.log(`Wrote build/portfolio.json — value ${Math.round(after.totalSEK)} SEK, cash ${Math.round(after.cashSEK)} SEK, ${Object.keys(state.holdings).length} holdings, ${budget(state, marketDate).remaining} transaction days left.`);
}

if (require.main === module) {
  main().catch((e) => {
    console.error('FATAL', e);
    process.exit(1);
  });
}

module.exports = { valuePortfolio, budget, stockholmHolidays, tradingDaysLeftInYear, isStockholmTradingDay, buildPrompt, executeTrades, emptyState, scoreVerdicts, updateVerdictLog, TRANSACTION_DAYS_PER_YEAR, STARTING_CASH_SEK, MAX_WEIGHT_PCT };
