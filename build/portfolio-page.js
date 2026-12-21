// Renders /portfolj/: the AI portfolio manager's model portfolio (see portfolio-manager.js)
// — value vs. OMXS30, holdings, transaction-day budget, decision log, and how the
// analysis verdicts have scored. Plus a hidden, noindex debug page with the raw prompt
// and response of the latest decision (named *-ai.html so build-site.js keeps it out of
// the sitemap).
const { pageShell, esc, fmtNum, fmtPct, VERDICT_LABEL, VERDICT_CLASS } = require('./analysis-pages');
const { valuePortfolio, budget, TRANSACTION_DAYS_PER_YEAR, STARTING_CASH_SEK } = require('./portfolio-manager');

const EXTRA_CSS = `
  .tiles{display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:10px; margin-block-end:24px;}
  .section-heading{font-size:1.1rem; margin-block:28px 10px;}
  .table-wrap{overflow-x:auto; background:var(--paper-raised); border:1px solid var(--line); border-radius:10px; box-shadow:var(--shadow);}
  table.pf{width:100%; border-collapse:collapse; font-size:0.88rem;}
  table.pf th, table.pf td{padding:9px 12px; text-align:left; border-bottom:1px solid var(--line-soft); white-space:nowrap;}
  table.pf th{font-size:0.72rem; text-transform:uppercase; letter-spacing:0.03em; color:var(--ink-soft); font-weight:600;}
  table.pf td.num, table.pf th.num{text-align:right; font-family:'IBM Plex Mono', monospace;}
  table.pf tr:last-child td{border-bottom:none;}
  .up{color:var(--gain);} .down{color:var(--loss);}
  .decision{background:var(--paper-raised); border:1px solid var(--line); border-radius:10px; padding:16px 20px; box-shadow:var(--shadow); margin-block-end:12px; line-height:1.6;}
  .decision h3{font-family:'IBM Plex Mono', monospace; font-size:0.85rem; margin:0 0 6px; display:flex; gap:10px; align-items:center; flex-wrap:wrap;}
  .decision p{margin:6px 0;}
  .decision ul{margin:6px 0; padding-inline-start:20px;}
  .tag{font-family:'IBM Plex Sans', sans-serif; font-size:0.72rem; padding:2px 8px; border-radius:10px; background:var(--neutral-wash); color:var(--neutral);}
  .tag.used{background:var(--spruce-wash); color:var(--spruce-deep);}
  .muted{color:var(--ink-soft); font-size:0.85rem;}
  .ai-notice{background:var(--neutral-wash); border:1px solid var(--line); border-left:4px solid var(--neutral); border-radius:8px; padding:12px 16px; margin-block-end:22px; font-size:0.86rem; line-height:1.55;}
  .ai-notice strong{display:block; margin-block-end:4px; color:var(--ink);}
  .disclaimer-full{margin-block-start:32px; padding-block-start:16px; border-top:1px solid var(--line); font-size:0.82rem; color:var(--ink-soft); line-height:1.6;}
  .disclaimer-full h2{font-size:0.95rem; color:var(--ink); margin-block-end:6px;}
  .disclaimer-full ul{margin:0; padding-inline-start:18px;}
  @media (max-width:640px){
    .hide-sm{display:none;}
    table.pf{font-size:0.8rem;}
    table.pf th, table.pf td{padding:8px 7px;}
    table.pf td:first-child{white-space:normal;}
    .decision{padding:14px 16px;}
    .metric-value{font-size:0.85rem;}
  }
  details.older summary{cursor:pointer; font-weight:600; margin-block:10px;}
`;

const AI_NOTICE = `<aside class="ai-notice" role="note">
    <strong>Detta är ett AI-experiment, inte rådgivning.</strong>
    Portföljen förvaltas helt av en AI-modell (en språkmodell) utan mänsklig granskning. Pengarna är låtsaspengar och inga riktiga affärer görs. AI:n kan ha fel, missförstå data eller fatta dåliga beslut. Ingenting här är investeringsrådgivning eller en uppmaning att köpa eller sälja värdepapper. Vi tar inget ansvar för beslut du fattar utifrån innehållet. Historisk avkastning är ingen garanti för framtida avkastning — investeringar i aktier kan både öka och minska i värde, och du kan förlora hela det investerade beloppet.
  </aside>`;

const DISCLAIMER = `<div class="disclaimer-full">
    <h2>Viktig information</h2>
    <ul>
      <li>AI-portföljen är ett automatiskt experiment. Alla beslut fattas av en AI-modell (Google Gemini) varje natt, utan att någon människa granskar eller godkänner dem.</li>
      <li>Portföljen använder låtsaspengar. Inga riktiga affärer görs, och resultatet visar inte vad en riktig investerare skulle ha fått.</li>
      <li>Affärer räknas till stängningskurs med 0,1% courtage. Det går inte att handla exakt så i verkligheten, och skatt räknas inte med.</li>
      <li>AI:n kan ha fel. Den kan använda gammal eller felaktig data, missförstå information eller göra dåliga bedömningar.</li>
      <li>Ingenting på den här sidan är investeringsrådgivning, en rekommendation eller en uppmaning att köpa eller sälja värdepapper. Sajten och dess ägare tar inget ansvar för förluster eller beslut som grundar sig på innehållet.</li>
      <li>Historisk avkastning är ingen garanti för framtida avkastning. Aktier kan både öka och minska i värde, och du kan förlora hela det investerade beloppet. Gör alltid din egen analys, eller tala med en licensierad rådgivare.</li>
    </ul>
  </div>`;

