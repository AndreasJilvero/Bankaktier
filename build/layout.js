// Shared page parts for every page of the site: the stylesheet (theme.css, inlined),
// font links, the top navigation, the footer and the small live-index script. Used by
// prerender.js (main page), analysis-pages.js and portfolio-page.js, so all pages look
// and behave the same.
const fs = require('fs');
const path = require('path');

const THEME_CSS = fs.readFileSync(path.join(__dirname, 'theme.css'), 'utf8');

const FONT_LINKS = `<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Barlow:wght@400;500;600;700&family=Barlow+Condensed:wght@600;700;800&display=swap" rel="stylesheet">`;

const COUNTRY_LABEL = { SE: 'Sverige', DK: 'Danmark', FI: 'Finland', NO: 'Norge' };
const COUNTRY_ORDER = ['SE', 'NO', 'DK', 'FI'];
const VERDICT_LABEL = { Buy: 'Köp', Neutral: 'Neutral', Sell: 'Sälj' };
const VERDICT_CLASS = { Buy: 'buy', Neutral: 'neutral', Sell: 'sell' };

function esc(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function flag(country, extraClass = '') {
  return `<i class="flag ${esc(String(country).toLowerCase())}${extraClass ? ' ' + extraClass : ''}" title="${esc(COUNTRY_LABEL[country] || country)}" aria-hidden="true"></i>`;
}

// base: relative path from the page to the site root ('' or '../').
// active: 'home' | 'analys' | 'portfolj'.
function siteHeader(base, active) {
  const link = (href, key, label) => `<a href="${base}${href}"${active === key ? ' aria-current="page"' : ''}>${label}</a>`;
  return `<header class="topnav">
  <div class="wrap">
    <a class="brand" href="${base || './'}"><span class="flags">${COUNTRY_ORDER.map((c) => flag(c)).join('')}</span>Bankaktier Norden</a>
    <nav class="navlinks" aria-label="Huvudmeny">
      ${link('', 'home', 'Alla banker')}
      ${link('analys/', 'analys', 'Analyser')}
      ${link('portfolj/', 'portfolj', 'AI-portföljen')}
    </nav>
    <div class="ticker" aria-label="Index idag"><span>OMXS30<b id="bannerOmx">—</b></span><span>Bankindex<b id="bannerBanks" title="OMX Stockholm Banks GI">—</b></span></div>
  </div>
</header>`;
}

function siteFooter(base, extraHtml = '') {
  return `<footer class="site-foot">
  <div class="wrap">
    <a class="brand" href="${base || './'}"><span class="flags">${COUNTRY_ORDER.map((c) => flag(c)).join('')}</span>Bankaktier Norden</a>
    ${extraHtml}
    <p><strong>Inte investeringsrådgivning.</strong> Allt på sajten är endast information. Analyserna och AI-portföljen skrivs av en AI och kan innehålla fel. Gör alltid din egen bedömning.</p>
  </div>
</footer>`;
}

// Live "today" change for the two indices in the top bar, via the same Cloudflare
// Worker proxy the main page uses for live prices. Main page has its own copy in
// app.html (it shares the proxy helper there).
const INDEX_TICKER_SCRIPT = `<script>
(function(){
  var PROXY = 'https://bankaktier-yahoo-proxy.suboptimalprime.workers.dev';
  if (/\\.claude(usercontent)?\\.(ai|com)$/i.test(location.hostname) || location.hostname === 'claude.site') return;
  function show(id, symbol){
    var el = document.getElementById(id);
    if (!el) return;
    fetch(PROXY + '/?symbol=' + encodeURIComponent(symbol), { cache: 'no-store' })
      .then(function(r){ if (!r.ok) throw 0; return r.json(); })
      .then(function(d){
        var v = d.changePercent;
        if (typeof v !== 'number') return;
        el.textContent = (v > 0 ? '+' : '') + (Math.round(v * 100) / 100).toLocaleString('sv-SE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';
        el.className = v > 0 ? 'up' : (v < 0 ? 'down' : '');
      }).catch(function(){});
  }
  show('bannerOmx', '^OMX');
  show('bannerBanks', '^SX3010GI');
})();
</script>`;

module.exports = { THEME_CSS, FONT_LINKS, COUNTRY_LABEL, COUNTRY_ORDER, VERDICT_LABEL, VERDICT_CLASS, esc, flag, siteHeader, siteFooter, INDEX_TICKER_SCRIPT };
