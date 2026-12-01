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
let polling = false;
let previewMode = true;
let availableBalance = 0;
let withdrawableBalance = 0;
let wagerHistory = [];
let ledgerEntries = [];
let marketEvents = [];
let activeView = 'arena';
let marketFilter = 'all';
let virtualFootballState = { leagues: [], matches: [] };
let selectedVirtualLeague = 'EPL';
let virtualFootballRequesting = false;
let serverClockOffset = 0;
let aviatorCashoutMode = 'manual';
let audioEnabled = false;
let fxContext = null;

const elements = {
  connectionStatus: byId('connection-status'),
  accountMessage: byId('account-message'),
  headerPromo: byId('header-promo'),
  headerPromoLabel: byId('header-promo-label'),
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
  footballEvents: byId('football-events'),
  marketAccessMessage: byId('market-access-message'),
  footballEmpty: byId('football-empty'),
  footballCount: byId('football-count'),
  selectedMarket: byId('selected-market'),
  footballForm: byId('football-form'),
  footballStake: byId('football-stake'),
  footballSubmit: byId('football-submit'),
  footballMessage: byId('football-message'),
  footballOdds: byId('football-odds'),
  footballReturn: byId('football-return'),
  slipMode: byId('slip-mode'),
  slipSelectionCount: byId('slip-selection-count'),
  slipEmpty: byId('slip-empty'),
  singleSlip: byId('single-slip'),
  betsSlip: byId('bets-slip'),
  railHistory: byId('rail-history'),
  profileHistory: byId('profile-history'),
  ledgerHistory: byId('ledger-history'),
  withdrawalForm: byId('withdrawal-form'),
  withdrawalAddress: byId('withdrawal-address'),
  withdrawalAmount: byId('withdrawal-amount'),
  withdrawalSubmit: byId('withdrawal-submit'),
  withdrawalMessage: byId('withdrawal-message'),
  openBetCount: byId('open-bet-count'),
  profileStatus: byId('profile-status'),
  serverClock: byId('server-clock'),
  railClock: byId('rail-clock'),
  audioToggle: byId('audio-toggle'),
  rightRail: document.querySelector('.right-rail'),
  vfsEvents: byId('vfs-events'),
  vfsEmpty: byId('vfs-empty'),
  vfsCount: byId('vfs-count'),
  vfsLeague: byId('vfs-league'),
  vfsSimulate: byId('vfs-simulate'),
  vfsMessage: byId('vfs-message'),
  leagueCatalog: byId('league-catalog'),
  leagueSourceEmpty: byId('league-source-empty'),
  practiceStatus: byId('practice-status'),
  practiceMatch: byId('practice-match'),
  practiceHomeName: byId('practice-home-name'),
  practiceAwayName: byId('practice-away-name'),
  practiceMinute: byId('practice-minute'),
  practicePossession: byId('practice-possession'),
  practiceScore: byId('practice-score'),
  practiceBall: byId('practice-ball'),
  signIn: byId('sign-in'),
  signOut: byId('sign-out')
};

const practicePlayers = [...document.querySelectorAll('.practice-player')];
const previewCycleMs = 22_000;
const previewReadyMs = 3_000;
const previewFlightMs = 16_000;

function node(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

function showMessage(element, message, kind = '') {
  element.textContent = message;
  element.dataset.kind = kind;
}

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
    ? `BETTING CLOSES ${new Date(round.bettingClosesAt).toLocaleTimeString()}`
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
    elements.flightMessage.textContent = 'Place a wager before the round starts.';
  }
  updateActionState();
}

function paintFlightPath(progress, visible) {
  const bounded = Math.max(0, Math.min(1, progress));
  const x = 70 + bounded * 850;
  const y = 365 - Math.pow(bounded, 1.55) * 300;
  const controlX = Math.max(100, x * 0.62);
  const controlY = Math.max(y + 8, 350 - bounded * 180);
  elements.flightPath.setAttribute('d', `M 20 380 C ${controlX} 380 ${controlX} ${controlY} ${x} ${y}`);
  elements.flightPoint.setAttribute('cx', String(x));
  elements.flightPoint.setAttribute('cy', String(y));
  elements.flightPoint.setAttribute('r', visible ? '7' : '0');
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
  elements.flightPath.setAttribute('d', '');
  elements.flightPoint.setAttribute('r', '0');
}

