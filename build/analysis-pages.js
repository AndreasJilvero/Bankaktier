// Builds the /analys/ section of the self-hosted site: one static page per stock with
// its full LLM-written analysis, plus an index page listing all of them by country.
// Also exports pageShell, used by portfolio-page.js, so every sub page shares one look
// (see layout.js and theme.css).
const { THEME_CSS, FONT_LINKS, COUNTRY_LABEL, COUNTRY_ORDER, VERDICT_LABEL, VERDICT_CLASS, esc, flag, siteHeader, siteFooter, INDEX_TICKER_SCRIPT } = require('./layout');

const CAT_LABEL = { storbank: 'Storbank', nisch: 'Nischbank' };

function fmtNum(v, decimals) {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  return v.toLocaleString('sv-SE', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}
function fmtPct(v, decimals) {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  const s = v.toLocaleString('sv-SE', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return (v > 0 ? '+' : '') + s + '%';
}
function fmtPrice(v, currency) {
  if (v == null) return '—';
  return fmtNum(v, 2) + (currency ? ` ${currency}` : '');
}
function fmtMcap(v) {
  if (v === null || v === undefined) return '—';
  return fmtNum(v / 1e9, 1) + ' Mdkr';
}
function pctClass(v) {
  if (v === null || v === undefined || Number.isNaN(v)) return '';
  return v > 0 ? 'up' : v < 0 ? 'down' : '';
}
function upside(target, price) {
  return target != null && price ? ((target - price) / price) * 100 : null;
}

const PAGE_CSS = `
.stock-hero{border-top:10px solid var(--cc)}
.stock-hero .wrap{display:grid;gap:22px}
.stock-top{display:flex;flex-wrap:wrap;align-items:center;gap:14px 22px}
.stock-top .flag{width:66px;height:44px;border-radius:5px}
.stock-top .who{margin-right:auto}
.stock-top .who p{color:var(--soft);font-size:17px;margin-top:4px}
.verdict-box{display:flex;flex-direction:column;align-items:flex-start;gap:4px}
.verdict-box span{font-size:14px;color:var(--soft);font-weight:600}
.scale{position:relative;margin:46px 4px 64px;height:8px;border-radius:4px;background:var(--line)}
.scale .mk{position:absolute;top:50%;transform:translate(-50%,-50%);display:flex;flex-direction:column;align-items:center}
.scale .mk i{display:block;border-radius:50%}
.scale .mk span{position:absolute;white-space:nowrap;font-size:13px;font-weight:700}
.scale .now i{width:20px;height:20px;background:var(--ink);border:3px solid var(--bg)}
.scale .now span{top:20px}
.scale .ai i{width:16px;height:16px;background:var(--link);border:3px solid var(--bg)}
.scale .ai span{bottom:18px;color:var(--link)}
.scale .cons i{width:14px;height:14px;background:var(--soft);border:3px solid var(--bg)}
.scale .cons span{bottom:18px;color:var(--soft)}
.scale .cons.low span{bottom:auto;top:18px}
.scale .end{position:absolute;top:40px;font-size:12px;color:var(--soft)}
.scale .end.l{left:0}.scale .end.r{right:0}
.scale-wrap h3{margin-bottom:2px}
.scale-wrap p{font-size:14px;color:var(--soft)}
.two{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);gap:clamp(20px,3vw,40px);align-items:start}
.facts{display:grid;gap:14px}
.facts h3{font-size:18px;margin-bottom:6px}
.facts dl{display:grid;grid-template-columns:1fr auto;margin:0;border-top:1px solid var(--line)}
.facts dt,.facts dd{margin:0;padding:8px 0;border-bottom:1px solid var(--line);font-size:15px}
.facts dt{color:var(--soft)}
.facts dd{text-align:right;font-weight:700;font-variant-numeric:tabular-nums}
.sources{list-style:none;margin:10px 0 0;padding:0;display:grid;gap:8px}
.sources li{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 12px;padding:10px 14px;border:1px solid var(--line);border-radius:10px;background:var(--card)}
.sources a{font-weight:600;text-decoration:none}
.sources a:hover{text-decoration:underline}
.sources small{color:var(--soft);font-size:13px}
.peers{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.peer{display:inline-flex;align-items:center;gap:8px;padding:8px 12px;border:1px solid var(--line);border-radius:10px;background:var(--card);color:var(--ink);text-decoration:none;font-weight:600;font-size:15px}
.peer:hover{border-color:var(--cc)}
.peer .pill{font-size:12px;padding:1px 8px}
.country-block{margin-top:28px}
.country-block:first-child{margin-top:0}
.country-title{display:flex;align-items:center;gap:12px;padding-bottom:10px;border-bottom:4px solid var(--cc);margin-bottom:14px}
.country-title .flag{width:42px;height:28px;border-radius:3px}
.country-title small{font-family:'Barlow',sans-serif;font-size:15px;color:var(--soft);font-weight:600}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:10px}
.acard{display:grid;gap:6px;padding:14px 16px;border:1px solid var(--line);border-left:6px solid var(--cc);border-radius:10px;background:var(--card);color:var(--ink);text-decoration:none}
.acard:hover{border-color:var(--cc)}
.acard .row{display:flex;justify-content:space-between;align-items:center;gap:10px}
.acard b{font-size:18px}
.acard small{font-size:14px;color:var(--soft)}
@media(max-width:820px){.two{grid-template-columns:minmax(0,1fr)}}
`;

// One page frame for every sub page. base is '../' (pages live one folder down).
function pageShell({ title, description, siteUrl, bodyHtml, canonicalPath, noindex, extraCss = '', active = 'analys' }) {
  const canonical = !noindex && siteUrl ? `<link rel="canonical" href="${esc(siteUrl.replace(/\/+$/, ''))}${canonicalPath}">` : '';
  const headMeta = noindex
    ? `<meta name="robots" content="noindex, nofollow">`
    : `${canonical}
<meta name="robots" content="index, follow">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Bankaktier Norden">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">`;
  return `<!doctype html>
<html lang="sv">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${headMeta}
${FONT_LINKS}
<style>
${THEME_CSS}
${PAGE_CSS}
${extraCss}
</style>
</head>
<body>
${siteHeader('../', active)}
<main>
${bodyHtml}
</main>
${siteFooter('../')}
${INDEX_TICKER_SCRIPT}
</body>
</html>
`;
}

function verdictPill(verdict, big) {
  return verdict && VERDICT_LABEL[verdict]
    ? `<span class="pill ${VERDICT_CLASS[verdict]}${big ? ' big' : ''}">${VERDICT_LABEL[verdict]}</span>`
    : `<span class="pill none${big ? ' big' : ''}">Ej analyserad</span>`;
}

// Picture of the page: where today's price sits between the 52-week low and high, and
// where the AI's and the analysts' price targets are.
function renderScale(stock, a) {
  const price = stock.price;
  const points = [stock.fiftyTwoWeekLow, stock.fiftyTwoWeekHigh, price, a.priceTarget, stock.targetMeanPrice].filter((v) => v != null);
  if (price == null || points.length < 2) return '';
  const lo = Math.min(...points) * 0.97;
  const hi = Math.max(...points) * 1.03;
  const pos = (v) => (((v - lo) / (hi - lo)) * 100).toFixed(1);
  const cur = stock.currency;
  const aiPos = a.priceTarget != null ? Number(pos(a.priceTarget)) : null;
  const consPos = stock.targetMeanPrice != null ? Number(pos(stock.targetMeanPrice)) : null;
  // If the two targets sit close together, put the analysts' label below the line.
  const consLow = aiPos != null && consPos != null && Math.abs(aiPos - consPos) < 14;
  return `<div class="scale-wrap">
      <h3>Kurs och riktkurser</h3>
      <p>Linjen går från lägsta till högsta kurs de senaste 52 veckorna.</p>
      <div class="scale" role="img" aria-label="Kurs ${esc(fmtPrice(price, cur))}${a.priceTarget != null ? `, AI-riktkurs ${esc(fmtPrice(a.priceTarget, cur))}` : ''}${stock.targetMeanPrice != null ? `, analytikernas riktkurs ${esc(fmtPrice(stock.targetMeanPrice, cur))}` : ''}">
        ${stock.fiftyTwoWeekLow != null ? `<span class="end l">52v lägsta ${esc(fmtNum(stock.fiftyTwoWeekLow, 0))}</span>` : ''}
        ${stock.fiftyTwoWeekHigh != null ? `<span class="end r">52v högsta ${esc(fmtNum(stock.fiftyTwoWeekHigh, 0))}</span>` : ''}
        ${consPos != null ? `<span class="mk cons${consLow ? ' low' : ''}" style="left:${consPos}%"><i></i><span>Analytiker ${esc(fmtNum(stock.targetMeanPrice, 0))}</span></span>` : ''}
        ${aiPos != null ? `<span class="mk ai" style="left:${aiPos}%"><i></i><span>AI ${esc(fmtNum(a.priceTarget, 0))}</span></span>` : ''}
        <span class="mk now" style="left:${pos(price)}%"><i></i><span>Nu ${esc(fmtNum(price, 0))}</span></span>
      </div>
    </div>`;
}

function renderFacts(stock) {
  const rec = stock.recommendations;
  const groups = [
    ['Värdering', [
      ['Börsvärde', fmtMcap(stock.marketCapSEK ?? stock.marketCap)],
      ['P/E', stock.trailingPE != null ? fmtNum(stock.trailingPE, 1) : '—'],
      ['P/E prognos', stock.forwardPE != null ? fmtNum(stock.forwardPE, 1) : '—'],
      ['P/B', stock.priceToBook != null ? fmtNum(stock.priceToBook, 2) : '—'],
    ]],
    ['Utveckling', [
      ['Idag', fmtPct(stock.changeToday, 2)],
      ['3 månader', fmtPct(stock.change3m, 1)],
      ['12 månader', fmtPct(stock.change12m, 1)],
      ['Beta', stock.beta != null ? fmtNum(stock.beta, 2) : '—'],
    ]],
    ['Utdelning och lönsamhet', [
      ['Direktavkastning', stock.dividendYield != null ? fmtNum(stock.dividendYield, 1) + '%' : '—'],
      ['Utdelningsandel', stock.payoutRatio != null ? fmtNum(stock.payoutRatio, 0) + '%' : '—'],
      ['ROE', stock.returnOnEquity != null ? fmtNum(stock.returnOnEquity, 1) + '%' : '—'],
      ['Rörelsemarginal', stock.operatingMargin != null ? fmtNum(stock.operatingMargin, 1) + '%' : '—'],
      ['Nettomarginal', stock.netMargin != null ? fmtNum(stock.netMargin, 1) + '%' : '—'],
    ]],
    ['Analytiker', [
      ['Riktkurs (snitt)', stock.targetMeanPrice != null ? `${fmtNum(stock.targetMeanPrice, 0)} ${stock.currency}` : '—'],
      ['Uppsida', fmtPct(stock.upside, 1)],
      ['Köp / behåll / sälj', rec ? `${rec.strongBuy + rec.buy} / ${rec.hold} / ${rec.sell + rec.strongSell}` : '—'],
    ]],
  ];
  return `<div class="facts">${groups.map(([title, rows]) => `<div><h3>${esc(title)}</h3><dl>${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd class="${/^[+−-]/.test(v) && v.endsWith('%') && title === 'Utveckling' ? (v.startsWith('+') ? 'up' : 'down') : ''}">${esc(v)}</dd>`).join('')}</dl></div>`).join('')}</div>`;
}

// Analysis text is plain prose from the LLM (Swedish, no markdown expected) — split
// into paragraphs on blank lines and escape, rather than trusting it as pre-formed HTML.
function renderParagraphs(text) {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${esc(p)}</p>`)
    .join('\n');
}

