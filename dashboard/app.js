// Token Radar dashboard. Reads window.RADAR (written beside dashboard/ by
// main.ts) and renders the board, a live-token contrast table, the method,
// and a per-protocol detail view. No network: every byte shown is local.
(function () {
  'use strict';
  var D = window.RADAR;
  if (!D) return;
  var rows = D.rows, live = D.live;
  var watchSet = new Set();
  (D.watchlist || []).forEach(function (s) { watchSet.add(s); });

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function usd(n) {
    if (n == null || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function usdFull(n) {
    if (n == null || !isFinite(n)) return 'n/a';
    return '$' + Math.round(n).toLocaleString('en-US');
  }
  function pct(n) {
    if (n == null || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function ageFmt(d) {
    if (d == null) return 'unknown';
    if (d >= 365) return (d / 365).toFixed(1) + 'y';
    return d + 'd';
  }
  // The model, recomputed here from the row's own breakdown — the page's
  // arithmetic and board.json's must agree, and the detail view proves it.
  function recompute(r) {
    var m = r.model;
    return Math.max(1, Math.round(r.tvl_usd * m.cat_mult * m.growth_mult * m.age_mult * m.breadth_mult));
  }

  // ---- header stats
  $('asof').textContent = D.as_of;
  $('st-proto').textContent = String(D.snapshot_size);
  $('st-floor').textContent = usd(D.floor_usd);
  $('st-watch').textContent = D.watchlist_size + ' / ' + D.watchlist_size;
  $('st-rows').textContent = D.board_size;
  $('st-early').textContent = D.early_size;
  $('ft-src').textContent = D.source;
  var mg = $('m-global');
  if (mg) mg.textContent = D.global_median.toFixed(3);

  // ---- filter options
  function fillSelect(el, values) {
    values.sort().forEach(function (v) {
      var o = document.createElement('option');
      o.value = v; o.textContent = v; el.appendChild(o);
    });
  }
  fillSelect($('cat'), Array.from(new Set(rows.map(function (r) { return r.category || 'Uncategorised'; }))));
  fillSelect($('chain'), Array.from(new Set(rows.reduce(function (a, r) { return a.concat(r.chains); }, []))));

  var state = { tab: 'board', q: '', cat: '', chain: '', sort: 'implied', watchOnly: false, sel: null };

  function readHash() {
    var h = location.hash.replace(/^#/, '');
    var p = {};
    h.split('&').forEach(function (kv) {
      var i = kv.indexOf('=');
      if (i > 0) p[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1));
    });
    if (p.tab) state.tab = p.tab;
    if (p.q !== undefined) state.q = p.q;
    if (p.cat !== undefined) state.cat = p.cat;
    if (p.chain !== undefined) state.chain = p.chain;
    if (p.sort) state.sort = p.sort;
    if (p.watch) state.watchOnly = p.watch === '1';
    if (p.detail) state.sel = p.detail;
  }
  function writeHash() {
    var parts = [];
    if (state.tab !== 'board') parts.push('tab=' + state.tab);
    if (state.q) parts.push('q=' + encodeURIComponent(state.q));
    if (state.cat) parts.push('cat=' + encodeURIComponent(state.cat));
    if (state.chain) parts.push('chain=' + encodeURIComponent(state.chain));
    if (state.sort !== 'implied') parts.push('sort=' + state.sort);
    if (state.watchOnly) parts.push('watch=1');
    if (state.sel) parts.push('detail=' + encodeURIComponent(state.sel));
    var h = parts.join('&');
    if (location.hash.replace(/^#/, '') !== h) history.replaceState(null, '', h ? '#' + h : location.pathname + location.search);
  }

  function filtered() {
    var q = state.q.trim().toLowerCase();
    var list = rows.filter(function (r) {
      if (state.watchOnly && !watchSet.has(r.slug)) return false;
      if (state.cat && (r.category || 'Uncategorised') !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (q && (r.name + ' ' + r.slug).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var s = state.sort;
    list.sort(function (a, b) {
      if (s === 'tvl') return b.tvl_usd - a.tvl_usd;
      if (s === 'growth') return (b.change_7d || 0) - (a.change_7d || 0);
      if (s === 'age') return (b.age_days || 0) - (a.age_days || 0);
      if (s === 'name') return a.name.localeCompare(b.name);
      return a.rank - b.rank;
    });
    return list;
  }

  function renderBoard() {
    var list = filtered();
    $('count').textContent = list.length + ' of ' + rows.length + ' rows' +
      (state.watchOnly ? ' · watchlist only' : '') +
      (state.cat ? ' · ' + state.cat : '') +
      (state.chain ? ' · ' + state.chain : '');
    var tb = document.querySelector('#board tbody');
    tb.innerHTML = list.map(function (r) {
      var g = r.change_7d;
      var cls = g == null ? '' : (g > 0 ? 'up' : (g < 0 ? 'down' : ''));
      return '<tr data-slug="' + esc(r.slug) + '"' + (state.sel === r.slug ? ' class="sel"' : '') + '>' +
        '<td class="num">' + r.rank + '</td>' +
        '<td><span class="name">' + esc(r.name) + '</span>' +
        (watchSet.has(r.slug) ? '<span class="badge">WATCHLIST</span>' : '') +
        '<span class="slug">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category || '—') + '</td>' +
        '<td>' + esc(r.chains.slice(0, 2).join(', ')) + (r.chains.length > 2 ? ' +' + (r.chains.length - 2) : '') + '</td>' +
        '<td class="num">' + usd(r.tvl_usd) + '</td>' +
        '<td class="num ' + cls + '">' + pct(g) + '</td>' +
        '<td class="num">' + ageFmt(r.age_days) + '</td>' +
        '<td class="num"><b>' + usd(r.implied_value_usd) + '</b></td></tr>';
    }).join('');
    tb.querySelectorAll('tr').forEach(function (tr) {
      tr.addEventListener('click', function () { select(tr.getAttribute('data-slug'), true); });
    });
    renderDetail();
  }

  function renderLive() {
    var tb = document.querySelector('#livetab tbody');
    tb.innerHTML = live.map(function (r) {
      var ratio = (r.mcap_usd && r.tvl_usd) ? (r.mcap_usd / r.tvl_usd).toFixed(2) + '×' : 'n/a';
      return '<tr><td><span class="name">' + esc(r.name) + '</span><span class="slug">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category || '—') + '</td>' +
        '<td class="num">' + usd(r.tvl_usd) + '</td>' +
        '<td class="num">' + usd(r.mcap_usd) + '</td>' +
        '<td class="num">' + ratio + '</td>' +
        '<td class="num">' + pct(r.change_7d) + '</td></tr>';
    }).join('');
  }

  function renderDetail() {
    var box = $('detail');
    var r = state.sel ? rows.find(function (x) { return x.slug === state.sel; }) : null;
    if (!r) { box.hidden = true; box.innerHTML = ''; return; }
    var m = r.model;
    var check = recompute(r);
    var ok = check === r.implied_value_usd;
    box.hidden = false;
    box.innerHTML =
      '<h2>#' + r.rank + ' · ' + esc(r.name) + (watchSet.has(r.slug) ? ' <span class="badge">WATCHLIST</span>' : '') + '</h2>' +
      '<p>' + esc(r.name) + ' records no token. TVL ' + usdFull(r.tvl_usd) + ' on ' + esc(r.chains.join(', ') || '—') +
      ', category ' + esc(r.category || 'uncategorised') + ', 7-day TVL change ' + pct(r.change_7d) +
      ', tracked since ' + esc(r.listed_at || 'unknown') + '.</p>' +
      '<div class="grid">' +
      '<div>Implied value<b>' + usdFull(r.implied_value_usd) + '</b></div>' +
      '<div>Value / TVL<b>' + (r.implied_value_usd / r.tvl_usd).toFixed(3) + '×</b></div>' +
      '<div>Category multiple<b>' + m.cat_mult.toFixed(3) + '×</b></div>' +
      '<div>Growth ×<b>' + m.growth_mult.toFixed(2) + ' (' + pct(m.growth_pct) + ')</b></div>' +
      '<div>Age ×<b>' + m.age_mult.toFixed(2) + ' (' + ageFmt(m.age_days) + ')</b></div>' +
      '<div>Breadth ×<b>' + m.breadth_mult.toFixed(2) + ' (' + r.chains.length + ' chains)</b></div>' +
      '</div>' +
      '<p>Check: TVL × ' + m.cat_mult + ' × ' + m.growth_mult + ' × ' + m.age_mult + ' × ' + m.breadth_mult +
      ' = ' + usdFull(check) + (ok ? ' — matches the board.' : ' — differs from the board; see source.') + '</p>' +
      '<h3>Farm plan — 7 steps</h3><ol>' +
      r.farm_steps.map(function (s, i) {
        var cut = s.indexOf(' Cost: ');
        var head = cut > 0 ? s.slice(0, cut) : s;
        var tail = cut > 0 ? s.slice(cut + 1) : '';
        return '<li><b>Step ' + (i + 1) + '.</b> ' + esc(head) + (tail ? ' <span>' + esc(tail) + '</span>' : '') + '</li>';
      }).join('') + '</ol>' +
      '<p class="warn">This protocol records no token — that is DefiLlama\u2019s record, not proof it has none. ' +
      'No step here promises a token or an airdrop; farm it because you use it, and never pay anyone to claim.</p>';
  }

  function select(slug, scroll) {
    state.sel = slug;
    writeHash();
    renderBoard();
    if (scroll) $('detail').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function showTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.tabs button').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-tab') === tab);
    });
    $('view-board').hidden = tab !== 'board';
    $('view-live').hidden = tab !== 'live';
    $('view-method').hidden = tab !== 'method';
    if (tab === 'live') renderLive();
    writeHash();
  }

  document.querySelectorAll('.tabs button').forEach(function (b) {
    b.addEventListener('click', function () { state.sel = null; showTab(b.getAttribute('data-tab')); renderBoard(); });
  });
  $('q').addEventListener('input', function () { state.q = $('q').value; writeHash(); renderBoard(); });
  $('cat').addEventListener('change', function () { state.cat = $('cat').value; writeHash(); renderBoard(); });
  $('chain').addEventListener('change', function () { state.chain = $('chain').value; writeHash(); renderBoard(); });
  $('sort').addEventListener('change', function () { state.sort = $('sort').value; writeHash(); renderBoard(); });
  $('watchonly').addEventListener('change', function () { state.watchOnly = $('watchonly').checked; writeHash(); renderBoard(); });
  window.addEventListener('hashchange', function () { readHash(); syncControls(); showTab(state.tab); renderBoard(); });

  function syncControls() {
    $('q').value = state.q; $('cat').value = state.cat; $('chain').value = state.chain;
    $('sort').value = state.sort; $('watchonly').checked = state.watchOnly;
  }

  // The watchlist itself travels with the data when present; otherwise the
  // board's first rows cannot claim it. (main.ts ships it in data.js.)
  readHash();
  syncControls();
  showTab(state.tab);
  renderBoard();
  if (state.sel) {
    var det = $('detail');
    if (det && !det.hidden) det.scrollIntoView();
  }
})();
