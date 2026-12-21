import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';

const browser = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((file) => file && existsSync(file));
const source = await readFile(new URL('../steam-card-helper.user.js', import.meta.url), 'utf8');
const fixtureDir = process.env.STEAM_FIXTURE_DIR;
const live = fixtureDir
  ? Object.fromEntries(await Promise.all(['badge_en', 'badge', 'regular', 'foil', 'market_filtered', 'market_q']
    .map(async (key) => [key, await readFile(join(fixtureDir, 'codex-steam-' + key + '.data'), 'utf8')])))
  : null;

async function runInBrowser(variant, width) {
  const folder = await mkdtemp(join(tmpdir(), 'steam-card-helper-'));
  try {
    const file = join(folder, 'index.html');
    const location = 'https://steamcommunity.com/id/test/badges/' + (variant === 'pagination' ? '?p=2' : '');
    const testSource = source.replace("  const origin =", '  const location = new URL(' + JSON.stringify(location) + ');\n  const origin =')
      .replace('  mount();', '  Object.assign(window.helper, { detachedPage, badgeLevel, badgeState, collectBadges, parseCards, parseQuote, getListings });\n  mount();');
    const json = (value) => JSON.stringify(value).replaceAll('<', '\\u003c');
    const html = '<!doctype html><meta charset="utf-8"><pre id="outcome"></pre><script>' +
      '(' + setup + ')(' + json(variant) + ',' + json(live) + ')</script><script>' +
      testSource + '</script><script>(' + scenarios + ')(' + json(variant) + ',' + width + ')</script>';
    await writeFile(file, html);
    const { stdout } = await promisify(execFile)(browser, [
      '--headless', '--no-first-run', '--disable-background-networking', '--no-proxy-server',
      '--window-size=' + width + ',850', '--virtual-time-budget=18000',
      '--user-data-dir=' + join(folder, 'profile'), '--dump-dom', pathToFileURL(file).href,
    ], { timeout: 40_000, maxBuffer: 4 * 1024 * 1024 });
    const result = stdout.match(/<pre id="outcome">([\s\S]*?)<\/pre>/)?.[1];
    assert.match(result ?? '', /^PASS /, result || 'Chrome did not report a result');
    if (variant === 'workflow' && live) assert.match(result, /public fixtures/);
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}

for (const [variant, width] of [
  ['workflow', 1280], ['workflow', 500], ['pagination', 1280], ['pagination-redirect', 1280],
  ['refresh-empty', 1280], ['rate-limit', 1280], ['cancel', 1280], ['foreign', 1280],
]) {
  test(variant + ' at ' + width + 'px', { timeout: 50_000 }, async () => {
    assert.ok(browser, 'Set CHROME_PATH to a Chrome, Chromium or Edge executable');
    await runInBrowser(variant, width);
  });
}

function setup(variant, live) {
  const levelMarkup = (level) => '<div class="badge_current">' + (level
    ? '<div class="badge_info_description"><div class="badge_info_title">Badge title</div>' +
      '<div>Level ' + level + ', ' + 100 * level + ' XP</div><div class="badge_info_unlocked">Unlocked</div></div>'
    : '<div class="badge_empty_circle"></div><div class="badge_empty_name">100 XP</div>') + '</div>';
  const row = (id, name, { level = 0, foil = false, progress = '', ready = false } = {}) =>
    '<div class="badge_row" id="badge_gamebadge_' + id + '_1_' + Number(foil) + '">' +
    '<a href="/id/test/gamecards/' + id + '/' + (foil ? '?border=1' : '') + '"></a>' +
    '<div class="badge_title">' + name + '</div>' + levelMarkup(level) +
    '<div class="badge_progress_info">' + progress + '</div>' +
    (ready ? '<a class="badge_craft_button">Ready</a>' : '') + '</div>';

  const cards = (entries, level = 0) => levelMarkup(level) +
    entries.map(([name, quantity]) => '<div class="badge_card_set_card owned"><div class="badge_card_set_title">' +
      '<span class="badge_card_set_text_qty">(' + quantity + ')</span>' + name + '</div></div>').join('');

  const market = (appid, term, items) => {
    const results = items.map(([hash, price, foil, code = 23, offers = 4]) => ({
      strHash: appid + '-' + hash, eCurrency: code, strMinSellSubtotal: price,
      cSellOrders: offers, unSteamFee: 2, unPublisherFee: 3,
      asset_description: { type: foil ? 'Foil Trading Card' : 'Trading Card' },
    }));
    const queries = [{
      queryKey: ['market_search', { appid: 753, strQuery: term,
        filters: { Game: ['app_' + appid], item_class: ['item_class_2'] } }],
      state: { data: { pages: [{ results, start: 0, total_count: results.length }] } },
    }];
    return '<script id="valve-ssr-data" type="application/json">' +
      JSON.stringify({ renderContext: { queryData: JSON.stringify({ queries }) } }) + '</' + 'script>';
  };

  const state = { requests: [], upgraded: false, marketMode: 'normal', live };
  Object.assign(window, { helper: state });
  if (variant === 'pagination') {
    document.body.insertAdjacentHTML('beforeend', row('8', 'Page two') +
      '<a class="pagelink" href="?p=3">3</a>');
  } else if (variant === 'pagination-redirect') {
    document.body.insertAdjacentHTML('beforeend', row('7', 'Page one') +
      '<a class="pagelink" href="?p=2">2</a>');
  } else if (variant === 'refresh-empty') {
    document.body.insertAdjacentHTML('beforeend',
      row('1', 'Four crafts', { level: 4, progress: '1 of 2' }) +
      row('1', 'Uncrafted foil', { foil: true, progress: '0 of 2' }));
  } else {
    document.body.insertAdjacentHTML('beforeend',
      row('1', 'Four crafts', { level: 4, progress: '1 of 2' }) +
      row('1', 'Uncrafted foil', { foil: true, progress: '0 of 2' }) +
      row('2', 'Maxed regular', { level: 5, progress: '2 of 2' }) +
      row('2', 'Maxed foil', { level: 1, foil: true, ready: false, progress: '2 of 2' }) +
      row('5', 'Partial prices', { progress: '0 of 2' }) +
      row('6', 'Ready button', { ready: true }) +
      row('10', 'Full progress', { progress: '已收集 5 / 5' }) +
      row('11', 'Points badge', { level: 1 }) +
      '<div style="height: 2000px"></div>' +
      row('3', 'Below fold', { progress: '0 of 2' }));
  }

  window.fetch = async (input, options) => {
    const url = new URL(input);
    options.signal.throwIfAborted();
    state.requests.push(url);
    const respond = (body, status = 200, responseUrl = url.href) => ({
      url: responseUrl, ok: status === 200, status,
      text: async () => body, json: async () => JSON.parse(body),
    });
    if (url.hostname === 'open.er-api.com') {
      return state.fxAvailable ? respond('{"rates":{"CNY":7.2,"EUR":0.9,"GBP":0.8,"JPY":150}}') : respond('{}', 503);
    }
    if (url.pathname.endsWith('/badges/')) {
      const page = url.searchParams.get('p');
      if (variant === 'pagination-redirect' && page === '2') {
        return respond(row('7', 'Page one') + '<a class="pagelink" href="?p=2">2</a>',
          200, 'https://steamcommunity.com/id/test/badges/');
      }
      return respond(page === '3' ? row('9', 'Page three') :
        (page === '2' ? row('8', 'Page two') : row('7', 'Page one')) +
        '<a class="pagelink" href="?p=' + (page === '2' ? '3' : '2') + '">Next</a>');
    }
    const game = url.pathname.match(/\/gamecards\/(\d+)/)?.[1];
    if (game) {
      if (game === '1' && variant === 'cancel') {
        await new Promise((resolve, reject) => options.signal.addEventListener('abort',
          () => reject(options.signal.reason), { once: true }));
      }
      if (game === '1') return respond(url.searchParams.has('border')
        ? cards([['A', 0], ['B', 0]]) : cards([['A', 2], ['B', Number(state.upgraded)]], state.upgraded ? 5 : 4));
      if (game === '5') return respond(cards([['A', 0], ['C', 0]]));
      if (game === '6') return respond('<a class="badge_craft_button">Ready</a>');
      if (game === '10') return respond('<p>Temporary Steam error</p>');
      if (game === '11') return respond('<div class="badge_gamecard_page"><div class="badge_card_set_cards"></div></div>');
      return respond(cards([['A', 1], ['B', 1]]));
    }
    if (url.pathname === '/market/search') {
      if (variant === 'rate-limit') return respond('', 429);
      const id = url.searchParams.get('category_Game').slice(4);
      const term = url.searchParams.get('q') || '';
      if (variant === 'refresh-empty') {
        if (state.marketMode === 'empty-all') {
          return respond(market(id, term, term ? [] : [
            ['A', '¥0.20', false, 23, 0], ['(Foil) A', '¥2.00', true, 23, 0],
          ]));
        }
        if (state.marketMode === 'empty-targeted' && term === 'B') {
          return respond(market(id, term, []));
        }
      }
      if (term) return respond(market(id, term, term === 'B' ? [
        variant === 'foreign' ? ['B (Trading Card)', '$0.10', false, 1] : ['B (Trading Card)', '¥0.40', false],
        ['B (Foil Trading Card)', '¥3.00', true],
      ] : []));
      return respond(market(id, '', [
        ['A', '¥0.20', false], ['(Foil) A', '¥2.00', true],
        ...(id === '1' || id === '5' ? [] : [['B', '¥0.40', false]]),
      ]));
    }
    throw new Error('Unexpected request ' + url.href);
  };
}

async function scenarios(variant, width) {
  const outcome = document.querySelector('#outcome');
  let count = 0;
  function check(condition, message) {
    if (!condition) throw new Error(message);
    count++;
  }

  try {
    const root = document.querySelector('#steam-card-helper-v2').shadowRoot;
    const get = (selector) => root.querySelector(selector);
    const scope = get('.scope');
    const modes = [...scope.querySelectorAll('input')];
    const rescan = get('.go');
    const rows = () => [...root.querySelectorAll('tbody tr')];
    const row = (name) => rows().find((r) => r.querySelector('.game a').textContent === name);
    const didRequest = (test) => helper.requests.some(test);
    const poll = async (condition) => {
      for (let i = 0; i < 1500 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
      check(condition(), 'Timed out waiting for the UI');
    };
    const scan = async () => {
      rescan.click();
      await poll(() => rescan.textContent.startsWith('重新扫描'));
    };
    get('.show').click();
    const panel = get('.panel').getBoundingClientRect();
    check(panel.left >= 0 && panel.right <= innerWidth, 'Panel should fit the viewport');
    if (width === 500) check(innerWidth <= 560, 'Mobile layout should be active');

    if (variant === 'foreign') {
      await scan();
      check(row('Four crafts').textContent.includes('USD'), 'Missing conversion retains the original quote');
      check(row('Four crafts').cells[5].textContent === '待核价', 'Conversion failure does not fabricate a CNY total');
      helper.fxAvailable = true;
      await scan();
      check(row('Four crafts').cells[5].textContent === '¥0.72', 'A later scan retries and successfully converts');
      check(helper.parseQuote({ eCurrency: 3, cSellOrders: 1, strMinSellSubtotal: '1.234,56€' }).units === 123456,
        'Localized separators preserve the amount');
      check(helper.parseQuote({ eCurrency: 23, cSellOrders: 0, strMinSellSubtotal: '¥0.20' }) === null,
        'No offers means no valid quote');
    } else if (variant === 'pagination') {
      check(!scope.hidden && modes[0].checked, 'Pagination controls and default selection');
      await scan();
      check(rows().length === 1 && row('Page two'), 'Current page stays on page two');
      check(!didRequest((url) => url.pathname.endsWith('/badges/')), 'Current page should not fetch other pages');
      modes[1].click();
      check(modes[1].checked && !modes[0].checked, 'Page scope is mutually exclusive');
      await scan();
      check(rows().length === 3, 'All pages includes the first and third pages');
      check(get('.status').textContent.includes('已扫描 3 页'), 'Pagination counter');
    } else if (variant === 'pagination-redirect') {
      check(!scope.hidden && modes[0].checked, 'Pagination redirect starts with scope controls');
      modes[1].click();
      await scan();
      check(rows().length === 1 && row('Page one'), 'Redirected page two preserves page one badges');
      check(row('Page one').textContent.includes('已集齐'), 'Preserved page one badge still completes inspection');
      check(get('.status').textContent.includes('已扫描 1 页'), 'Redirected page two does not count as scanned');
      check(get('.progress-fill').style.width !== '100%', 'Redirect does not claim completion');
      check(get('.status').textContent.includes('徽章分页跳转异常，已停止翻页'),
        'Redirected page two reports pagination redirect error');
      check(helper.requests.filter((url) => url.pathname.endsWith('/badges/')).length === 1,
        'Pagination stops immediately after a redirect to page one');
    } else if (variant === 'refresh-empty') {
      const refresh = get('.options input[type=checkbox]');
      const marketRequests = (term) => helper.requests.filter((url) =>
        url.pathname === '/market/search' && (term === undefined || (url.searchParams.get('q') || '') === term)).length;
      await scan();
      check(row('Four crafts').cells[5].textContent === '¥0.40', 'Initial scan caches targeted quote');
      check(row('Four crafts').cells[6].textContent === '¥0.15', 'Initial scan caches base quote');
      check(row('Uncrafted foil').cells[5].textContent === '¥5.00', 'Initial scan caches foil quotes');

      helper.marketMode = 'empty-targeted';
      refresh.click();
      await scan();
      check(row('Four crafts').cells[5].textContent === '待核价', 'Refresh with empty targeted results clears buy total');
      check(row('Four crafts').cells[6].textContent === '¥0.15', 'Refresh retains still-available base quote');
      check(row('Uncrafted foil').cells[5].textContent === '待核价', 'Refresh clears foil buy total when targeted card has no offers');

      refresh.click();
      const baseBefore = marketRequests('');
      const targetedBefore = marketRequests('B');
      await scan();
      check(row('Four crafts').cells[5].textContent === '待核价', 'Next scan does not resurrect stale targeted quote');
      check(row('Uncrafted foil').cells[5].textContent === '待核价', 'Next scan does not resurrect stale foil targeted quote');
      check(marketRequests('') === baseBefore, 'Next scan still reuses valid base cache');
      check(marketRequests('B') === targetedBefore + 1, 'Cleared targeted cache triggers a fresh market query');

      helper.marketMode = 'empty-all';
      refresh.click();
      await scan();
      check(row('Four crafts').cells[5].textContent === '待核价', 'Refresh with zero-offer base results clears buy total');
      check(row('Four crafts').cells[6].textContent === '—', 'Refresh with zero-offer base results clears sell estimate');
      check(row('Uncrafted foil').cells[5].textContent === '待核价', 'Refresh with zero-offer base results clears foil total');

      refresh.click();
      const allBefore = marketRequests();
      await scan();
      check(row('Four crafts').cells[5].textContent === '待核价', 'Next scan does not resurrect stale buy quote after empty refresh');
      check(row('Four crafts').cells[6].textContent === '—', 'Next scan does not resurrect stale sell quote after empty refresh');
      check(row('Uncrafted foil').cells[5].textContent === '待核价', 'Next scan does not resurrect stale foil quote after empty refresh');
      check(marketRequests() > allBefore, 'Cleared base and targeted caches re-query the market');
    } else if (variant === 'cancel') {
      rescan.click();
      await poll(() => didRequest((url) => url.pathname.includes('/gamecards/1')));
      rescan.click();
      await poll(() => rescan.textContent.startsWith('重新扫描'));
      check(get('.status').textContent.includes('已停止扫描'), 'Cancellation is reported');
      check(get('.progress-fill').style.width !== '100%', 'Cancellation does not claim completion');
      check(!didRequest((url) => url.pathname === '/market/search'), 'Cancellation stops the quote phase');
    } else if (variant === 'rate-limit') {
      await scan();
      check(get('.status').textContent.includes('请求过于频繁'), 'Rate limit is reported');
      check(get('.progress-fill').style.width !== '100%', 'Rate limit does not claim completion');
      check(row('Below fold').textContent.includes('已集齐'), 'Market rate limit preserves ready detection');
      check(row('Maxed foil').textContent.includes('已满级'), 'Foil maxed state survives partial scan');
      check(helper.requests.filter((url) => url.pathname === '/market/search').length === 1,
        'No extra quote requests after the market rate limit');
    } else {
      check(scope.hidden, 'Single-page view hides unnecessary scope options');
      check(document.querySelector('#badge_gamebadge_3_1_0').getBoundingClientRect().top > innerHeight,
        'Fixture has a badge outside the viewport');
      await scan();
      check(rows().length === 9, 'Single-page scan includes below-fold rows and both variants');
      check(row('Below fold').textContent.includes('已集齐'), 'Card quantities detect ready sets');
      check(row('Ready button').textContent.includes('已集齐'), 'A Steam craft button preserves ready status');
      check(row('Ready button').cells[3].textContent === '0', 'A ready badge reports zero missing cards');
      check(row('Full progress').textContent.includes('已集齐'), 'Complete list progress survives a detail read failure');
      check(row('Points badge').textContent.includes('无卡组') && !row('Points badge').textContent.includes('读取失败'),
        'An earned badge with an explicitly empty card section is not a read failure');
      check(get('.summary').textContent.includes('无卡组 1 枚'), 'The summary accounts for earned badges without cards');
      check(row('Four crafts').textContent.includes('下一级 Lv.5'), 'Craft count determines next level');
      check(row('Four crafts').querySelector('.lvl').title === '还可合成 1 次', 'Craft count shows remaining upgrades');
      check(row('Uncrafted foil').querySelector('.lvl-top').textContent === '0 次',
        'An unearned badge with a Steam row ID ending in _1 still has zero crafts');
      check(row('Maxed regular').textContent.includes('已满级'), 'Ordinary level five is maxed');
      check(row('Maxed foil').textContent.includes('已满级'), 'Foil level one is maxed');
      check(!didRequest((url) => url.pathname.includes('/gamecards/2/')), 'Maxed sets do not request detail or prices');
      check(row('Four crafts').querySelectorAll('.chip').length === 1, 'Explicit zero overrides the owned class');
      check(row('Four crafts').querySelector('.chip').href.endsWith('1-B%20(Trading%20Card)'), 'Confirmed hash opens the listing');
      const foilCell = row('Uncrafted foil').querySelector('.game-cell');
      check(foilCell.querySelector('.foil-tag').getBoundingClientRect().top >= foilCell.querySelector('a').getBoundingClientRect().bottom,
        'Foil label sits below the game title');
      check(row('Uncrafted foil').textContent.includes('¥5.00'), 'Foil prices stay distinct from regular cards');
      check(row('Partial prices').cells[5].textContent === '待核价', 'Partial quotes never become the full cost');
      check(row('Partial prices').querySelectorAll('.chip')[1].href.includes('q=C'), 'Unknown hash uses filtered search');
      check(helper.requests.filter((url) => url.searchParams.get('q') === 'B').length === 1,
        'Both variants share the targeted quote request');
      check(get('.summary').textContent.includes('完整核价 2 套'), 'Only complete buy totals count as priced');
      check(!row('Four crafts').textContent.includes('卖散卡'), 'No economic recommendation by default');
      const drop = get('.scenario');
      drop.value = '1';
      drop.dispatchEvent(new Event('input'));
      check(row('Four crafts').textContent.includes('值得合'), 'A valid drop scenario updates advice');
      check(row('Four crafts').cells[6].textContent === '¥0.15', 'Estimate deducts fees on the one card actually used');
      check(!row('Partial prices').textContent.includes('值得合'), 'Scenario ignores partial quotes');
      root.querySelectorAll('.filter-btn')[1].click();
      check(rows().length === 3 && !row('Maxed foil'), 'Ready-only filter excludes maxed sets');
      root.querySelectorAll('.filter-btn')[0].click();
      const sort = get('.sort-select');
      sort.value = 'level';
      sort.dispatchEvent(new Event('change'));
      check(rows()[0].querySelector('.lvl-top').textContent === '0 次', 'Craft count drives numeric sorting');
      const before = helper.requests.filter((url) => url.pathname === '/market/search').length;
      await scan();
      check(helper.requests.filter((url) => url.pathname === '/market/search' && url.searchParams.get('q') !== 'C').length
        === before - 1, 'Valid quotes are reused across scans');
      helper.upgraded = true;
      get('.options input[type=checkbox]').click();
      await scan();
      check(row('Four crafts').textContent.includes('已满级'), 'Rescan reads changed ownership and crafted level');
      check(helper.requests.filter((url) => url.pathname === '/market/search').length > before + 1,
        'Refresh prices bypasses the shared cache');
      if (helper.live) {
        const doc = (name) => helper.detachedPage(helper.live[name]);
        check(doc('badge_en').querySelector('a.pagelink, a.pagebtn'), 'Public Steam badge pagination');
        for (const language of ['badge', 'badge_en']) {
          const badges = new Map();
          const localized = helper.detachedPage(helper.live[language].replaceAll('/id/cerisu/', '/id/test/'));
          helper.collectBadges(localized, new URL('https://steamcommunity.com/id/test/badges/'), badges);
          check(badges.get('4844660:0')?.level === 40 && badges.get('550:0')?.level === 5 &&
            badges.get('843430:0')?.level === 1, 'Public badge levels come from localized markup in ' + language);
        }
        check(helper.badgeLevel(doc('regular')) === 5 && helper.badgeLevel(doc('foil')) === 1, 'Public regular and foil levels');
        check(helper.badgeState(doc('regular'), 5, false) === 'maxed' &&
          helper.badgeState(doc('foil'), 1, true) === 'maxed', 'Public regular and foil cap');
        check(helper.parseCards(doc('regular')).filter((c) => c.owned).length === 1 &&
          helper.parseCards(doc('foil')).every((c) => !c.owned), 'Public regular and foil ownership');
        const items = helper.getListings(doc('market_filtered'), '220');
        check(items.length === 16 && items.filter((item) => item.foil).length === 8, 'Public market results');
        check(items.some((item) => item.name === 'Gordon & Alyx' && item.foil && item.sell), 'Public foil suffix and fees');
        check(helper.getListings(doc('market_q'), '220', 'G-Man').length === 2, 'Public targeted query');
      }
    }
    outcome.textContent = 'PASS ' + count + ' checks' + (helper.live ? ', public fixtures' : '');
  } catch (error) {
    outcome.textContent = 'FAIL ' + error.stack;
  } finally {
    document.querySelectorAll('script').forEach((script) => script.remove());
  }
}