// Sources are only ever real, resolved article URLs (see analyze-stocks.js's
// resolveSources — a model-typed URL is never trusted or stored). Not every stock has
// sources every night, so this renders nothing rather than an empty heading.
function renderSources(sources) {
  if (!Array.isArray(sources) || sources.length === 0) return '';
  return `<h3 style="margin-top:28px">Källor</h3>
    <ul class="sources">
      ${sources.map((s) => `<li><a href="${esc(s.url)}" rel="noopener nofollow" target="_blank">${esc(s.title)}</a><small>${esc(s.domain)}</small></li>`).join('\n      ')}
    </ul>`;
}

function buildAnalysisPages(data, analysesData, { siteUrl } = {}) {
  const analyses = analysesData.analyses || {};
  const stocksById = Object.fromEntries(data.stocks.map((s) => [s.id, s]));
  const pages = {};

  // ---- index: banks grouped by country ----
  const blocks = COUNTRY_ORDER.map((c) => {
    const list = data.stocks
      .filter((s) => s.country === c && analyses[s.id])
      .sort((a, b) => a.name.localeCompare(b.name, 'sv'));
    if (!list.length) return '';
    return `<section class="country-block c-${c}">
      <h2 class="country-title">${flag(c)}${esc(COUNTRY_LABEL[c])} <small>${list.length} banker</small></h2>
      <div class="cards">
        ${list.map((s) => {
          const a = analyses[s.id];
          const up = upside(a.priceTarget, s.price);
          return `<a class="acard" href="./${esc(s.id)}.html"><span class="row"><b>${esc(s.name)}</b>${verdictPill(a.verdict)}</span><small>${up != null ? `AI-riktkurs ${esc(fmtNum(a.priceTarget, 0))} ${esc(s.currency)} (<span class="${pctClass(up)}">${esc(fmtPct(up, 0))}</span>)` : 'Ingen AI-riktkurs'} · ${esc(a.generatedAt.slice(0, 10))}</small></a>`;
        }).join('\n        ')}
      </div>
    </section>`;
  }).join('\n');

  const counts = { Buy: 0, Neutral: 0, Sell: 0 };
  for (const a of Object.values(analyses)) if (counts[a.verdict] != null) counts[a.verdict] += 1;

  pages['analys/index.html'] = pageShell({
    title: 'Aktieanalyser — Bankaktier Norden',
    description: 'AI-analyser av nordiska bankaktier: värdering, prognoser och makroläge, med betyg och riktkurs.',
    siteUrl,
    canonicalPath: '/analys/',
    active: 'analys',
    bodyHtml: `
  <section class="band">
    <div class="wrap">
      <h1>${counts.Buy} köp, ${counts.Neutral} neutrala och ${counts.Sell} sälj</h1>
      <p class="lead" style="font-size:18px;color:var(--soft);max-width:62ch;margin-top:10px">Varje bank analyseras av en AI som läser senaste rapporter och nyheter och jämför värderingen med andra nordiska banker. En bank i taget uppdateras varje natt, så varje analys förnyas ungefär en gång i månaden.</p>
    </div>
  </section>
  <section class="band panel">
    <div class="wrap">
      ${blocks || '<p class="muted">Inga analyser genererade ännu.</p>'}
      <p class="fineprint" style="margin-top:28px">Analyserna är skrivna av en AI, är inte investeringsrådgivning och kan innehålla fel — verifiera alltid själv innan du fattar investeringsbeslut.</p>
    </div>
  </section>`,
  });

  // ---- one page per stock ----
  for (const [id, a] of Object.entries(analyses)) {
    const stock = stocksById[id];
    if (!stock) continue;
    const analyzedDate = a.generatedAt ? a.generatedAt.slice(0, 10) : '';
    const aiUp = upside(a.priceTarget, stock.price);
    const peers = data.stocks
      .filter((s) => s.country === stock.country && s.id !== id && analyses[s.id])
      .sort((x, y) => (y.marketCapSEK ?? 0) - (x.marketCapSEK ?? 0));
    const body = `
  <section class="band stock-hero c-${esc(stock.country)}">
    <div class="wrap">
      <p class="crumbs" style="margin:0"><a href="../">Alla banker</a> › <a href="./">Analyser</a> › ${esc(COUNTRY_LABEL[stock.country] || stock.country)}</p>
      <div class="stock-top">
        ${flag(stock.country)}
        <div class="who">
          <h1>${esc(stock.name)}</h1>
          <p>${esc(stock.fullName && stock.fullName !== stock.name ? stock.fullName + ' · ' : '')}${esc(CAT_LABEL[stock.category] || stock.category)} i ${esc(COUNTRY_LABEL[stock.country] || stock.country)}</p>
        </div>
        <div class="verdict-box"><span>AI-betyg ${esc(analyzedDate)}</span>${verdictPill(a.verdict, true)}</div>
      </div>
      <div class="figs">
        <div class="fig"><span>Kurs nu</span><b>${esc(fmtPrice(stock.price, stock.currency))}</b><small class="${pctClass(stock.changeToday)}">${esc(fmtPct(stock.changeToday, 2))} idag</small></div>
        <div class="fig"><span>AI-riktkurs 12 mån</span><b>${a.priceTarget != null ? esc(fmtPrice(a.priceTarget, stock.currency)) : '—'}</b><small class="${pctClass(aiUp)}">${aiUp != null ? esc(fmtPct(aiUp, 1)) + ' från nu' : 'saknas'}</small></div>
        <div class="fig"><span>Analytikernas riktkurs</span><b>${stock.targetMeanPrice != null ? esc(fmtPrice(stock.targetMeanPrice, stock.currency)) : '—'}</b><small class="${pctClass(stock.upside)}">${stock.upside != null ? esc(fmtPct(stock.upside, 1)) + ` · ${esc(stock.analystCount ?? '?')} analytiker` : 'saknas'}</small></div>
        <div class="fig"><span>Kurs vid analysen</span><b>${esc(fmtPrice(a.priceAtAnalysis, a.currency))}</b><small>${esc(analyzedDate)}</small></div>
      </div>
      ${renderScale(stock, a)}
    </div>
  </section>
  <section class="band panel">
    <div class="wrap two">
      <div>
        <h2 style="margin-bottom:14px">AI-analysen</h2>
        <div class="prose card">${renderParagraphs(a.text)}</div>
        ${renderSources(a.sources)}
        ${peers.length ? `<h3 style="margin-top:28px">Fler banker i ${esc(COUNTRY_LABEL[stock.country] || stock.country)}</h3>
        <div class="peers c-${esc(stock.country)}">${peers.map((p) => `<a class="peer" href="./${esc(p.id)}.html">${esc(p.name)} ${verdictPill(analyses[p.id].verdict)}</a>`).join('')}</div>` : ''}
      </div>
      <div class="card">
        <h2 style="margin-bottom:14px">Nyckeltal</h2>
        ${renderFacts(stock)}
      </div>
    </div>
  </section>
  <section class="band tight">
    <div class="wrap"><p class="fineprint">Analysen är skriven av en AI, är inte investeringsrådgivning och kan innehålla fel — verifiera alltid själv innan du fattar investeringsbeslut.</p></div>
  </section>`;
    pages[`analys/${id}.html`] = pageShell({
      title: `${stock.name} — analys och riktkurs`,
      description: a.text.slice(0, 155).replace(/\s+\S*$/, '') + '…',
      siteUrl,
      canonicalPath: `/analys/${id}.html`,
      active: 'analys',
      bodyHtml: body,
    });

    // Hidden debug page: not linked from anywhere, excluded from the sitemap (see
    // build-site.js) and marked noindex — shows the raw prompt sent to the model and its
    // raw response, for checking what actually produced a given verdict.
    if (a.debug) {
      pages[`analys/${id}-ai.html`] = pageShell({
        title: `${stock.name} — LLM-indata`,
        description: '',
        siteUrl,
        canonicalPath: `/analys/${id}-ai.html`,
        noindex: true,
        bodyHtml: `
  <section class="band">
    <div class="wrap">
      <h1>${esc(stock.name)} — LLM-indata</h1>
      <p class="stamp" style="margin:8px 0 20px">${analyzedDate ? `Analyserad ${esc(analyzedDate)}` : ''}${a.debug.model ? ` · ${esc(a.debug.model)}` : ''}</p>
      <div class="debug"><h3>Prompt</h3><pre>${esc(a.debug.prompt || '')}</pre></div>
      <div class="debug"><h3>Rått svar</h3><pre>${esc(a.debug.rawResponse || '')}</pre></div>
    </div>
  </section>`,
      });
    }
  }

  return pages;
}

module.exports = { buildAnalysisPages, pageShell, esc, fmtNum, fmtPct, pctClass, VERDICT_LABEL, VERDICT_CLASS };
