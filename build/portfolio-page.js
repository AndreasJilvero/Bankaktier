// Renders /portfolj/: the AI portfolio manager's model portfolio (see portfolio-manager.js)
// — value vs. OMXS30, holdings, transaction-day budget, decision log, and how the
// analysis verdicts have scored. Plus a hidden, noindex debug page with the raw prompt
// and response of the latest decision (named *-ai.html so build-site.js keeps it out of
// the sitemap).
const { pageShell, esc, fmtNum, fmtPct, VERDICT_LABEL, VERDICT_CLASS } = require('./analysis-pages');
const { valuePortfolio, budget, TRANSACTION_DAYS_PER_YEAR, STARTING_CASH_SEK } = require('./portfolio-manager');

const { flag, COUNTRY_LABEL } = require('./layout');

const EXTRA_CSS = `
.pf-hero .wrap{display:grid;gap:22px}
.alloc-wrap h3{margin-bottom:8px}
.timeline{display:grid;gap:12px}
.decision{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 20px;display:grid;gap:8px;line-height:1.6}
.decision.used{border-left:6px solid var(--link)}
.decision header{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}
.decision header b{font-family:var(--cond);font-size:22px}
.decision ul{margin:0;padding:0;list-style:none;display:grid;gap:6px}
.decision li{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px}
.decision li .why{color:var(--soft);font-size:15px;flex-basis:100%}
.tag{font-size:13px;font-weight:700;padding:2px 10px;border-radius:999px;background:var(--panel);color:var(--soft)}
.tag.used{background:var(--link);color:var(--bg)}
details.older summary{cursor:pointer;font-weight:700;margin:14px 0}
.rules{margin:0;padding-left:20px;display:grid;gap:6px;font-size:15px;color:var(--soft);max-width:80ch}
.hit{display:inline-block;width:70px;height:8px;border-radius:4px;background:var(--line);vertical-align:middle;margin-right:8px;overflow:hidden}
.hit i{display:block;height:100%;background:var(--ink)}
@media(max-width:640px){.hide-sm,.hit{display:none}table.data th,table.data td{padding:10px 9px}table.data td:first-child{white-space:normal}}
`;

const AI_NOTICE = `<aside class="notice" role="note">
    <strong>Detta är ett AI-experiment, inte rådgivning.</strong>
    Portföljen förvaltas helt av en AI-modell (en språkmodell) utan mänsklig granskning. Pengarna är låtsaspengar och inga riktiga affärer görs. AI:n kan ha fel, missförstå data eller fatta dåliga beslut. Ingenting här är investeringsrådgivning eller en uppmaning att köpa eller sälja värdepapper. Vi tar inget ansvar för beslut du fattar utifrån innehållet. Historisk avkastning är ingen garanti för framtida avkastning — investeringar i aktier kan både öka och minska i värde, och du kan förlora hela det investerade beloppet.
  </aside>`;

const DISCLAIMER = `<section class="band tight"><div class="wrap">
    <h3 style="margin-bottom:8px">Viktig information</h3>
    <ul class="rules">
      <li>AI-portföljen är ett automatiskt experiment. Alla beslut fattas av en AI-modell (Google Gemini) varje natt, utan att någon människa granskar eller godkänner dem.</li>
      <li>Portföljen använder låtsaspengar. Inga riktiga affärer görs, och resultatet visar inte vad en riktig investerare skulle ha fått.</li>
      <li>Affärer räknas till stängningskurs med 0,1% courtage. Det går inte att handla exakt så i verkligheten, och skatt räknas inte med.</li>
      <li>AI:n kan ha fel. Den kan använda gammal eller felaktig data, missförstå information eller göra dåliga bedömningar.</li>
      <li>Ingenting på den här sidan är investeringsrådgivning, en rekommendation eller en uppmaning att köpa eller sälja värdepapper. Sajten och dess ägare tar inget ansvar för förluster eller beslut som grundar sig på innehållet.</li>
      <li>Historisk avkastning är ingen garanti för framtida avkastning. Aktier kan både öka och minska i värde, och du kan förlora hela det investerade beloppet. Gör alltid din egen analys, eller tala med en licensierad rådgivare.</li>
    </ul>
  </div></section>`;

function pctClass(v) {
  return v > 0 ? 'up' : v < 0 ? 'down' : '';
}

function sek(v) {
  return v == null ? '—' : `${fmtNum(Math.round(v), 0)} kr`;
}