function marketLabel(selection) {
  return ({ HOME: 'HOME', DRAW: 'DRAW', AWAY: 'AWAY' })[selection] ?? selection;
}

function selectMarket(market, event) {
  selectedMarket = {
    marketId: market.market_id,
    label: `${event.home_team} vs ${event.away_team} · ${marketLabel(market.selection_key ?? market.selection)}`,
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
  elements.footballForm.hidden = type !== 'football';
  elements.aviatorForm.hidden = type !== 'aviator';
  elements.slipEmpty.hidden = type !== 'none';
  elements.slipMode.textContent = type === 'football'
    ? 'SINGLE · FOOTBALL'
    : type === 'aviator' ? `SINGLE · AVIATOR · ${aviatorCashoutMode.toUpperCase()}` : 'SELECT A MARKET OR FLIGHT';
  elements.slipSelectionCount.textContent = type === 'none' ? '0' : '1';
}

function renderFootball(events) {
  elements.footballEvents.replaceChildren();
  marketEvents = Array.isArray(events) ? events : [];
  const fixtures = marketFilter === 'live'
    ? marketEvents.filter((event) => String(event.status).toUpperCase() === 'LIVE')
    : marketFilter === 'upcoming'
      ? marketEvents.filter((event) => String(event.status).toUpperCase() === 'SCHEDULED')
      : marketEvents;
  elements.footballCount.textContent = `${fixtures.length} MATCH${fixtures.length === 1 ? '' : 'ES'}`;
  elements.footballEmpty.textContent = marketFilter === 'live'
    ? 'No verified live events are available right now.'
    : marketFilter === 'upcoming'
      ? 'No upcoming sports events are available right now.'
      : 'No verified sports markets are available right now.';
  elements.footballEmpty.hidden = fixtures.length > 0;
  if (selectedMarket && !fixtures.some((event) =>
    Array.isArray(event.market_odds) && event.market_odds.some((market) => market.market_id === selectedMarket.marketId)
  )) {
    selectedMarket = null;
    elements.selectedMarket.textContent = 'Choose a market to build your slip.';
    elements.footballOdds.textContent = '—';
    selectSlipType('none');
  }

  for (const event of marketEvents) {
    if (fixtures.includes(event)) {
      const card = node('article', 'event-card');
      const topline = node('div', 'event-topline');
      topline.append(node('span', '', event.league ?? 'FOOTBALL'), node('span', '', event.status ?? 'SCHEDULED'));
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
          `${marketLabel(market.selection_key)} · ${market.odds}x`);
        option.type = 'button';
        option.disabled = market.status !== undefined && market.status !== 'OPEN' || !authToken;
        option.setAttribute('aria-pressed', String(selectedMarket?.marketId === market.market_id));
        if (!authToken) option.title = 'Sign in with a verified account to select a live market.';
        option.addEventListener('click', () => selectMarket(market, event));
        marketOptions.append(option);
      }
      if (markets.length) card.append(marketOptions);
      elements.footballEvents.append(card);
    }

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
  const hasLeague = virtualFootballState.leagues.some((league) =>
    league.league_code === elements.vfsLeague.value
  );
  elements.vfsSimulate.disabled = !authToken || virtualFootballRequesting || !hasLeague;
}

