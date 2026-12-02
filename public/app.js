const config = window.SOVEREIGN_CONFIG ?? {};
const apiBaseUrl = String(config.apiBaseUrl ?? '').replace(/\/+$/, '') || window.location.origin;
const firebaseConfig = config.firebase ?? {};
const practicePreviewsEnabled = config.enablePracticePreviews === true ||
  ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
const byId = (id) => document.getElementById(id);
let auth = null;
let authToken = null;
let currentRound = null;
let activeAviatorWager = null;
let selectedMarket = null;
let selectedVfsMarkets = [];
let serviceOnline = false;
let polling = false;
let previewMode = true;
let availableBalance = 0;
let withdrawableBalance = 0;
const wagerHistory = { AVIATOR: [], FOOTBALL: [], VFS: [] };
let ledgerEntries = [];
let kycStatus = 'NOT_SUBMITTED';
let accountProfile = null;
let accountLoadedUid = null;
let accountSignupRequested = false;
let authRequestInProgress = false;
let marketEvents = [];
const expandedEventIds = new Set();
const expandedVfsRoundIds = new Set();
let activeView = 'arena';
let sportCatalog = [];
let selectedSlipType = 'none';
let preAviatorSlipType = 'none';
let virtualFootballState = { leagues: [], matches: [], rounds: [] };
let selectedVirtualLeague = '';
let virtualFootballRequesting = false;
let virtualFootballPolling = false;
let activeVfsRound = null;
let vfsDisplayMode = 'watch';
let vfsFastView = false;
let serverClockOffset = 0;
let aviatorCashoutMode = 'manual';
let audioEnabled = false;
let fxContext = null;

const elements = {
  accountMessage: byId('account-message'),
  headerPromoSummary: byId('header-promo-summary'),
  headerPromo: byId('header-promo'),
  headerPromoLabel: byId('header-promo-label'),
  navPromo: byId('nav-promo'),
  hubGrant: byId('hub-grant'),
  headerWithdrawable: byId('header-withdrawable'),
  accountPromo: byId('account-promo'),
  accountWithdrawable: byId('account-withdrawable'),
  flightMode: byId('flight-mode'),
  aviatorStatus: byId('aviator-status'),
  currentMultiplier: byId('current-multiplier'),
  multiplierLabel: byId('multiplier-label'),
  flightMessage: byId('flight-message'),
  flightPath: byId('flight-path'),
  flightPoint: byId('flight-point'),
  flightPlane: byId('flight-plane'),
  recentCrashes: byId('recent-crashes'),
  roundId: byId('round-id'),
  bettingWindow: byId('betting-window'),
  aviatorForm: byId('aviator-form'),
  aviatorStake: byId('aviator-stake'),
  autoCashout: byId('auto-cashout'),
  aviatorSubmit: byId('aviator-submit'),
  aviatorCashout: byId('aviator-cashout'),
  aviatorMessage: byId('aviator-message'),
  aviatorManual: byId('aviator-manual'),
  aviatorAuto: byId('aviator-auto'),
  aviatorSlipMode: byId('aviator-slip-mode'),
  aviatorSlipOdds: byId('aviator-slip-odds'),
  aviatorReturn: byId('aviator-return'),
  marketEvents: byId('market-events'),
  hubQuickPicks: byId('hub-quick-picks'),
  sportsEvents: byId('sports-events'),
  liveEvents: byId('live-events-list'),
  marketsCount: byId('markets-count'),
  sportsCount: byId('sports-count'),
  liveCount: byId('live-count'),
  marketsEmpty: byId('markets-empty'),
  sportsEmpty: byId('sports-empty'),
  liveEmpty: byId('live-empty'),
  marketsSport: byId('markets-sport'),
  marketsLeague: byId('markets-league'),
  sportsSport: byId('sports-sport'),
  sportsLeague: byId('sports-league'),
  liveSport: byId('live-sport'),
  liveLeague: byId('live-league'),
  hubLiveCount: byId('hub-live-count'),
  hubMarketCount: byId('hub-market-count'),
  hubVfsStatus: byId('hub-vfs-status'),
  marketAccessMessage: byId('market-access-message'),
  selectedMarket: byId('selected-market'),
  footballForm: byId('football-form'),
  footballStake: byId('football-stake'),
  footballSubmit: byId('football-submit'),
  footballMessage: byId('football-message'),
  footballOdds: byId('football-odds'),
  footballReturn: byId('football-return'),
  vfsForm: byId('vfs-form'),
  vfsStake: byId('vfs-stake'),
  vfsSubmit: byId('vfs-submit'),
  vfsWagerMessage: byId('vfs-wager-message'),
  vfsSelectedMarket: byId('vfs-selected-market'),
  vfsOdds: byId('vfs-odds'),
  vfsReturn: byId('vfs-return'),
  slipMode: byId('slip-mode'),
  slipSelectionCount: byId('slip-selection-count'),
  slipEmpty: byId('slip-empty'),
  aviatorBetHistory: byId('aviator-bet-history'),
  sportsBetHistory: byId('sports-bet-history'),
  vfsBetHistory: byId('vfs-bet-history'),
  ledgerHistory: byId('ledger-history'),
  withdrawalForm: byId('withdrawal-form'),
  withdrawalAddress: byId('withdrawal-address'),
  withdrawalAmount: byId('withdrawal-amount'),
  withdrawalSubmit: byId('withdrawal-submit'),
  withdrawalMessage: byId('withdrawal-message'),
  profileStatus: byId('profile-status'),
  profileForm: byId('account-profile-form'),
  profileFirstName: byId('profile-first-name'),
  profileLastName: byId('profile-last-name'),
  profileEmail: byId('profile-email'),
  profileCountry: byId('profile-country'),
  profileSave: byId('profile-save'),
  profileSaveStatus: byId('profile-save-status'),
  kycForm: byId('kyc-form'),
  kycCountry: byId('kyc-country'),
  kycDocumentType: byId('kyc-document-type'),
  kycDocument: byId('kyc-document'),
  kycSubmit: byId('kyc-submit'),
  kycStatus: byId('kyc-status'),
  kycMessage: byId('kyc-message'),
  kycAdminTools: byId('kyc-admin-tools'),
  kycAdminQueue: byId('kyc-admin-queue'),
  refreshKycQueue: byId('refresh-kyc-queue'),
  serverClock: byId('server-clock'),
  railClock: byId('rail-clock'),
  audioToggle: byId('audio-toggle'),
  rightRail: document.querySelector('.right-rail'),
  vfsEvents: byId('vfs-events'),
  vfsEmpty: byId('vfs-empty'),
  vfsCount: byId('vfs-count'),
  vfsLeague: byId('vfs-league'),
  vfsMessage: byId('vfs-message'),
  vfsWatchMode: byId('vfs-watch-mode'),
  vfsScoresMode: byId('vfs-scores-mode'),
  vfsFastMode: byId('vfs-fast-mode'),
  leagueCatalog: byId('league-catalog'),
  leagueSource: byId('league-source'),
  toggleLeagueTable: byId('toggle-league-table'),
  leagueSourceEmpty: byId('league-source-empty'),
  practiceStatus: byId('practice-status'),
  practiceMatch: byId('practice-match'),
  practiceHomeName: byId('practice-home-name'),
  practiceAwayName: byId('practice-away-name'),
  practiceMinute: byId('practice-minute'),
  practicePossession: byId('practice-possession'),
  practiceScore: byId('practice-score'),
  practiceBall: byId('practice-ball'),
  practicePitch: byId('practice-pitch'),
  signIn: byId('sign-in'),
  signOut: byId('sign-out'),
  createAccount: byId('create-account')
};

const practicePlayers = [...document.querySelectorAll('.practice-player')];
const previewCycleMs = 22_000;
const previewReadyMs = 3_000;
const previewFlightMs = 16_000;
const vfsMatchDurationMs = 10 * 60_000;