function renderDecision(d) {
  const trades = d.executed.length
    ? `<ul>${d.executed.map((t) => `<li><span class="pill ${t.side === 'BUY' ? 'buy' : 'sell'}">${t.side === 'BUY' ? 'Köp' : 'Sälj'}</span><b>${esc(t.name)}</b><span>${esc(t.shares)} st à ${esc(fmtNum(t.priceLocal, 2))} ${esc(t.currency)} = ${esc(sek(t.valueSEK))}${t.realizedSEK != null ? `, resultat <span class="${pctClass(t.realizedSEK)}">${esc(sek(t.realizedSEK))}</span>` : ''}</span>${t.reason ? `<span class="why">${esc(t.reason)}${t.note ? ` (${esc(t.note)})` : ''}</span>` : ''}</li>`).join('')}</ul>`
    : '';
  const rejected = d.rejected?.length
    ? `<p class="muted" style="font-size:14px">Stoppade: ${d.rejected.map((r) => `${esc(r.id)} (${esc(r.reason)})`).join(', ')}</p>`
    : '';
  const dividends = d.dividends?.length
    ? `<p class="muted" style="font-size:14px">Utdelning: ${d.dividends.map((x) => `${esc(x.name)} ${esc(sek(x.amountSEK))}`).join(', ')}</p>`
    : '';
  return `<article class="decision${d.usedTransactionDay ? ' used' : ''}">
    <header><b>${esc(d.marketDate)}</b><span class="tag${d.usedTransactionDay ? ' used' : ''}">${d.usedTransactionDay ? 'Affärsdag' : d.skipped ? 'Inget beslut' : 'Ingen affär'}</span></header>
    ${d.marketView ? `<p>${esc(d.marketView)}</p>` : ''}
    ${d.reasoning ? `<p class="muted">${esc(d.reasoning)}</p>` : ''}
    ${trades}${rejected}${dividends}
  </article>`;
}