function renderVirtualFootballState(payload) {
  const leagues = Array.isArray(payload.leagues) ? payload.leagues : [];
  const matches = Array.isArray(payload.matches) ? payload.matches : [];
  virtualFootballState = { leagues, matches };

  const previousLeague = selectedVirtualLeague || elements.vfsLeague.value;
  elements.vfsLeague.replaceChildren();
  for (const league of leagues) {
    const option = node('option', '', league.league_name);
    option.value = league.league_code;
    elements.vfsLeague.append(option);
  }
  selectedVirtualLeague = leagues.some((league) => league.league_code === previousLeague)
    ? previousLeague
    : leagues[0]?.league_code ?? '';
  elements.vfsLeague.value = selectedVirtualLeague;

  const selectedLeague = leagues.find((league) => league.league_code === selectedVirtualLeague);
  const selectedMatches = matches.filter((match) => match.league_code === selectedVirtualLeague);
  if (elements.vfsMessage.textContent === 'Virtual football database is unavailable; simulation is disabled.') {
    showMessage(
      elements.vfsMessage,
      authToken ? 'Verified account · practice simulations do not use funds.' : 'Sign in to generate a server-saved practice result.'
    );
  }
  renderLeagueCatalog(selectedLeague ? [selectedLeague] : []);
  elements.vfsCount.textContent = `${selectedMatches.length} RECENT MATCH${selectedMatches.length === 1 ? '' : 'ES'}`;
  elements.vfsEvents.replaceChildren();
  elements.vfsEmpty.hidden = selectedMatches.length > 0;
  elements.vfsEmpty.textContent = leagues.length
    ? 'No virtual matches have been saved for this league yet. Generate a practice result to start the table.'
    : 'Virtual football database tables are not available.';

  for (const match of selectedMatches) {
    const card = node('article', 'event-card');
    const topline = node('div', 'event-topline');
    topline.append(
      node('span', '', match.league_name ?? match.league_code),
      node('span', '', formatWhen(match.simulated_at))
    );
    const teams = node('div', 'event-teams');
    teams.append(
      node('strong', '', match.home_team),
      node('span', 'event-score', `${match.home_goals} — ${match.away_goals}`),
      node('strong', '', match.away_team)
    );
    card.append(topline, teams);
    elements.vfsEvents.append(card);
  }

  const latestMatch = selectedMatches[0];
  elements.practiceMatch.hidden = !latestMatch;
  if (latestMatch) {
    elements.practiceHomeName.textContent = latestMatch.home_team;
    elements.practiceAwayName.textContent = latestMatch.away_team;
    elements.practiceScore.textContent = `${latestMatch.home_goals} — ${latestMatch.away_goals}`;
    elements.practiceStatus.textContent = 'FULL TIME';
    elements.practiceMinute.textContent = 'FT';
    elements.practicePossession.textContent = `SAVED ${formatWhen(latestMatch.simulated_at)}`;
  } else {
    elements.practiceHomeName.textContent = '—';
    elements.practiceAwayName.textContent = '—';
    elements.practiceScore.textContent = '— — —';
    elements.practiceStatus.textContent = 'WAITING';
    elements.practiceMinute.textContent = 'FT';
    elements.practicePossession.textContent = 'SERVER-SAVED RESULT';
  }
  updateVirtualFootballAction();
}

async function refreshVirtualFootballState() {
  try {
    const payload = await request('/api/vfs/state');
    if (!Array.isArray(payload.leagues) || !Array.isArray(payload.matches)) {
      throw new Error('The virtual football service returned an invalid response.');
    }
    renderVirtualFootballState(payload);
  } catch (error) {
    console.error('[CLIENT] Virtual football data refresh failed.', error);
    virtualFootballState = { leagues: [], matches: [] };
    selectedVirtualLeague = '';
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
  }
}

function renderPracticeMatch(timestamp) {
  const possession = Math.floor(timestamp / 12_000) % 2 === 0;

  for (const [index, player] of practicePlayers.entries()) {
    const baseX = Number(player.dataset.x);
    const baseY = Number(player.dataset.y);
    const teamDirection = player.classList.contains('home-player') ? 1 : -1;
    const phase = timestamp / 1_500 + index * 1.7;
    const attack = possession ? teamDirection : -teamDirection;
    const x = baseX + Math.sin(phase) * 16 + attack * 12;
    const y = baseY + Math.cos(phase * 0.72) * 11;
    player.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
  }

  const ballX = 400 + Math.sin(timestamp / 2_500) * 245 + (possession ? 35 : -35);
  const ballY = 210 + Math.cos(timestamp / 1_650) * 118;
  elements.practiceBall.setAttribute('cx', ballX.toFixed(1));
  elements.practiceBall.setAttribute('cy', ballY.toFixed(1));
}