function pctClass(v) {
  return v > 0 ? 'up' : v < 0 ? 'down' : '';
}

function sek(v) {
  return v == null ? '—' : `${fmtNum(Math.round(v), 0)} kr`;
}

function tile(label, value, cls = '') {
  return `<div class="metric-tile"><span class="metric-label">${esc(label)}</span><span class="metric-value ${cls}">${value}</span></div>`;
}

function renderDecision(d) {
  const trades = d.executed.length
    ? `<ul>${d.executed.map((t) => `<li><strong>${t.side === 'BUY' ? 'Köp' : 'Sälj'}</strong> ${esc(t.shares)} st ${esc(t.name)} à ${esc(fmtNum(t.priceLocal, 2))} ${esc(t.currency)} (${esc(sek(t.valueSEK))}${t.realizedSEK != null ? `, resultat ${esc(sek(t.realizedSEK))}` : ''}) — ${esc(t.reason || '')}${t.note ? ` <span class="muted">(${esc(t.note)})</span>` : ''}</li>`).join('')}</ul>`
    : '';
  const rejected = d.rejected?.length
    ? `<p class="muted">Stoppade: ${d.rejected.map((r) => `${esc(r.id)} (${esc(r.reason)})`).join(', ')}</p>`
    : '';
  const dividends = d.dividends?.length
    ? `<p class="muted">Utdelning: ${d.dividends.map((x) => `${esc(x.name)} ${esc(sek(x.amountSEK))}`).join(', ')}</p>`
    : '';
  return `<div class="decision">
    <h3>${esc(d.marketDate)} <span class="tag ${d.usedTransactionDay ? 'used' : ''}">${d.usedTransactionDay ? 'Transaktionsdag' : d.skipped ? 'Inget beslut' : 'Ingen affär'}</span></h3>
    ${d.marketView ? `<p>${esc(d.marketView)}</p>` : ''}
    ${d.reasoning ? `<p>${esc(d.reasoning)}</p>` : ''}
    ${trades}${rejected}${dividends}
  </div>`;
}

