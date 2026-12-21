// Builds the self-hosted standalone page: wraps the Artifact-style app.html fragment
// in a full <html> document with SEO metadata, and injects a server-rendered <tbody>
// (market-cap sorted, build-time prices/fundamentals) so crawlers and no-JS visitors
// see real content immediately. The client script re-renders over this on load and
// takes over from there (sorting, checkboxes, chart, live prices where allowed).
const fs = require('fs');
const path = require('path');

const { THEME_CSS, FONT_LINKS, COUNTRY_LABEL, COUNTRY_ORDER, VERDICT_LABEL, VERDICT_CLASS, esc, flag, siteHeader, siteFooter } = require('./layout');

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
function fmtMcap(v) {
  if (v === null || v === undefined) return '—';
  return (v / 1e9).toLocaleString('sv-SE', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' Mdkr';
}
function pctClass(v) {
  if (v === null || v === undefined || Number.isNaN(v)) return '';
  return v > 0 ? 'up' : v < 0 ? 'down' : '';
}
function median(arr) {
  const a = arr.filter((v) => v != null && !Number.isNaN(v)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
function mean(arr) {
  const a = arr.filter((v) => v != null && !Number.isNaN(v));
  return a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
}

// Same markup as rowHtml() in app.html's script, so the page looks the same before and
// after the script takes over.
function renderRangeCell(s) {
  if (s.fiftyTwoWeekLow == null || s.fiftyTwoWeekHigh == null || s.price == null || s.fiftyTwoWeekHigh <= s.fiftyTwoWeekLow) return '—';
  const pct = Math.max(0, Math.min(100, ((s.price - s.fiftyTwoWeekLow) / (s.fiftyTwoWeekHigh - s.fiftyTwoWeekLow)) * 100));
  return `<div class="range" title="Lägsta och högsta kurs senaste 52 veckorna"><div class="trk"><i style="left:${pct.toFixed(1)}%"></i></div><div class="lab"><span>${fmtNum(s.fiftyTwoWeekLow, 0)}</span><span>${fmtNum(s.fiftyTwoWeekHigh, 0)}</span></div></div>`;
}

function renderRow(s) {
  const url = esc(s.analysisUrl || '#');
  const verdict = s.verdict && VERDICT_LABEL[s.verdict]
    ? `<a class="pill ${VERDICT_CLASS[s.verdict]}" href="${url}">${VERDICT_LABEL[s.verdict]}</a>`
    : '<span class="pill none">Ej analyserad</span>';
  return `<tr class="c-${esc(s.country)}"><td class="chk"><input type="checkbox" data-chart="${esc(s.id)}" aria-label="Visa ${esc(s.name)} i diagrammet"></td><td class="name"><a class="bank" href="${url}">${flag(s.country)}<span>${esc(s.name)}<small>${esc(CAT_LABEL[s.category] || s.category)} · ${esc(COUNTRY_LABEL[s.country] || s.country)}</small></span></a></td><td class="verdict">${verdict}</td><td class="price" data-l="Kurs" id="price-${esc(s.id)}">${fmtNum(s.price, 2)} ${esc(s.currency)}</td><td class="range-c">${renderRangeCell(s)}</td><td data-l="Idag" class="${pctClass(s.changeToday)}" id="today-${esc(s.id)}">${fmtPct(s.changeToday, 2)}</td><td data-l="3 mån" class="${pctClass(s.change3m)}">${fmtPct(s.change3m, 1)}</td><td data-l="12 mån" class="${pctClass(s.change12m)}">${fmtPct(s.change12m, 1)}</td><td class="mcap">${fmtMcap(s.marketCapSEK ?? s.marketCap)}</td><td data-l="Direktavk.">${s.dividendYield != null ? fmtNum(s.dividendYield, 1) + '%' : '—'}</td><td data-l="P/E">${s.trailingPE != null ? fmtNum(s.trailingPE, 1) : '—'}</td><td class="pb">${s.priceToBook != null ? fmtNum(s.priceToBook, 2) : '—'}</td></tr>`;
}

function renderCountryTiles(stocks) {
  return COUNTRY_ORDER.filter((c) => stocks.some((s) => s.country === c)).map((c) => {
    const list = stocks.filter((s) => s.country === c);
    const m12 = median(list.map((s) => s.change12m));
    const today = mean(list.map((s) => s.changeToday));
    return `<button type="button" class="country c-${c}" data-country="${c}" aria-pressed="false"><span class="ct-head">${flag(c)}<span class="ct-name">${COUNTRY_LABEL[c]}</span><span class="ct-count">${list.length} banker</span></span><span class="ct-fig"><b class="${pctClass(m12)}">${fmtPct(m12, 1)}</b><small>median 12 mån</small></span><span class="ct-today">Idag i snitt <b class="${pctClass(today)}">${fmtPct(today, 2)}</b></span></button>`;
  }).join('');
}

// The five best and five worst banks over 12 months, as bars from a zero line.
function renderBars(stocks) {
  const withData = stocks.filter((s) => s.change12m != null).sort((a, b) => b.change12m - a.change12m);
  if (!withData.length) return '';
  const top = withData.slice(0, 5);
  const bottom = withData.slice(-5).filter((s) => !top.includes(s));
  // One huge mover (say +200 %) would flatten every other bar, so the scale stops at
  // 1.3x the second largest move; a bar past it is cut and marked with a jagged end.
  const abs = [...top, ...bottom].map((s) => Math.abs(s.change12m)).sort((a, b) => b - a);
  const max = Math.max(abs[0] > abs[1] * 2 ? abs[1] * 1.3 : abs[0], 1);
  const bar = (s) => {
    const clipped = Math.abs(s.change12m) > max;
    const width = Math.min(Math.abs(s.change12m) / max, 1) * 50;
    return `<a class="bar c-${esc(s.country)}" href="${esc(s.analysisUrl || '#')}"><span class="lbl">${flag(s.country)}<em>${esc(s.name)}</em></span><span class="track"><span class="fill ${s.change12m >= 0 ? 'up' : 'down'}${clipped ? ' clip' : ''}" style="width:${width.toFixed(1)}%"></span></span><span class="val ${pctClass(s.change12m)}">${fmtPct(s.change12m, 0)}</span></a>`;
  };
  return top.map(bar).join('') + (bottom.length ? '<div class="split"></div>' + bottom.map(bar).join('') : '');
}

function renderHero(data) {
  const m12 = median(data.stocks.map((s) => s.change12m));
  const omx = data.omxBenchmark?.change12m;
  const countries = COUNTRY_ORDER.filter((c) => data.stocks.some((s) => s.country === c)).map((c) => COUNTRY_LABEL[c]);
  const countryText = countries.length > 1 ? `${countries.slice(0, -1).join(', ')} och ${countries[countries.length - 1]}` : countries.join('');
  const title = m12 != null ? `Nordens banker har gått ${fmtPct(m12, 0).replace('%', '\u00a0%')} på ett år` : 'Nordens banker';
  const vsOmx = m12 != null && omx != null
    ? ` Det är ${Math.abs(Math.round(m12 - omx))} procentenheter ${m12 >= omx ? 'bättre' : 'sämre'} än OMXS30 (${fmtPct(omx, 0).replace('%', '\u00a0%')}).`
    : '';
  const lead = `Medianen för ${data.stocks.length} noterade banker i ${countryText}.${vsOmx} Varje bank har en AI-analys, och en AI förvaltar en egen portfölj av dem.`;
  return { title, lead };
}

function renderTeaser(portfolio, stocks) {
  if (!portfolio || !portfolio.startDate) {
    return `<section class="band tight panel"><div class="wrap teaser"><h2>AI-portföljen</h2><p>En AI får 100 000 kr och köper och säljer de här bankerna, med högst 100 affärsdagar per år. Första beslutet tas efter nästa börsdag.</p><a class="go" href="portfolj/">Följ portföljen →</a></div></section>`;
  }
  const last = portfolio.history[portfolio.history.length - 1];
  const value = last ? last.valueSEK : portfolio.startingCashSEK;
  const ret = ((value - portfolio.startingCashSEK) / portfolio.startingCashSEK) * 100;
  const omxRet = portfolio.startOmx && last?.omx ? ((last.omx - portfolio.startOmx) / portfolio.startOmx) * 100 : null;
  const holdings = Object.keys(portfolio.holdings || {}).length;
  const cashPct = last && value ? (last.cashSEK / value) * 100 : 100;
  return `<section class="band tight panel"><div class="wrap teaser"><h2>AI-portföljen</h2><div class="tfig"><span><b>${fmtNum(Math.round(value), 0)} kr</b></span><span>Sedan start <b class="${pctClass(ret)}">${fmtPct(ret, 1)}</b></span><span>OMXS30 <b class="${pctClass(omxRet)}">${fmtPct(omxRet, 1)}</b></span><span>${holdings} innehav · ${fmtNum(cashPct, 0)}% kassa</span></div><a class="go" href="portfolj/">Se alla beslut →</a></div></section>`;
}

function buildStandaloneSite(data, { siteUrl, portfolio } = {}) {
  const fragmentPath = path.join(__dirname, 'app.html');
  let fragment = fs.readFileSync(fragmentPath, 'utf8');

  const stocksSorted = data.stocks.slice().sort((a, b) => (b.marketCapSEK ?? b.marketCap ?? 0) - (a.marketCapSEK ?? a.marketCap ?? 0));
  const rowsHtml = stocksSorted.map(renderRow).join('');
  const buildStamp = new Date(data.generatedAt).toLocaleString('sv-SE', { dateStyle: 'medium', timeStyle: 'short' });
  const hero = renderHero(data);
  const footerNotes = `<div class="cols">
      <p>Kurser, nyckeltal och historik hämtas varje natt från Yahoo Finance. Kurs och dagens förändring uppdateras live i webbläsaren när det går; annars visas kurserna från byggtillfället. Nyckeltal som saknar rimliga värden visas som "—".</p>
      <p>Kurser visas i bankens egen valuta (SEK, NOK, DKK, EUR). Börsvärde är omräknat till SEK så att banker kan jämföras. Banker som är noterade på flera börser visas en gång, på sin hemmabörs.</p>
      <p>Diagrammet är från TradingView och visar OMXS30 och OMX Stockholm Banks GI. Kryssa i banker i tabellen för att lägga till dem. Diagrammet visas inte på mobil.</p>
    </div>`;
  const fill = {
    '<!--FONT_LINKS-->': FONT_LINKS,
    '/*THEME_CSS*/': THEME_CSS,
    '<!--SITE_HEADER-->': siteHeader('', 'home'),
    '<!--SITE_FOOTER-->': siteFooter('', footerNotes),
    '<!--HERO_TITLE-->Nordens banker': esc(hero.title),
    '<!--HERO_LEAD-->': esc(hero.lead),
    '<!--BARS-->': renderBars(data.stocks),
    '<!--AI_TEASER-->': renderTeaser(portfolio, data.stocks),
    '<tbody id="tbody"></tbody>': `<tbody id="tbody">${rowsHtml}</tbody>`,
    '<div class="countries" id="countryFilter"></div>': `<div class="countries" id="countryFilter">${renderCountryTiles(data.stocks)}</div>`,
  };
  for (const [marker, html] of Object.entries(fill)) {
    if (!fragment.includes(marker)) throw new Error(`prerender: marker ${marker} not found in app.html`);
    fragment = fragment.split(marker).join(html);
  }
  fragment = fragment.replace(
    '<span id="buildStamp">Byggd data: —</span>',
    `<span id="buildStamp">Byggd data: ${esc(buildStamp)}</span>`
  );

  // The Artifact fragment starts with <title>, <meta description>, font <link>s and a
  // <style> block, then the body markup (<div class="wrap">...) and finally <script>.
  // Everything up to and including </style> belongs in <head>; the rest is the body.
  const titleMatch = fragment.match(/<title>([\s\S]*?)<\/title>/);
  const descMatch = fragment.match(/<meta name="description"[^>]*>/);
  const title = titleMatch ? titleMatch[1] : 'Bankaktier Norden';
  const description = descMatch
    ? (descMatch[0].match(/content="([^"]*)"/) || [])[1] || ''
    : '';

  const styleEndIdx = fragment.indexOf('</style>');
  if (styleEndIdx === -1) throw new Error('prerender: could not find </style> in app.html fragment');
  const headExtras = fragment
    .slice(0, styleEndIdx + '</style>'.length)
    .replace(/^<title>[\s\S]*?<\/title>\s*/, '')
    .replace(/^<meta name="description"[^>]*>\s*/, '');
  const bodyContent = fragment.slice(styleEndIdx + '</style>'.length).replace(/^\s+/, '');

  const canonical = siteUrl ? `\n<link rel="canonical" href="${esc(siteUrl)}">` : '';

  const GA_MEASUREMENT_ID = 'G-Z2NJQDBKQ6';

  const head = `<!doctype html>
<html lang="sv">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<script async src="https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', '${GA_MEASUREMENT_ID}');
</script>
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">${canonical}
<meta name="google-site-verification" content="c0G8MnWs9aCoNX-YVWPjB3260fDgDIwz9y0ez4eRLzI" />
<meta name="robots" content="index, follow">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Bankaktier Norden">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
${siteUrl ? `<meta property="og:url" content="${esc(siteUrl)}">\n` : ''}<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<script type="application/ld+json">
${JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'WebApplication',
  name: 'Bankaktier Norden',
  description,
  applicationCategory: 'FinanceApplication',
  operatingSystem: 'Any (web browser)',
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'SEK' },
}, null, 2)}
</script>
${headExtras}
</head>
<body>
`;

  return `${head}${bodyContent}\n</body>\n</html>\n`;
}

module.exports = { buildStandaloneSite };