function buildPortfolioPages(data, portfolio, { siteUrl } = {}) {
  const pages = {};
  let body;

  const intro = `En AI får ${fmtNum(STARTING_CASH_SEK, 0)} kr och förvaltar en portfölj av bankerna på sajten, utifrån analyserna. Den får göra affärer högst ${TRANSACTION_DAYS_PER_YEAR} dagar per kalenderår (budgeten börjar om varje nyår), bara på börsdagar, och högst en affär per bank och dag. Kassa räknas som ett eget val.`;

  if (!portfolio || !portfolio.startDate) {
    body = `
  <section class="band pf-hero">
    <div class="wrap">
      <h1>AI-portföljen har inte börjat handla än</h1>
      <p class="lead" style="font-size:18px;color:var(--soft);max-width:66ch">${esc(intro)} Första beslutet tas efter nästa börsdag.</p>
      ${AI_NOTICE}
    </div>
  </section>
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
    const countryOf = (id) => stocksById[id]?.country || 'SE';

    const segments = [
      ...v.positions.map((p) => ({ label: p.name, pct: p.weightPct || 0, cls: `c-${countryOf(p.id)}`, country: countryOf(p.id) })),
      { label: 'Kassa', pct: cashPct, cls: '' },
    ].filter((x) => x.pct > 0.05);
    const alloc = `<div class="alloc-wrap">
      <h3>Så är pengarna fördelade</h3>
      <div class="alloc" role="img" aria-label="${esc(segments.map((x) => `${x.label} ${fmtNum(x.pct, 0)}%`).join(', '))}">${segments.map((x) => `<i class="${x.cls}" style="width:${x.pct.toFixed(2)}%" title="${esc(x.label)} ${esc(fmtNum(x.pct, 1))}%"></i>`).join('')}</div>
      <div class="legend">${segments.map((x) => `<span class="${x.cls}">${x.country ? flag(x.country) : '<i></i>'}${esc(x.label)} <b>${esc(fmtNum(x.pct, 0))}%</b></span>`).join('')}</div>
    </div>`;

    const holdingsRows = v.positions.map((p) => `<tr class="c-${esc(countryOf(p.id))}">
        <td><a class="bank" href="../analys/${esc(p.id)}.html">${flag(countryOf(p.id))}<span>${esc(p.name)}</span></a></td>
        <td class="hide-sm">${esc(fmtNum(p.shares, 0))}</td>
        <td class="hide-sm">${esc(fmtNum(p.priceLocal, 2))} ${esc(p.currency)}</td>
        <td>${esc(sek(p.valueSEK))}</td>
        <td class="hide-sm">${esc(fmtNum(p.weightPct, 1))}%</td>
        <td class="${pctClass(p.returnPct)}">${esc(fmtPct(p.returnPct, 1))}</td>
      </tr>`).join('');
    const cashRow = `<tr><td><b>Kassa</b></td><td class="hide-sm"></td><td class="hide-sm"></td><td>${esc(sek(v.cashSEK))}</td><td class="hide-sm">${esc(fmtNum(cashPct, 1))}%</td><td></td></tr>`;

    const stats = portfolio.verdictStats?.summary || {};
    const statRows = ['Buy', 'Neutral', 'Sell'].map((k) => {
      const s = stats[k] || {};
      return `<tr>
        <td><span class="pill ${VERDICT_CLASS[k]}">${esc(VERDICT_LABEL[k])}</span></td>
        <td>${esc(s.count ?? 0)}</td>
        <td class="hide-sm">${s.avgDays != null ? esc(s.avgDays) : '—'}</td>
        <td class="hide-sm ${pctClass(s.avgReturnPct)}">${esc(fmtPct(s.avgReturnPct, 1))}</td>
        <td class="${pctClass(s.avgExcessPct)}">${esc(fmtPct(s.avgExcessPct, 1))}</td>
        <td>${s.hitRatePct != null ? `<span class="hit"><i style="width:${esc(s.hitRatePct)}%"></i></span>${esc(s.hitRatePct)}%` : '—'}</td>
      </tr>`;
    }).join('');

    const decisions = portfolio.decisions.slice().reverse();
    const shown = decisions.slice(0, 10);
    const older = decisions.slice(10);
    const beat = omxReturn != null ? totalReturn - omxReturn : null;
    const title = `AI-portföljen ${fmtPct(totalReturn, 1).replace('%', '\u00a0%')} sedan start`;

    body = `
  <section class="band pf-hero">
    <div class="wrap">
      <div>
        <h1>${esc(title)}</h1>
        <p class="lead" style="font-size:18px;color:var(--soft);max-width:66ch;margin-top:10px">${beat != null ? `Det är ${esc(fmtNum(Math.abs(beat), 1))} procentenheter ${beat >= 0 ? 'bättre' : 'sämre'} än OMXS30 sedan ${esc(portfolio.startDate)}. ` : ''}${esc(intro)}</p>
        <p class="stamp" style="margin-top:8px">Uppdaterad efter börsdagen ${esc(portfolio.lastMarketDate)}</p>
      </div>
      ${AI_NOTICE}
      <div class="figs">
        <div class="fig"><span>Portföljens värde</span><b>${esc(sek(v.totalSEK))}</b><small>start ${esc(sek(STARTING_CASH_SEK))}</small></div>
        <div class="fig"><span>Sedan start</span><b class="${pctClass(totalReturn)}">${esc(fmtPct(totalReturn, 2))}</b><small>OMXS30 <span class="${pctClass(omxReturn)}">${esc(fmtPct(omxReturn, 2))}</span></small></div>
        <div class="fig"><span>Kassa</span><b>${esc(fmtNum(cashPct, 0))}%</b><small>${esc(sek(v.cashSEK))}</small></div>
        <div class="fig"><span>Affärsdagar kvar ${esc(b.year)}</span><b>${esc(b.remaining)}</b><small>av ${TRANSACTION_DAYS_PER_YEAR}</small></div>
      </div>
      ${alloc}
    </div>
  </section>

  <section class="band panel">
    <div class="wrap">
      <div class="section-head"><h2>Innehav</h2></div>
      <div class="table-box"><table class="data">
        <thead><tr><th>Bank</th><th class="hide-sm">Antal</th><th class="hide-sm">Kurs</th><th>Värde</th><th class="hide-sm">Vikt</th><th>Avkastning</th></tr></thead>
        <tbody>${holdingsRows}${cashRow}</tbody>
      </table></div>
    </div>
  </section>

  <section class="band">
    <div class="wrap">
      <div class="section-head"><h2>Besluten, natt för natt</h2><p>Det senaste först. AI:n skriver själv sin syn på läget och varför den handlar eller avstår.</p></div>
      <div class="timeline">${shown.length ? shown.map(renderDecision).join('\n') : '<p class="muted">Inga beslut ännu.</p>'}</div>
      ${older.length ? `<details class="older"><summary>Äldre beslut (${older.length})</summary><div class="timeline">${older.map(renderDecision).join('\n')}</div></details>` : ''}
    </div>
  </section>

  <section class="band panel">
    <div class="wrap">
      <div class="section-head"><h2>Hur bra har AI-betygen varit?</h2><p>Varje betyg mäts från dagen det gavs till nästa betyg för samma bank (eller idag), i lokal valuta och utan utdelning, mot OMXS30 under samma tid. Köp är rätt om banken slog index, Sälj om den gick sämre, Neutral om den hamnade inom ±${esc(portfolio.verdictStats?.neutralBandPct ?? 5)} procentenheter.</p></div>
      <div class="table-box"><table class="data">
        <thead><tr><th>Betyg</th><th>Antal</th><th class="hide-sm">Snitt dagar</th><th class="hide-sm">Snittavkastning</th><th>Mot OMXS30</th><th>Rätt</th></tr></thead>
        <tbody>${statRows}</tbody>
      </table></div>
    </div>
  </section>

  ${DISCLAIMER}`;
  }

  pages['portfolj/index.html'] = pageShell({
    title: 'AI-portföljen — Bankaktier Norden',
    description: 'En modellportfölj med nordiska bankaktier som förvaltas av en AI varje natt.',
    siteUrl,
    canonicalPath: '/portfolj/',
    bodyHtml: body,
    extraCss: EXTRA_CSS,
    active: 'portfolj',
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
  <section class="band"><div class="wrap">
    <h1>AI-portföljen — LLM-indata</h1>
    <p class="stamp" style="margin:8px 0 20px">Börsdag ${esc(dbg.marketDate)} · ${esc(dbg.model)}</p>
    <div class="debug"><h3>Prompt</h3><pre>${esc(dbg.prompt)}</pre></div>
    <div class="debug"><h3>Rått svar</h3><pre>${esc(dbg.rawResponse)}</pre></div>
  </div></section>`,
      active: 'portfolj',
    });
  }

  return pages;
}

module.exports = { buildPortfolioPages };