function node(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

function formatDecimalOdds(value) {
  const odds = Number(value);
  return Number.isFinite(odds) && odds >= 1 ? odds.toFixed(2) : '—';
}

function showMessage(element, message, kind = '') {
  element.textContent = message;
  element.dataset.kind = kind;
}
renderHubQuickPicks();

function money(value) {
  if (typeof value !== 'string' || !/^\d+(?:\.\d{1,4})?$/.test(value)) return '—';
  return `$${Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatMultiplier(value) {
  const multiplier = Number(value);
  return Number.isFinite(multiplier) && multiplier >= 1 ? `${multiplier.toFixed(2)}x` : '—';
}

async function request(path, options = {}) {
  const headers = { Accept: 'application/json', ...(options.headers ?? {}) };
  if (auth?.currentUser) authToken = await auth.currentUser.getIdToken();
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;

  const response = await fetch(`${apiBaseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    cache: 'no-store'
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof payload?.error === 'string' ? payload.error : 'The service could not complete the request.';
    throw new Error(message);
  }
  return payload;
}

function renderFlight(round) {
  if (!round) {
    currentRound = null;
    previewMode = practicePreviewsEnabled;
    updateActionState();
    if (previewMode) renderFlightPreview(performance.now());
    else renderFlightUnavailable();
    return;
  }

  previewMode = false;
  currentRound = round;
  const status = String(round.status ?? 'WAITING').toUpperCase();
  const multiplier = Number(round.multiplier);
  elements.flightMode.textContent = 'SERVER ROUND';
  elements.flightMode.classList.remove('preview-chip');
  elements.aviatorStatus.textContent = status;
  elements.roundId.textContent = round.roundId ?? '—';
  elements.bettingWindow.textContent = status === 'BETTING' && round.bettingClosesAt
    ? `NEXT FLIGHT IN ${countdownText(round.bettingClosesAt)}`
    : status === 'RUNNING' ? 'FLIGHT IN PROGRESS' : 'BETTING WINDOW CLOSED';
  elements.multiplierLabel.textContent = status === 'RUNNING' || status === 'CRASHED'
    ? 'CURRENT MULTIPLIER'
    : 'MULTIPLIER';
  elements.currentMultiplier.textContent = status === 'RUNNING' || status === 'CRASHED'
    ? formatMultiplier(round.multiplier)
    : '—';

  const progress = status === 'RUNNING' || status === 'CRASHED'
    ? Math.min(1, Math.log(Math.max(1, multiplier)) / Math.log(100))
    : 0;
  paintFlightPath(progress, status === 'RUNNING' || status === 'CRASHED');

  if (status === 'CRASHED') {
    elements.flightMessage.textContent = `Flight ended at ${formatMultiplier(round.crashMultiplier)}.`;
  } else if (status === 'RUNNING') {
    elements.flightMessage.textContent = 'Flight in progress.';
  } else {
    elements.flightMessage.textContent = `Next flight in ${countdownText(round.bettingClosesAt)}.`;
  }
  updateActionState();
}

function paintFlightPath(progress, visible) {
  const bounded = Math.max(0, Math.min(1, progress));
  const x = 70 + bounded * 850;
  const y = 365 - Math.pow(bounded, 1.55) * 300;
  const controlX = Math.max(100, x * 0.62);
  const controlY = Math.max(y + 8, 350 - bounded * 180);
  elements.flightPath.setAttribute(
    'd',
    visible ? `M 20 380 C ${controlX} 380 ${controlX} ${controlY} ${x} ${y}` : ''
  );
  elements.flightPoint.setAttribute('cx', String(x));
  elements.flightPoint.setAttribute('cy', String(y));
  elements.flightPoint.setAttribute('r', visible ? '7' : '0');
  elements.flightPlane.setAttribute(
    'transform',
    visible ? `translate(${x - 24} ${y}) rotate(-15)` : 'translate(-100 -100)'
  );
}

function renderCrashHistory(crashes) {
  const history = Array.isArray(crashes) ? crashes.slice(0, 10) : [];
  elements.recentCrashes.replaceChildren();
  if (!history.length) {
    elements.recentCrashes.append(node('span', 'crash-history-empty', 'No completed flights yet.'));
    return;
  }
  for (const crash of history) {
    const multiplier = formatMultiplier(crash.multiplier);
    const isHigh = Number(crash.multiplier) >= 2;
    const badge = node('span', `crash-badge ${isHigh ? 'crash-high' : 'crash-low'}`, multiplier);
    badge.title = `Crashed ${formatWhen(crash.crashed_at)}`;
    badge.setAttribute('aria-label', `Crash point ${multiplier}, ${formatWhen(crash.crashed_at)}`);
    elements.recentCrashes.append(badge);
  }
}

function renderFlightPreview(timestamp) {
  const elapsed = timestamp % previewCycleMs;
  const flightElapsed = elapsed - previewReadyMs;
  const progress = Math.max(0, Math.min(1, flightElapsed / previewFlightMs));
  const multiplier = flightElapsed <= 0 ? 1 : Math.exp(1.5 * progress);
  const isFlying = flightElapsed > 0 && flightElapsed < previewFlightMs;
  const isEnded = flightElapsed >= previewFlightMs;

  elements.flightMode.textContent = 'PRACTICE PREVIEW';
  elements.flightMode.classList.add('preview-chip');
  elements.aviatorStatus.textContent = isFlying ? 'FLYING' : isEnded ? 'ENDED' : 'READY';
  elements.roundId.textContent = 'PRACTICE';
  elements.bettingWindow.textContent = 'LOCAL ANIMATION · NO WAGER';
  elements.multiplierLabel.textContent = 'SAMPLE MULTIPLIER';
  elements.currentMultiplier.textContent = `${multiplier.toFixed(2)}x`;
  elements.flightMessage.textContent = 'Practice animation only · no balance or live round.';
  paintFlightPath(progress, isFlying || isEnded);
}

function renderFlightUnavailable() {
  elements.flightMode.textContent = 'LIVE SERVICE';
  elements.flightMode.classList.remove('preview-chip');
  elements.aviatorStatus.textContent = 'UNAVAILABLE';
  elements.roundId.textContent = '—';
  elements.bettingWindow.textContent = 'LIVE ROUND DATA UNAVAILABLE';
  elements.multiplierLabel.textContent = 'CURRENT MULTIPLIER';
  elements.currentMultiplier.textContent = '—';
  elements.flightMessage.textContent = 'Waiting for live flight data.';
  paintFlightPath(0, false);
}

function marketLabel(selection, marketKey, line, teamKey, homeTeam, awayTeam) {
  const teamName = teamKey === 'HOME' ? homeTeam : teamKey === 'AWAY' ? awayTeam : '';
  const formattedLine = line === null || line === undefined ? '' : String(Number(line));
  if (marketKey === 'TOTALS') return `${selection} ${formattedLine}`;
  if (marketKey === 'TEAM_TOTALS') return `${teamName} ${selection} ${formattedLine}`;
  if (marketKey === 'SPREADS') {
    const handicap = line === null || line === undefined
      ? ''
      : `${Number(line) > 0 ? '+' : ''}${formattedLine}`;
    return `${teamName} ${handicap}`.trim();
  }
  if (marketKey === 'BOTH_TEAMS_SCORE') return `Both teams score · ${selection}`;
  if (marketKey === 'DOUBLE_CHANCE') {
    return ({
      HOME_DRAW: `${homeTeam} or Draw`,
      HOME_AWAY: `${homeTeam} or ${awayTeam}`,
      DRAW_AWAY: `Draw or ${awayTeam}`
    })[selection] ?? selection;
  }
  if (marketKey === 'DRAW_NO_BET') {
    return `${teamName || selection} · Draw no bet`;
  }
  return ({ HOME: homeTeam || 'HOME', DRAW: 'DRAW', AWAY: awayTeam || 'AWAY' })[selection] ?? selection;
}

function selectMarket(market, event) {
  selectedVfsMarkets = [];
  renderVfsAccumulatorSelections();
  selectedMarket = {
    marketId: market.market_id,
    label: `${event.home_team} vs ${event.away_team} · ${market.label ?? marketLabel(
      market.selection_key ?? market.selection,
      market.market_key,
      market.line,
      market.team_key,
      event.home_team,
      event.away_team
    )}`,
    odds: market.odds
  };
  elements.selectedMarket.innerHTML = '';
  elements.selectedMarket.append(node('strong', '', selectedMarket.label));
  elements.selectedMarket.append(node('span', '', `${event.league ?? 'FOOTBALL'} · ${event.status ?? 'SCHEDULED'}`));
  elements.footballOdds.textContent = formatMultiplier(selectedMarket.odds);
  elements.slipMode.textContent = 'SINGLE · FOOTBALL';
  elements.footballForm.hidden = false;
  elements.aviatorForm.hidden = true;
  elements.slipEmpty.hidden = true;
  elements.footballForm.elements.stake?.focus({ preventScroll: true });
  selectSlipType('football');
  showMessage(elements.footballMessage, authToken
    ? 'Enter a stake to place your wager.'
    : 'Sign in to place a wager.');
  updatePotentialReturns();
  updateActionState();
}

function selectSlipType(type) {
  selectedSlipType = type;
  elements.footballForm.hidden = type !== 'football';
  elements.aviatorForm.hidden = type !== 'aviator' || activeView !== 'aviator';
  elements.vfsForm.hidden = type !== 'vfs';
  elements.vfsSubmit.textContent = selectedVfsMarkets.length > 1
    ? 'Place VFS accumulator'
    : 'Place VFS wager';
  elements.slipEmpty.hidden = type !== 'none';
  elements.slipMode.textContent = type === 'football'
    ? 'SINGLE · FOOTBALL'
    : type === 'aviator' ? `SINGLE · AVIATOR · ${aviatorCashoutMode.toUpperCase()}`
      : type === 'vfs' ? (selectedVfsMarkets.length > 1
        ? `ACCUMULATOR · ${selectedVfsMarkets.length} VFS LEGS`
        : 'SINGLE · VIRTUAL FOOTBALL')
      : 'SELECT A MARKET OR MATCH';
  elements.slipSelectionCount.textContent = type === 'vfs'
    ? String(selectedVfsMarkets.length)
    : type === 'none' ? '0' : '1';
}

function setFilterOptions(select, allLabel, values, previousValue) {
  select.replaceChildren();
  const allOption = node('option', '', allLabel);
  allOption.value = '';
  select.append(allOption);
  for (const value of values) {
    const option = node('option', '', value);
    option.value = value;
    select.append(option);
  }
  select.value = values.includes(previousValue) ? previousValue : '';
}

function renderEventCard(event, target) {
  const card = node('article', 'event-card');
  card.dataset.eventId = event.fixture_id ?? '';
  const topline = node('div', 'event-topline');
  topline.append(
    node('span', '', `${event.sport ?? 'SPORT'} · ${event.league ?? 'LEAGUE'}`),
    node('span', '', event.status ?? 'SCHEDULED')
  );
  const teams = node('div', 'event-teams');
  teams.append(
    node('strong', '', event.home_team ?? 'Home'),
    node('span', 'event-score', event.score ? `${event.score.home} — ${event.score.away}` : 'VS'),
    node('strong', '', event.away_team ?? 'Away')
  );
  card.append(topline, teams);
  const marketOptions = node('div', 'market-options');
  const markets = Array.isArray(event.market_odds) ? event.market_odds : [];
  for (const market of markets) {
    const option = node('button', 'market-option',
      `${market.label ?? marketLabel(
        market.selection_key,
        market.market_key,
        market.line,
        market.team_key,
        event.home_team,
        event.away_team
      )} · ${formatDecimalOdds(market.odds)}`);
    option.type = 'button';
    option.disabled = market.status !== undefined && market.status !== 'OPEN' || !authToken;
    option.setAttribute('aria-pressed', String(selectedMarket?.marketId === market.market_id));
    if (!authToken) option.title = 'Sign in with a verified account to select a live market.';
    option.addEventListener('click', () => selectMarket(market, event));
    marketOptions.append(option);
  }
  const marketDetails = node('details', 'event-market-details');
  marketDetails.dataset.eventId = event.fixture_id ?? '';
  marketDetails.open = expandedEventIds.has(marketDetails.dataset.eventId);
  marketDetails.addEventListener('toggle', () => {
    if (!marketDetails.dataset.eventId) return;
    if (marketDetails.open) expandedEventIds.add(marketDetails.dataset.eventId);
    else expandedEventIds.delete(marketDetails.dataset.eventId);
  });
  const summary = node('summary', '',
    markets.length ? `Open event markets · ${markets.length} selections` : 'Open event · odds unavailable');
  marketDetails.append(summary);
  if (markets.length) {
    marketDetails.append(marketOptions);
  } else {
    marketDetails.append(node('p', 'market-unavailable',
      'No current odds are available for this event. Check back after the sports feed refreshes.'));
  }
  card.append(marketDetails);
  target.append(card);
}

function renderHubQuickPicks() {
  const fixtures = marketEvents.filter((event) =>
    String(event.status).toUpperCase() === 'SCHEDULED' &&
    Array.isArray(event.market_odds) &&
    event.market_odds.some((market) => market.status === 'OPEN' && Number(market.odds) >= 1)
  );
  const leaguePicks = new Map();
  for (const event of fixtures) {
    if (!leaguePicks.has(event.league)) leaguePicks.set(event.league, event);
  }
  elements.hubQuickPicks.replaceChildren();
  if (!leaguePicks.size) {
    elements.hubQuickPicks.append(node('p', 'empty-state',
      'No featured selections right now. Odds appear here when the live sports feed provides fresh prices.'));
    return;
  }
  for (const [league, event] of leaguePicks) {
    const openMarkets = event.market_odds
      .filter((market) => market.status === 'OPEN' && Number(market.odds) >= 1)
      .sort((left, right) => Number(left.odds) - Number(right.odds));
    const favorite = openMarkets[0];
    if (!favorite) continue;
    const card = node('article', 'quick-pick-card');
    card.append(
      node('small', '', league ?? event.sport ?? 'SPORT'),
      node('strong', '', `${event.home_team} vs ${event.away_team}`)
    );
    const pick = node('button', 'quick-pick-button',
      `${favorite.label ?? marketLabel(
        favorite.selection_key,
        favorite.market_key,
        favorite.line,
        favorite.team_key,
        event.home_team,
        event.away_team
      )} · ${formatDecimalOdds(favorite.odds)}`);
    pick.type = 'button';
    pick.disabled = !authToken || favorite.status !== 'OPEN';
    pick.title = authToken ? 'Add this featured price to your bet slip.' : 'Sign in to add a selection.';
    pick.addEventListener('click', () => selectMarket(favorite, event));
    card.append(pick);
    elements.hubQuickPicks.append(card);
  }
}

function renderEventViews() {
  const views = [
    {
      name: 'markets',
      target: elements.marketEvents,
      count: elements.marketsCount,
      empty: elements.marketsEmpty,
      sport: elements.marketsSport,
      league: elements.marketsLeague,
      emptyText: 'No open markets are available for the selected filters.',
      filter: (event) => Array.isArray(event.market_odds) &&
        event.market_odds.some((market) => market.status === 'OPEN')
    },
    {
      name: 'sports',
      target: elements.sportsEvents,
      count: elements.sportsCount,
      empty: elements.sportsEmpty,
      sport: elements.sportsSport,
      league: elements.sportsLeague,
      emptyText: 'No upcoming fixtures are available for the selected filters.',
      filter: (event) => String(event.status).toUpperCase() === 'SCHEDULED'
    },
    {
      name: 'live',
      target: elements.liveEvents,
      count: elements.liveCount,
      empty: elements.liveEmpty,
      sport: elements.liveSport,
      league: elements.liveLeague,
      emptyText: 'No active live events are available for the selected filters.',
      filter: (event) => String(event.status).toUpperCase() === 'LIVE'
    }
  ];

  const catalog = Array.isArray(sportCatalog) ? sportCatalog : [];
  for (const view of views) {
    const viewEvents = marketEvents.filter(view.filter);
    const supportedSports = [...new Set([
      ...catalog.map((entry) => entry.sport),
      ...viewEvents.map((event) => event.sport)
    ].filter((value) => typeof value === 'string' && value.length))].sort();
    setFilterOptions(view.sport, 'All supported sports', supportedSports, view.sport.value);

    const selectedSport = view.sport.value;
    const supportedLeagues = [...new Set([
      ...catalog
        .filter((entry) => !selectedSport || entry.sport === selectedSport)
        .map((entry) => entry.league),
      ...viewEvents
        .filter((event) => !selectedSport || event.sport === selectedSport)
        .map((event) => event.league)
    ].filter((value) => typeof value === 'string' && value.length))].sort();
    setFilterOptions(view.league, 'All available leagues', supportedLeagues, view.league.value);

    const visibleEvents = viewEvents.filter((event) =>
      (!view.sport.value || event.sport === view.sport.value) &&
      (!view.league.value || event.league === view.league.value)
    );
    view.count.textContent = `${visibleEvents.length} ${view.name === 'live' ? 'ACTIVE' : 'EVENTS'}`;
    view.empty.textContent = view.name === 'markets' && !visibleEvents.length
      ? 'No open prices match these filters. Check that ODDS_API_KEY is configured on the API host and that the sports feed has refreshed.'
      : view.emptyText;
    view.empty.hidden = visibleEvents.length > 0;
    view.target.replaceChildren();
    for (const event of visibleEvents) renderEventCard(event, view.target);
  }

  elements.hubLiveCount.textContent = String(
    marketEvents.filter((event) => String(event.status).toUpperCase() === 'LIVE').length
  );
  elements.hubMarketCount.textContent = String(marketEvents.reduce((total, event) =>
    total + (Array.isArray(event.market_odds)
      ? event.market_odds.filter((market) => market.status === 'OPEN').length
      : 0), 0)
  );

  if (selectedMarket && !marketEvents.some((event) =>
    Array.isArray(event.market_odds) && event.market_odds.some((market) => market.market_id === selectedMarket.marketId)
  )) {
    selectedMarket = null;
    elements.selectedMarket.textContent = 'Choose a market to build your slip.';
    elements.footballOdds.textContent = '—';
    if (!elements.footballForm.hidden) selectSlipType('none');
  }
  updateActionState();
}

function renderLeagueCatalog(leagues) {
  elements.leagueCatalog.replaceChildren();
  const catalog = Array.isArray(leagues) ? leagues : [];
  elements.leagueSourceEmpty.hidden = catalog.some((league) =>
    Array.isArray(league.teams) && league.teams.length > 0
  );
  for (const league of catalog) {
    const card = node('article', 'league-card');
    const heading = node('strong', '', league.league_name ?? 'Football league');
    const meta = node('span', '', `${league.season ?? '2026/2027'} · ${league.team_count ?? 0} TEAMS`);
    card.append(heading, meta);
    const teams = Array.isArray(league.teams) ? league.teams : [];
    if (teams.length) {
      const list = node('ul', 'league-team-list');
      for (const team of teams) {
        const row = node('li');
        row.append(node('span', '', team.team_name ?? 'Team'));
        const goalDifference = Number(team.sim_goals_for ?? 0) - Number(team.sim_goals_against ?? 0);
        const stats = `#${team.table_position ?? '—'} · ${team.sim_wins ?? 0}-${team.sim_draws ?? 0}-${team.sim_losses ?? 0} · GD ${goalDifference >= 0 ? '+' : ''}${goalDifference} · ${team.sim_goals_for ?? 0}:${team.sim_goals_against ?? 0} · ${team.sim_points ?? 0} pts`;
        row.append(node('span', '', stats));
        list.append(row);
      }
      card.append(list);
    }
    elements.leagueCatalog.append(card);
  }
}

function updateVirtualFootballAction() {
  const selectionsOpen = selectedVfsMarkets.length > 0 && selectedVfsMarkets.every((selection) => {
    const round = virtualFootballState.rounds.find((entry) => entry.round_id === selection.roundId);
    return round?.status === 'BETTING' &&
      Date.parse(round.betting_closes_at) > Date.now() + serverClockOffset;
  });
  elements.vfsSubmit.disabled = !serviceOnline || !authToken || virtualFootballRequesting ||
    !selectionsOpen ||
    Number(elements.vfsStake.value) <= 0;
}

function countdownText(value) {
  const remaining = Math.max(0, Math.ceil((Date.parse(value) - (Date.now() + serverClockOffset)) / 1000));
  const minutes = String(Math.floor(remaining / 60)).padStart(2, '0');
  const seconds = String(remaining % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function selectVfsMarket(round, market) {
  if (!authToken) {
    showMessage(elements.vfsWagerMessage, 'Sign in with a verified account to select a VFS outcome.', 'error');
    return;
  }
  const nextSelection = {
    roundId: round.round_id,
    marketId: market.market_id,
    selection: market.selection_key,
    odds: market.odds,
    label: `${round.home_team} vs ${round.away_team} · ${market.label ?? marketLabel(
      market.selection_key,
      market.market_key,
      market.line,
      market.team_key,
      round.home_team,
      round.away_team
    )}`
  };
  const existingIndex = selectedVfsMarkets.findIndex((selection) =>
    selection.roundId === round.round_id
  );
  if (existingIndex >= 0 && selectedVfsMarkets[existingIndex]?.marketId === market.market_id) {
    selectedVfsMarkets.splice(existingIndex, 1);
  } else {
    if (selectedVfsMarkets.length >= 10 && existingIndex < 0) {
      showMessage(elements.vfsWagerMessage, 'An accumulator can contain up to 10 matches.', 'error');
      return;
    }
    const candidateSelections = selectedVfsMarkets.filter((selection) =>
      selection.roundId !== round.round_id
    );
    const candidateOdds = candidateSelections.reduce((product, selection) =>
      product * Number(selection.odds), Number(market.odds));
    if (candidateOdds > 10_000) {
      showMessage(elements.vfsWagerMessage, 'Combined accumulator odds cannot exceed 10,000.00x.', 'error');
      return;
    }
    if (existingIndex >= 0) selectedVfsMarkets.splice(existingIndex, 1);
    selectedVfsMarkets.push(nextSelection);
  }
  selectedMarket = null;
  renderVfsAccumulatorSelections();
  if (selectedVfsMarkets.length) selectSlipType('vfs');
  else selectSlipType('none');
  showMessage(elements.vfsWagerMessage, selectedVfsMarkets.length > 1
    ? 'Accumulator selections added. Enter one stake for the combined ticket.'
    : selectedVfsMarkets.length === 1
      ? 'Enter a stake to place this single-match wager.'
      : 'Selection removed from your bet slip.');
  updatePotentialReturns();
  updateActionState();
}

function renderVfsAccumulatorSelections() {
  elements.vfsSelectedMarket.replaceChildren(
    node('strong', '', selectedVfsMarkets.length > 1
      ? `VFS ACCUMULATOR · ${selectedVfsMarkets.length} LEGS`
      : selectedVfsMarkets[0]?.label ?? 'Choose a VFS outcome during the betting countdown.')
  );
  for (const [index, selection] of selectedVfsMarkets.entries()) {
    const row = node('span', 'vfs-selection-row', selection.label);
    const remove = node('button', 'vfs-selection-remove', 'Remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Remove selection ${selection.label}`);
    remove.addEventListener('click', () => {
      selectedVfsMarkets.splice(index, 1);
      renderVfsAccumulatorSelections();
      if (selectedVfsMarkets.length) selectSlipType('vfs');
      else selectSlipType('none');
      updatePotentialReturns();
      updateActionState();
    });
    row.append(remove);
    elements.vfsSelectedMarket.append(row);
  }
  const combinedOdds = selectedVfsMarkets.reduce((product, selection) =>
    product * Number(selection.odds), 1);
  elements.vfsOdds.textContent = selectedVfsMarkets.length
    ? formatMultiplier(combinedOdds)
    : '—';
}

function renderVfsRoundCard(round) {
  const card = node('article', 'event-card vfs-round-card');
  card.dataset.roundId = round.round_id;
  const status = String(round.status).toUpperCase();
  const bettingOpen = status === 'BETTING' &&
    Date.parse(round.betting_closes_at) > Date.now() + serverClockOffset;
  const topline = node('div', 'event-topline');
  topline.append(
    node('span', '', round.league_name ?? round.league_code),
    node('span', '', status === 'BETTING'
      ? `BETTING CLOSES IN ${countdownText(round.betting_closes_at)}`
      : status === 'RUNNING' ? 'MATCH IN PROGRESS' : `SETTLED · ${formatWhen(round.settled_at)}`)
  );
  const teams = node('div', 'event-teams');
  const score = status === 'SETTLED'
    ? `${round.home_goals} — ${round.away_goals}`
    : 'VS';
  teams.append(
    node('strong', '', round.home_team),
    node('span', 'event-score', score),
    node('strong', '', round.away_team)
  );
  card.append(topline, teams);
  if (status === 'BETTING') {
    const options = node('div', 'market-options vfs-market-options');
    const markets = Array.isArray(round.markets) ? round.markets : [];
    for (const market of markets) {
      const option = node('button', 'market-option',
        `${market.label ?? marketLabel(
          market.selection_key,
          market.market_key,
          market.line,
          market.team_key,
          round.home_team,
          round.away_team
        )} · ${formatMultiplier(market.odds)}`);
      option.type = 'button';
      option.disabled = !authToken || !bettingOpen || market.status !== 'OPEN';
      option.setAttribute('aria-pressed', String(
        selectedVfsMarkets.some((selection) =>
          selection.roundId === round.round_id && selection.marketId === market.market_id
        )
      ));
      if (!authToken) option.title = 'Sign in with a verified account to select a VFS outcome.';
      else if (!bettingOpen) option.title = 'The betting window has closed.';
      option.addEventListener('click', () => selectVfsMarket(round, market));
      options.append(option);
    }
    const marketDetails = node('details', 'event-market-details');
    marketDetails.dataset.roundId = round.round_id;
    marketDetails.open = expandedVfsRoundIds.has(round.round_id);
    marketDetails.addEventListener('toggle', () => {
      if (marketDetails.open) expandedVfsRoundIds.add(round.round_id);
      else expandedVfsRoundIds.delete(round.round_id);
    });
    marketDetails.append(node('summary', '',
      `Select an outcome · ${markets.length} markets · ${bettingOpen ? 'betting open' : 'closed'}`));
    if (markets.length) {
      marketDetails.append(options);
    } else {
      marketDetails.append(node('p', 'market-unavailable', 'Markets are being prepared for this match.'));
    }
    card.append(marketDetails);
  }
  return card;
}

function renderVirtualFootballState(payload) {
  const leagues = Array.isArray(payload.leagues) ? payload.leagues : [];
  const matches = Array.isArray(payload.matches) ? payload.matches : [];
  const rounds = Array.isArray(payload.rounds) ? payload.rounds : [];
  virtualFootballState = { leagues, matches, rounds };
  if (Number.isFinite(payload.server_epoch_ms)) serverClockOffset = payload.server_epoch_ms - Date.now();

  const previousLeague = selectedVirtualLeague;
  elements.vfsLeague.replaceChildren();
  const allLeaguesOption = node('option', '', 'All leagues');
  allLeaguesOption.value = '';
  elements.vfsLeague.append(allLeaguesOption);
  for (const league of leagues) {
    const option = node('option', '', league.league_name);
    option.value = league.league_code;
    elements.vfsLeague.append(option);
  }
  selectedVirtualLeague = !previousLeague || leagues.some((league) =>
    league.league_code === previousLeague
  ) ? previousLeague : leagues[0]?.league_code ?? '';
  elements.vfsLeague.value = selectedVirtualLeague;

  const selectedLeague = leagues.find((league) => league.league_code === selectedVirtualLeague);
  const selectedRounds = selectedVirtualLeague
    ? rounds.filter((round) => round.league_code === selectedVirtualLeague)
    : rounds;
  activeVfsRound = selectedRounds[0] ?? null;
  if (selectedVfsRoundExpired()) {
    selectedVfsMarkets = [];
    renderVfsAccumulatorSelections();
    if (!elements.vfsForm.hidden) selectSlipType('none');
  }
  showMessage(
    elements.vfsMessage,
    authToken
      ? 'Verified account · wagers close when the server countdown reaches zero.'
      : 'Preview mode · view scheduled rounds and results; sign in to wager.'
  );
  renderLeagueCatalog(selectedLeague ? [selectedLeague] : leagues);
  const bettingCount = selectedRounds.filter((round) => round.status === 'BETTING').length;
  const runningCount = selectedRounds.filter((round) => round.status === 'RUNNING').length;
  elements.vfsCount.textContent = selectedRounds.length
    ? `${selectedRounds.length} FIXTURES · ${bettingCount ? 'BETTING' : `${runningCount} LIVE`}`
    : 'WAITING FOR SCHEDULE';
  elements.hubVfsStatus.textContent = activeVfsRound?.status ?? 'WAITING';
  elements.vfsEvents.replaceChildren();
  elements.vfsEmpty.hidden = selectedRounds.length > 0;
  elements.vfsEmpty.textContent = leagues.length
    ? 'Waiting for the server to schedule the next matchday for this league.'
    : 'Virtual football database tables are not available.';
  for (const round of selectedRounds) elements.vfsEvents.append(renderVfsRoundCard(round));

  elements.practiceMatch.hidden = !activeVfsRound;
  if (activeVfsRound) {
    elements.practiceHomeName.textContent = activeVfsRound.home_team;
    elements.practiceAwayName.textContent = activeVfsRound.away_team;
    elements.practiceStatus.textContent = activeVfsRound.status;
    if (activeVfsRound.status === 'BETTING') {
      elements.practiceScore.textContent = '— — —';
      elements.practiceMinute.textContent = countdownText(activeVfsRound.betting_closes_at);
      elements.practicePossession.textContent = 'BETTING CLOSES IN · MIN:SEC';
    } else if (activeVfsRound.status === 'RUNNING') {
      const elapsed = Math.max(0, Date.now() + serverClockOffset - Date.parse(activeVfsRound.started_at));
      const simulatedMinute = Math.min(89, Math.floor(elapsed / vfsMatchDurationMs * 90));
      elements.practiceScore.textContent = '— — —';
      elements.practiceMinute.textContent = `${simulatedMinute}′`;
      elements.practicePossession.textContent = 'SIMULATION RUNNING · SETTLEMENT PENDING';
    } else {
      elements.practiceScore.textContent = `${activeVfsRound.home_goals} — ${activeVfsRound.away_goals}`;
      elements.practiceMinute.textContent = 'FT';
      elements.practicePossession.textContent = `SETTLED ${formatWhen(activeVfsRound.settled_at)}`;
    }
  } else {
    elements.practiceHomeName.textContent = '—';
    elements.practiceAwayName.textContent = '—';
    elements.practiceScore.textContent = '— — —';
    elements.practiceStatus.textContent = 'WAITING';
    elements.practiceMinute.textContent = '—';
    elements.practicePossession.textContent = 'SERVER ROUND STATUS';
  }
  elements.practicePitch.hidden = vfsDisplayMode !== 'watch';
  updateVirtualFootballAction();
}

function selectedVfsRoundExpired() {
  return selectedVfsMarkets.some((selection) => {
    const round = virtualFootballState.rounds.find((entry) =>
      entry.round_id === selection.roundId
    );
    return !round || round.status !== 'BETTING' ||
      Date.parse(round.betting_closes_at) <= Date.now() + serverClockOffset;
  });
}

async function refreshVirtualFootballState() {
  if (virtualFootballPolling) return;
  virtualFootballPolling = true;
  try {
    const payload = await request('/api/vfs/state');
    if (!Array.isArray(payload.leagues) || !Array.isArray(payload.rounds)) {
      throw new Error('The virtual football service returned an invalid response.');
    }
    renderVirtualFootballState(payload);
  } catch (error) {
    console.error('[CLIENT] Virtual football data refresh failed.', error);
    virtualFootballState = { leagues: [], matches: [], rounds: [] };
    selectedVirtualLeague = '';
    activeVfsRound = null;
    selectedVfsMarkets = [];
    renderVfsAccumulatorSelections();
    elements.hubVfsStatus.textContent = 'UNAVAILABLE';
    elements.vfsCount.textContent = 'DATA UNAVAILABLE';
    elements.vfsEmpty.hidden = false;
    elements.vfsEmpty.textContent = 'Virtual football database data is temporarily unavailable.';
    showMessage(elements.vfsMessage, 'Virtual football database is unavailable; simulation is disabled.', 'error');
    elements.vfsEvents.replaceChildren();
    elements.vfsLeague.replaceChildren();
    renderLeagueCatalog([]);
    elements.leagueSourceEmpty.hidden = false;
    elements.practiceMatch.hidden = true;
    updateVirtualFootballAction();
  } finally {
    virtualFootballPolling = false;
  }
}

function renderPracticeMatch(timestamp) {
  if (activeVfsRound?.status !== 'RUNNING' || vfsDisplayMode !== 'watch') return;
  const visualTime = vfsFastView ? timestamp * 2.5 : timestamp;
  const possession = Math.floor(visualTime / 60_000) % 2 === 0;

  for (const [index, player] of practicePlayers.entries()) {
    const baseX = Number(player.dataset.x);
    const baseY = Number(player.dataset.y);
    const teamDirection = player.classList.contains('home-player') ? 1 : -1;
    const phase = visualTime / 1_500 + index * 1.7;
    const attack = possession ? teamDirection : -teamDirection;
    const x = baseX + Math.sin(phase) * 16 + attack * 12;
    const y = baseY + Math.cos(phase * 0.72) * 11;
    player.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
  }

  const ballX = 400 + Math.sin(visualTime / 2_500) * 245 + (possession ? 35 : -35);
  const ballY = 210 + Math.cos(visualTime / 1_650) * 118;
  elements.practiceBall.setAttribute('cx', ballX.toFixed(1));
  elements.practiceBall.setAttribute('cy', ballY.toFixed(1));
}

function renderBalances(account) {
  const promo = money(account?.promo_balance);
  const withdrawable = money(account?.withdrawable_balance);
  const hasVerifiedAccount = Boolean(authToken);
  availableBalance = account
    ? Number(account.promo_balance ?? 0) + Number(account.withdrawable_balance ?? 0)
    : 0;
  withdrawableBalance = account ? Number(account.withdrawable_balance ?? 0) : 0;
  elements.headerPromoSummary.hidden = hasVerifiedAccount;
  elements.navPromo.hidden = hasVerifiedAccount;
  elements.hubGrant.hidden = hasVerifiedAccount;
  elements.headerPromo.textContent = hasVerifiedAccount ? promo : '$1,000.00';
  elements.headerPromoLabel.textContent = account ? 'PROMO BALANCE' : 'PREVIEW GRANT';
  elements.headerWithdrawable.textContent = account ? money(availableBalance.toFixed(4)) : 'SIGN IN';
  elements.accountPromo.textContent = promo;
  elements.accountWithdrawable.textContent = withdrawable;
  updatePotentialReturns();
  updateActionState();
}

function formatWhen(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : `${date.toLocaleString('en-US', {
    timeZone: 'UTC', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
  })} UTC`;
}

function wagerTitle(wager) {
  if (wager.wager_type === 'AVIATOR') return 'Aviator Flight';
  if (wager.wager_type === 'ACCUMULATOR') return 'VFS Accumulator';
  const teams = [wager.home_team, wager.away_team].filter(Boolean).join(' vs ');
  return teams || (wager.wager_type === 'VFS' ? 'Virtual football' : 'Sports market');
}

function isCashoutAvailable(wager) {
  if (wager.wager_type === 'AVIATOR') {
    return wager.status === 'OPEN' && currentRound?.status === 'RUNNING' && !wager.auto_cashout;
  }
  return wager.wager_type === 'FOOTBALL' && wager.status === 'OPEN' &&
    Number(wager.cashout_offer) > 0;
}

function createCashoutButton(wager) {
  const amount = wager.wager_type === 'FOOTBALL' ? ` · ${money(wager.cashout_offer)}` : '';
  const button = node('button', 'cashout-button', `Cash out${amount}`);
  button.type = 'button';
  button.disabled = !authToken || !isCashoutAvailable(wager);
  button.setAttribute('aria-label', `Cash out wager ${wager.wager_id}`);
  button.addEventListener('click', () => void cashoutWager(wager));
  return button;
}

function renderWagerHistory() {
  for (const [type, target] of [
    ['AVIATOR', elements.aviatorBetHistory],
    ['FOOTBALL', elements.sportsBetHistory],
    ['VFS', elements.vfsBetHistory]
  ]) {
    target.replaceChildren();
    if (!authToken) {
      target.append(node('p', 'history-empty', 'Sign in to see your wagers.'));
      continue;
    }
    const wagers = wagerHistory[type];
    if (!wagers.length) {
      target.append(node('p', 'history-empty', 'No wagers yet. Placed tickets appear here.'));
      continue;
    }
    for (const wager of wagers) {
    const title = wagerTitle(wager);
    const selection = wager.selection_label ?? marketLabel(wager.selection_key);
    const multiplier = wager.settled_multiplier ?? wager.auto_cashout ?? wager.odds;
    const status = String(wager.status ?? 'OPEN').replaceAll('_', ' ');
    const card = node('article', 'module-wager-card');
    const top = node('div', 'module-wager-top');
    top.append(node('span', '', wager.wager_type), node('span', '', status));
    const detail = node('div', 'module-wager-detail');
    detail.append(node('strong', '', title));
    detail.append(node('span', '', selection));
    detail.append(node('small', '', `${wager.wager_id.slice(0, 8)} · ${formatWhen(wager.placed_at)}`));
    const stats = node('div', 'module-wager-stats');
    stats.append(node('span', '', `STAKE ${money(wager.stake)}`));
    stats.append(node('span', '', wager.status === 'OPEN'
      ? `ODDS ${multiplier ? formatMultiplier(multiplier) : 'PENDING'}`
      : `RETURN ${money(wager.payout)}`));
    card.append(top, detail, stats);
    if (isCashoutAvailable(wager)) {
      const actions = node('div', 'module-wager-actions');
      actions.append(createCashoutButton(wager));
      card.append(actions);
    }
    target.append(card);
    }
  }
}

async function refreshWagerHistory(type) {
  const target = {
    AVIATOR: elements.aviatorBetHistory,
    FOOTBALL: elements.sportsBetHistory,
    VFS: elements.vfsBetHistory
  }[type];
  if (!authToken) {
    wagerHistory[type] = [];
    renderWagerHistory();
    return;
  }
  try {
    const payload = await request(`/api/wagers/me?type=${encodeURIComponent(type)}`);
    wagerHistory[type] = Array.isArray(payload.wagers) ? payload.wagers : [];
    renderWagerHistory();
  } catch (error) {
    console.error('[CLIENT] Wager history refresh failed.', error);
    target.replaceChildren(node('p', 'history-empty', 'Wager history could not be loaded. Please refresh.'));
  }
}

function activeHistoryType() {
  if (activeView === 'aviator') return 'AVIATOR';
  if (activeView === 'vfs') return 'VFS';
  if (['markets', 'sports', 'live'].includes(activeView)) return 'FOOTBALL';
  return null;
}

function refreshVisibleWagerHistory() {
  const type = activeHistoryType();
  if (type) void refreshWagerHistory(type);
}

function signedMoney(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount === 0) return '$0.00';
  return `${amount > 0 ? '+' : '−'}${money(Math.abs(amount).toFixed(4))}`;
}

function renderLedgerHistory() {
  elements.ledgerHistory.replaceChildren();
  if (!authToken) {
    const row = node('tr');
    const message = node('td', 'history-empty', 'Sign in to see ledger activity.');
    message.colSpan = 5;
    row.append(message);
    elements.ledgerHistory.append(row);
    return;
  }
  if (!ledgerEntries.length) {
    const row = node('tr');
    const message = node('td', 'history-empty', 'No account activity recorded yet.');
    message.colSpan = 5;
    row.append(message);
    elements.ledgerHistory.append(row);
    return;
  }
  for (const entry of ledgerEntries) {
    const label = String(entry.entry_type ?? 'ACCOUNT_ACTIVITY').replaceAll('_', ' ');
    const reference = entry.withdrawal_id
      ? `${entry.withdrawal_id.slice(0, 8)} · ${String(entry.withdrawal_status).replaceAll('_', ' ')}`
      : entry.wager_id
        ? `${entry.wager_id.slice(0, 8)} · ${String(entry.wager_status ?? 'RECORDED').replaceAll('_', ' ')}`
        : '—';
    const row = node('tr');
    row.append(
      node('td', '', label),
      node('td', '', signedMoney(entry.promo_delta)),
      node('td', '', signedMoney(entry.withdrawable_delta)),
      node('td', '', reference),
      node('td', '', formatWhen(entry.created_at))
    );
    elements.ledgerHistory.append(row);
  }
}

async function refreshLedger() {
  if (!authToken) {
    ledgerEntries = [];
    renderLedgerHistory();
    return;
  }
  try {
    const payload = await request('/api/wallet/ledger/me');
    ledgerEntries = Array.isArray(payload.entries) ? payload.entries : [];
    renderLedgerHistory();
  } catch (error) {
    console.error('[CLIENT] Account ledger refresh failed.', error);
    elements.ledgerHistory.replaceChildren();
    const row = node('tr');
    const message = node('td', 'history-empty', 'Account activity could not be loaded. Please refresh.');
    message.colSpan = 5;
    row.append(message);
    elements.ledgerHistory.append(row);
  }
}

async function refreshAccountProfile(force = false) {
  const uid = auth?.currentUser?.uid ?? null;
  if (!authToken || !uid) {
    accountLoadedUid = null;
    accountProfile = null;
    kycStatus = 'NOT_SUBMITTED';
    elements.profileEmail.value = '';
    elements.profileSaveStatus.textContent = 'Sign in to create your account.';
    elements.kycStatus.textContent = 'NOT SUBMITTED';
    elements.kycAdminTools.hidden = true;
    updateActionState();
    return;
  }
  if (!force && accountLoadedUid === uid) return;
  try {
    const payload = await request('/api/account/me');
    accountProfile = payload.profile ? { ...payload.profile, uid } : null;
    accountLoadedUid = uid;
    kycStatus = payload.kycStatus ?? 'NOT_SUBMITTED';
    elements.profileFirstName.value = payload.profile?.firstName ?? '';
    elements.profileLastName.value = payload.profile?.lastName ?? '';
    elements.profileEmail.value = payload.profile?.email ?? auth.currentUser?.email ?? '';
    elements.profileCountry.value = payload.profile?.countryCode ?? '';
    elements.kycCountry.value = payload.kycCountryCode ?? payload.profile?.countryCode ?? '';
    elements.profileSaveStatus.textContent = accountProfile
      ? 'Profile saved.'
      : 'Save your profile to continue.';
    elements.kycStatus.textContent = String(kycStatus).replaceAll('_', ' ');
    elements.kycMessage.textContent = kycStatus === 'APPROVED'
      ? 'Identity verification approved. Withdrawals are enabled when funds are available.'
      : kycStatus === 'PENDING'
        ? 'Your ID is awaiting manual review. Withdrawals stay locked until approval.'
        : payload.kycReviewNote
          ? `Previous submission was rejected: ${payload.kycReviewNote}`
          : accountProfile
            ? 'Submit a government-issued ID for manual review before requesting withdrawals.'
            : 'Save your profile before submitting identity verification.';
    elements.kycAdminTools.hidden = !payload.isAdmin;
    updateActionState();
    if (payload.isAdmin) await loadKycQueue();
  } catch (error) {
    console.error('[CLIENT] Account profile refresh failed.', error);
    elements.profileSaveStatus.textContent = 'Profile could not be loaded.';
    showMessage(elements.accountMessage, error.message || 'Account profile could not be loaded.', 'error');
  }
}

async function uploadKycDocument(file, countryCode, documentType) {
  if (!authToken) throw new Error('Sign in before submitting identity verification.');
  const response = await fetch(`${apiBaseUrl}/api/account/kyc/document`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${authToken}`,
      'Content-Type': file.type,
      'X-KYC-Country': countryCode,
      'X-KYC-Document-Type': documentType
    },
    body: file,
    cache: 'no-store'
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(typeof payload?.error === 'string'
      ? payload.error
      : 'Identity document could not be submitted.');
  }
  return payload;
}

async function downloadKycDocument(submissionId) {
  const response = await fetch(`${apiBaseUrl}/api/admin/kyc/${encodeURIComponent(submissionId)}/document`, {
    headers: { Authorization: `Bearer ${authToken}` },
    cache: 'no-store'
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(typeof payload?.error === 'string' ? payload.error : 'Identity document could not be downloaded.');
  }
  const url = URL.createObjectURL(await response.blob());
  const link = node('a');
  link.href = url;
  link.download = 'identity-document';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function renderKycQueue(submissions) {
  elements.kycAdminQueue.replaceChildren();
  if (!submissions.length) {
    elements.kycAdminQueue.append(node('p', 'history-empty', 'No identity submissions are awaiting review.'));
    return;
  }
  for (const submission of submissions) {
    const card = node('article', 'module-wager-card');
    const title = `${submission.firstName ?? ''} ${submission.lastName ?? ''}`.trim() || 'Account holder';
    card.append(node('strong', '', title));
    card.append(node('small', '', `${submission.email ?? 'No email'} · ${submission.countryCode} · ${submission.documentType} · ${formatWhen(submission.submittedAt)}`));
    card.append(node('small', '', `Document SHA-256: ${submission.documentSha256}`));
    const actions = node('div', 'module-wager-actions');
    const download = node('button', 'button button-outline', 'Download ID');
    download.type = 'button';
    download.addEventListener('click', async () => {
      try {
        await downloadKycDocument(submission.submissionId);
      } catch (error) {
        showMessage(elements.accountMessage, error.message || 'Identity document could not be downloaded.', 'error');
      }
    });
    const note = node('input');
    note.type = 'text';
    note.maxLength = 500;
    note.placeholder = 'Optional review note';
    const approve = node('button', 'button button-primary', 'Approve');
    approve.type = 'button';
    const reject = node('button', 'button button-outline', 'Reject');
    reject.type = 'button';
    for (const [button, status] of [[approve, 'APPROVED'], [reject, 'REJECTED']]) {
      button.addEventListener('click', async () => {
        try {
          await request(`/api/admin/kyc/${encodeURIComponent(submission.submissionId)}/review`, {
            method: 'POST',
            body: { status, reviewNote: note.value.trim() || undefined }
          });
          await Promise.all([loadKycQueue(), refreshAccountProfile(true)]);
        } catch (error) {
          showMessage(elements.accountMessage, error.message || 'Identity review could not be saved.', 'error');
        }
      });
    }
    actions.append(download, note, approve, reject);
    card.append(actions);
    elements.kycAdminQueue.append(card);
  }
}

async function loadKycQueue() {
  if (!authToken || elements.kycAdminTools.hidden) return;
  try {
    const payload = await request('/api/admin/kyc/pending');
    renderKycQueue(Array.isArray(payload.submissions) ? payload.submissions : []);
  } catch (error) {
    console.error('[CLIENT] KYC review queue failed.', error);
    elements.kycAdminQueue.replaceChildren(
      node('p', 'history-empty', error.message || 'Review queue could not be loaded.')
    );
  }
}

function updatePotentialReturns() {
  const footballStake = Number(elements.footballStake.value);
  const footballOdds = Number(selectedMarket?.odds);
  const footballReturn = footballStake > 0 && footballOdds >= 1 ? footballStake * footballOdds : 0;
  elements.footballReturn.textContent = money(footballReturn.toFixed(4));

  const vfsStake = Number(elements.vfsStake.value);
  const vfsOdds = selectedVfsMarkets.reduce((product, selection) =>
    product * Number(selection.odds), selectedVfsMarkets.length ? 1 : 0);
  const vfsReturn = vfsStake > 0 && vfsOdds >= 1 ? vfsStake * vfsOdds : 0;
  elements.vfsOdds.textContent = selectedVfsMarkets.length
    ? formatMultiplier(vfsOdds)
    : '—';
  elements.vfsReturn.textContent = money(vfsReturn.toFixed(4));

  const aviatorStake = Number(elements.aviatorStake.value);
  const autoTarget = Number(elements.autoCashout.value);
  const liveMultiplier = Number(currentRound?.multiplier);
  const aviatorMultiplier = autoTarget >= 1 ? autoTarget : liveMultiplier >= 1 ? liveMultiplier : 0;
  elements.aviatorSlipOdds.textContent = liveMultiplier >= 1 && currentRound?.status === 'RUNNING'
    ? formatMultiplier(liveMultiplier)
    : autoTarget >= 1 ? `${autoTarget.toFixed(2)}x TARGET` : '—';
  elements.aviatorReturn.textContent = aviatorStake > 0 && aviatorMultiplier >= 1
    ? money((aviatorStake * aviatorMultiplier).toFixed(4))
    : '$0.00';
}

function updateClock() {
  const text = new Date(Date.now() + serverClockOffset).toLocaleTimeString('en-GB', {
    timeZone: 'UTC', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  });
  elements.serverClock.textContent = text;
  elements.railClock.textContent = text;
  if (currentRound?.status === 'BETTING' && currentRound.bettingClosesAt) {
    const remaining = Date.parse(currentRound.bettingClosesAt) - (Date.now() + serverClockOffset);
    const countdown = countdownText(currentRound.bettingClosesAt);
    elements.bettingWindow.textContent = remaining > 0
      ? `NEXT FLIGHT IN ${countdown}`
      : 'FLIGHT STARTING…';
    elements.flightMessage.textContent = remaining > 0
      ? `Next flight in ${countdown}.`
      : 'Flight starting…';
    updateActionState();
  }
}

function setActiveView(view, selectedLink = null) {
  activeView = view;
  for (const section of document.querySelectorAll('[data-view-membership]')) {
    const memberships = section.dataset.viewMembership.split(/\s+/);
    section.hidden = !memberships.includes(activeView);
  }
  elements.rightRail.hidden = !['markets', 'sports', 'live', 'vfs'].includes(activeView);
  if (activeView === 'aviator') {
    if (selectedSlipType !== 'aviator') preAviatorSlipType = selectedSlipType;
    selectSlipType('aviator');
  } else if (selectedSlipType === 'aviator') {
    selectSlipType(preAviatorSlipType);
  }
  for (const link of document.querySelectorAll('.nav-link')) {
    const isSelected = selectedLink
      ? link === selectedLink
      : link.dataset.view === (activeView === 'aviator' ? 'arena' : activeView);
    link.classList.toggle('active', isSelected);
    if (isSelected) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (['markets', 'sports', 'live'].includes(activeView)) renderEventViews();
  if (activeView === 'vfs') void refreshVirtualFootballState();
  if (activeView === 'account') void refreshAccountProfile(true);
  else refreshVisibleWagerHistory();
}

function playWagerFx() {
  if (!audioEnabled || !fxContext) return;
  const oscillator = fxContext.createOscillator();
  const gain = fxContext.createGain();
  oscillator.type = 'sine';
  oscillator.frequency.value = 660;
  gain.gain.setValueAtTime(0.06, fxContext.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, fxContext.currentTime + 0.12);
  oscillator.connect(gain);
  gain.connect(fxContext.destination);
  oscillator.start();
  oscillator.stop(fxContext.currentTime + 0.12);
}

async function cashoutWager(wager) {
  if (!authToken || !isCashoutAvailable(wager)) return;
  try {
    const result = await request(
      wager.wager_type === 'FOOTBALL' ? '/api/cashout/football' : '/api/cashout/aviator',
      {
      method: 'POST',
      body: { wagerId: wager.wager_id }
      }
    );
    const message = wager.wager_type === 'FOOTBALL'
      ? `Sports wager cashed out for ${money(result.payout)}.`
      : `Cashed out at ${formatMultiplier(result.multiplier)}.`;
    showMessage(elements.aviatorMessage, message, 'success');
    showMessage(elements.accountMessage, message, 'success');
    playWagerFx();
    await refreshState();
  } catch (error) {
    showMessage(elements.aviatorMessage, error.message || 'Cash-out could not be completed.', 'error');
    showMessage(elements.accountMessage, error.message || 'Cash-out could not be completed.', 'error');
    await refreshState();
  }
}

function renderState(payload) {
  marketEvents = Array.isArray(payload.events) ? payload.events : [];
  sportCatalog = Array.isArray(payload.sport_catalog) ? payload.sport_catalog : [];
  renderEventViews();
  renderFlight(payload.aviator_round);
  renderCrashHistory(payload.aviator_crash_history);
  activeAviatorWager = Array.isArray(payload.aviator_wagers)
    ? payload.aviator_wagers.find((wager) => wager.status === 'OPEN') ?? null
    : null;
  renderBalances(payload.account);
  if (Number.isFinite(payload.server_epoch_ms)) serverClockOffset = payload.server_epoch_ms - Date.now();
  serviceOnline = true;
  elements.marketAccessMessage.hidden = Boolean(authToken);
  elements.profileStatus.textContent = auth?.currentUser?.email ?? (authToken ? 'Verified account' : 'Guest');
  if (authToken && payload.account) {
    showMessage(elements.accountMessage, 'Account balances updated.');
  } else if (!authToken) {
    showMessage(elements.accountMessage, 'Sign in to view your account.');
  }
  updateActionState();
  updatePotentialReturns();
  renderWagerHistory();
}

function updateActionState() {
  const signedIn = Boolean(authToken);
  elements.footballSubmit.disabled = !serviceOnline || !signedIn || !selectedMarket ||
    Number(elements.footballStake.value) <= 0;
  const roundStatus = currentRound?.status;
  const aviatorBettingOpen = roundStatus === 'BETTING' && currentRound?.bettingClosesAt &&
    Date.parse(currentRound.bettingClosesAt) > Date.now() + serverClockOffset;
  elements.aviatorSubmit.disabled = !serviceOnline || !signedIn || !aviatorBettingOpen ||
    Number(elements.aviatorStake.value) <= 0 ||
    (aviatorCashoutMode === 'auto' && Number(elements.autoCashout.value) < 1);
  elements.aviatorCashout.disabled = !serviceOnline || !signedIn || roundStatus !== 'RUNNING' ||
    !activeAviatorWager || Boolean(activeAviatorWager.auto_cashout_x10000);
  elements.withdrawalSubmit.disabled = !serviceOnline || !signedIn ||
    kycStatus !== 'APPROVED' || withdrawableBalance < 100;
  elements.profileSave.disabled = !serviceOnline || !signedIn;
  elements.kycSubmit.disabled = !serviceOnline || !signedIn ||
    !accountProfile || !['NOT_SUBMITTED', 'REJECTED'].includes(kycStatus);
  updateVirtualFootballAction();
  updatePotentialReturns();
}

async function refreshState() {
  if (polling) return;
  polling = true;
  try {
    renderState(await request('/api/state'));
    await Promise.all([refreshAccountProfile(), refreshLedger()]);
    refreshVisibleWagerHistory();
  } catch (error) {
    console.error('[CLIENT] State refresh failed.', error);
    serviceOnline = false;
    elements.marketAccessMessage.hidden = false;
    elements.marketAccessMessage.textContent = 'LIVE SERVICE UNAVAILABLE · Wagering is locked until the server reconnects.';
    showMessage(elements.accountMessage, 'Live data is temporarily unavailable.');
    marketEvents = [];
    sportCatalog = [];
    renderEventViews();
    renderFlight(null);
    renderBalances(null);
    renderWagerHistory();
    ledgerEntries = [];
    renderLedgerHistory();
    elements.profileStatus.textContent = authToken ? 'Account unavailable' : 'Guest';
  } finally {
    polling = false;
  }
}

function connectRoundSocket() {
  if (!config.wsUrl) return;
  let reconnectDelay = 1000;
  const connect = () => {
    const socket = new WebSocket(config.wsUrl);
    socket.addEventListener('open', () => { reconnectDelay = 1000; });
    socket.addEventListener('message', (message) => {
      try {
        const payload = JSON.parse(message.data);
        if (payload.type === 'aviator.round') {
          renderFlight(payload.round);
          updatePotentialReturns();
          renderWagerHistory();
        }
      } catch (error) {
        console.error('[CLIENT] Invalid Aviator update received.', error);
      }
    });
    socket.addEventListener('close', () => {
      window.setTimeout(connect, reconnectDelay);
      reconnectDelay = Math.min(reconnectDelay * 2, 15_000);
    });
    socket.addEventListener('error', () => socket.close());
  };
  connect();
}

function setIdempotencyKey() {
  if (!globalThis.crypto?.randomUUID) throw new Error('Secure requests are unavailable in this browser.');
  return globalThis.crypto.randomUUID();
}

elements.footballForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!selectedMarket || !authToken) return;
  try {
    const result = await request('/api/wager/football', {
      method: 'POST',
      body: { marketId: selectedMarket.marketId, stake: elements.footballStake.value },
      idempotencyKey: setIdempotencyKey()
    });
    showMessage(elements.footballMessage, `Wager ${result.wager.wagerId} placed.`, 'success');
    await refreshState();
  } catch (error) {
    showMessage(elements.footballMessage, error.message || 'Wager could not be placed.', 'error');
  }
});

elements.vfsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!authToken || !selectedVfsMarkets.length || selectedVfsRoundExpired()) return;
  virtualFootballRequesting = true;
  updateActionState();
  try {
    const isAccumulator = selectedVfsMarkets.length > 1;
    const wagerRequest = isAccumulator
      ? {
          path: '/api/wager/vfs/accumulator',
          body: {
            selections: selectedVfsMarkets.map(({ roundId, marketId }) => ({ roundId, marketId })),
            stake: elements.vfsStake.value
          }
        }
      : {
          path: '/api/wager/vfs',
          body: {
            roundId: selectedVfsMarkets[0].roundId,
            marketId: selectedVfsMarkets[0].marketId,
            stake: elements.vfsStake.value
          }
        };
    const result = await request(wagerRequest.path, {
      method: 'POST',
      body: wagerRequest.body,
      idempotencyKey: setIdempotencyKey()
    });
    showMessage(elements.vfsWagerMessage,
      `${isAccumulator ? 'VFS accumulator' : 'VFS wager'} ${result.wager.wagerId} placed.`,
      'success');
    await Promise.all([refreshState(), refreshVirtualFootballState()]);
  } catch (error) {
    showMessage(elements.vfsWagerMessage, error.message || 'VFS wager could not be placed.', 'error');
  } finally {
    virtualFootballRequesting = false;
    updateActionState();
  }
});

elements.aviatorForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!authToken || currentRound?.status !== 'BETTING') return;
  if (aviatorCashoutMode === 'auto' && !elements.autoCashout.value.trim()) {
    showMessage(elements.aviatorMessage, 'Enter an auto cash-out target to use this mode.', 'error');
    elements.autoCashout.focus();
    return;
  }
  const body = { stake: elements.aviatorStake.value };
  if (aviatorCashoutMode === 'auto') body.autoCashout = elements.autoCashout.value.trim();
  try {
    const result = await request('/api/wager/aviator', {
      method: 'POST',
      body,
      idempotencyKey: setIdempotencyKey()
    });
    showMessage(elements.aviatorMessage, `Wager ${result.wager.wagerId} placed.`, 'success');
    playWagerFx();
    await refreshState();
  } catch (error) {
    showMessage(elements.aviatorMessage, error.message || 'Wager could not be placed.', 'error');
  }
});

elements.aviatorCashout.addEventListener('click', async () => {
  if (!authToken || !activeAviatorWager) return;
  await cashoutWager({
    wager_id: activeAviatorWager.wager_id,
    wager_type: 'AVIATOR',
    status: 'OPEN',
    auto_cashout: activeAviatorWager.auto_cashout_x10000
  });
});

byId('refresh-state').addEventListener('click', refreshState);
byId('refresh-ledger').addEventListener('click', refreshLedger);
document.querySelectorAll('[data-refresh-history]').forEach((button) => {
  button.addEventListener('click', () => void refreshWagerHistory(button.dataset.refreshHistory));
});
elements.toggleLeagueTable.addEventListener('click', () => {
  const isExpanded = elements.toggleLeagueTable.getAttribute('aria-expanded') === 'true';
  elements.toggleLeagueTable.setAttribute('aria-expanded', String(!isExpanded));
  elements.leagueSource.hidden = isExpanded;
  elements.toggleLeagueTable.textContent = isExpanded ? 'View league table' : 'Hide league table';
});
elements.aviatorManual.addEventListener('click', () => {
  aviatorCashoutMode = 'manual';
  elements.autoCashout.value = '';
  elements.autoCashout.required = false;
  byId('auto-cashout-label').textContent = 'Auto cash-out target (optional)';
  elements.aviatorSlipMode.textContent = 'Manual cash-out';
  elements.aviatorManual.classList.add('button-primary');
  elements.aviatorManual.classList.remove('button-outline');
  elements.aviatorAuto.classList.remove('button-primary');
  elements.aviatorAuto.classList.add('button-outline');
  selectSlipType('aviator');
  updatePotentialReturns();
});
elements.aviatorAuto.addEventListener('click', () => {
  aviatorCashoutMode = 'auto';
  elements.autoCashout.required = true;
  byId('auto-cashout-label').textContent = 'Auto cash-out target (required)';
  elements.aviatorSlipMode.textContent = 'Auto cash-out target';
  elements.aviatorAuto.classList.add('button-primary');
  elements.aviatorAuto.classList.remove('button-outline');
  elements.aviatorManual.classList.remove('button-primary');
  elements.aviatorManual.classList.add('button-outline');
  selectSlipType('aviator');
  elements.autoCashout.focus({ preventScroll: true });
  updatePotentialReturns();
});
elements.vfsWatchMode.addEventListener('click', () => {
  vfsDisplayMode = 'watch';
  elements.vfsWatchMode.classList.add('button-primary');
  elements.vfsWatchMode.classList.remove('button-outline');
  elements.vfsWatchMode.setAttribute('aria-pressed', 'true');
  elements.vfsScoresMode.classList.remove('button-primary');
  elements.vfsScoresMode.classList.add('button-outline');
  elements.vfsScoresMode.setAttribute('aria-pressed', 'false');
  elements.practicePitch.hidden = false;
});
elements.vfsScoresMode.addEventListener('click', () => {
  vfsDisplayMode = 'scores';
  elements.vfsScoresMode.classList.add('button-primary');
  elements.vfsScoresMode.classList.remove('button-outline');
  elements.vfsScoresMode.setAttribute('aria-pressed', 'true');
  elements.vfsWatchMode.classList.remove('button-primary');
  elements.vfsWatchMode.classList.add('button-outline');
  elements.vfsWatchMode.setAttribute('aria-pressed', 'false');
  elements.practicePitch.hidden = true;
});
elements.vfsFastMode.addEventListener('click', () => {
  vfsFastView = !vfsFastView;
  elements.vfsFastMode.classList.toggle('button-primary', vfsFastView);
  elements.vfsFastMode.classList.toggle('button-outline', !vfsFastView);
  elements.vfsFastMode.setAttribute('aria-pressed', String(vfsFastView));
});
document.querySelectorAll('.stake-chips').forEach((group) => {
  group.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-stake]');
    if (!button) return;
    const input = byId(group.dataset.stakeTarget);
    if (button.dataset.stake === 'max') {
      if (!authToken || availableBalance <= 0) {
        const messages = {
          'football-stake': elements.footballMessage,
          'vfs-stake': elements.vfsWagerMessage,
          'aviator-stake': elements.aviatorMessage
        };
        const message = messages[group.dataset.stakeTarget] ?? elements.aviatorMessage;
        showMessage(message, 'Sign in to use your available balance.', 'error');
        return;
      }
      input.value = availableBalance.toFixed(2);
    } else {
      const currentStake = Number(input.value) || 0;
      input.value = (currentStake + Number(button.dataset.stake)).toFixed(2);
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus({ preventScroll: true });
  });
});
for (const input of [
  elements.footballStake,
  elements.vfsStake,
  elements.aviatorStake,
  elements.autoCashout
]) {
  input.addEventListener('input', updateActionState);
}
for (const select of [
  elements.marketsSport,
  elements.marketsLeague,
  elements.sportsSport,
  elements.sportsLeague,
  elements.liveSport,
  elements.liveLeague
]) {
  select.addEventListener('change', renderEventViews);
}
elements.audioToggle.addEventListener('click', () => {
  const AudioContextType = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextType) {
    showMessage(elements.aviatorMessage, 'Audio effects are not supported in this browser.', 'error');
    return;
  }
  if (!fxContext) fxContext = new AudioContextType();
  if (fxContext.state === 'suspended') void fxContext.resume();
  audioEnabled = !audioEnabled;
  elements.audioToggle.setAttribute('aria-pressed', String(audioEnabled));
  elements.audioToggle.innerHTML = `♫ <span>SOUND ${audioEnabled ? 'ON' : 'OFF'}</span>`;
  elements.audioToggle.setAttribute('aria-label', `Turn sound effects ${audioEnabled ? 'off' : 'on'}`);
});
elements.profileForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!authToken) return;
  try {
    await request('/api/account/profile', {
      method: 'PUT',
      body: {
        firstName: elements.profileFirstName.value.trim(),
        lastName: elements.profileLastName.value.trim(),
        countryCode: elements.profileCountry.value.trim().toUpperCase()
      }
    });
    await refreshAccountProfile(true);
    showMessage(elements.accountMessage, 'Account profile saved.', 'success');
  } catch (error) {
    showMessage(elements.accountMessage, error.message || 'Account profile could not be saved.', 'error');
  }
});
elements.kycForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const file = elements.kycDocument.files?.[0];
  if (!authToken || !accountProfile || !file) {
    showMessage(elements.kycMessage, 'Sign in, save your profile, and choose an identity document.', 'error');
    return;
  }
  if (file.size < 1 || file.size > 5 * 1024 * 1024 ||
      !['application/pdf', 'image/jpeg', 'image/png'].includes(file.type)) {
    showMessage(elements.kycMessage, 'Choose a JPEG, PNG, or PDF file no larger than 5 MB.', 'error');
    return;
  }
  try {
    await uploadKycDocument(
      file,
      elements.kycCountry.value.trim().toUpperCase(),
      elements.kycDocumentType.value
    );
    elements.kycForm.reset();
    await refreshAccountProfile(true);
    showMessage(elements.kycMessage, 'Identity document submitted for manual review.', 'success');
  } catch (error) {
    showMessage(elements.kycMessage, error.message || 'Identity document could not be submitted.', 'error');
  }
});
elements.withdrawalForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!authToken) {
    showMessage(elements.withdrawalMessage, 'Sign in with a verified account to request a withdrawal.', 'error');
    return;
  }
  if (kycStatus !== 'APPROVED') {
    showMessage(elements.withdrawalMessage, 'Identity verification must be manually approved before a withdrawal request.', 'error');
    return;
  }
  const amount = elements.withdrawalAmount.value.trim();
  const destinationAddress = elements.withdrawalAddress.value.trim();
  if (!/^\d+(?:\.\d{1,4})?$/.test(amount) || Number(amount) < 100) {
    showMessage(elements.withdrawalMessage, 'Enter a valid withdrawal of at least $100.00.', 'error');
    return;
  }
  try {
    const result = await request('/api/wallet/withdraw', {
      method: 'POST',
      body: { amount, destinationAddress },
      idempotencyKey: setIdempotencyKey()
    });
    const withdrawal = result.withdrawal;
    showMessage(
      elements.withdrawalMessage,
      `Request ${withdrawal.withdrawalId.slice(0, 8)} is ${withdrawal.status.replaceAll('_', ' ')}.`,
      'success'
    );
    elements.withdrawalForm.reset();
    await refreshState();
  } catch (error) {
    showMessage(elements.withdrawalMessage, error.message || 'Withdrawal request could not be queued.', 'error');
  }
});
elements.vfsLeague.addEventListener('change', () => {
  selectedVirtualLeague = elements.vfsLeague.value;
  renderVirtualFootballState(virtualFootballState);
});
elements.refreshKycQueue.addEventListener('click', () => void loadKycQueue());
document.querySelectorAll('.nav-link').forEach((link) => {
  link.addEventListener('click', (event) => {
    event.preventDefault();
    const view = link.dataset.view ?? 'arena';
    setActiveView(view, link);
    window.history.replaceState(null, '', link.hash);
  });
});
document.querySelectorAll('[data-open-view]').forEach((link) => {
  link.addEventListener('click', (event) => {
    event.preventDefault();
    const view = link.dataset.openView;
    setActiveView(view);
    window.history.replaceState(null, '', link.hash);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
});
document.querySelector('.brand').addEventListener('click', (event) => {
  event.preventDefault();
  setActiveView('arena');
  window.history.replaceState(null, '', '#arena');
});

async function startGoogleSignIn(isAccountCreation = false) {
  if (!auth || authRequestInProgress) {
    if (authRequestInProgress) return;
    showMessage(elements.accountMessage, 'Google sign-in is unavailable on this site.', 'error');
    return;
  }
  accountSignupRequested = isAccountCreation;
  authRequestInProgress = true;
  elements.signIn.disabled = true;
  elements.createAccount.disabled = true;
  showMessage(elements.accountMessage,
    isAccountCreation ? 'Creating your account with Google…' : 'Signing in with Google…');
  try {
    const { GoogleAuthProvider, signInWithPopup } = await import(
      'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js'
    );
    const credential = await signInWithPopup(auth, new GoogleAuthProvider());
    if (credential.user.emailVerified &&
        credential.user.providerData.some((provider) => provider.providerId === 'google.com')) {
      authToken = await credential.user.getIdToken();
      elements.profileStatus.textContent = credential.user.email ?? 'Verified account';
      if (isAccountCreation) setActiveView('account');
      showMessage(elements.accountMessage, 'Google account connected. Loading your account…');
      await refreshState();
      await refreshAccountProfile(true);
    } else {
      showMessage(elements.accountMessage, 'Use a verified Google account to finish sign-in.', 'error');
    }
  } catch (error) {
    accountSignupRequested = false;
    console.error('[AUTH] Sign-in failed.', error);
    const code = error?.code;
    const message = code === 'auth/operation-not-allowed'
      ? 'Google sign-in is not enabled for this account service.'
      : code === 'auth/unauthorized-domain'
        ? 'This site is not authorized for Google sign-in.'
        : code === 'auth/popup-blocked'
          ? 'Allow sign-in pop-ups for this site and try again.'
            : code === 'auth/popup-closed-by-user'
              ? 'The Google sign-in window was closed before authentication finished.'
          : 'Could not sign in. Please try again.';
    showMessage(elements.accountMessage, message, 'error');
  } finally {
    authRequestInProgress = false;
    elements.signIn.disabled = !auth;
    elements.createAccount.disabled = !auth;
  }
}

elements.signIn.addEventListener('click', () => void startGoogleSignIn());
elements.createAccount.addEventListener('click', () => void startGoogleSignIn(true));

elements.signOut.addEventListener('click', async () => {
  if (!auth) return;
  try {
    const { signOut } = await import('https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js');
    await signOut(auth);
  } catch (error) {
    console.error('[AUTH] Sign-out failed.', error);
    showMessage(elements.accountMessage, 'Could not sign out. Please try again.', 'error');
  }
});

async function initializeFirebaseAuth() {
  if (!firebaseConfig.apiKey || !firebaseConfig.projectId ||
      !firebaseConfig.authDomain || !firebaseConfig.appId) {
    elements.signIn.disabled = true;
    elements.createAccount.disabled = true;
    showMessage(elements.accountMessage, 'Google sign-in is unavailable on this site.');
    return;
  }
  try {
    const [{ initializeApp }, authModule] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js')
    ]);
    const app = initializeApp(firebaseConfig);
    auth = authModule.getAuth(app);
    authModule.onAuthStateChanged(auth, async (user) => {
      elements.signIn.hidden = Boolean(user);
      elements.createAccount.hidden = Boolean(user);
      elements.signOut.hidden = !user;
      const verifiedGoogleUser = Boolean(
        user?.emailVerified && user.providerData.some((provider) => provider.providerId === 'google.com')
      );
      let tokenError = null;
      try {
        authToken = verifiedGoogleUser ? await user.getIdToken() : null;
      } catch (error) {
        authToken = null;
        tokenError = error;
        console.error('[AUTH] Could not obtain a Firebase ID token.', error);
      }
      elements.profileStatus.textContent = verifiedGoogleUser
        ? user.email ?? 'Verified account'
        : user ? 'Unverified sign-in' : 'Guest';
      if (!user) {
        selectedMarket = null;
        selectedVfsMarkets = [];
        wagerHistory.AVIATOR = [];
        wagerHistory.FOOTBALL = [];
        wagerHistory.VFS = [];
        ledgerEntries = [];
        accountProfile = null;
        accountLoadedUid = null;
        kycStatus = 'NOT_SUBMITTED';
        elements.profileFirstName.value = '';
        elements.profileLastName.value = '';
        elements.profileEmail.value = '';
        elements.profileCountry.value = '';
        elements.kycCountry.value = '';
        elements.kycDocument.value = '';
        elements.footballStake.value = '';
        elements.vfsStake.value = '';
        elements.aviatorStake.value = '';
        elements.autoCashout.value = '';
        selectSlipType('none');
        renderWagerHistory();
        renderLedgerHistory();
      }
      if (accountSignupRequested && verifiedGoogleUser) {
        accountSignupRequested = false;
        setActiveView('account');
      }
      showMessage(
        elements.vfsMessage,
        verifiedGoogleUser
          ? 'Verified account · wagers close when the server countdown reaches zero.'
          : 'Preview mode · view scheduled rounds and results; sign in to wager.'
      );
      updateVirtualFootballAction();
      showMessage(
        elements.accountMessage,
        verifiedGoogleUser
          ? 'Loading your account…'
          : user
            ? 'Use a verified Google account to unlock wagering and your promo balance.'
            : 'Sign in to view your account.'
      );
      await refreshState();
      if (tokenError) {
        showMessage(elements.accountMessage,
          'Google authentication succeeded, but the session token could not be loaded. Sign out and try again.',
          'error');
      }
    });
  } catch (error) {
    console.error('[AUTH] Firebase initialization failed.', error);
    elements.signIn.disabled = true;
    showMessage(elements.accountMessage, 'Sign-in is temporarily unavailable.');
  }
}

renderFlight(null);
renderBalances(null);
renderLeagueCatalog([]);
renderWagerHistory();
renderLedgerHistory();
updateClock();
const initialLink = [...document.querySelectorAll('.nav-link')]
  .find((link) => link.hash === window.location.hash);
const initialHubLink = [...document.querySelectorAll('[data-open-view]')]
  .find((link) => link.hash === window.location.hash);
setActiveView(initialLink?.dataset.view ?? initialHubLink?.dataset.openView ?? 'arena', initialLink ?? undefined);
elements.practiceMatch.hidden = true;
void refreshState();
void refreshVirtualFootballState();
void initializeFirebaseAuth();
connectRoundSocket();
window.setInterval(refreshState, 3000);
window.setInterval(() => {
  if (activeView === 'vfs') void refreshVirtualFootballState();
}, 2000);
window.setInterval(() => {
  if (activeView !== 'vfs') void refreshVirtualFootballState();
}, 15_000);
window.setInterval(updateClock, 1000);
function animatePractice(timestamp) {
  if (previewMode && activeView === 'aviator') renderFlightPreview(timestamp);
  if (activeView === 'vfs') renderPracticeMatch(timestamp);
  window.requestAnimationFrame(animatePractice);
}
window.requestAnimationFrame(animatePractice);