function renderBalances(account) {
  const promo = money(account?.promo_balance);
  const withdrawable = money(account?.withdrawable_balance);
  availableBalance = account
    ? Number(account.promo_balance ?? 0) + Number(account.withdrawable_balance ?? 0)
    : 0;
  withdrawableBalance = account ? Number(account.withdrawable_balance ?? 0) : 0;
  elements.headerPromo.textContent = account ? promo : '$1,000.00';
  elements.headerPromoLabel.textContent = account ? 'PROMO BALANCE' : 'WELCOME GRANT';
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
  return [wager.home_team, wager.away_team].filter(Boolean).join(' vs ') || 'Football market';
}

function isCashoutAvailable(wager) {
  return wager.wager_type === 'AVIATOR' && wager.status === 'OPEN' &&
    currentRound?.status === 'RUNNING' && !wager.auto_cashout;
}

function createCashoutButton(wager) {
  const button = node('button', 'cashout-button', 'Cash out');
  button.type = 'button';
  button.disabled = !authToken || !isCashoutAvailable(wager);
  button.setAttribute('aria-label', `Cash out wager ${wager.wager_id}`);
  button.addEventListener('click', () => void cashoutWager(wager));
  return button;
}

function renderWagerHistory() {
  const openWagers = wagerHistory.filter((wager) => wager.status === 'OPEN');
  elements.openBetCount.textContent = String(openWagers.length);
  elements.profileHistory.replaceChildren();
  elements.railHistory.replaceChildren();
  if (!authToken) {
    const row = node('tr');
    const message = node('td', 'history-empty', 'Sign in to see your wager history.');
    message.colSpan = 6;
    row.append(message);
    elements.profileHistory.append(row);
    elements.railHistory.append(node('p', 'history-empty', 'Sign in to view your bets.'));
    return;
  }
  if (!wagerHistory.length) {
    const row = node('tr');
    const message = node('td', 'history-empty', 'No wagers yet. Your placed tickets will appear here.');
    message.colSpan = 6;
    row.append(message);
    elements.profileHistory.append(row);
    elements.railHistory.append(node('p', 'history-empty', 'Your wager history will appear here.'));
    return;
  }

  for (const wager of wagerHistory) {
    const title = wagerTitle(wager);
    const selection = wager.wager_type === 'AVIATOR' ? 'Flight' : marketLabel(wager.selection_key);
    const multiplier = wager.settled_multiplier ?? wager.auto_cashout ?? wager.odds;
    const status = String(wager.status ?? 'OPEN').replaceAll('_', ' ');
    const quote = isCashoutAvailable(wager) ? Number(wager.stake) * Number(currentRound.multiplier) : null;

    const row = node('tr');
    const eventCell = node('td');
    eventCell.append(node('strong', '', title));
    eventCell.append(node('small', '', `${wager.wager_id.slice(0, 8)} · ${formatWhen(wager.placed_at)}`));
    row.append(eventCell, node('td', '', selection), node('td', '', money(wager.stake)));
    row.append(node('td', '', multiplier ? formatMultiplier(multiplier) : '—'));
    row.append(node('td', '', wager.status === 'OPEN'
      ? `OPEN · ${quote === null ? 'Awaiting settlement' : `Est. ${money(quote.toFixed(4))}`}`
      : `${status} · ${money(wager.payout)}`));
    const actionCell = node('td');
    if (wager.wager_type === 'AVIATOR' && wager.status === 'OPEN') actionCell.append(createCashoutButton(wager));
    else actionCell.append(node('span', 'history-empty', wager.status === 'OPEN' ? 'At settlement' : '—'));
    row.append(actionCell);
    elements.profileHistory.append(row);

    const card = node('article', 'rail-bet-card');
    const top = node('div', 'rail-bet-top');
    top.append(node('span', '', wager.wager_type), node('span', '', status));
    card.append(top, node('strong', '', title));
    const stats = node('div', 'rail-bet-stats');
    const stakeStat = node('span');
    stakeStat.append(document.createTextNode('STAKE '), node('strong', '', money(wager.stake)));
    const returnStat = node('span');
    returnStat.append(document.createTextNode('RETURN '), node('strong', '',
      wager.status === 'OPEN' && quote !== null
        ? `~${money(quote.toFixed(4))}`
        : wager.status === 'OPEN' ? 'PENDING' : money(wager.payout)));
    stats.append(stakeStat, returnStat);
    card.append(stats);
    const actions = node('div', 'rail-bet-actions');
    actions.append(node('small', '', `${selection} · ${formatMultiplier(multiplier)}`));
    if (wager.wager_type === 'AVIATOR' && wager.status === 'OPEN') actions.append(createCashoutButton(wager));
    card.append(actions);
    elements.railHistory.append(card);
  }
}