function buildPortfolioPages(data, portfolio, { siteUrl } = {}) {
  const pages = {};
  let body;

  if (!portfolio || !portfolio.startDate) {
    body = `
  <header class="page-head">
    <h1>AI-portföljen</h1>
    <p class="sub">En modellportfölj som förvaltas av en AI varje natt, med start ${fmtNum(STARTING_CASH_SEK, 0)} kr i kontanter.</p>
  </header>
  ${AI_NOTICE}
  <p class="empty-note">Portföljen har inte startat ännu. Första beslutet tas vid nästa nattliga körning.</p>
  ${DISCLAIMER}`;
  } else {
    const fx = data.fxToSEK || { SEK: 1 };
    const stocksById = Object.fromEntries(data.stocks.map((s) => [s.id, s]));
    const v = valuePortfolio(portfolio, stocksById, fx);
    const totalReturn = ((v.totalSEK - STARTING_CASH_SEK) / STARTING_CASH_SEK) * 100;
    const lastOmx = portfolio.history.length ? portfolio.history[portfolio.history.length - 1].omx : null;
    const omxReturn = portfolio.startOmx && lastOmx ? ((lastOmx - portfolio.startOmx) / portfolio.startOmx) * 100 : null;
    const b = budget(portfolio, portfolio.lastMarketDate);
    const cashPct = v.totalSEK > 0 ? (v.cashSEK / v.totalSEK) * 100 : 100;

    const holdingsRows = v.positions.map((p) => `<tr>
        <td><a href="../analys/${esc(p.id)}.html">${esc(p.name)}</a></td>
        <td class="num hide-sm">${esc(fmtNum(p.shares, 0))}</td>
        <td class="num hide-sm">${esc(fmtNum(p.priceLocal, 2))} ${esc(p.currency)}</td>
        <td class="num">${esc(sek(p.valueSEK))}</td>
        <td class="num">${esc(fmtNum(p.weightPct, 1))}%</td>
        <td class="num ${pctClass(p.returnPct)}">${esc(fmtPct(p.returnPct, 1))}</td>
      </tr>`).join('');
    const cashRow = `<tr><td><strong>Kassa</strong></td><td class="hide-sm"></td><td class="hide-sm"></td><td class="num">${esc(sek(v.cashSEK))}</td><td class="num">${esc(fmtNum(cashPct, 1))}%</td><td></td></tr>`;

    const stats = portfolio.verdictStats?.summary || {};
    const statRows = ['Buy', 'Neutral', 'Sell'].map((k) => {
      const s = stats[k] || {};
      return `<tr>
        <td><span class="verdict-badge ${VERDICT_CLASS[k]}" style="margin:0">${esc(VERDICT_LABEL[k])}</span></td>
        <td class="num">${esc(s.count ?? 0)}</td>
        <td class="num hide-sm">${s.avgDays != null ? esc(s.avgDays) : '—'}</td>
        <td class="num hide-sm ${pctClass(s.avgReturnPct)}">${esc(fmtPct(s.avgReturnPct, 1))}</td>
        <td class="num ${pctClass(s.avgExcessPct)}">${esc(fmtPct(s.avgExcessPct, 1))}</td>
        <td class="num">${s.hitRatePct != null ? esc(s.hitRatePct) + '%' : '—'}</td>
      </tr>`;
    }).join('');

    const decisions = portfolio.decisions.slice().reverse();
    const shown = decisions.slice(0, 10);
    const older = decisions.slice(10);

    body = `
  <header class="page-head">
    <h1>AI-portföljen</h1>
    <p class="sub">En modellportfölj med nordiska bankaktier som en AI förvaltar varje natt, utifrån sajtens analyser. Start ${esc(portfolio.startDate)} med ${fmtNum(STARTING_CASH_SEK, 0)} kr i kontanter. AI:n får handla högst ${TRANSACTION_DAYS_PER_YEAR} dagar per kalenderår (budgeten börjar om varje nyår), bara på börsdagar, och högst en affär per bolag och dag.</p>
    <p class="analyzed-stamp">Senast uppdaterad efter börsdagen ${esc(portfolio.lastMarketDate)}</p>
  </header>
  ${AI_NOTICE}
  <div class="tiles">
    ${tile('Portföljens värde', esc(sek(v.totalSEK)))}
    ${tile('Avkastning sedan start', esc(fmtPct(totalReturn, 2)), pctClass(totalReturn))}
    ${tile('OMXS30 samma period', esc(fmtPct(omxReturn, 2)), pctClass(omxReturn))}
    ${tile('Kassa', `${esc(sek(v.cashSEK))} (${esc(fmtNum(cashPct, 0))}%)`)}
    ${tile(`Transaktionsdagar kvar ${b.year}`, `${esc(b.remaining)} av ${TRANSACTION_DAYS_PER_YEAR}`)}
  </div>

  <h2 class="section-heading">Innehav</h2>
  <div class="table-wrap"><table class="pf">
    <thead><tr><th>Bolag</th><th class="num hide-sm">Antal</th><th class="num hide-sm">Kurs</th><th class="num">Värde</th><th class="num">Vikt</th><th class="num">Avkastning</th></tr></thead>
    <tbody>${holdingsRows}${cashRow}</tbody>
  </table></div>

  <h2 class="section-heading">Beslut</h2>
  ${shown.length ? shown.map(renderDecision).join('\n') : '<p class="empty-note">Inga beslut ännu.</p>'}
  ${older.length ? `<details class="older"><summary>Äldre beslut (${older.length})</summary>${older.map(renderDecision).join('\n')}</details>` : ''}

  <h2 class="section-heading">Hur bra har analysernas betyg varit?</h2>
  <p class="muted">Varje betyg mäts från dagen det gavs till nästa betyg för samma aktie (eller idag), i lokal valuta och utan utdelning, och jämförs med OMXS30 under samma tid. Köp är en träff om aktien slog index, Sälj om den gick sämre än index, Neutral om den hamnade inom ±${esc(portfolio.verdictStats?.neutralBandPct ?? 5)} procentenheter från index.</p>
  <div class="table-wrap"><table class="pf">
    <thead><tr><th>Betyg</th><th class="num">Antal</th><th class="num hide-sm">Snitt dagar</th><th class="num hide-sm">Snittavkastning</th><th class="num">Mot OMXS30</th><th class="num">Träffsäkerhet</th></tr></thead>
    <tbody>${statRows}</tbody>
  </table></div>

  ${DISCLAIMER}`;
  }

  pages['portfolj/index.html'] = pageShell({
    title: 'AI-portföljen — Bankaktier Norden',
    description: 'En modellportfölj med nordiska bankaktier som förvaltas av en AI varje natt.',
    siteUrl,
    canonicalPath: '/portfolj/',
    bodyHtml: body,
    extraCss: EXTRA_CSS,
  });

  const dbg = portfolio?.lastDebug;
  if (dbg) {
    pages['portfolj/beslut-ai.html'] = pageShell({
      title: 'AI-portföljen — LLM-indata',
      description: '',
      siteUrl,
      canonicalPath: '/portfolj/beslut-ai.html',
      noindex: true,
      bodyHtml: `
  <header class="page-head">
    <h1>AI-portföljen — LLM-indata</h1>
    <p class="sub">Börsdag ${esc(dbg.marketDate)} &middot; ${esc(dbg.model)}</p>
  </header>
  <div class="debug-block"><h2>Prompt</h2><pre>${esc(dbg.prompt)}</pre></div>
  <div class="debug-block"><h2>Rått svar</h2><pre>${esc(dbg.rawResponse)}</pre></div>`,
    });
  }

  return pages;
}

module.exports = { buildPortfolioPages };