async function refreshWagerHistory() {
  if (!authToken) {
    wagerHistory = [];
    renderWagerHistory();
    return;
  }
  try {
    const payload = await request('/api/wagers/me');
    wagerHistory = Array.isArray(payload.wagers) ? payload.wagers : [];
    renderWagerHistory();
  } catch (error) {
    console.error('[CLIENT] Wager history refresh failed.', error);
    elements.profileHistory.replaceChildren();
    const row = node('tr');
    const message = node('td', 'history-empty', 'Wager history could not be loaded. Please refresh.');
    message.colSpan = 6;
    row.append(message);
    elements.profileHistory.append(row);
    elements.railHistory.replaceChildren(node('p', 'history-empty', 'Wager history could not be loaded.'));
  }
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

function updatePotentialReturns() {
  const footballStake = Number(elements.footballStake.value);
  const footballOdds = Number(selectedMarket?.odds);
  const footballReturn = footballStake > 0 && footballOdds >= 1 ? footballStake * footballOdds : 0;
  elements.footballReturn.textContent = money(footballReturn.toFixed(4));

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
}

function setActiveView(view, filter = 'all', selectedLink = null) {
  activeView = view;
  marketFilter = filter;
  for (const section of document.querySelectorAll('[data-view-membership]')) {
    const memberships = section.dataset.viewMembership.split(/\s+/);
    section.hidden = !memberships.includes(activeView);
  }
  elements.rightRail.hidden = !['arena', 'markets'].includes(activeView);
  for (const link of document.querySelectorAll('.nav-link')) {
    const isSelected = selectedLink
      ? link === selectedLink
      : link.dataset.view === activeView &&
        (activeView !== 'markets' || (link.dataset.marketFilter ?? 'all') === marketFilter);
    link.classList.toggle('active', isSelected);
    if (isSelected) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (activeView === 'markets') renderFootball(marketEvents);
  if (activeView === 'vfs') void refreshVirtualFootballState();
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
    const result = await request('/api/cashout/aviator', {
      method: 'POST',
      body: { wagerId: wager.wager_id }
    });
    const message = `Cashed out at ${formatMultiplier(result.multiplier)}.`;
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
  renderFootball(payload.events);
  renderFlight(payload.aviator_round);
  activeAviatorWager = Array.isArray(payload.aviator_wagers)
    ? payload.aviator_wagers.find((wager) => wager.status === 'OPEN') ?? null
    : null;
  renderBalances(payload.account);
  if (Number.isFinite(payload.server_epoch_ms)) serverClockOffset = payload.server_epoch_ms - Date.now();
  elements.connectionStatus.innerHTML = '<i></i>FEED ONLINE';
  elements.connectionStatus.dataset.state = 'live';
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
  elements.footballSubmit.disabled = !signedIn || !selectedMarket || Number(elements.footballStake.value) <= 0;
  const roundStatus = currentRound?.status;
  elements.aviatorSubmit.disabled = !signedIn || roundStatus !== 'BETTING' ||
    Number(elements.aviatorStake.value) <= 0 ||
    (aviatorCashoutMode === 'auto' && Number(elements.autoCashout.value) < 1);
  elements.aviatorCashout.disabled = !signedIn || roundStatus !== 'RUNNING' ||
    !activeAviatorWager || Boolean(activeAviatorWager.auto_cashout_x10000);
  elements.withdrawalSubmit.disabled = !signedIn || withdrawableBalance < 100;
  updateVirtualFootballAction();
  updatePotentialReturns();
}

async function refreshState() {
  if (polling) return;
  polling = true;
  try {
    renderState(await request('/api/state'));
    await Promise.all([refreshWagerHistory(), refreshLedger()]);
  } catch (error) {
    console.error('[CLIENT] State refresh failed.', error);
    elements.connectionStatus.textContent = 'SERVICE UNAVAILABLE';
    elements.connectionStatus.dataset.state = 'error';
    elements.marketAccessMessage.hidden = false;
    elements.marketAccessMessage.textContent = 'LIVE SERVICE UNAVAILABLE · Wagering is locked until the server reconnects.';
    showMessage(elements.accountMessage, 'Live data is temporarily unavailable.');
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
    playWagerFx();
    await refreshState();
  } catch (error) {
    showMessage(elements.footballMessage, error.message || 'Wager could not be placed.', 'error');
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
byId('refresh-bets').addEventListener('click', refreshWagerHistory);
byId('refresh-ledger').addEventListener('click', refreshLedger);
byId('slip-tab-single').addEventListener('click', () => {
  elements.singleSlip.hidden = false;
  elements.betsSlip.hidden = true;
  byId('slip-tab-single').classList.add('active');
  byId('slip-tab-bets').classList.remove('active');
  byId('slip-tab-single').setAttribute('aria-selected', 'true');
  byId('slip-tab-bets').setAttribute('aria-selected', 'false');
});
byId('slip-tab-bets').addEventListener('click', () => {
  elements.singleSlip.hidden = true;
  elements.betsSlip.hidden = false;
  byId('slip-tab-single').classList.remove('active');
  byId('slip-tab-bets').classList.add('active');
  byId('slip-tab-single').setAttribute('aria-selected', 'false');
  byId('slip-tab-bets').setAttribute('aria-selected', 'true');
  void refreshWagerHistory();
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
document.querySelectorAll('.stake-chips').forEach((group) => {
  group.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-stake]');
    if (!button) return;
    const input = byId(group.dataset.stakeTarget);
    if (button.dataset.stake === 'max') {
      if (!authToken || availableBalance <= 0) {
        const message = group.dataset.stakeTarget === 'football-stake'
          ? elements.footballMessage
          : elements.aviatorMessage;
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
for (const input of [elements.footballStake, elements.aviatorStake, elements.autoCashout]) {
  input.addEventListener('input', updateActionState);
}
elements.audioToggle.addEventListener('click', () => {
  const AudioContextType = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextType) {
    showMessage(elements.accountMessage, 'Audio effects are not supported in this browser.', 'error');
    return;
  }
  if (!fxContext) fxContext = new AudioContextType();
  if (fxContext.state === 'suspended') void fxContext.resume();
  audioEnabled = !audioEnabled;
  elements.audioToggle.setAttribute('aria-pressed', String(audioEnabled));
  elements.audioToggle.innerHTML = `♫ <span>SOUND ${audioEnabled ? 'ON' : 'OFF'}</span>`;
  elements.audioToggle.setAttribute('aria-label', `Turn sound effects ${audioEnabled ? 'off' : 'on'}`);
});
elements.withdrawalForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!authToken) {
    showMessage(elements.withdrawalMessage, 'Sign in with a verified account to request a withdrawal.', 'error');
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
elements.vfsSimulate.addEventListener('click', async () => {
  if (!authToken) {
    showMessage(elements.vfsMessage, 'Sign in with a verified account to generate a server-saved practice result.', 'error');
    return;
  }
  virtualFootballRequesting = true;
  updateVirtualFootballAction();
  try {
    const result = await request('/api/vfs/simulate', {
      method: 'POST',
      body: { leagueCode: elements.vfsLeague.value },
      idempotencyKey: setIdempotencyKey()
    });
    const match = result.match;
    selectedVirtualLeague = match.league_code;
    showMessage(
      elements.vfsMessage,
      `${match.home_team} ${match.home_goals} — ${match.away_goals} ${match.away_team} saved to the VFS database. No wager was placed.`,
      'success'
    );
    await refreshVirtualFootballState();
  } catch (error) {
    showMessage(elements.vfsMessage, error.message || 'Virtual football match could not be simulated.', 'error');
  } finally {
    virtualFootballRequesting = false;
    updateVirtualFootballAction();
  }
});
document.querySelectorAll('.nav-link').forEach((link) => {
  link.addEventListener('click', (event) => {
    event.preventDefault();
    const view = link.dataset.view ?? 'arena';
    const filter = link.dataset.marketFilter ?? 'all';
    setActiveView(view, filter, link);
    window.history.replaceState(null, '', link.hash);
  });
});
document.querySelector('.brand').addEventListener('click', (event) => {
  event.preventDefault();
  setActiveView('arena');
  window.history.replaceState(null, '', '#arena');
});

elements.signIn.addEventListener('click', async () => {
  if (!auth) {
    showMessage(elements.accountMessage, 'Google sign-in is unavailable on this site.', 'error');
    return;
  }
  try {
    const { GoogleAuthProvider, signInWithPopup } = await import(
      'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js'
    );
    await signInWithPopup(auth, new GoogleAuthProvider());
  } catch (error) {
    console.error('[AUTH] Sign-in failed.', error);
    const code = error?.code;
    const message = code === 'auth/operation-not-allowed'
      ? 'Google sign-in is not enabled for this account service.'
      : code === 'auth/unauthorized-domain'
        ? 'This site is not authorized for Google sign-in.'
        : code === 'auth/popup-blocked'
          ? 'Allow sign-in pop-ups for this site and try again.'
          : 'Could not sign in. Please try again.';
    showMessage(elements.accountMessage, message, 'error');
  }
});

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
      elements.signOut.hidden = !user;
      authToken = user ? await user.getIdToken() : null;
      elements.profileStatus.textContent = user?.email ?? (user ? 'Verified account' : 'Guest');
      if (!user) {
        selectedMarket = null;
        wagerHistory = [];
        ledgerEntries = [];
        elements.footballStake.value = '';
        elements.aviatorStake.value = '';
        elements.autoCashout.value = '';
        selectSlipType('none');
        renderWagerHistory();
        renderLedgerHistory();
      }
      showMessage(
        elements.vfsMessage,
        user ? 'Verified account · practice simulations do not use funds.' : 'Sign in to generate a server-saved practice result.'
      );
      updateVirtualFootballAction();
      showMessage(elements.accountMessage, user ? 'Loading your account…' : 'Sign in to view your account.');
      await refreshState();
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
setActiveView(
  initialLink?.dataset.view ?? 'arena',
  initialLink?.dataset.marketFilter ?? 'all',
  initialLink ?? undefined
);
elements.practiceMatch.hidden = true;
void refreshState();
void refreshVirtualFootballState();
void initializeFirebaseAuth();
connectRoundSocket();
window.setInterval(refreshState, 3000);
window.setInterval(refreshVirtualFootballState, 15_000);
window.setInterval(updateClock, 1000);
function animatePractice(timestamp) {
  if (previewMode) renderFlightPreview(timestamp);
  renderPracticeMatch(timestamp);
  window.requestAnimationFrame(animatePractice);
}
window.requestAnimationFrame(animatePractice);
