import {
  clearWithdrawalRetryKey,
  getWithdrawalRetryKey
} from './withdrawalIdempotency.js';

const config = window.SOVEREIGN_CONFIG ?? {};
const apiBaseUrl = String(config.apiBaseUrl ?? '').replace(/\/+$/, '') || window.location.origin;
const firebaseConfig = config.firebase ?? {};
const FAVORITES_STORAGE_KEY = 'sovereign-bet-favourite-events';
const ON_DEMAND_MATCH_DURATION_SECONDS = 10 * 60;
const EVENT_PAGE_SIZE = 10;
const INTERNATIONAL_VFS_CODES = ['UCL', 'UEL', 'CWC', 'UNL', 'AFCON'];
const byId = (id) => document.getElementById(id);
let auth = null;
let authToken = null;
let currentRound = null;
let flightVisualState = { currentProgress: 0, startProgress: 0, targetProgress: 0, startedAt: 0, duration: 250 };
let activeAviatorWagers = [];
const aviatorPanelWagerIds = [null, null];
const aviatorPanelModes = ['manual', 'manual'];
let selectedSportsMarkets = [];
let selectedVfsMarkets = [];
let serviceOnline = false;
let polling = false;
let availableBalance = 0;
let withdrawableBalance = 0;
const wagerHistory = { AVIATOR: [], FOOTBALL: [], VFS: [] };
const wagerHistoryLoaded = { AVIATOR: false, FOOTBALL: false, VFS: false };
const casinoRounds = new Map();
const eventPages = { markets: 0, sports: 0, live: 0 };
const eventFilterSignatures = {};
let ledgerEntries = [];
let ledgerPage = 0;
const ledgerPageSize = 10;
let winNoticeTimeout = null;
let kycStatus = 'NOT_SUBMITTED';
let accountProfile = null;
let accountLoadedUid = null;
let accountSignupRequested = false;
let profileSaving = false;
let kycSubmitting = false;
let withdrawalSubmitting = false;
let authRequestInProgress = false;
let marketEvents = [];
const expandedEventIds = new Set();
let activeView = 'markets';
let sportCatalog = [];
let selectedSlipType = 'none';
let preAviatorSlipType = 'none';
let selectedMarketFilter = 'ALL';
let selectedSportsCategory = '';
let favoriteFixtureIds = new Set();
try {
  const savedFavorites = JSON.parse(localStorage.getItem(FAVORITES_STORAGE_KEY) ?? '[]');
  if (Array.isArray(savedFavorites)) {
    favoriteFixtureIds = new Set(savedFavorites.filter((id) => typeof id === 'string'));
  }
} catch (error) {
  console.warn('[CLIENT] Saved sports favourites could not be read.', error);
}
let virtualFootballState = { leagues: [], matches: [], rounds: [] };
let virtualFootballRequesting = false;
let virtualFootballPolling = false;
let activeVfsRound = null;
let activeVfsLeagueCode = 'ALL';
let vfsInternationalMode = false;
let activeVfsMatchdayId = 'ALL';
let selectedLiveRoundId = null;
let onDemandMatches = [];
let selectedOnDemandMatchId = null;
let onDemandView = 'watch';
let onDemandPolling = false;
let onDemandActionAnimation = null;
let onDemandActionSubmitting = false;
let vfsPresentationMode = 'simulation';
let practiceVisualRoundId = null;
let practiceBallTrail = [];
let expandedVfsRoundId = null;
let vfsDisplayMode = 'matches';
let vfsMarketCategory = 'MATCH_RESULT';
let vfsLeagueOptionSignature = null;
let vfsInternationalSwitcherSignature = null;
let casinoRoundRequesting = false;
let vfsMatchdayOptionSignature = null;
let serverClockOffset = 0;

const elements = {
  accountMessage: byId('account-message'),
  headerWithdrawable: byId('header-withdrawable'),
  accountPromo: byId('account-promo'),
  accountWithdrawable: byId('account-withdrawable'),
  aviatorRoundLabel: byId('aviator-round-label'),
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
  aviatorForms: byId('aviator-bet-forms'),
  aviatorForm: byId('aviator-form'),
  aviatorFormTwo: byId('aviator-form-two'),
  aviatorStake: byId('aviator-stake'),
  autoCashout: byId('auto-cashout'),
  aviatorStakeTwo: byId('aviator-stake-two'),
  autoCashoutTwo: byId('auto-cashout-two'),
  aviatorSubmit: byId('aviator-submit'),
  aviatorCashout: byId('aviator-cashout'),
  aviatorSubmitTwo: document.querySelector('#aviator-form-two [type="submit"]'),
  aviatorCashoutTwo: document.querySelector('[data-aviator-cashout="two"]'),
  aviatorMessage: byId('aviator-message'),
  aviatorManual: byId('aviator-manual'),
  aviatorAuto: byId('aviator-auto'),
  aviatorSlipMode: byId('aviator-slip-mode'),
  aviatorSlipOdds: byId('aviator-slip-odds'),
  aviatorReturn: byId('aviator-return'),
  aviatorSlipModeTwo: byId('aviator-slip-mode-two'),
  aviatorSlipOddsTwo: byId('aviator-slip-odds-two'),
  aviatorReturnTwo: byId('aviator-return-two'),
  marketEvents: byId('market-events'),
  sportsEvents: byId('sports-events'),
  liveEvents: byId('live-events-list'),
  marketsPagination: byId('markets-pagination'),
  sportsPagination: byId('sports-pagination'),
  livePagination: byId('live-pagination'),
  marketsCount: byId('markets-count'),
  sportsCount: byId('sports-count'),
  liveCount: byId('live-count'),
  marketsEmpty: byId('markets-empty'),
  sportsEmpty: byId('sports-empty'),
  liveEmpty: byId('live-empty'),
  favoritesEvents: byId('favorites-events'),
  favoritesCount: byId('favorites-count'),
  favoritesEmpty: byId('favorites-empty'),
  sportCategoryNav: byId('sport-category-nav'),
  marketsSport: byId('markets-sport'),
  marketsLeague: byId('markets-league'),
  sportsSport: byId('sports-sport'),
  sportsLeague: byId('sports-league'),
  liveSport: byId('live-sport'),
  liveLeague: byId('live-league'),
  hubVfsStatus: byId('hub-vfs-status'),
  marketAccessMessage: byId('market-access-message'),
  selectedMarket: byId('selected-market'),
  footballForm: byId('football-form'),
  footballStake: byId('football-stake'),
  footballSubmit: byId('football-submit'),
  footballMessage: byId('football-message'),
  footballOdds: byId('football-odds'),
  footballOddsLabel: byId('football-odds-label'),
  footballReturn: byId('football-return'),
  vfsForm: byId('vfs-form'),
  vfsSlipEmpty: byId('vfs-slip-empty'),
  vfsSlipSelectionCount: byId('vfs-slip-selection-count'),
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
  ledgerEntryCount: byId('ledger-entry-count'),
  ledgerPrevious: byId('ledger-previous'),
  ledgerNext: byId('ledger-next'),
  ledgerPageStatus: byId('ledger-page-status'),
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
  profileNameDisplay: byId('profile-name-display'),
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
  hotMatchesList: byId('hot-matches-list'),
  ticketWinNotice: byId('ticket-win-notice'),
  vfsEvents: byId('vfs-events'),
  vfsEmpty: byId('vfs-empty'),
  vfsHistoryView: byId('vfs-history-view'),
  vfsTitle: byId('vfs-title'),
  vfsEyebrow: byId('vfs-eyebrow'),
  vfsCount: byId('vfs-count'),
  vfsLeagueSelect: byId('vfs-league-select'),
  vfsInternationalSwitcher: byId('vfs-international-switcher'),
  vfsInstantRule: byId('vfs-instant-rule'),
  vfsSeasonTag: byId('vfs-season-tag'),
  vfsMatchdaySelect: byId('vfs-matchday-select'),
  vfsMatchdayClock: byId('vfs-matchday-clock'),
  vfsLiveCount: byId('vfs-live-count'),
  vfsSignIn: byId('vfs-sign-in'),
  vfsMessage: byId('vfs-message'),
  vfsMarketTabs: byId('vfs-market-tabs'),
  vfsQuickPicks: byId('vfs-quick-picks'),
  vfsPlaceBet: byId('vfs-place-bet'),
  vfsTableLeague: byId('vfs-table-league'),
  leagueCatalog: byId('league-catalog'),
  leagueSource: byId('league-source'),
  leagueSourceEmpty: byId('league-source-empty'),
  practiceStatus: byId('practice-status'),
  practiceMatch: byId('practice-match'),
  practiceHomeName: byId('practice-home-name'),
  practiceAwayName: byId('practice-away-name'),
  practiceMinute: byId('practice-minute'),
  practicePossession: byId('practice-possession'),
  practiceScore: byId('practice-score'),
  practiceBall: byId('practice-ball'),
  practiceBallGlow: byId('practice-ball-glow'),
  practiceBallTrail: byId('practice-ball-trail'),
  practicePlayers: byId('practice-players'),
  practicePitch: byId('practice-pitch'),
  practiceBack: byId('practice-back'),
  onDemandArenaStatus: byId('on-demand-arena-status'),
  onDemandStartForm: byId('on-demand-start-form'),
  onDemandLeague: byId('on-demand-league'),
  onDemandStart: byId('on-demand-start'),
  onDemandMessage: byId('on-demand-message'),
  onDemandMatchList: byId('on-demand-match-list'),
  onDemandWatchView: byId('on-demand-watch-view'),
  onDemandScoresView: byId('on-demand-scores-view'),
  onDemandScoresList: byId('on-demand-scores-list'),
  onDemandViewTabs: document.querySelectorAll('[data-on-demand-view]'),
  onDemandCurrentMatch: byId('on-demand-current-match'),
  onDemandLeagueName: byId('on-demand-league-name'),
  onDemandMatchStatus: byId('on-demand-match-status'),
  onDemandYourSide: byId('on-demand-your-side'),
  onDemandHomeTeam: byId('on-demand-home-team'),
  onDemandAwayTeam: byId('on-demand-away-team'),
  onDemandScore: byId('on-demand-score'),
  onDemandMatchClock: byId('on-demand-match-clock'),
  onDemandParticipants: byId('on-demand-participants'),
  onDemandJoin: byId('on-demand-join'),
  onDemandRefresh: byId('on-demand-refresh'),
  onDemandActionForm: byId('on-demand-action-form'),
  onDemandPlayer: byId('on-demand-player'),
  onDemandAction: byId('on-demand-action'),
  onDemandDistance: byId('on-demand-distance'),
  onDemandSubmit: byId('on-demand-submit'),
  onDemandActionMessage: byId('on-demand-action-message'),
  onDemandLastAction: byId('on-demand-last-action'),
  onDemandActionLog: byId('on-demand-action-log'),
  onDemandFieldPlayers: byId('on-demand-field-players'),
  onDemandMarker: byId('on-demand-player-marker'),
  onDemandPlayerNumber: byId('on-demand-player-number'),
  onDemandBall: byId('on-demand-ball'),
  onDemandTarget: byId('on-demand-target'),
  onDemandTrajectory: byId('on-demand-trajectory'),
  signIn: byId('sign-in'),
  signOut: byId('sign-out'),
  createAccount: byId('create-account'),
  authDialog: byId('auth-dialog'),
  authDialogTitle: byId('auth-dialog-title'),
  authDialogClose: byId('auth-dialog-close'),
  authModeLogin: byId('auth-mode-login'),
  authModeSignup: byId('auth-mode-signup'),
  authEmailForm: byId('auth-email-form'),
  authEmail: byId('auth-email'),
  authPassword: byId('auth-password'),
  authEmailSubmit: byId('auth-email-submit'),
  authModeTabs: byId('auth-mode-tabs'),
  authPasswordReset: byId('auth-password-reset'),
  authVerificationActions: byId('auth-verification-actions'),
  authDivider: byId('auth-divider'),
  authResendVerification: byId('auth-resend-verification'),
  authConfirmVerification: byId('auth-confirm-verification'),
  authGoogle: byId('auth-google'),
  authDialogMessage: byId('auth-dialog-message'),
};

function createPracticePlayers() {
  const formations = [
    { side: 'home', direction: 1, positions: [
      [80, 280], [210, 100], [210, 220], [210, 340], [210, 460],
      [390, 150], [400, 280], [390, 410], [570, 150], [585, 280], [570, 410]
    ] },
    { side: 'away', direction: -1, positions: [
      [920, 280], [790, 100], [790, 220], [790, 340], [790, 460],
      [610, 150], [600, 280], [610, 410], [430, 150], [415, 280], [430, 410]
    ] }
  ];
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const players = [];
  for (const formation of formations) {
    formation.positions.forEach(([x, y], index) => {
      const player = document.createElementNS(svgNamespace, 'g');
      player.setAttribute('class', `practice-player ${formation.side}-player`);
      player.dataset.x = String(x);
      player.dataset.y = String(y);
      player.dataset.direction = String(formation.direction);
      player.dataset.number = String(index + 1);
      player.setAttribute('aria-label', `${formation.side === 'home' ? 'Home' : 'Away'} player ${index + 1}`);

      const shadow = document.createElementNS(svgNamespace, 'circle');
      shadow.setAttribute('class', 'player-shadow');
      shadow.setAttribute('cx', '1');
      shadow.setAttribute('cy', '4');
      shadow.setAttribute('r', '15');
      const body = document.createElementNS(svgNamespace, 'circle');
      body.setAttribute('class', 'player-body');
      body.setAttribute('r', '13');
      const direction = document.createElementNS(svgNamespace, 'path');
      direction.setAttribute('class', 'player-direction');
      direction.setAttribute('d', 'M 0 -19 L 5 -12 L -5 -12 Z');
      const number = document.createElementNS(svgNamespace, 'text');
      number.setAttribute('class', 'player-number');
      number.setAttribute('y', '3');
      number.textContent = String(index + 1);
      player.append(shadow, body, direction, number);
      elements.practicePlayers.append(player);
      players.push(player);
    });
  }
  return players;
}

const practicePlayers = createPracticePlayers();

function createOnDemandFieldPlayers() {
  const formations = [
    { side: 'home', positions: [
      [80, 280], [210, 100], [210, 220], [210, 340], [210, 460],
      [390, 150], [400, 280], [390, 410], [570, 150], [585, 280], [570, 410]
    ] },
    { side: 'away', positions: [
      [920, 280], [790, 100], [790, 220], [790, 340], [790, 460],
      [610, 150], [600, 280], [610, 410], [430, 150], [415, 280], [430, 410]
    ] }
  ];
  const svgNamespace = 'http://www.w3.org/2000/svg';
  for (const formation of formations) {
    formation.positions.forEach(([x, y], index) => {
      const player = document.createElementNS(svgNamespace, 'g');
      player.setAttribute('class', `practice-player ${formation.side}-player on-demand-background-player`);
      player.setAttribute('transform', `translate(${x} ${y})`);
      const body = document.createElementNS(svgNamespace, 'circle');
      body.setAttribute('class', 'player-body');
      body.setAttribute('r', '10');
      const number = document.createElementNS(svgNamespace, 'text');
      number.setAttribute('class', 'player-number');
      number.setAttribute('y', '3');
      number.textContent = String(index + 1);
      player.append(body, number);
      elements.onDemandFieldPlayers.append(player);
    });
  }
}

createOnDemandFieldPlayers();
const aviatorPanels = [
  {
    form: byId('aviator-form'),
    stake: byId('aviator-stake'),
    autoCashout: byId('auto-cashout'),
    submit: byId('aviator-submit'),
    cashout: byId('aviator-cashout'),
    message: byId('aviator-message'),
    modeLabel: byId('aviator-slip-mode'),
    odds: byId('aviator-slip-odds'),
    potentialReturn: byId('aviator-return'),
    index: 0,
    key: 'one',
    submitting: false,
    requestFingerprint: null,
    idempotencyKey: null
  },
  {
    form: byId('aviator-form-two'),
    stake: byId('aviator-stake-two'),
    autoCashout: byId('auto-cashout-two'),
    submit: document.querySelector('#aviator-form-two [type="submit"]'),
    cashout: document.querySelector('[data-aviator-cashout="two"]'),
    message: document.querySelector('[data-aviator-message="two"]'),
    modeLabel: byId('aviator-slip-mode-two'),
    odds: byId('aviator-slip-odds-two'),
    potentialReturn: byId('aviator-return-two'),
    index: 1,
    key: 'two',
    submitting: false,
    requestFingerprint: null,
    idempotencyKey: null
  }
];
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

function renderKycStatus(status, reviewNote = '') {
  const knownStatuses = ['NOT_SUBMITTED', 'PENDING', 'APPROVED', 'REJECTED'];
  kycStatus = knownStatuses.includes(status) ? status : 'UNKNOWN';
  elements.kycStatus.dataset.state = kycStatus.toLowerCase();
  elements.kycStatus.textContent = kycStatus === 'UNKNOWN'
    ? 'STATUS UNAVAILABLE'
    : kycStatus.replaceAll('_', ' ');

  if (kycStatus === 'APPROVED') {
    showMessage(elements.kycMessage,
      'Identity verification approved. Withdrawals are enabled when funds are available.', 'success');
  } else if (kycStatus === 'PENDING') {
    showMessage(elements.kycMessage,
      'Submission received. Your ID is awaiting manual review; withdrawals stay locked until approval.', 'pending');
  } else if (kycStatus === 'REJECTED') {
    showMessage(elements.kycMessage, reviewNote
      ? `Previous submission was rejected: ${reviewNote}. You may submit updated documents.`
      : 'Previous submission was rejected. You may submit updated documents.', 'error');
  } else if (kycStatus === 'NOT_SUBMITTED') {
    showMessage(elements.kycMessage, accountProfile
      ? 'Submit a government-issued ID for manual review before requesting withdrawals.'
      : 'Save your profile before submitting identity verification.');
  } else {
    showMessage(elements.kycMessage,
      'We could not confirm your verification status. Refresh your account before submitting another document.',
      'error');
  }
}

function setProfileSaveStatus(message, state = '') {
  elements.profileSaveStatus.textContent = message;
  elements.profileSaveStatus.dataset.state = state;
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
    const message = response.status >= 500
      ? 'This service is temporarily unavailable.'
      : typeof payload?.error === 'string'
        ? payload.error
        : 'The service could not complete the request.';
    throw new Error(message);
  }
  return payload;
}

function renderFlight(round) {
  currentRound = round ?? null;
  if (!round) {
    updateActionState();
    renderFlightUnavailable();
    return;
  }

  const status = String(round.status ?? 'WAITING').toUpperCase();
  const multiplier = Number(round.multiplier);
  elements.aviatorRoundLabel.textContent = 'ROUND';
  elements.aviatorStatus.textContent = status;
  elements.roundId.textContent = round.roundId ?? '—';
  elements.bettingWindow.textContent = status === 'BETTING' && round.bettingClosesAt
    ? `BETTING CLOSES IN ${countdownText(round.bettingClosesAt)}`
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
  if (status === 'RUNNING') {
    flightVisualState = {
      currentProgress: flightVisualState.currentProgress,
      startProgress: flightVisualState.currentProgress,
      targetProgress: progress,
      startedAt: performance.now(),
      duration: 250
    };
  } else {
    flightVisualState = {
      currentProgress: progress,
      startProgress: progress,
      targetProgress: progress,
      startedAt: performance.now(),
      duration: 0
    };
    paintFlightPath(progress, status === 'CRASHED');
  }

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

function renderFlightAnimation(timestamp) {
  if (currentRound?.status !== 'RUNNING') return;
  const elapsed = Math.max(0, timestamp - flightVisualState.startedAt);
  const amount = flightVisualState.duration
    ? Math.min(1, elapsed / flightVisualState.duration)
    : 1;
  const progress = flightVisualState.startProgress +
    (flightVisualState.targetProgress - flightVisualState.startProgress) * amount;
  flightVisualState.currentProgress = progress;
  paintFlightPath(progress, true);
  elements.currentMultiplier.textContent = `${Math.pow(100, progress).toFixed(2)}x`;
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
    const value = Number(crash.multiplier);
    const tier = value >= 10 ? 'crash-premium' : value >= 2 ? 'crash-high' : 'crash-low';
    const badge = node('span', `crash-badge ${tier}`, multiplier);
    badge.title = `Crashed ${formatWhen(crash.crashed_at)}`;
    badge.setAttribute('aria-label', `Crash point ${multiplier}, ${formatWhen(crash.crashed_at)}`);
    elements.recentCrashes.append(badge);
  }
}

function getAviatorPanelWager(index) {
  const wagerId = aviatorPanelWagerIds[index];
  return wagerId
    ? activeAviatorWagers.find((wager) => wager.wager_id === wagerId) ?? null
    : null;
}

function syncAviatorPanelWagers(wagers) {
  const previousWagers = new Map(activeAviatorWagers.map((wager) => [wager.wager_id, wager]));
  activeAviatorWagers = Array.isArray(wagers)
    ? wagers.filter((wager) => wager.status === 'OPEN' || wager.status === 'QUEUED')
    : [];
  const assignedIds = new Set();
  for (let index = 0; index < aviatorPanelWagerIds.length; index += 1) {
    const wagerId = aviatorPanelWagerIds[index];
    if (wagerId && activeAviatorWagers.some((wager) => wager.wager_id === wagerId)) {
      assignedIds.add(wagerId);
    } else {
      aviatorPanelWagerIds[index] = null;
    }
  }
  for (let index = 0; index < aviatorPanelWagerIds.length; index += 1) {
    if (aviatorPanelWagerIds[index]) continue;
    const next = activeAviatorWagers.find((wager) => !assignedIds.has(wager.wager_id));
    if (next) {
      aviatorPanelWagerIds[index] = next.wager_id;
      assignedIds.add(next.wager_id);
    }
  }
  for (const panel of aviatorPanels) {
    const wager = getAviatorPanelWager(panel.index);
    const previous = wager ? previousWagers.get(wager.wager_id) : null;
    if (wager?.status === 'QUEUED' && previous?.status !== 'QUEUED') {
      showMessage(panel.message, 'Wager reserved and armed for the next flight.', 'success');
    } else if (wager?.status === 'OPEN' && previous?.status === 'QUEUED') {
      showMessage(panel.message, 'Queued wager is active for this flight.', 'success');
    }
  }
}

function renderFlightUnavailable() {
  elements.aviatorRoundLabel.textContent = 'ROUND';
  elements.aviatorStatus.textContent = 'UNAVAILABLE';
  elements.roundId.textContent = '—';
  elements.bettingWindow.textContent = 'ROUND UNAVAILABLE';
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
  if (marketKey === 'NEXT_GOAL') {
    return ({
      HOME: `${homeTeam} score first`,
      AWAY: `${awayTeam} score first`,
      NONE: 'No goal'
    })[selection] ?? selection;
  }
  if (marketKey === 'CORRECT_SCORE') {
    return selection === 'OTHER' ? 'Any other score' : selection.replace('_', ' — ');
  }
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
  const nextSelection = {
    marketId: market.market_id,
    fixtureId: event.fixture_id,
    label: `${event.home_team} vs ${event.away_team} · ${market.label ?? marketLabel(
      market.selection_key ?? market.selection,
      market.market_key,
      market.line,
      market.team_key,
      event.home_team,
      event.away_team
    )}`,
    odds: market.odds,
    league: event.league ?? 'FOOTBALL'
  };
  const existingIndex = selectedSportsMarkets.findIndex((selection) =>
    selection.fixtureId === event.fixture_id
  );
  if (existingIndex >= 0 && selectedSportsMarkets[existingIndex]?.marketId === market.market_id) {
    selectedSportsMarkets.splice(existingIndex, 1);
  } else {
    if (selectedSportsMarkets.length >= 50 && existingIndex < 0) {
      showMessage(elements.footballMessage, 'An accumulator can contain up to 50 events.', 'error');
      return;
    }
    const candidateSelections = selectedSportsMarkets.filter((selection) =>
      selection.fixtureId !== event.fixture_id
    );
    const candidateOdds = candidateSelections.reduce((product, selection) =>
      product * Number(selection.odds), Number(market.odds));
    if (candidateOdds > 10_000) {
      showMessage(elements.footballMessage, 'Combined accumulator odds cannot exceed 10,000.00x.', 'error');
      return;
    }
    if (existingIndex >= 0) selectedSportsMarkets.splice(existingIndex, 1);
    selectedSportsMarkets.push(nextSelection);
  }
  renderSportsAccumulatorSelections();
  for (const option of document.querySelectorAll('.event-card .market-option[data-market-id]')) {
    option.setAttribute('aria-pressed', String(
      selectedSportsMarkets.some((selection) => selection.marketId === option.dataset.marketId)
    ));
  }
  if (selectedSportsMarkets.length) {
    selectSlipType('football');
    showSelectionInSlip();
  } else {
    selectSlipType('none');
  }
  elements.footballForm.elements.stake?.focus({ preventScroll: true });
  showMessage(elements.footballMessage, selectedSportsMarkets.length > 1
    ? 'Accumulator selections added. Enter one stake for the combined ticket.'
    : selectedSportsMarkets.length === 1
      ? authToken ? 'Enter a stake to place your wager.' : 'Sign in to place a wager.'
      : 'Selection removed from your bet slip.');
  updatePotentialReturns();
  updateActionState();
}

function renderSportsAccumulatorSelections() {
  elements.slipSelectionCount.textContent = String(selectedSportsMarkets.length);
  elements.selectedMarket.replaceChildren(
    node('strong', '', selectedSportsMarkets.length > 1
      ? `SPORTS ACCUMULATOR · ${selectedSportsMarkets.length} LEGS`
      : selectedSportsMarkets[0]?.label ?? 'Choose a market to build your slip.')
  );
  for (const [index, selection] of selectedSportsMarkets.entries()) {
    const row = node('span', 'vfs-selection-row', selection.label);
    const remove = node('button', 'vfs-selection-remove', 'Remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Remove selection ${selection.label}`);
    remove.addEventListener('click', () => {
      selectedSportsMarkets.splice(index, 1);
      renderSportsAccumulatorSelections();
      if (selectedSportsMarkets.length) selectSlipType('football');
      else selectSlipType('none');
      updatePotentialReturns();
      updateActionState();
    });
    row.append(remove);
    elements.selectedMarket.append(row);
  }
  const combinedOdds = selectedSportsMarkets.reduce((product, selection) =>
    product * Number(selection.odds), 1);
  elements.footballOdds.textContent = selectedSportsMarkets.length
    ? formatMultiplier(combinedOdds)
    : '—';
  elements.footballOddsLabel.textContent = selectedSportsMarkets.length > 1
    ? 'COMBINED ODDS'
    : 'ODDS';
}

function selectSlipType(type) {
  selectedSlipType = type;
  elements.footballForm.hidden = type !== 'football';
  elements.aviatorForms.hidden = type !== 'aviator' || activeView !== 'aviator';
  elements.vfsForm.hidden = type !== 'vfs' || activeView !== 'vfs' ||
    vfsDisplayMode !== 'matches';
  elements.vfsSlipEmpty.hidden = type !== 'none' || activeView !== 'vfs' ||
    vfsDisplayMode !== 'matches';
  elements.slipEmpty.hidden = type !== 'none' ||
    !['markets', 'sports', 'live', 'favorites'].includes(activeView);
  elements.vfsSubmit.textContent = selectedVfsMarkets.length > 1
    ? 'Place VFS accumulator'
    : vfsInternationalMode ? 'Stake & start match' : 'Place VFL wager';
  elements.footballSubmit.textContent = selectedSportsMarkets.length > 1
    ? 'Place sports accumulator'
    : 'Place wager';
  elements.slipMode.textContent = type === 'football'
    ? selectedSportsMarkets.length > 1
      ? `ACCUMULATOR · ${selectedSportsMarkets.length} SPORTS LEGS`
      : 'SINGLE · FOOTBALL'
    : type === 'aviator' ? 'DUAL PANELS · AVIATOR'
      : type === 'vfs' ? (selectedVfsMarkets.length > 1
        ? `ACCUMULATOR · ${selectedVfsMarkets.length} VFS LEGS`
        : 'SINGLE · VIRTUAL FOOTBALL')
      : 'SELECT A MARKET OR MATCH';
  elements.slipSelectionCount.textContent = type === 'vfs'
    ? String(selectedVfsMarkets.length)
    : type === 'football' ? String(selectedSportsMarkets.length)
    : type === 'none' ? '0' : '1';
}

function visibleMarketLabel(market, event, marketFilter) {
  if (marketFilter === 'MATCH_RESULT') {
    return ({ HOME: '1', DRAW: 'X', AWAY: '2' })[market.selection_key] ??
      market.label ??
      marketLabel(
        market.selection_key,
        market.market_key,
        market.line,
        market.team_key,
        event.home_team,
        event.away_team
      );
  }
  return market.label ?? marketLabel(
    market.selection_key,
    market.market_key,
    market.line,
    market.team_key,
    event.home_team,
    event.away_team
  );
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

function renderEventCard(event, target, marketFilter = 'ALL') {
  const card = node('article', 'event-card');
  card.dataset.eventId = event.fixture_id ?? '';
  const topline = node('div', 'event-topline');
  const liveClock = String(event.status).toUpperCase() === 'LIVE'
    ? `${event.match_clock || 'LIVE'} · LIVE`
    : event.starts_at ? formatWhen(event.starts_at) : event.status || 'SCHEDULED';
  const isFavorite = favoriteFixtureIds.has(event.fixture_id);
  const favoriteButton = node('button', 'favorite-toggle', isFavorite ? '★' : '☆');
  favoriteButton.type = 'button';
  favoriteButton.setAttribute('aria-label', isFavorite
    ? `Remove ${event.home_team} vs ${event.away_team} from favourites`
    : `Add ${event.home_team} vs ${event.away_team} to favourites`);
  favoriteButton.setAttribute('aria-pressed', String(isFavorite));
  favoriteButton.addEventListener('click', () => toggleFavorite(event.fixture_id));
  topline.append(
    node('span', '', `${event.sport ?? 'SPORT'} · ${event.league ?? 'LEAGUE'}`),
    node('span', 'event-time', liveClock || event.status || 'SCHEDULED'),
    favoriteButton
  );
  const teams = node('div', 'event-teams');
  teams.append(
    node('strong', '', event.home_team ?? 'Home'),
    node('span', 'event-score', event.score ? `${event.score.home} — ${event.score.away}` : 'VS'),
    node('strong', '', event.away_team ?? 'Away')
  );
  card.append(topline, teams);
  const allMarkets = Array.isArray(event.market_odds) ? event.market_odds : [];
  const markets = allMarkets.filter((market) =>
    market.status === 'OPEN' &&
    (marketFilter === 'ALL' || market.market_key === marketFilter)
  );
  const primaryMarketKey = marketFilter === 'ALL'
    ? markets.find((market) => market.market_key === 'MATCH_RESULT')?.market_key ??
      markets[0]?.market_key
    : null;
  const featuredMarkets = marketFilter === 'ALL' && primaryMarketKey
    ? markets.filter((market) => market.market_key === primaryMarketKey).slice(0, 3)
    : markets.slice(0, 3);
  const featuredMarketIds = new Set(featuredMarkets.map((market) => market.market_id));
  const additionalMarkets = markets.filter((market) => !featuredMarketIds.has(market.market_id));
  const createMarketOption = (market) => {
    const option = node('button', 'market-option',
      `${visibleMarketLabel(market, event, marketFilter)} · ${formatDecimalOdds(market.odds)}`);
    option.type = 'button';
    option.dataset.marketId = market.market_id;
    option.disabled = market.status !== undefined && market.status !== 'OPEN';
    option.setAttribute('aria-pressed', String(selectedSportsMarkets.some((selection) =>
      selection.marketId === market.market_id
    )));
    if (!authToken) option.title = 'Sign in to place this wager.';
    option.addEventListener('click', () => selectMarket(market, event));
    return option;
  };
  if (featuredMarkets.length) {
    const featuredOptions = node('div', 'market-options featured-market-options');
    for (const market of featuredMarkets) featuredOptions.append(createMarketOption(market));
    card.append(featuredOptions);
  } else {
    card.append(node('p', 'market-unavailable', 'Markets are not available for this event right now.'));
  }
  if (additionalMarkets.length) {
    const marketDetails = node('details', 'event-market-details');
    marketDetails.dataset.eventId = event.fixture_id ?? '';
    marketDetails.open = expandedEventIds.has(marketDetails.dataset.eventId);
    marketDetails.addEventListener('toggle', () => {
      if (!marketDetails.dataset.eventId) return;
      if (marketDetails.open) expandedEventIds.add(marketDetails.dataset.eventId);
      else expandedEventIds.delete(marketDetails.dataset.eventId);
    });
    const summary = node('summary', '', `More markets · ${additionalMarkets.length} selections`);
    const additionalOptions = node('div', 'market-options');
    for (const market of additionalMarkets) additionalOptions.append(createMarketOption(market));
    marketDetails.append(summary, additionalOptions);
    card.append(marketDetails);
  }
  target.append(card);
}

function toggleFavorite(fixtureId) {
  if (!fixtureId) return;
  if (favoriteFixtureIds.has(fixtureId)) favoriteFixtureIds.delete(fixtureId);
  else favoriteFixtureIds.add(fixtureId);
  try {
    localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify([...favoriteFixtureIds]));
  } catch (error) {
    console.warn('[CLIENT] Sports favourites could not be saved.', error);
  }
  renderEventViews();
}

function marketMatchesFilter(event) {
  const markets = Array.isArray(event.market_odds) ? event.market_odds : [];
  return markets.some((market) =>
    market.status === 'OPEN' &&
    (selectedMarketFilter === 'ALL' || market.market_key === selectedMarketFilter)
  );
}

function renderHotMatches() {
  const matches = marketEvents
    .filter((event) =>
      String(event.status).toUpperCase() === 'LIVE' ||
      (String(event.status).toUpperCase() === 'SCHEDULED' &&
        Array.isArray(event.market_odds) &&
        event.market_odds.some((market) => market.status === 'OPEN'))
    )
    .sort((left, right) => {
      const liveDifference =
        Number(String(right.status).toUpperCase() === 'LIVE') -
        Number(String(left.status).toUpperCase() === 'LIVE');
      if (liveDifference) return liveDifference;
      return Date.parse(left.starts_at ?? '') - Date.parse(right.starts_at ?? '');
    })
    .slice(0, 10);
  elements.hotMatchesList.replaceChildren();
  if (!matches.length) {
    elements.hotMatchesList.append(node('p', 'history-empty', 'Live events will appear here when available.'));
    return;
  }
  for (const match of matches) {
    const isLive = String(match.status).toUpperCase() === 'LIVE';
    const item = node('button', 'hot-match-item');
    item.type = 'button';
    item.append(
      node('span', 'hot-match-league', `${match.league ?? match.sport ?? 'SPORT'} · ${isLive ? 'LIVE' : formatWhen(match.starts_at)}`),
      node('strong', '', `${match.home_team ?? 'Home'} ${match.score ? `${match.score.home} — ${match.score.away}` : 'vs'} ${match.away_team ?? 'Away'}`)
    );
    item.addEventListener('click', () => {
      const view = isLive ? 'live' : 'sports';
      setActiveView(view);
      const card = [...document.querySelectorAll('[data-event-id]')]
        .find((element) => element.dataset.eventId === match.fixture_id);
      if (card) {
        const details = card.querySelector('details');
        if (details) details.open = true;
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
    elements.hotMatchesList.append(item);
  }
}

function renderSportCategoryNav() {
  const sports = [...new Set([
    ...sportCatalog.map((entry) => entry.sport),
    ...marketEvents.map((event) => event.sport)
  ].filter((sport) => typeof sport === 'string' && sport.trim()))].sort();
  elements.sportCategoryNav.replaceChildren();
  if (!sports.length) {
    elements.sportCategoryNav.append(node('span', 'nav-category-empty',
      'Sports will appear here when available.'));
    return;
  }
  const allSports = node('button', 'nav-link sport-category-link',
    'All sports');
  allSports.type = 'button';
  allSports.setAttribute('aria-pressed', String(!selectedSportsCategory));
  allSports.addEventListener('click', () => {
    selectedSportsCategory = '';
    setActiveView('sports');
    window.history.replaceState(null, '', '#all-sports');
  });
  elements.sportCategoryNav.append(allSports);
  for (const sport of sports) {
    const link = node('button', 'nav-link sport-category-link', sport);
    link.type = 'button';
    link.dataset.sportCategory = sport;
    link.setAttribute('aria-pressed', String(selectedSportsCategory === sport));
    link.addEventListener('click', () => {
      selectedSportsCategory = sport;
      setActiveView('sports');
      window.history.replaceState(null, '', '#all-sports');
    });
    elements.sportCategoryNav.append(link);
  }
}

function renderEventViews() {
  const views = [
    {
      name: 'markets',
      target: elements.marketEvents,
      count: elements.marketsCount,
      pagination: elements.marketsPagination,
      empty: elements.marketsEmpty,
      sport: elements.marketsSport,
      league: elements.marketsLeague,
      emptyText: 'No open markets are available for the selected filters.',
      filter: marketMatchesFilter
    },
    {
      name: 'sports',
      target: elements.sportsEvents,
      count: elements.sportsCount,
      pagination: elements.sportsPagination,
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
      pagination: elements.livePagination,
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
    const previousSport = view.name === 'sports' && selectedSportsCategory
      ? selectedSportsCategory
      : view.sport.value;
    setFilterOptions(view.sport, 'All supported sports', supportedSports, previousSport);
    if (view.name === 'sports') selectedSportsCategory = view.sport.value;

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
    const filterSignature = `${view.sport.value}|${view.league.value}|${
      view.name === 'markets' ? selectedMarketFilter : ''
    }`;
    if (eventFilterSignatures[view.name] !== filterSignature) {
      eventPages[view.name] = 0;
      eventFilterSignatures[view.name] = filterSignature;
    }
    const pageCount = Math.ceil(visibleEvents.length / EVENT_PAGE_SIZE);
    eventPages[view.name] = Math.min(eventPages[view.name], Math.max(0, pageCount - 1));
    const pageStart = eventPages[view.name] * EVENT_PAGE_SIZE;
    view.count.textContent = `${visibleEvents.length} ${view.name === 'live' ? 'ACTIVE' : 'EVENTS'}`;
    view.empty.textContent = view.emptyText;
    view.empty.hidden = visibleEvents.length > 0;
    view.target.replaceChildren();
    for (const event of visibleEvents.slice(pageStart, pageStart + EVENT_PAGE_SIZE)) {
      renderEventCard(event, view.target, view.name === 'markets' ? selectedMarketFilter : 'ALL');
    }
    renderEventPagination(view.pagination, view.name, pageCount);
  }
  renderSportCategoryNav();
  const favoriteEvents = marketEvents.filter((event) => favoriteFixtureIds.has(event.fixture_id));
  elements.favoritesCount.textContent = `${favoriteEvents.length} EVENTS`;
  elements.favoritesEmpty.hidden = favoriteEvents.length > 0;
  elements.favoritesEvents.replaceChildren();
  for (const event of favoriteEvents) renderEventCard(event, elements.favoritesEvents);

  renderHotMatches();

  const previousSelectionCount = selectedSportsMarkets.length;
  selectedSportsMarkets = selectedSportsMarkets.filter((selection) =>
    marketEvents.some((event) => event.fixture_id === selection.fixtureId &&
      Array.isArray(event.market_odds) &&
      event.market_odds.some((market) => market.market_id === selection.marketId))
  );
  if (selectedSportsMarkets.length !== previousSelectionCount) {
    renderSportsAccumulatorSelections();
    if (selectedSportsMarkets.length) selectSlipType('football');
    else if (selectedSlipType === 'football') selectSlipType('none');
  }
  updateActionState();
}

function renderEventPagination(target, viewName, pageCount) {
  target.replaceChildren();
  target.hidden = pageCount <= 1;
  if (pageCount <= 1) return;
  const previous = node('button', 'event-page-button', 'Previous');
  previous.type = 'button';
  previous.disabled = eventPages[viewName] === 0;
  previous.addEventListener('click', () => {
    eventPages[viewName] = Math.max(0, eventPages[viewName] - 1);
    renderEventViews();
  });
  const status = node('span', 'event-page-status',
    `Page ${eventPages[viewName] + 1} of ${pageCount}`);
  const next = node('button', 'event-page-button', 'Next');
  next.type = 'button';
  next.disabled = eventPages[viewName] >= pageCount - 1;
  next.addEventListener('click', () => {
    eventPages[viewName] = Math.min(pageCount - 1, eventPages[viewName] + 1);
    renderEventViews();
  });
  target.append(previous, status, next);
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
  elements.vfsPlaceBet.disabled = !serviceOnline || !authToken || virtualFootballRequesting ||
    !selectedVfsMarkets.length || !selectionsOpen;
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
    if (selectedVfsMarkets.length >= 50 && existingIndex < 0) {
      showMessage(elements.vfsWagerMessage, 'An accumulator can contain up to 50 matches.', 'error');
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
  selectedSportsMarkets = [];
  renderSportsAccumulatorSelections();
  renderVfsAccumulatorSelections();
  if (selectedVfsMarkets.length) {
    selectSlipType('vfs');
    showSelectionInSlip();
  }
  else selectSlipType('none');
  for (const option of document.querySelectorAll('.vfs-market-options .market-option[data-market-id]')) {
    option.setAttribute('aria-pressed', String(
      selectedVfsMarkets.some((selection) =>
        selection.roundId === option.dataset.roundId && selection.marketId === option.dataset.marketId
      )
    ));
  }
  showMessage(elements.vfsWagerMessage, selectedVfsMarkets.length > 1
    ? 'Accumulator selections added. Enter one stake for the combined ticket.'
    : selectedVfsMarkets.length === 1
      ? 'Enter a stake to place this single-match wager.'
      : 'Selection removed from your bet slip.');
  updatePotentialReturns();
  updateActionState();
}

function renderVfsAccumulatorSelections() {
  elements.vfsSlipSelectionCount.textContent = String(selectedVfsMarkets.length);
  elements.vfsSelectedMarket.replaceChildren(
    node('strong', '', selectedVfsMarkets.length > 1
      ? `VFL ACCUMULATOR · ${selectedVfsMarkets.length} LEGS`
      : selectedVfsMarkets[0]?.label ?? 'Choose a VFL outcome during the betting countdown.')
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

function vfsLeagueLabel(code, fallback = code) {
  const labels = {
    EPL: 'Premier League',
    LALIGA: 'La Liga',
    SERIEA: 'Serie A',
    LIGUE1: 'Ligue 1',
    BUNDESLIGA: 'Bundesliga',
    UCL: 'UEFA Champions League',
    UEL: 'UEFA Europa League',
    CWC: 'FIFA Club World Cup',
    UNL: 'UEFA Nations League',
    AFCON: 'Africa Cup of Nations'
  };
  const flags = {
    EPL: '🇬🇧',
    LALIGA: '🇪🇸',
    SERIEA: '🇮🇹',
    LIGUE1: '🇫🇷',
    BUNDESLIGA: '🇩🇪',
    CWC: '🌍',
    AFCON: '🌍'
  };
  return `${flags[code] ? `${flags[code]} ` : ''}${labels[code] ?? fallback ?? code}`;
}

function populateVfsLeagueSelect(leagues) {
  const signature = leagues.map((league) =>
    `${league.league_code}:${league.league_name}`
  ).join('|');
  if (signature !== vfsLeagueOptionSignature) {
    elements.vfsLeagueSelect.replaceChildren();
    if (leagues.length) {
      const allLeagues = node('option', '', `All leagues (${leagues.length})`);
      allLeagues.value = 'ALL';
      elements.vfsLeagueSelect.append(allLeagues);
      for (const league of leagues) {
        const option = node('option', '', vfsLeagueLabel(league.league_code, league.league_name));
        option.value = league.league_code;
        elements.vfsLeagueSelect.append(option);
      }
    } else {
      const unavailable = node('option', '', 'No configured leagues');
      unavailable.value = 'ALL';
      elements.vfsLeagueSelect.append(unavailable);
    }
    vfsLeagueOptionSignature = signature;
  }
  elements.vfsLeagueSelect.value = activeVfsLeagueCode;
  elements.vfsLeagueSelect.disabled = leagues.length === 0;
}

function renderVfsInternationalSwitcher(leagues) {
  const internationalLeagues = leagues.filter((league) =>
    INTERNATIONAL_VFS_CODES.includes(String(league.league_code ?? ''))
  );
  const signature = `${vfsInternationalMode}:${activeVfsLeagueCode}:${
    internationalLeagues.map((league) =>
      `${league.league_code}:${league.league_name}`
    ).join('|')
  }`;
  if (signature === vfsInternationalSwitcherSignature) return;
  vfsInternationalSwitcherSignature = signature;
  elements.vfsInternationalSwitcher.replaceChildren();
  elements.vfsInternationalSwitcher.hidden =
    !vfsInternationalMode || internationalLeagues.length === 0;
  const icons = { UCL: '🏆', UEL: '🏆', CWC: '🌍', UNL: '🌐', AFCON: '🌍' };
  for (const league of internationalLeagues) {
    const code = String(league.league_code);
    const button = node('button', 'vfs-competition-button');
    button.type = 'button';
    button.classList.toggle('active', activeVfsLeagueCode === code);
    button.setAttribute('aria-pressed', String(activeVfsLeagueCode === code));
    button.setAttribute('aria-label', vfsLeagueLabel(code, league.league_name));
    button.append(
      node('span', 'vfs-competition-icon', icons[code] ?? '🏆'),
      node('span', 'vfs-competition-name', league.league_name ?? code)
    );
    button.addEventListener('click', () => {
      activeVfsLeagueCode = code;
      activeVfsMatchdayId = 'ALL';
      renderVirtualFootballState(virtualFootballState);
    });
    elements.vfsInternationalSwitcher.append(button);
  }
}

function renderVfsFormDots(teamName, leagueCode) {
  const recent = virtualFootballState.rounds
    .filter((round) => round.league_code === leagueCode &&
      round.status === 'SETTLED' &&
      (round.home_team === teamName || round.away_team === teamName))
    .sort((left, right) => Date.parse(right.settled_at) - Date.parse(left.settled_at))
    .slice(0, 5)
    .reverse();
  const dots = node('span', 'vfs-form-dots');
  if (!recent.length) {
    dots.setAttribute('aria-label', 'Last 5: no settled form yet');
    for (let index = 0; index < 5; index += 1) dots.append(node('i', 'form-unknown'));
    return dots;
  }
  const outcomes = recent.map((round) => {
    if (round.home_goals === round.away_goals) return 'D';
    const teamWon = round.home_team === teamName
      ? round.home_goals > round.away_goals
      : round.away_goals > round.home_goals;
    return teamWon ? 'W' : 'L';
  });
  dots.setAttribute('aria-label', `Last ${outcomes.length}: ${outcomes.join(', ')}`);
  for (let index = outcomes.length; index < 5; index += 1) {
    dots.append(node('i', 'form-unknown'));
  }
  for (const outcome of outcomes) {
    dots.append(node('i', `form-${outcome.toLowerCase()}`));
  }
  return dots;
}

function vfsMinute(round) {
  if (!round.started_at) return 'LIVE';
  const elapsed = Math.max(0, Date.now() + serverClockOffset - Date.parse(round.started_at));
  return `${Math.min(89, Math.floor(elapsed / vfsMatchDurationMs * 90))}′`;
}

function getVfsRoundMarkets(round, marketKey) {
  return (Array.isArray(round.markets) ? round.markets : [])
    .filter((market) => market.market_key === marketKey);
}

function renderVfsMarketButton(round, market, label) {
  const option = node('button', 'market-option vfs-market-option');
  option.type = 'button';
  option.dataset.marketId = market.market_id;
  option.dataset.roundId = round.round_id;
  option.disabled = !authToken || round.status !== 'BETTING' ||
    Date.parse(round.betting_closes_at) <= Date.now() + serverClockOffset ||
    market.status !== 'OPEN';
  option.setAttribute('aria-pressed', String(
    selectedVfsMarkets.some((selection) =>
      selection.roundId === round.round_id && selection.marketId === market.market_id
    )
  ));
  option.append(node('span', 'vfs-market-option-label', label));
  option.append(node('strong', '', formatMultiplier(market.odds)));
  option.title = !authToken
    ? 'Sign in with a verified account to select a VFS outcome.'
    : 'Add this outcome to your virtual football bet slip.';
  option.addEventListener('click', () => selectVfsMarket(round, market));
  return option;
}

function renderVfsRoundCard(round) {
  const card = node('article', 'event-card vfs-round-card');
  card.dataset.roundId = round.round_id;
  const status = String(round.status).toUpperCase();
  card.classList.toggle('is-selected', round.round_id === selectedLiveRoundId);
  const bettingOpen = status === 'BETTING' &&
    Date.parse(round.betting_closes_at) > Date.now() + serverClockOffset;
  const teams = node('div', 'vfs-team-stack');
  teams.append(node('span', 'vfs-fixture-label',
    `${vfsLeagueLabel(round.league_code, round.league_name)} · Matchday ${round.matchday_number}`));
  for (const [teamName, side] of [[round.home_team, 'HOME'], [round.away_team, 'AWAY']]) {
    const team = node('div', `vfs-team-row vfs-team-${side.toLowerCase()}`);
    const form = renderVfsFormDots(teamName, round.league_code);
    team.append(node('strong', '', teamName), form);
    teams.append(team);
  }
  const matchInfo = node('div', 'vfs-matchday-meta');
  if (status === 'RUNNING') {
    matchInfo.append(
      node('span', 'vfs-live-tag', `LIVE · ${vfsMinute(round)}`),
      node('strong', 'vfs-live-score', round.home_goals === null || round.away_goals === null
        ? '— : —'
        : `${round.home_goals} : ${round.away_goals}`)
    );
    const highlight = node('button', 'vfs-highlight-button', 'Open visualizer');
    highlight.type = 'button';
    highlight.addEventListener('click', () => {
      selectedLiveRoundId = round.round_id;
      vfsPresentationMode = 'simulation';
      activeVfsRound = round;
      for (const button of document.querySelectorAll('[data-vfs-presentation]')) {
        const selected = button.dataset.vfsPresentation === vfsPresentationMode;
        button.setAttribute('aria-pressed', String(selected));
      }
      setVfsDisplayMode('visualizer');
      elements.practiceMatch.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    matchInfo.append(highlight);
  } else {
    matchInfo.append(
      node('span', 'vfs-match-status', bettingOpen
        ? `CLOSES IN ${countdownText(round.betting_closes_at)}`
        : 'BETTING CLOSED')
    );
    const odds = node('div', 'vfs-outcome-odds vfs-market-options');
    if (vfsMarketCategory === 'MATCH_RESULT') {
      const labels = { HOME: '1', DRAW: 'X', AWAY: '2' };
      for (const market of getVfsRoundMarkets(round, 'MATCH_RESULT')) {
        odds.append(renderVfsMarketButton(round, market, labels[market.selection_key] ?? market.selection_key));
      }
    } else {
      const marketLabels = {
        TOTALS: 'Goals',
        BOTH_TEAMS_SCORE: 'BTTS',
        DOUBLE_CHANCE: 'Double chance',
        CORRECT_SCORE: 'Correct score'
      };
      const details = node('details', 'vfs-market-details');
      details.open = expandedVfsRoundId === round.round_id;
      const summary = node('summary', 'vfs-market-details-toggle',
        `${marketLabels[vfsMarketCategory]} · ${getVfsRoundMarkets(round, vfsMarketCategory).length} options`);
      details.addEventListener('toggle', () => {
        if (details.open) expandedVfsRoundId = round.round_id;
        else if (expandedVfsRoundId === round.round_id) expandedVfsRoundId = null;
      });
      const options = node('div', 'vfs-outcome-odds vfs-market-options vfs-detail-odds');
      for (const market of getVfsRoundMarkets(round, vfsMarketCategory)) {
        const label = market.label ?? marketLabel(
          market.selection_key,
          market.market_key,
          market.line,
          market.team_key,
          round.home_team,
          round.away_team
        );
        options.append(renderVfsMarketButton(round, market, label));
      }
      details.append(summary, options);
      odds.append(details);
    }
    matchInfo.append(odds);
  }
  card.append(teams, matchInfo);
  return card;
}

function renderVfsResultCard(round) {
  const card = node('article', 'vfs-result-card');
  const heading = node('div', 'vfs-result-heading');
  heading.append(
    node('span', 'vfs-fixture-label',
      `${vfsLeagueLabel(round.league_code, round.league_name)} · Matchday ${round.matchday_number}`),
    node('span', 'vfs-result-time', formatWhen(round.settled_at))
  );
  const scoreboard = node('div', 'vfs-result-score');
  scoreboard.append(
    node('strong', '', round.home_team),
    node('b', '', `${round.home_goals ?? '—'} – ${round.away_goals ?? '—'}`),
    node('strong', '', round.away_team)
  );
  const outcome = round.result_selection === 'DRAW'
    ? 'Draw'
    : round.result_selection === 'HOME' ? `${round.home_team} won`
      : round.result_selection === 'AWAY' ? `${round.away_team} won`
        : 'Result';
  card.append(heading, scoreboard, node('span', 'vfs-result-outcome', outcome));
  return card;
}

function renderVfsMatchdayOptions(rounds) {
  const includedStatuses = ['live', 'visualizer'].includes(vfsDisplayMode)
    ? ['RUNNING']
    : vfsDisplayMode === 'results' ? ['SETTLED']
      : vfsDisplayMode === 'matches' ? ['BETTING'] : ['BETTING', 'RUNNING'];
  const matchdays = new Map();
  for (const round of rounds) {
    if (!includedStatuses.includes(round.status)) continue;
    if (!matchdays.has(round.matchday_id)) matchdays.set(round.matchday_id, round);
  }
  const options = [...matchdays.entries()].sort((left, right) =>
    String(left[1].league_name ?? left[1].league_code).localeCompare(
      String(right[1].league_name ?? right[1].league_code)
    ) || Number(left[1].matchday_number) - Number(right[1].matchday_number)
  );
  if (activeVfsMatchdayId !== 'ALL' && !options.some(([id]) => id === activeVfsMatchdayId)) {
    activeVfsMatchdayId = 'ALL';
  }
  const signature = `${vfsDisplayMode}|${activeVfsLeagueCode}|${options.map(([id, round]) =>
    `${id}:${round.matchday_number}:${round.league_code}`
  ).join('|')}`;
  if (signature !== vfsMatchdayOptionSignature) {
    elements.vfsMatchdaySelect.replaceChildren();
    const allMatchdays = node('option', '',
      vfsDisplayMode === 'results'
        ? 'All recent results'
        : ['live', 'visualizer'].includes(vfsDisplayMode)
        ? 'All live matches'
        : 'All open fixtures');
    allMatchdays.value = 'ALL';
    elements.vfsMatchdaySelect.append(allMatchdays);
    for (const [id, round] of options) {
      const label = activeVfsLeagueCode === 'ALL'
        ? `${vfsLeagueLabel(round.league_code, round.league_name)} · Matchday ${round.matchday_number}`
        : `Matchday ${round.matchday_number}`;
      const option = node('option', '', label);
      option.value = id;
      elements.vfsMatchdaySelect.append(option);
    }
    vfsMatchdayOptionSignature = signature;
  }
  elements.vfsMatchdaySelect.value = activeVfsMatchdayId;
  elements.vfsMatchdaySelect.disabled = options.length === 0;
}

function getVfsFilteredRounds(status) {
  return virtualFootballState.rounds.filter((round) =>
    round.status === status &&
    (activeVfsLeagueCode === 'ALL' || round.league_code === activeVfsLeagueCode) &&
    (activeVfsMatchdayId === 'ALL' || round.matchday_id === activeVfsMatchdayId)
  );
}

function setVfsPresentationMode(mode) {
  if (!['simulation', 'scores'].includes(mode)) return;
  vfsPresentationMode = mode;
  for (const button of document.querySelectorAll('[data-vfs-presentation]')) {
    button.setAttribute('aria-pressed', String(button.dataset.vfsPresentation === mode));
  }
  elements.practicePitch.hidden = mode !== 'simulation' || !activeVfsRound;
}

function setVfsDisplayMode(mode) {
  if (!['matches', 'live', 'visualizer', 'results', 'tables', 'history'].includes(mode)) return;
  vfsDisplayMode = mode;
  expandedVfsRoundId = null;
  activeVfsMatchdayId = 'ALL';
  for (const tab of document.querySelectorAll('[data-vfs-view]')) {
    tab.setAttribute('aria-selected', String(tab.dataset.vfsView === mode));
  }
  selectSlipType(selectedSlipType);
  renderVirtualFootballState(virtualFootballState);
}

function runVfsQuickPick(type) {
  if (!authToken) {
    showMessage(elements.vfsWagerMessage, 'Sign in with a verified account to build a VFS bet slip.', 'error');
    return;
  }
  const bettingRounds = getVfsFilteredRounds('BETTING').filter((round) =>
    Date.parse(round.betting_closes_at) > Date.now() + serverClockOffset
  );
  const candidates = bettingRounds.map((round) => {
    const markets = getVfsRoundMarkets(round, 'MATCH_RESULT')
      .filter((market) => market.status === 'OPEN');
    return { round, markets };
  }).filter(({ markets }) => markets.length > 0);
  if (!candidates.length) {
    showMessage(elements.vfsWagerMessage, 'There are no open pre-match selections for this matchday.', 'error');
    return;
  }

  let picks;
  if (type === 'favourites') {
    picks = candidates
      .map(({ round, markets }) => ({
        round,
        market: [...markets].sort((left, right) => Number(left.odds) - Number(right.odds))[0]
      }))
      .sort((left, right) => Number(left.market.odds) - Number(right.market.odds))
      .slice(0, 3);
  } else {
    const count = Number(type.slice('random-'.length));
    const pool = [...candidates];
    for (let index = pool.length - 1; index > 0; index -= 1) {
      const random = new Uint32Array(1);
      window.crypto.getRandomValues(random);
      const target = random[0] % (index + 1);
      [pool[index], pool[target]] = [pool[target], pool[index]];
    }
    picks = pool.slice(0, count).map(({ round, markets }) => {
      const random = new Uint32Array(1);
      window.crypto.getRandomValues(random);
      return { round, market: markets[random[0] % markets.length] };
    });
  }

  const accepted = [];
  let combinedOdds = 1;
  for (const pick of picks) {
    const nextOdds = combinedOdds * Number(pick.market.odds);
    if (nextOdds <= 10_000) {
      accepted.push(pick);
      combinedOdds = nextOdds;
    }
  }
  selectedVfsMarkets.splice(0, selectedVfsMarkets.length);
  selectSlipType('none');
  vfsMarketCategory = 'MATCH_RESULT';
  renderVirtualFootballState(virtualFootballState);
  for (const { round, market } of accepted) selectVfsMarket(round, market);
  showMessage(elements.vfsWagerMessage,
    `${accepted.length} ${type === 'favourites' ? 'favourite' : 'random'} pick${accepted.length === 1 ? '' : 's'} added to your slip.`,
    accepted.length ? 'success' : 'error');
}

function renderVirtualFootballState(payload) {
  const leagues = Array.isArray(payload.leagues) ? payload.leagues : [];
  const rounds = Array.isArray(payload.rounds) ? payload.rounds : [];
  virtualFootballState = { leagues, matches: [], rounds };
  if (Number.isFinite(payload.server_epoch_ms)) serverClockOffset = payload.server_epoch_ms - Date.now();

  if (vfsInternationalMode && activeVfsLeagueCode === 'ALL') {
    activeVfsLeagueCode = INTERNATIONAL_VFS_CODES.find((code) =>
      leagues.some((league) => String(league.league_code ?? '') === code)
    ) ?? 'ALL';
  }
  if (activeVfsLeagueCode !== 'ALL' &&
      !leagues.some((league) => String(league.league_code ?? '') === activeVfsLeagueCode)) {
    activeVfsLeagueCode = vfsInternationalMode
      ? INTERNATIONAL_VFS_CODES.find((code) =>
        leagues.some((league) => String(league.league_code ?? '') === code)
      ) ?? 'ALL'
      : 'ALL';
    expandedVfsRoundId = null;
  }
  populateVfsLeagueSelect(leagues);
  renderVfsInternationalSwitcher(leagues);
  const selectedLeague = activeVfsLeagueCode === 'ALL' ? null : leagues.find((league) =>
    String(league.league_code ?? '') === activeVfsLeagueCode
  ) ?? null;
  elements.vfsTableLeague.textContent = selectedLeague
    ? vfsLeagueLabel(selectedLeague.league_code, selectedLeague.league_name)
    : 'All Leagues';
  elements.vfsSeasonTag.textContent = selectedLeague?.season
    ? String(selectedLeague.season).replace(/^2026\/2027$/, '2026/27')
    : vfsInternationalMode ? 'INTERNATIONAL VFL' : 'ALL LEAGUES';
  elements.vfsEyebrow.textContent = vfsInternationalMode
    ? 'INTERNATIONAL VIRTUAL FOOTBALL · FIVE COMPETITIONS'
    : 'VIRTUAL FOOTBALL · SCHEDULED LEAGUES';
  elements.vfsInstantRule.hidden = !vfsInternationalMode;
  const leagueRounds = rounds.filter((round) =>
    activeVfsLeagueCode === 'ALL' || String(round.league_code ?? '') === activeVfsLeagueCode
  );
  const activeRounds = leagueRounds.filter((round) =>
    round.status === 'BETTING' || round.status === 'RUNNING'
  );
  const recentResults = leagueRounds
    .filter((round) => round.status === 'SETTLED')
    .sort((left, right) => Date.parse(right.settled_at) - Date.parse(left.settled_at));
  renderVfsMatchdayOptions(vfsDisplayMode === 'results' ? recentResults : activeRounds);
  const selectedMatchdayRounds = (vfsDisplayMode === 'results' ? recentResults : activeRounds).filter((round) =>
    activeVfsMatchdayId === 'ALL' || round.matchday_id === activeVfsMatchdayId
  );
  const bettingRounds = selectedMatchdayRounds.filter((round) =>
    round.status === 'BETTING' &&
    Date.parse(round.betting_closes_at) > Date.now() + serverClockOffset
  );
  const liveRounds = selectedMatchdayRounds.filter((round) =>
    round.status === 'RUNNING'
  );
  const visibleRounds = ['live', 'visualizer'].includes(vfsDisplayMode)
    ? liveRounds
    : vfsDisplayMode === 'matches' ? bettingRounds
      : vfsDisplayMode === 'results' ? selectedMatchdayRounds.slice(0, 50)
        : [];
  const vfsModeTitle = vfsDisplayMode === 'live'
    ? 'Live matches'
    : vfsDisplayMode === 'visualizer' ? 'On-demand match visualizer'
      : vfsDisplayMode === 'results' ? 'Recent results'
      : vfsDisplayMode === 'tables' ? 'League table'
        : vfsDisplayMode === 'history' ? 'My tickets' : 'Upcoming fixtures';
  elements.vfsTitle.textContent = vfsInternationalMode
    ? `${selectedLeague ? vfsLeagueLabel(selectedLeague.league_code, selectedLeague.league_name) : 'International VFL'} · ${vfsModeTitle}`
    : vfsModeTitle;
  activeVfsRound = vfsDisplayMode === 'visualizer' && selectedLiveRoundId
    ? liveRounds.find((round) => round.round_id === selectedLiveRoundId) ?? null
    : null;
  if (!activeVfsRound) {
    selectedLiveRoundId = null;
    practiceVisualRoundId = null;
    practiceBallTrail = [];
  } else if (practiceVisualRoundId !== activeVfsRound.round_id) {
    practiceVisualRoundId = activeVfsRound.round_id;
    practiceBallTrail = [];
  }
  if (selectedVfsRoundExpired()) {
    selectedVfsMarkets = [];
    renderVfsAccumulatorSelections();
    if (!elements.vfsForm.hidden) selectSlipType('none');
  }
  showMessage(elements.vfsMessage, authToken
    ? 'Select match odds to build your VFS ticket.'
    : vfsInternationalMode
      ? 'Browse international virtual fixtures and odds. Sign in to place a wager.'
      : 'Browse scheduled fixtures and odds. Sign in to place a wager.');
  renderLeagueCatalog(selectedLeague ? [selectedLeague] : leagues);
  const runningCount = activeRounds.filter((round) => round.status === 'RUNNING').length;
  elements.vfsCount.textContent = activeRounds.length
    ? `${activeRounds.length} MATCHES · ${runningCount} LIVE`
    : 'WAITING FOR SCHEDULE';
  elements.vfsLiveCount.textContent = String(runningCount);
  elements.hubVfsStatus.textContent = runningCount ? `${runningCount} LIVE` : 'WAITING';
  elements.vfsEvents.replaceChildren();
  elements.vfsEmpty.hidden = visibleRounds.length > 0 ||
    ['tables', 'history'].includes(vfsDisplayMode);
  const leagueScope = selectedLeague
    ? vfsLeagueLabel(selectedLeague.league_code, selectedLeague.league_name)
    : 'the available leagues';
  elements.vfsEmpty.textContent = !leagues.length
    ? 'No virtual league data is currently available.'
    : vfsDisplayMode === 'live'
      ? `No live matches in ${leagueScope} right now.`
      : vfsDisplayMode === 'visualizer'
        ? `No live matches are available to visualize in ${leagueScope} right now.`
        : vfsDisplayMode === 'results'
          ? `No recent results in ${leagueScope}.`
      : `No betting-open fixtures in ${leagueScope}.`;
  for (const round of visibleRounds) {
      elements.vfsEvents.append(vfsDisplayMode === 'results'
        ? renderVfsResultCard(round)
        : renderVfsRoundCard(round));
  }
  elements.vfsEvents.hidden = ['tables', 'history'].includes(vfsDisplayMode);
  elements.leagueSource.hidden = vfsDisplayMode !== 'tables';
  elements.vfsMarketTabs.hidden = vfsDisplayMode !== 'matches';
  elements.vfsQuickPicks.hidden = vfsDisplayMode !== 'matches';
  elements.vfsHistoryView.hidden = vfsDisplayMode !== 'history';
  elements.vfsSignIn.hidden = ['history', 'tables', 'results'].includes(vfsDisplayMode);
  elements.vfsMatchdayClock.textContent = vfsDisplayMode === 'live'
    ? activeVfsRound
      ? `LIVE · ${vfsMinute(activeVfsRound)} · ${liveRounds.length} MATCH${liveRounds.length === 1 ? '' : 'ES'}`
      : liveRounds.length ? `${liveRounds.length} LIVE MATCH${liveRounds.length === 1 ? '' : 'ES'}` : 'NO LIVE MATCHES'
    : vfsDisplayMode === 'visualizer'
      ? activeVfsRound
        ? `LIVE · ${vfsMinute(activeVfsRound)}`
        : liveRounds.length ? 'SELECT A LIVE MATCH' : 'NO LIVE MATCHES'
    : vfsDisplayMode === 'results'
      ? `${visibleRounds.length} RECENT RESULT${visibleRounds.length === 1 ? '' : 'S'}`
    : vfsDisplayMode === 'history' ? 'MY TICKETS'
      : bettingRounds.length
        ? activeVfsMatchdayId === 'ALL'
          ? `${bettingRounds.length} OPEN · NEXT CLOSES IN ${countdownText(
            [...bettingRounds].sort((left, right) =>
              Date.parse(left.betting_closes_at) - Date.parse(right.betting_closes_at)
            )[0].betting_closes_at
          )}`
          : `CLOSES IN ${countdownText(bettingRounds[0].betting_closes_at)}`
        : vfsDisplayMode === 'tables' ? 'LEAGUE TABLE' : 'WAITING';
  for (const tab of elements.vfsMarketTabs.querySelectorAll('[data-vfs-market]')) {
    tab.setAttribute('aria-selected', String(tab.dataset.vfsMarket === vfsMarketCategory));
  }
  elements.vfsPlaceBet.disabled = !authToken || selectedVfsMarkets.length === 0;
  for (const button of elements.vfsQuickPicks.querySelectorAll('[data-vfs-quick-pick]')) {
    button.disabled = !authToken || bettingRounds.length === 0;
  }
  elements.practiceMatch.hidden = !activeVfsRound ||
    activeVfsRound.status !== 'RUNNING' || vfsDisplayMode !== 'visualizer';
  if (activeVfsRound) {
    elements.practiceHomeName.textContent = activeVfsRound.home_team;
    elements.practiceAwayName.textContent = activeVfsRound.away_team;
    elements.practiceStatus.textContent = 'IN PLAY';
    elements.practiceScore.textContent = activeVfsRound.home_goals === null ||
      activeVfsRound.away_goals === null
      ? '— — —'
      : `${activeVfsRound.home_goals} — ${activeVfsRound.away_goals}`;
    elements.practiceMinute.textContent = vfsMinute(activeVfsRound);
    elements.practicePossession.textContent = 'LIVE MATCH';
  } else {
    elements.practiceHomeName.textContent = '—';
    elements.practiceAwayName.textContent = '—';
    elements.practiceScore.textContent = '— — —';
    elements.practiceStatus.textContent = 'WAITING';
    elements.practiceMinute.textContent = '—';
    elements.practicePossession.textContent = 'MATCH STATUS';
  }
  elements.practicePitch.hidden = !activeVfsRound || vfsPresentationMode !== 'simulation';
  for (const button of document.querySelectorAll('[data-vfs-presentation]')) {
    button.setAttribute('aria-pressed', String(button.dataset.vfsPresentation === vfsPresentationMode));
  }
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
      throw new Error('Virtual Football is temporarily unavailable.');
    }
    renderVirtualFootballState(payload);
  } catch (error) {
    console.error('[CLIENT] Virtual football data refresh failed.', error);
    virtualFootballState = { leagues: [], matches: [], rounds: [] };
    activeVfsRound = null;
    activeVfsLeagueCode = 'ALL';
    activeVfsMatchdayId = 'ALL';
    selectedLiveRoundId = null;
    practiceVisualRoundId = null;
    practiceBallTrail = [];
    vfsLeagueOptionSignature = null;
    vfsMatchdayOptionSignature = null;
    selectedVfsMarkets = [];
    renderVfsAccumulatorSelections();
    selectSlipType('none');
    populateVfsLeagueSelect([]);
    renderVfsMatchdayOptions([]);
    elements.hubVfsStatus.textContent = 'UNAVAILABLE';
    elements.vfsCount.textContent = 'UNAVAILABLE';
    elements.vfsEmpty.hidden = vfsDisplayMode === 'history';
    elements.vfsEmpty.textContent = 'Virtual Football is temporarily unavailable.';
    showMessage(elements.vfsMessage, 'Virtual Football is temporarily unavailable.', 'error');
    elements.vfsEvents.replaceChildren();
    elements.vfsMatchdayClock.textContent = 'UNAVAILABLE';
    renderLeagueCatalog([]);
    elements.leagueSourceEmpty.hidden = false;
    elements.practiceMatch.hidden = true;
    updateVirtualFootballAction();
  } finally {
    virtualFootballPolling = false;
  }
}

function renderPracticeMatch(timestamp) {
  if (activeVfsRound?.status !== 'RUNNING' ||
      vfsDisplayMode !== 'visualizer' ||
      vfsPresentationMode !== 'simulation') return;
  const seed = [...String(activeVfsRound.round_id)].reduce((value, character) =>
    (value * 31 + character.charCodeAt(0)) % 10_000, 7);
  const visualTime = timestamp / 1000;
  const homePossession = Math.sin(visualTime / 8 + seed) > 0;
  const attackProgress = (Math.sin(visualTime * 1.65 + seed) + 1) / 2;
  const attackDirection = homePossession ? 1 : -1;

  for (const [index, player] of practicePlayers.entries()) {
    const baseX = Number(player.dataset.x);
    const baseY = Number(player.dataset.y);
    const teamDirection = Number(player.dataset.direction);
    const isPossessing = (teamDirection === 1) === homePossession;
    const phase = visualTime * 1.15 + index * 1.71 + seed / 100;
    const movement = isPossessing ? 18 + attackProgress * 38 : -12 - attackProgress * 15;
    const x = Math.max(54, Math.min(946,
      baseX + teamDirection * movement + Math.sin(phase) * 13));
    const y = Math.max(55, Math.min(505,
      baseY + Math.cos(phase * 0.72) * 17 + Math.sin(phase * 0.35) * 5));
    player.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
  }

  const ballX = 500 + attackDirection * (45 + attackProgress * 245) +
    Math.sin(visualTime * 3.2 + seed) * 24;
  const ballY = 280 + Math.sin(visualTime * 2.1 + seed / 4) * 148;
  const point = { x: ballX.toFixed(1), y: ballY.toFixed(1) };
  practiceBallTrail.push(point);
  if (practiceBallTrail.length > 12) practiceBallTrail.shift();
  elements.practiceBall.setAttribute('cx', point.x);
  elements.practiceBall.setAttribute('cy', point.y);
  elements.practiceBallGlow.setAttribute('cx', point.x);
  elements.practiceBallGlow.setAttribute('cy', point.y);
  elements.practiceBallTrail.setAttribute('d', practiceBallTrail.map((position, index) =>
    `${index === 0 ? 'M' : 'L'} ${position.x} ${position.y}`
  ).join(' '));
  const possessingTeam = homePossession ? activeVfsRound.home_team : activeVfsRound.away_team;
  const action = attackProgress > 0.78 ? 'ATTACK BUILDING'
    : attackProgress < 0.2 ? 'DEFENSIVE SHAPE' : 'MIDFIELD PLAY';
  elements.practicePossession.textContent = `${possessingTeam.toUpperCase()} · ${action}`;
}

function getOnDemandPlayGeometry({ actionType, distanceM, playerNumber, side }) {
  const direction = side === 'HOME' ? 1 : -1;
  const formations = {
    HOME: [
      [80, 280], [210, 100], [210, 220], [210, 340], [210, 460],
      [390, 150], [400, 280], [390, 410], [570, 150], [585, 280], [570, 410]
    ],
    AWAY: [
      [920, 280], [790, 100], [790, 220], [790, 340], [790, 460],
      [610, 150], [600, 280], [610, 410], [430, 150], [415, 280], [430, 410]
    ]
  };
  const [startX, startY] = formations[side]?.[Number(playerNumber) - 1] ??
    formations.HOME[9];
  const endX = Math.max(64, Math.min(936, startX + direction * distanceM * 7.5));
  const endY = actionType === 'SHOT' ? 280 : startY + (playerNumber % 2 ? 26 : -26);
  const controlX = (startX + endX) / 2;
  const controlY = Math.max(58, Math.min(502, (startY + endY) / 2 - 62));
  return { startX, startY, endX, endY, controlX, controlY };
}

function renderOnDemandActionAnimation(timestamp) {
  if (!onDemandActionAnimation || activeView !== 'on-demand') return;
  const { actionType, distanceM, playerNumber, side, startedAt } = onDemandActionAnimation;
  const { startX, startY, endX, endY, controlX, controlY } =
    getOnDemandPlayGeometry(onDemandActionAnimation);
  const progress = Math.min(1, Math.max(0, (timestamp - startedAt) / 1800));
  const eased = 1 - (1 - progress) ** 3;
  const inverse = 1 - eased;
  const ballX = inverse ** 2 * startX + 2 * inverse * eased * controlX + eased ** 2 * endX;
  const ballY = inverse ** 2 * startY + 2 * inverse * eased * controlY + eased ** 2 * endY;

  if (actionType === 'DRIBBLE') {
    const playerX = startX + (endX - startX) * eased * 0.75;
    const playerY = startY + (endY - startY) * eased * 0.75;
    elements.onDemandMarker.setAttribute('transform',
      `translate(${playerX.toFixed(1)} ${playerY.toFixed(1)})`);
  }
  elements.onDemandBall.setAttribute('cx', ballX.toFixed(1));
  elements.onDemandBall.setAttribute('cy', ballY.toFixed(1));

  if (progress === 1) {
    onDemandActionAnimation = null;
    renderOnDemandFootball();
  }
}

function renderOnDemandActionLog(match) {
  elements.onDemandActionLog.replaceChildren();
  if (!match?.actions.length) {
    elements.onDemandActionLog.append(node('p', 'history-empty',
      'Actions appear when a player joins and plays.'));
    return;
  }
  for (const action of [...match.actions].reverse()) {
    const item = node('div', 'on-demand-action-item');
    const heading = node('strong', '', `${action.side} #${action.playerNumber} · ${action.actionType}`);
    const detail = node('span', '', `${action.distanceM} m · ${action.outcome} · ${action.homeGoals}–${action.awayGoals}`);
    item.append(heading, detail);
    elements.onDemandActionLog.append(item);
  }
}

function updateOnDemandPlayerMarker(match) {
  if (!match) return;
  elements.onDemandMarker.setAttribute('visibility',
    match.participantSide ? 'visible' : 'hidden');
  if (!match.participantSide || onDemandActionAnimation) return;
  const side = match.participantSide;
  const geometry = getOnDemandPlayGeometry({
    actionType: 'PASS',
    distanceM: 5,
    playerNumber: Number(elements.onDemandPlayer.value),
    side
  });
  elements.onDemandMarker.setAttribute('class',
    `practice-player ${side === 'HOME' ? 'home' : 'away'}-player`);
  elements.onDemandMarker.setAttribute('transform',
    `translate(${geometry.startX} ${geometry.startY})`);
  elements.onDemandPlayerNumber.textContent = String(elements.onDemandPlayer.value);
}

function renderOnDemandMatchList() {
  elements.onDemandMatchList.replaceChildren();
  if (!onDemandMatches.length) {
    elements.onDemandMatchList.append(node('p', 'history-empty',
      'No matches are available right now.'));
    return;
  }
  for (const match of onDemandMatches) {
    const card = node('article', 'on-demand-match-card');
    const heading = node('div', 'on-demand-match-card-heading');
    heading.append(
      node('span', 'vfs-live-tag', match.status === 'RUNNING' ? 'LIVE NOW' : 'FULL TIME'),
      node('small', '', match.leagueName)
    );
    const teams = node('strong', 'on-demand-match-card-score',
      `${match.homeTeam} ${match.homeGoals} – ${match.awayGoals} ${match.awayTeam}`);
    const details = node('span', 'on-demand-match-card-details',
      `${match.participantCount}/2 players · ${match.status === 'RUNNING' ? 'In play' : 'Full time'}`);
    const button = node('button', 'button button-outline on-demand-match-action',
      match.participantSide ? 'Watch match' : match.canJoin ? 'Join match' : 'Watch match');
    button.type = 'button';
    button.addEventListener('click', () => {
      selectedOnDemandMatchId = match.matchId;
      setOnDemandView('watch');
      renderOnDemandFootball();
      if (match.participantSide || !match.canJoin) {
        return;
      } else {
        void joinOnDemandMatch(match.matchId);
      }
    });
    card.append(heading, teams, details, button);
    elements.onDemandMatchList.append(card);
  }
}

function setOnDemandView(view) {
  if (!['watch', 'scores'].includes(view)) return;
  onDemandView = view;
  elements.onDemandWatchView.hidden = view !== 'watch';
  elements.onDemandScoresView.hidden = view !== 'scores';
  for (const button of elements.onDemandViewTabs) {
    button.setAttribute('aria-pressed', String(button.dataset.onDemandView === view));
  }
}

function renderOnDemandScores() {
  elements.onDemandScoresList.replaceChildren();
  if (!onDemandMatches.length) {
    elements.onDemandScoresList.append(node('p', 'history-empty',
      'No scores are available right now.'));
    return;
  }

  for (const match of onDemandMatches) {
    const card = node('article', 'on-demand-score-card');
    const heading = node('div', 'on-demand-score-heading');
    heading.append(
      node('span', 'on-demand-score-league', match.leagueName),
      node('span', 'vfs-live-tag', match.status === 'RUNNING' ? 'LIVE' : 'FULL TIME')
    );
    const scoreboard = node('div', 'on-demand-score-summary');
    scoreboard.append(
      node('strong', '', match.homeTeam),
      node('b', '', `${match.homeGoals} – ${match.awayGoals}`),
      node('strong', '', match.awayTeam)
    );
    card.append(heading, scoreboard);

    const goals = (Array.isArray(match.actions) ? match.actions : [])
      .filter((action) => action.outcome === 'GOAL')
      .slice()
      .reverse();
    const goalList = node('div', 'on-demand-goal-list');
    if (!goals.length) {
      goalList.append(node('p', 'on-demand-no-goals', 'No goals scored yet.'));
    } else {
      for (const goal of goals) {
        const elapsed = Math.max(0,
          Date.parse(goal.createdAt) - Date.parse(match.startedAt));
        const minute = Number.isFinite(elapsed)
          ? `${Math.floor(elapsed / 60_000) + 1}′`
          : '—';
        const team = goal.side === 'HOME' ? match.homeTeam : match.awayTeam;
        const row = node('div', 'on-demand-goal-row');
        row.append(
          node('span', 'on-demand-goal-minute', minute),
          node('strong', '', team),
          node('span', '', `#${goal.playerNumber}`)
        );
        goalList.append(row);
      }
    }
    const watchButton = node('button', 'button button-outline on-demand-match-action',
      match.status === 'RUNNING' ? 'Watch match' : 'View match');
    watchButton.type = 'button';
    watchButton.addEventListener('click', () => {
      selectedOnDemandMatchId = match.matchId;
      setOnDemandView('watch');
      renderOnDemandFootball();
    });
    card.append(goalList, watchButton);
    elements.onDemandScoresList.append(card);
  }
}

function renderOnDemandClock(match) {
  if (!match) {
    elements.onDemandMatchClock.textContent = '00:00';
    return;
  }
  if (match.status === 'COMPLETED') {
    elements.onDemandMatchClock.textContent = 'FULL TIME';
    return;
  }
  const elapsedMs = Math.max(0, Date.now() + serverClockOffset - Date.parse(match.startedAt));
  const elapsedSeconds = Math.min(ON_DEMAND_MATCH_DURATION_SECONDS, Math.floor(elapsedMs / 1000));
  const minutes = Math.floor(elapsedSeconds / 60).toString().padStart(2, '0');
  const seconds = (elapsedSeconds % 60).toString().padStart(2, '0');
  elements.onDemandMatchClock.textContent = `LIVE · ${minutes}:${seconds}`;
}

function renderOnDemandFootball() {
  renderOnDemandMatchList();
  renderOnDemandScores();
  setOnDemandView(onDemandView);
  const match = onDemandMatches.find((entry) => entry.matchId === selectedOnDemandMatchId) ?? null;
  elements.onDemandCurrentMatch.hidden = !match;
  elements.onDemandArenaStatus.textContent = `${onDemandMatches.filter((entry) =>
    entry.status === 'RUNNING'
  ).length} LIVE`;
  if (!match) {
    elements.onDemandJoin.hidden = true;
    elements.onDemandActionForm.hidden = true;
    return;
  }
  elements.onDemandLeagueName.textContent = match.leagueName;
  elements.onDemandMatchStatus.textContent = match.status === 'RUNNING' ? 'IN PLAY' : 'FULL TIME';
  elements.onDemandYourSide.textContent = match.participantSide
    ? `YOU · ${match.participantSide}`
    : authToken ? 'SPECTATING' : 'SIGN IN TO JOIN';
  elements.onDemandHomeTeam.textContent = match.homeTeam;
  elements.onDemandAwayTeam.textContent = match.awayTeam;
  elements.onDemandScore.textContent = `${match.homeGoals} — ${match.awayGoals}`;
  elements.onDemandParticipants.textContent =
    `${match.participantCount} / 2 PLAYER${match.participantCount === 1 ? '' : 'S'}`;
  const latestAction = match.actions?.[0];
  elements.onDemandLastAction.textContent = latestAction
    ? `${latestAction.side} #${latestAction.playerNumber} · ${latestAction.actionType} · ${latestAction.outcome}`
    : 'Kickoff ready';
  renderOnDemandClock(match);
  updateOnDemandPlayerMarker(match);
  elements.onDemandJoin.hidden = !match.canJoin || Boolean(match.participantSide);
  elements.onDemandActionForm.hidden =
    !match.participantSide || match.status !== 'RUNNING';
  elements.onDemandSubmit.disabled = !match.participantSide ||
    match.status !== 'RUNNING' || onDemandActionSubmitting ||
    Boolean(onDemandActionAnimation);
  renderOnDemandActionLog(match);
}

async function refreshOnDemandFootball() {
  if (onDemandPolling) return;
  onDemandPolling = true;
  try {
    const payload = await request('/api/vfs/on-demand');
    if (!Array.isArray(payload.matches) || !Number.isFinite(payload.serverEpochMs)) {
      throw new Error('The on-demand football service returned an invalid response.');
    }
    serverClockOffset = payload.serverEpochMs - Date.now();
    onDemandMatches = payload.matches;
    if (selectedOnDemandMatchId &&
        !onDemandMatches.some((match) => match.matchId === selectedOnDemandMatchId)) {
      selectedOnDemandMatchId = null;
    }
    if (!selectedOnDemandMatchId && authToken) {
      selectedOnDemandMatchId = onDemandMatches.find((match) =>
        match.participantSide !== null
      )?.matchId ?? null;
    }
    renderOnDemandFootball();
    if (!authToken) {
      showMessage(elements.onDemandMessage,
        'Sign in to start or join a match. Live matches and scores are available to browse.');
    } else if (!onDemandMatches.length) {
      showMessage(elements.onDemandMessage, 'No matches are available right now. Start one when you’re ready.');
    }
  } catch (error) {
    console.error('[CLIENT] On-demand football refresh failed.', error);
    showMessage(elements.onDemandMessage, 'On-Demand Football is temporarily unavailable.', 'error');
    elements.onDemandArenaStatus.textContent = 'UNAVAILABLE';
  } finally {
    onDemandPolling = false;
  }
}

async function startOnDemandMatch(event) {
  event.preventDefault();
  if (!authToken) {
    showMessage(elements.onDemandMessage, 'A verified sign-in is required to start a match.', 'error');
    if (!auth?.currentUser) elements.signIn.click();
    return;
  }
  elements.onDemandStart.disabled = true;
  try {
    const result = await request('/api/vfs/on-demand', {
      method: 'POST',
      body: { leagueCode: elements.onDemandLeague.value },
      idempotencyKey: setIdempotencyKey()
    });
    selectedOnDemandMatchId = result.match.matchId;
    setOnDemandView('watch');
    showMessage(elements.onDemandMessage, 'Match started.', 'success');
    await refreshOnDemandFootball();
  } catch (error) {
    console.error('[CLIENT] Could not start on-demand football match.', error);
    showMessage(elements.onDemandMessage,
      error.message || 'Could not start the on-demand match.', 'error');
  } finally {
    elements.onDemandStart.disabled = false;
  }
}

async function joinOnDemandMatch(matchId) {
  if (!authToken) {
    showMessage(elements.onDemandMessage, 'A verified sign-in is required to join this match.', 'error');
    if (!auth?.currentUser) elements.signIn.click();
    return;
  }
  try {
    const result = await request(`/api/vfs/on-demand/${matchId}/join`, { method: 'POST' });
    selectedOnDemandMatchId = result.match.matchId;
    onDemandMatches = [
      result.match,
      ...onDemandMatches.filter((match) => match.matchId !== result.match.matchId)
    ];
    setOnDemandView('watch');
    showMessage(elements.onDemandMessage, 'You joined the away side.', 'success');
    renderOnDemandFootball();
  } catch (error) {
    console.error('[CLIENT] Could not join on-demand football match.', error);
    showMessage(elements.onDemandMessage, error.message || 'Could not join this match.', 'error');
    await refreshOnDemandFootball();
  }
}

async function submitOnDemandAction(event) {
  event.preventDefault();
  const match = onDemandMatches.find((entry) => entry.matchId === selectedOnDemandMatchId);
  if (!match?.participantSide || match.status !== 'RUNNING' || onDemandActionSubmitting) return;
  onDemandActionSubmitting = true;
  renderOnDemandFootball();
  try {
    const result = await request(`/api/vfs/on-demand/${match.matchId}/actions`, {
      method: 'POST',
      body: {
        playerNumber: Number(elements.onDemandPlayer.value),
        actionType: elements.onDemandAction.value,
        distanceM: Number(elements.onDemandDistance.value)
      },
      idempotencyKey: setIdempotencyKey()
    });
    const updatedMatch = result.match;
    selectedOnDemandMatchId = updatedMatch.matchId;
    onDemandMatches = [
      updatedMatch,
      ...onDemandMatches.filter((entry) => entry.matchId !== updatedMatch.matchId)
    ];
    const action = updatedMatch.actions[0];
    if (action) {
      onDemandActionAnimation = { ...action, startedAt: performance.now() };
      elements.onDemandMarker.setAttribute('class',
        `practice-player ${action.side === 'HOME' ? 'home' : 'away'}-player`);
      elements.onDemandPlayerNumber.textContent = String(action.playerNumber);
      const { startX, startY, endX, endY, controlX, controlY } =
        getOnDemandPlayGeometry(action);
      elements.onDemandMarker.setAttribute('transform',
        `translate(${startX} ${startY})`);
      elements.onDemandMarker.setAttribute('transform', `translate(${startX} ${startY})`);
      elements.onDemandBall.setAttribute('cx', String(startX));
      elements.onDemandBall.setAttribute('cy', String(startY));
      elements.onDemandTarget.setAttribute('cx', String(endX));
      elements.onDemandTarget.setAttribute('cy', String(endY));
      elements.onDemandTarget.classList.add('is-visible');
      elements.onDemandTrajectory.setAttribute('d',
        `M ${startX} ${startY} Q ${controlX} ${controlY} ${endX} ${endY}`);
      elements.onDemandTrajectory.classList.add('is-visible');
      showMessage(elements.onDemandActionMessage,
        `${action.outcome} · ${action.side} #${action.playerNumber} · ${action.actionType} · ${action.distanceM} m`,
        action.outcome === 'GOAL' ? 'success' : '');
    }
    renderOnDemandFootball();
  } catch (error) {
    console.error('[CLIENT] Could not submit on-demand football action.', error);
    showMessage(elements.onDemandActionMessage,
      error.message || 'Could not submit that play.', 'error');
  } finally {
    onDemandActionSubmitting = false;
    renderOnDemandFootball();
  }
}

function renderBalances(account) {
  const promo = money(account?.promo_balance);
  const withdrawable = money(account?.withdrawable_balance);
  availableBalance = account
    ? Number(account.promo_balance ?? 0) + Number(account.withdrawable_balance ?? 0)
    : 0;
  withdrawableBalance = account ? Number(account.withdrawable_balance ?? 0) : 0;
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
  if (wager.wager_type === 'SPORTS_ACCUMULATOR') return 'Sports Accumulator';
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

function isWinningWager(wager) {
  return String(wager.status ?? '').toUpperCase() === 'WON';
}

function renderWagerTicket(wager) {
  const status = String(wager.status ?? 'OPEN').replaceAll('_', ' ');
  const won = isWinningWager(wager);
  const card = node(
    'details',
    `ticket-card module-wager-card${won ? ' ticket-won' : ''}`
  );
  card.dataset.wagerId = wager.wager_id;

  const summary = node('summary', 'ticket-summary');
  const identity = node('div', 'ticket-summary-identity');
  const statusLine = node('div', 'ticket-status-line');
  statusLine.append(
    node('span', 'ticket-type', wager.wager_type),
    node('span', `ticket-status${won ? ' ticket-status-win' : ''}`, won ? '✓ WIN' : status)
  );
  identity.append(statusLine, node('strong', 'ticket-event-title', wagerTitle(wager)));

  const stats = node('div', 'ticket-summary-stats');
  stats.append(
    node('span', '', `STAKE ${money(wager.stake)}`),
    node('span', won ? 'ticket-payout-win' : '', `${won ? 'PAYOUT' : 'RETURN'} ${money(wager.payout)}`)
  );
  summary.append(identity, stats);

  const details = node('div', 'ticket-details');
  details.append(
    node('strong', 'ticket-detail-event', wagerTitle(wager)),
    node('span', 'ticket-detail-selection', wager.selection_label ?? marketLabel(wager.selection_key)),
    node('small', 'ticket-detail-meta', `${wager.wager_id.slice(0, 8)} · ${formatWhen(wager.placed_at)}`)
  );
  const multiplier = wager.settled_multiplier ?? wager.auto_cashout ?? wager.odds;
  if (multiplier) details.append(node('small', 'ticket-detail-meta', `ODDS ${formatMultiplier(multiplier)}`));
  if (isCashoutAvailable(wager)) {
    const actions = node('div', 'ticket-actions');
    actions.append(createCashoutButton(wager));
    details.append(actions);
  }
  card.append(summary, details);
  return card;
}

function showTicketWinNotice(wager) {
  const notice = elements.ticketWinNotice;
  notice.replaceChildren(
    node('span', 'ticket-win-label', '✓ WINNING TICKET'),
    node('strong', '', wagerTitle(wager)),
    node('span', '', `PAYOUT ${money(wager.payout)}`)
  );
  notice.hidden = false;
  notice.classList.remove('is-visible');
  void notice.offsetWidth;
  notice.classList.add('is-visible');
  if (winNoticeTimeout) clearTimeout(winNoticeTimeout);
  winNoticeTimeout = setTimeout(() => {
    notice.classList.remove('is-visible');
    notice.hidden = true;
  }, 6500);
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
      target.append(renderWagerTicket(wager));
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
    const wagers = Array.isArray(payload.wagers) ? payload.wagers : [];
    if (wagerHistoryLoaded[type]) {
      const previousWinners = new Set(wagerHistory[type].filter(isWinningWager).map((wager) => wager.wager_id));
      const newWinner = wagers.find((wager) =>
        isWinningWager(wager) && !previousWinners.has(wager.wager_id)
      );
      if (newWinner) showTicketWinNotice(newWinner);
    }
    wagerHistory[type] = wagers;
    wagerHistoryLoaded[type] = true;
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
  const pageCount = Math.max(1, Math.ceil(ledgerEntries.length / ledgerPageSize));
  ledgerPage = Math.min(ledgerPage, pageCount - 1);
  elements.ledgerEntryCount.textContent = String(ledgerEntries.length);
  elements.ledgerPageStatus.textContent = `Page ${ledgerPage + 1} of ${pageCount}`;
  elements.ledgerPrevious.disabled = !authToken || ledgerPage === 0;
  elements.ledgerNext.disabled = !authToken || ledgerPage >= pageCount - 1;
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
  const pageEntries = ledgerEntries.slice(
    ledgerPage * ledgerPageSize,
    (ledgerPage + 1) * ledgerPageSize
  );
  for (const entry of pageEntries) {
    const gameLabel = {
      SPIN_MATCH: 'SPIN MATCH',
      DOUBLE_SPIN: 'DOUBLE SPIN',
      JET: 'SOVEREIGN JET'
    }[entry.casino_game_code];
    const label = gameLabel
      ? `${gameLabel} · ${String(entry.entry_type ?? '').replaceAll('_', ' ')}`
      : String(entry.entry_type ?? 'ACCOUNT_ACTIVITY').replaceAll('_', ' ');
    const reference = entry.withdrawal_id
      ? `${entry.withdrawal_id.slice(0, 8)} · ${String(entry.withdrawal_status).replaceAll('_', ' ')}`
      : entry.wager_id
        ? `${entry.wager_id.slice(0, 8)} · ${String(entry.wager_status ?? 'RECORDED').replaceAll('_', ' ')}`
        : entry.casino_wager_id
          ? `${entry.casino_wager_id.slice(0, 8)} · ${String(entry.wager_status ?? 'SETTLED')}`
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
    ledgerPage = 0;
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
    elements.profileFirstName.value = '';
    elements.profileLastName.value = '';
    elements.profileCountry.value = '';
    elements.profileEmail.value = '';
    elements.profileNameDisplay.textContent = 'Not signed in';
    setProfileSaveStatus('Sign in to create your account.');
    renderKycStatus('NOT_SUBMITTED');
    elements.kycAdminTools.hidden = true;
    updateActionState();
    return;
  }
  if (!force && accountLoadedUid === uid) return;
  try {
    const payload = await request('/api/account/me');
    accountProfile = payload.profile ? { ...payload.profile, uid } : null;
    accountLoadedUid = uid;
    elements.profileFirstName.value = payload.profile?.firstName ?? '';
    elements.profileLastName.value = payload.profile?.lastName ?? '';
    elements.profileEmail.value = payload.profile?.email ?? auth.currentUser?.email ?? '';
    elements.profileCountry.value = payload.profile?.countryCode ?? '';
    elements.profileNameDisplay.textContent = accountProfile
      ? `${accountProfile.firstName} ${accountProfile.lastName}`
      : 'Not set';
    elements.kycCountry.value = payload.kycCountryCode ?? payload.profile?.countryCode ?? '';
    setProfileSaveStatus(accountProfile ? 'Profile saved.' : 'Save your profile to continue.',
      accountProfile ? 'success' : '');
    renderKycStatus(payload.kycStatus ?? 'NOT_SUBMITTED', payload.kycReviewNote ?? '');
    elements.kycAdminTools.hidden = !payload.isAdmin;
    updateActionState();
    if (payload.isAdmin) await loadKycQueue();
  } catch (error) {
    console.error('[CLIENT] Account profile refresh failed.', error);
    setProfileSaveStatus('Profile could not be loaded.', 'error');
    renderKycStatus('UNKNOWN');
    updateActionState();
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
    if (typeof payload?.error === 'string' &&
        payload.error !== 'The request could not be completed.') {
      throw new Error(payload.error);
    }
    throw new Error(response.status === 413
      ? 'Identity documents must be no larger than 5 MB.'
      : `Identity document could not be submitted (HTTP ${response.status}).`);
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
  const footballOdds = selectedSportsMarkets.reduce((product, selection) =>
    product * Number(selection.odds), selectedSportsMarkets.length ? 1 : 0);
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

  const liveMultiplier = Number(currentRound?.multiplier);
  for (const panel of aviatorPanels) {
    const stake = Number(panel.stake.value);
    const autoTarget = Number(panel.autoCashout.value);
    const targetMultiplier = autoTarget >= 1
      ? autoTarget
      : liveMultiplier >= 1 && currentRound?.status === 'RUNNING' ? liveMultiplier : 0;
    panel.odds.textContent = liveMultiplier >= 1 && currentRound?.status === 'RUNNING'
      ? formatMultiplier(liveMultiplier)
      : autoTarget >= 1 ? `${autoTarget.toFixed(2)}x TARGET` : '—';
    panel.potentialReturn.textContent = stake > 0 && targetMultiplier >= 1
      ? money((stake * targetMultiplier).toFixed(4))
      : '$0.00';
  }
}

function updateClock() {
  const text = new Date(Date.now() + serverClockOffset).toLocaleTimeString('en-GB', {
    timeZone: 'UTC', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  });
  elements.serverClock.textContent = text;
  if (currentRound?.status === 'BETTING' && currentRound.bettingClosesAt) {
    const remaining = Date.parse(currentRound.bettingClosesAt) - (Date.now() + serverClockOffset);
    const countdown = countdownText(currentRound.bettingClosesAt);
    elements.bettingWindow.textContent = remaining > 0
      ? `BETTING CLOSES IN ${countdown}`
      : 'FLIGHT STARTING…';
    elements.flightMessage.textContent = remaining > 0
      ? `Next flight in ${countdown}.`
      : 'Flight starting…';
    updateActionState();
  }
}

function showSelectionInSlip() {
  const form = selectedSlipType === 'vfs' ? elements.vfsForm : elements.footballForm;
  form.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function setActiveView(view, selectedLink = null) {
  if (view === 'bets') view = 'account';
  if (view === 'vfs-international') {
    vfsInternationalMode = true;
    activeVfsLeagueCode = INTERNATIONAL_VFS_CODES.find((code) =>
      virtualFootballState.leagues.some((league) => String(league.league_code) === code)
    ) ?? 'UCL';
    activeVfsMatchdayId = 'ALL';
    vfsDisplayMode = 'matches';
    for (const tab of document.querySelectorAll('[data-vfs-view]')) {
      tab.setAttribute('aria-selected', String(tab.dataset.vfsView === 'matches'));
    }
    view = 'vfs';
  }
  const previousView = activeView;
  activeView = view;
  for (const section of document.querySelectorAll('[data-view-membership]')) {
    const memberships = section.dataset.viewMembership.split(/\s+/);
    section.hidden = !memberships.includes(activeView);
  }
  document.querySelector('.app-layout').classList.toggle('has-right-rail',
    ['markets', 'sports', 'live', 'favorites', 'vfs'].includes(activeView));
  if (activeView === 'vfs' && selectedSlipType === 'football') {
    selectedSportsMarkets = [];
    renderSportsAccumulatorSelections();
    selectSlipType('none');
  } else if (['markets', 'sports', 'live', 'favorites'].includes(activeView) &&
      selectedSlipType === 'vfs') {
    selectedVfsMarkets = [];
    renderVfsAccumulatorSelections();
    selectSlipType('none');
  }
  if (previousView === 'vfs' && ['markets', 'sports', 'live', 'favorites'].includes(activeView)) {
    selectedVfsMarkets = [];
    renderVfsAccumulatorSelections();
  }
  if (activeView === 'aviator') {
    if (selectedSlipType !== 'aviator') preAviatorSlipType = selectedSlipType;
    selectSlipType('aviator');
  } else if (selectedSlipType === 'aviator') {
    selectSlipType(preAviatorSlipType);
  }
  selectSlipType(selectedSlipType);
  const navView = activeView === 'vfs' && vfsInternationalMode
    ? 'vfs-international'
    : ({ aviator: 'aviator', practice: 'arena', 'on-demand': 'on-demand' })[activeView] ??
      activeView;
  const selectedNavView = selectedLink
    ? selectedLink.dataset.view ?? selectedLink.dataset.openView
    : navView;
  for (const link of document.querySelectorAll(
    '.left-nav .nav-link, .primary-nav a, .mobile-bottom-nav a'
  )) {
    const isSelected = (link.dataset.view ?? link.dataset.openView) === selectedNavView;
    link.classList.toggle('active', isSelected);
    if (isSelected) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (['markets', 'sports', 'live', 'favorites'].includes(activeView)) renderEventViews();
  if (activeView === 'vfs') void refreshVirtualFootballState();
  if (activeView === 'on-demand') void refreshOnDemandFootball();
  if (activeView === 'account') {
    void refreshAccountProfile(true);
    void refreshLedger();
  }
  refreshVisibleWagerHistory();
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
  syncAviatorPanelWagers(payload.aviator_wagers);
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

function renderCasinoForms() {
  const signedIn = Boolean(authToken);
  for (const form of document.querySelectorAll('[data-casino-form]')) {
    const gameCode = form.dataset.casinoForm;
    const round = casinoRounds.get(gameCode);
    form.elements.namedItem('roundId').value = round?.roundId ?? '';
    form.querySelector('[data-casino-commitment]').textContent = round?.seedHash ??
      (signedIn ? 'Preparing a committed round…' : 'Sign in to generate a round.');
    const button = form.querySelector('button[type="submit"]');
    button.disabled = !serviceOnline || (signedIn && !round) || form.dataset.submitting === 'true';
  }
}

async function refreshCasinoRounds() {
  if (!authToken) {
    casinoRounds.clear();
    renderCasinoForms();
    return;
  }
  if (casinoRoundRequesting) return;
  casinoRoundRequesting = true;
  try {
    const payload = await request('/api/casino/rounds');
    if (!Array.isArray(payload.rounds)) {
      throw new Error('The game-round service returned an invalid response.');
    }
    casinoRounds.clear();
    for (const round of payload.rounds) {
      if (typeof round.gameCode === 'string' &&
          typeof round.roundId === 'string' &&
          typeof round.seedHash === 'string') {
        casinoRounds.set(round.gameCode, round);
      }
    }
    renderCasinoForms();
  } catch (error) {
    console.error('[CLIENT] Could not prepare committed casino rounds.', error);
    for (const form of document.querySelectorAll('[data-casino-form]')) {
      const result = form.querySelector('[data-casino-result]');
      result.textContent = error.message || 'A committed game round could not be prepared.';
      result.dataset.state = 'error';
    }
  } finally {
    casinoRoundRequesting = false;
  }
}

function casinoOutcomeMessage(wager) {
  const outcome = wager.outcome ?? {};
  const result = wager.status === 'WON' ? `Won ${money(wager.payout)}.` : 'No payout this round.';
  if (wager.gameCode === 'SPIN_MATCH') {
    return `${outcome.color ?? 'Wheel'} · sector ${outcome.sector ?? '—'}. ${result}`;
  }
  if (wager.gameCode === 'DOUBLE_SPIN') {
    return `${outcome.first ?? '—'} + ${outcome.second ?? '—'} · ${
      outcome.matched ? 'Match' : 'No match'
    }. ${result}`;
  }
  return `Jet crashed at ${formatMultiplier(outcome.crashMultiplier)} · target ${
    formatMultiplier(outcome.targetMultiplier)
  }. ${result}`;
}

function renderCasinoProof(form, wager) {
  const proof = form.querySelector('[data-casino-proof]');
  const content = form.querySelector('[data-casino-proof-content]');
  content.textContent = [
    `Round: ${wager.roundId}`,
    `Published SHA-256 seed commitment: ${wager.serverSeedHash}`,
    `Revealed server seed: ${wager.serverSeed}`,
    `HMAC-SHA-256 outcome digest: ${wager.randomnessHash}`,
    `Digest input: ${wager.roundId}:${wager.idempotencyKey}:${wager.requestHash}`,
    'Verify SHA-256(seed) against the commitment, then recompute HMAC-SHA-256(seed, digest input).'
  ].join('\n');
  proof.hidden = false;
}

function createCasinoIdempotencyKey() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  window.crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function updateActionState() {
  const signedIn = Boolean(authToken);
  elements.footballSubmit.disabled = !serviceOnline || !signedIn || !selectedSportsMarkets.length ||
    Number(elements.footballStake.value) <= 0;
  const roundStatus = currentRound?.status;
  const aviatorBettingOpen = roundStatus === 'BETTING' && currentRound?.bettingClosesAt &&
    Date.parse(currentRound.bettingClosesAt) > Date.now() + serverClockOffset;
  const aviatorCanQueue = roundStatus === 'RUNNING';
  for (const panel of aviatorPanels) {
    const wager = getAviatorPanelWager(panel.index);
    const autoMode = aviatorPanelModes[panel.index] === 'auto';
    panel.submit.textContent = wager?.status === 'QUEUED'
      ? 'ARMED FOR NEXT FLIGHT'
      : wager?.status === 'OPEN'
        ? 'BET PLACED'
        : aviatorCanQueue ? 'QUEUE NEXT FLIGHT' : 'BET';
    panel.submit.disabled = !serviceOnline || !signedIn ||
      (!aviatorBettingOpen && !aviatorCanQueue) || Number(panel.stake.value) <= 0 ||
      (autoMode && Number(panel.autoCashout.value) < 1) || Boolean(wager) || panel.submitting;
    panel.cashout.disabled = !serviceOnline || !signedIn || roundStatus !== 'RUNNING' ||
      !wager || wager.status !== 'OPEN' || Boolean(wager.auto_cashout_x10000);
  }
  elements.withdrawalSubmit.disabled = !serviceOnline || !signedIn ||
    kycStatus !== 'APPROVED' || withdrawableBalance < 100 || withdrawalSubmitting;
  elements.profileSave.disabled = !serviceOnline || !signedIn || profileSaving;
  elements.kycSubmit.disabled = !serviceOnline || !signedIn ||
    !accountProfile || kycSubmitting || !['NOT_SUBMITTED', 'REJECTED'].includes(kycStatus);
  updateVirtualFootballAction();
  updatePotentialReturns();
  renderCasinoForms();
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
    elements.marketAccessMessage.textContent = 'Markets are temporarily unavailable.';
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
          const previousRoundId = currentRound?.roundId;
          renderFlight(payload.round);
          updatePotentialReturns();
          renderWagerHistory();
          if (payload.round?.roundId && payload.round.roundId !== previousRoundId) {
            void refreshState();
          }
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
  if (!globalThis.crypto?.randomUUID) throw new Error('Secure wager requests are unavailable in this browser.');
  return globalThis.crypto.randomUUID();
}

for (const form of document.querySelectorAll('[data-casino-form]')) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!authToken) {
      showMessage(elements.accountMessage, 'Sign in with a verified email before playing.');
      if (auth?.currentUser) openAuthDialog('login');
      else elements.signIn.click();
      return;
    }

    const gameCode = form.dataset.casinoForm;
    const roundId = form.querySelector('[name="roundId"]').value;
    const stake = form.querySelector('[name="stake"]').value;
    const selectionKey = form.querySelector('[name="selectionKey"]')?.value ??
      (gameCode === 'JET' ? 'TARGET' : '');
    const targetMultiplier = form.querySelector('[name="targetMultiplier"]')?.value;
    const result = form.querySelector('[data-casino-result]');
    const proof = form.querySelector('[data-casino-proof]');
    const button = form.querySelector('button[type="submit"]');
    const stage = form.closest('.casino-game-panel');
    if (!roundId || !stake) {
      result.textContent = 'A committed round and a valid stake are required.';
      result.dataset.state = 'error';
      return;
    }

    const idempotencyKey = createCasinoIdempotencyKey();
    form.dataset.submitting = 'true';
    button.disabled = true;
    stage.classList.add('is-playing');
    proof.hidden = true;
    result.textContent = 'Submitting wager to the server…';
    result.dataset.state = '';
    try {
      const wagerResponse = await request('/api/casino/play', {
        method: 'POST',
        body: {
          gameCode,
          roundId,
          selectionKey,
          stake,
          ...(targetMultiplier ? { targetMultiplier } : {})
        },
        idempotencyKey
      });
      if (!wagerResponse.wager) throw new Error('The game service returned no wager result.');
      result.textContent = casinoOutcomeMessage(wagerResponse.wager);
      result.dataset.state = wagerResponse.wager.status === 'WON' ? 'success' : 'loss';
      renderCasinoProof(form, wagerResponse.wager);
      await Promise.all([refreshState(), refreshCasinoRounds()]);
    } catch (error) {
      console.error('[CLIENT] Casino wager could not be completed.', error);
      result.textContent = error.message || 'The game service could not complete this wager.';
      result.dataset.state = 'error';
    } finally {
      form.dataset.submitting = 'false';
      stage.classList.remove('is-playing');
      renderCasinoForms();
    }
  });
}

elements.footballForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!selectedSportsMarkets.length || !authToken) return;
  try {
    const isAccumulator = selectedSportsMarkets.length > 1;
    const wagerRequest = isAccumulator
      ? {
          path: '/api/wager/football/accumulator',
          body: {
            selections: selectedSportsMarkets.map(({ fixtureId, marketId }) => ({ fixtureId, marketId })),
            stake: elements.footballStake.value
          }
        }
      : {
          path: '/api/wager/football',
          body: { marketId: selectedSportsMarkets[0].marketId, stake: elements.footballStake.value }
        };
    const result = await request(wagerRequest.path, {
      method: 'POST',
      body: wagerRequest.body,
      idempotencyKey: setIdempotencyKey()
    });
    showMessage(elements.footballMessage,
      `${isAccumulator ? 'Sports accumulator' : 'Wager'} ${result.wager.wagerId} placed.`,
      'success');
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

for (const panel of aviatorPanels) {
  panel.form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const round = currentRound;
    const bettingOpen = round?.status === 'BETTING' && round.bettingClosesAt &&
      Date.parse(round.bettingClosesAt) > Date.now() + serverClockOffset;
    const canQueue = round?.status === 'RUNNING';
    if (!authToken || (!bettingOpen && !canQueue) ||
        panel.submitting) return;
    if (getAviatorPanelWager(panel.index)) {
      showMessage(panel.message, 'This panel already has a wager or queued bet.', 'error');
      return;
    }
    const autoMode = aviatorPanelModes[panel.index] === 'auto';
    if (autoMode && !panel.autoCashout.value.trim()) {
      showMessage(panel.message, 'Enter an auto cash-out multiplier for Auto mode.', 'error');
      panel.autoCashout.focus();
      return;
    }
    const body = { roundId: round.roundId, stake: panel.stake.value.trim() };
    if (autoMode) body.autoCashout = panel.autoCashout.value.trim();
    const fingerprint = JSON.stringify(body);
    if (panel.requestFingerprint !== fingerprint) {
      panel.requestFingerprint = fingerprint;
      panel.idempotencyKey = null;
    }
    panel.submitting = true;
    updateActionState();
    try {
      if (!panel.idempotencyKey) panel.idempotencyKey = setIdempotencyKey();
      const result = await request('/api/wager/aviator', {
        method: 'POST',
        body,
        idempotencyKey: panel.idempotencyKey
      });
      aviatorPanelWagerIds[panel.index] = result.wager.wagerId;
      panel.requestFingerprint = null;
      panel.idempotencyKey = null;
      showMessage(panel.message, result.wager.status === 'QUEUED'
        ? `Wager ${result.wager.wagerId} reserved for the next flight.`
        : `Wager ${result.wager.wagerId} placed.`, 'success');
      await refreshState();
    } catch (error) {
      showMessage(panel.message, error.message || 'Wager could not be placed.', 'error');
      await refreshState();
    } finally {
      panel.submitting = false;
      updateActionState();
    }
  });
  panel.cashout.addEventListener('click', async () => {
    const wager = getAviatorPanelWager(panel.index);
    if (!authToken || !wager) return;
    await cashoutWager({
      wager_id: wager.wager_id,
      wager_type: 'AVIATOR',
      status: 'OPEN',
      auto_cashout: wager.auto_cashout_x10000
    });
  });
}

byId('refresh-state').addEventListener('click', refreshState);
byId('refresh-ledger').addEventListener('click', refreshLedger);
elements.ledgerPrevious.addEventListener('click', () => {
  if (ledgerPage === 0) return;
  ledgerPage -= 1;
  renderLedgerHistory();
});
elements.ledgerNext.addEventListener('click', () => {
  const pageCount = Math.max(1, Math.ceil(ledgerEntries.length / ledgerPageSize));
  if (ledgerPage >= pageCount - 1) return;
  ledgerPage += 1;
  renderLedgerHistory();
});
document.querySelectorAll('[data-refresh-history]').forEach((button) => {
  button.addEventListener('click', () => void refreshWagerHistory(button.dataset.refreshHistory));
});
document.querySelectorAll('[data-aviator-mode]').forEach((button) => {
  button.addEventListener('click', () => {
    const panel = button.dataset.panel === 'two' ? aviatorPanels[1] : aviatorPanels[0];
    const mode = button.dataset.aviatorMode;
    aviatorPanelModes[panel.index] = mode;
    panel.autoCashout.disabled = mode !== 'auto';
    panel.autoCashout.required = mode === 'auto';
    if (mode === 'manual') panel.autoCashout.value = '';
    panel.modeLabel.textContent = mode === 'auto' ? 'Auto cash-out' : 'Manual cash-out';
    for (const modeButton of panel.form.querySelectorAll('[data-aviator-mode]')) {
      const active = modeButton === button;
      modeButton.classList.toggle('button-primary', active);
      modeButton.classList.toggle('button-outline', !active);
      modeButton.setAttribute('aria-pressed', String(active));
    }
    if (mode === 'auto') panel.autoCashout.focus({ preventScroll: true });
    updateActionState();
  });
});
elements.vfsLeagueSelect.addEventListener('change', () => {
  activeVfsLeagueCode = elements.vfsLeagueSelect.value || 'ALL';
  vfsInternationalMode = INTERNATIONAL_VFS_CODES.includes(activeVfsLeagueCode);
  activeVfsMatchdayId = 'ALL';
  selectedLiveRoundId = null;
  expandedVfsRoundId = null;
  renderVirtualFootballState(virtualFootballState);
});
elements.vfsMatchdaySelect.addEventListener('change', () => {
  activeVfsMatchdayId = elements.vfsMatchdaySelect.value || 'ALL';
  selectedLiveRoundId = null;
  expandedVfsRoundId = null;
  renderVirtualFootballState(virtualFootballState);
});
elements.vfsMarketTabs.addEventListener('click', (event) => {
  const tab = event.target.closest('[data-vfs-market]');
  if (!tab) return;
  vfsMarketCategory = tab.dataset.vfsMarket;
  expandedVfsRoundId = null;
  renderVirtualFootballState(virtualFootballState);
});
elements.vfsQuickPicks.addEventListener('click', (event) => {
  const button = event.target.closest('[data-vfs-quick-pick]');
  if (button && !button.disabled) runVfsQuickPick(button.dataset.vfsQuickPick);
});
elements.vfsPlaceBet.addEventListener('click', () => {
  if (!authToken) {
    elements.vfsSignIn.click();
    return;
  }
  if (!selectedVfsMarkets.length) {
    showMessage(elements.vfsWagerMessage, 'Choose match odds or a quick pick before placing a bet.', 'error');
    return;
  }
  selectSlipType('vfs');
  showSelectionInSlip();
  elements.vfsForm.scrollIntoView({ behavior: 'smooth', block: 'center' });
  if (Number(elements.vfsStake.value) <= 0) {
    elements.vfsStake.focus({ preventScroll: true });
    showMessage(elements.vfsWagerMessage, 'Enter your stake below to place this wager.', 'error');
    return;
  }
  elements.vfsForm.requestSubmit();
});
document.querySelectorAll('[data-vfs-view]').forEach((tab) => {
  tab.addEventListener('click', () => {
    setVfsDisplayMode(tab.dataset.vfsView);
    if (tab.dataset.vfsView === 'history') void refreshWagerHistory('VFS');
  });
});
elements.practiceBack.addEventListener('click', () => setVfsDisplayMode('live'));
document.querySelector('[data-practice-back]').addEventListener('click', () => {
  setActiveView('arena');
  window.history.replaceState(null, '', '#arena');
});
elements.onDemandPlayer.addEventListener('change', () => {
  const match = onDemandMatches.find((entry) => entry.matchId === selectedOnDemandMatchId);
  updateOnDemandPlayerMarker(match);
});
for (const button of elements.onDemandViewTabs) {
  button.addEventListener('click', () => setOnDemandView(button.dataset.onDemandView));
}
elements.onDemandStartForm.addEventListener('submit', startOnDemandMatch);
elements.onDemandJoin.addEventListener('click', () => {
  if (selectedOnDemandMatchId) void joinOnDemandMatch(selectedOnDemandMatchId);
});
elements.onDemandActionForm.addEventListener('submit', submitOnDemandAction);
elements.onDemandRefresh.addEventListener('click', () => void refreshOnDemandFootball());
document.querySelectorAll('[data-vfs-presentation]').forEach((button) => {
  button.addEventListener('click', () => setVfsPresentationMode(button.dataset.vfsPresentation));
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
document.querySelectorAll('.aviator-stake-adjustments').forEach((group) => {
  group.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-stake-step], button[data-stake-set]');
    if (!button) return;
    const input = byId(group.dataset.aviatorStakeTarget);
    if (button.dataset.stakeSet) {
      input.value = Number(button.dataset.stakeSet).toFixed(2);
    } else {
      const currentStake = Number(input.value) || 0;
      input.value = Math.max(0, currentStake + Number(button.dataset.stakeStep)).toFixed(2);
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus({ preventScroll: true });
  });
});
for (const input of [
  elements.footballStake,
  elements.vfsStake,
  ...aviatorPanels.flatMap((panel) => [panel.stake, panel.autoCashout])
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
  select.addEventListener('change', () => {
    if (select === elements.sportsSport) selectedSportsCategory = select.value;
    renderEventViews();
  });
}
document.querySelectorAll('[data-market-filter]').forEach((button) => {
  button.addEventListener('click', () => {
    selectedMarketFilter = button.dataset.marketFilter;
    for (const tab of document.querySelectorAll('[data-market-filter]')) {
      const active = tab === button;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-pressed', String(active));
    }
    renderEventViews();
  });
});
elements.profileForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!authToken || profileSaving) return;
  const user = auth?.currentUser;
  if (!user) return;
  const profile = {
    firstName: elements.profileFirstName.value.trim(),
    lastName: elements.profileLastName.value.trim(),
    countryCode: elements.profileCountry.value.trim().toUpperCase()
  };
  profileSaving = true;
  setProfileSaveStatus('Saving profile…');
  showMessage(elements.accountMessage, 'Saving your profile…');
  updateActionState();
  try {
    const result = await request('/api/account/profile', {
      method: 'PUT',
      body: profile
    });
    if (result.saved !== true) throw new Error('Your profile could not be saved. Please try again.');
    if (auth?.currentUser?.uid !== user.uid) return;
    accountProfile = {
      ...profile,
      email: user.email ?? '',
      uid: user.uid
    };
    accountLoadedUid = user.uid;
    elements.profileNameDisplay.textContent = `${profile.firstName} ${profile.lastName}`;
    elements.kycCountry.value = profile.countryCode;
    setProfileSaveStatus('Profile saved.', 'success');
    showMessage(elements.accountMessage, 'Profile saved to your account.', 'success');
  } catch (error) {
    setProfileSaveStatus('Profile could not be saved. Try again.', 'error');
    showMessage(elements.accountMessage, error.message || 'Account profile could not be saved.', 'error');
  } finally {
    profileSaving = false;
    updateActionState();
  }
});
elements.kycForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const user = auth?.currentUser;
  const file = elements.kycDocument.files?.[0];
  if (!authToken || !user || !accountProfile || !file || kycSubmitting) {
    showMessage(elements.kycMessage, 'Sign in, save your profile, and choose an identity document.', 'error');
    return;
  }
  if (file.size < 1 || file.size > 5 * 1024 * 1024 ||
      !['application/pdf', 'image/jpeg', 'image/png'].includes(file.type)) {
    showMessage(elements.kycMessage, 'Choose a JPEG, PNG, or PDF file no larger than 5 MB.', 'error');
    return;
  }
  const countryCode = elements.kycCountry.value.trim().toUpperCase();
  kycSubmitting = true;
  showMessage(elements.kycMessage, 'Uploading your identity document securely…', 'pending');
  updateActionState();
  try {
    const submission = await uploadKycDocument(
      file,
      countryCode,
      elements.kycDocumentType.value
    );
    if (auth?.currentUser?.uid !== user.uid) return;
    if (submission?.status !== 'PENDING' || typeof submission.submissionId !== 'string') {
      throw new Error('Your submission status is unavailable. Refresh your account before trying again.');
    }
    renderKycStatus(submission.status);
    elements.kycForm.reset();
    elements.kycCountry.value = countryCode;
    showMessage(elements.kycMessage,
      `Submission received for manual review · reference ${submission.submissionId}.`, 'pending');
  } catch (error) {
    showMessage(elements.kycMessage, error.message || 'Identity document could not be submitted.', 'error');
  } finally {
    kycSubmitting = false;
    updateActionState();
  }
});
elements.withdrawalForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (withdrawalSubmitting) return;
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
  withdrawalSubmitting = true;
  updateActionState();
  try {
    const retry = await getWithdrawalRetryKey(amount, destinationAddress);
    const result = await request('/api/wallet/withdraw', {
      method: 'POST',
      body: { amount, destinationAddress },
      idempotencyKey: retry.key
    });
    try {
      clearWithdrawalRetryKey(retry);
    } catch (error) {
      console.error('[CLIENT] Withdrawal retry state could not be cleared.', error);
    }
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
  } finally {
    withdrawalSubmitting = false;
    updateActionState();
  }
});
elements.vfsSignIn.addEventListener('click', () => {
  if (auth?.currentUser) openAuthDialog('login');
  else elements.signIn.click();
});
elements.refreshKycQueue.addEventListener('click', () => void loadKycQueue());
document.querySelectorAll(
  '.left-nav .nav-link, .primary-nav a, .mobile-bottom-nav a, .site-footer [data-view]'
).forEach((link) => {
  link.addEventListener('click', (event) => {
    event.preventDefault();
    const view = link.dataset.view ?? 'arena';
    setActiveView(view, link);
    window.history.replaceState(null, '', link.hash);
    window.scrollTo({ top: 0, behavior: 'smooth' });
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
  setActiveView('markets');
  window.history.replaceState(null, '', '#market-board');
});
byId('mobile-slip-link').addEventListener('click', () => {
  if (!['markets', 'sports', 'live', 'favorites', 'vfs'].includes(activeView)) {
    setActiveView('markets');
    window.history.replaceState(null, '', '#market-board');
  }
  document.querySelector('.right-rail')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

let authDialogMode = 'login';

function setAuthDialogMode(mode) {
  authDialogMode = mode;
  const isSignup = mode === 'signup';
  elements.authDialogTitle.textContent = isSignup ? 'Create account' : 'Log in';
  elements.authEmailSubmit.textContent = isSignup ? 'Create account with email' : 'Log in with email';
  elements.authPassword.autocomplete = isSignup ? 'new-password' : 'current-password';
  elements.authPasswordReset.hidden = isSignup;
  elements.authModeLogin.classList.toggle('button-primary', !isSignup);
  elements.authModeLogin.classList.toggle('button-outline', isSignup);
  elements.authModeSignup.classList.toggle('button-primary', isSignup);
  elements.authModeSignup.classList.toggle('button-outline', !isSignup);
  elements.authModeLogin.setAttribute('aria-selected', String(!isSignup));
  elements.authModeSignup.setAttribute('aria-selected', String(isSignup));
  showMessage(elements.authDialogMessage, '');
}

function openAuthDialog(mode = 'login') {
  if (!auth) {
    showMessage(elements.accountMessage, 'Sign-in is temporarily unavailable. Please try again shortly.', 'error');
    return;
  }
  setAuthDialogMode(mode);
  if (!elements.authDialog.open) elements.authDialog.showModal();
  elements.authEmail.focus();
}

function firebaseAuthErrorMessage(error, mode) {
  const code = error?.code;
  if (code === 'auth/operation-not-allowed') {
    return 'This sign-in method is currently unavailable.';
  }
  if (code === 'auth/invalid-api-key' || code === 'auth/api-key-not-valid') {
    return 'Sign-in is temporarily unavailable.';
  }
  if (code === 'auth/email-already-in-use') return 'An account already uses this email. Log in instead.';
  if (code === 'auth/invalid-email') return 'Enter a valid email address.';
  if (code === 'auth/weak-password') return 'Choose a stronger password with at least 6 characters.';
  if (code === 'auth/invalid-credential' || code === 'auth/user-not-found' ||
      code === 'auth/wrong-password') return 'Email or password is incorrect.';
  if (code === 'auth/too-many-requests') return 'Too many attempts. Please wait a few minutes and try again.';
  if (code === 'auth/network-request-failed' || code === 'auth/unauthorized-domain') {
    return 'Sign-in is temporarily unavailable. Please try again later.';
  }
  return mode === 'signup'
    ? 'Could not create the account. Check your details and try again.'
    : 'Could not sign in. Check your details and try again.';
}

async function startGoogleSignIn(isAccountCreation = false) {
  if (!auth || authRequestInProgress) {
    if (authRequestInProgress) return;
    showMessage(elements.authDialogMessage, 'Sign-in is temporarily unavailable. Please try again shortly.', 'error');
    return;
  }
  accountSignupRequested = isAccountCreation;
  authRequestInProgress = true;
  elements.signIn.disabled = true;
  elements.createAccount.disabled = true;
  elements.authGoogle.disabled = true;
  showMessage(elements.authDialogMessage,
    isAccountCreation ? 'Creating your account with Google…' : 'Signing in with Google…');
  try {
    const { GoogleAuthProvider, signInWithPopup } = await import(
      'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js'
    );
    const credential = await signInWithPopup(auth, new GoogleAuthProvider());
    if (credential.user.emailVerified &&
        credential.user.providerData.some((provider) => provider.providerId === 'google.com')) {
      elements.authDialog.close();
    } else {
      showMessage(elements.authDialogMessage, 'Use a verified Google account to finish sign-in.', 'error');
    }
  } catch (error) {
    accountSignupRequested = false;
    console.error('[AUTH] Google sign-in failed.', error);
    const code = error?.code;
    const message = code === 'auth/popup-blocked'
      ? 'Allow sign-in pop-ups for this site and try again.'
      : code === 'auth/popup-closed-by-user'
        ? 'The Google sign-in window was closed before authentication finished.'
        : firebaseAuthErrorMessage(error, 'google');
    showMessage(elements.authDialogMessage, message, 'error');
  } finally {
    authRequestInProgress = false;
    elements.signIn.disabled = !auth;
    elements.createAccount.disabled = !auth;
    elements.authGoogle.disabled = !auth;
  }
}

elements.signIn.addEventListener('click', () => openAuthDialog('login'));
elements.createAccount.addEventListener('click', () => openAuthDialog('signup'));
elements.authDialogClose.addEventListener('click', () => elements.authDialog.close());
elements.authModeLogin.addEventListener('click', () => setAuthDialogMode('login'));
elements.authModeSignup.addEventListener('click', () => setAuthDialogMode('signup'));
elements.authGoogle.addEventListener('click', () =>
  void startGoogleSignIn(authDialogMode === 'signup'));

elements.authEmailForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!auth || authRequestInProgress) return;
  const email = elements.authEmail.value.trim();
  const password = elements.authPassword.value;
  const mode = authDialogMode;
  authRequestInProgress = true;
  elements.authEmailSubmit.disabled = true;
  elements.authGoogle.disabled = true;
  showMessage(elements.authDialogMessage, mode === 'signup' ? 'Creating your account…' : 'Signing in…');
  try {
    const {
      createUserWithEmailAndPassword,
      sendEmailVerification,
      signInWithEmailAndPassword
    } = await import('https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js');
    if (mode === 'signup') {
      const credential = await createUserWithEmailAndPassword(auth, email, password);
      await sendEmailVerification(credential.user);
      elements.authEmailForm.reset();
      setAuthDialogMode('login');
      showMessage(elements.authDialogMessage, 'Account created. Check your email and verify it before using account features.');
      return;
    }

    const credential = await signInWithEmailAndPassword(auth, email, password);
    if (!credential.user.emailVerified) {
      await sendEmailVerification(credential.user);
      showMessage(elements.authDialogMessage, 'Verify your email before using account features. A new verification email was sent.');
      return;
    }
    authToken = await credential.user.getIdToken(true);
    elements.authDialog.close();
    showMessage(elements.accountMessage, 'Signed in. Loading your account…');
    await refreshState();
    await refreshAccountProfile(true);
  } catch (error) {
    console.error('[AUTH] Email/password sign-in failed.', error);
    showMessage(elements.authDialogMessage, firebaseAuthErrorMessage(error, mode), 'error');
  } finally {
    authRequestInProgress = false;
    elements.authEmailSubmit.disabled = false;
    elements.authGoogle.disabled = !auth;
  }
});

elements.authPasswordReset.addEventListener('click', async () => {
  if (!auth || authRequestInProgress) return;
  const email = elements.authEmail.value.trim();
  if (!email) {
    elements.authEmail.focus();
    showMessage(elements.authDialogMessage, 'Enter your email address first, then choose Forgot password.');
    return;
  }
  authRequestInProgress = true;
  elements.authPasswordReset.disabled = true;
  try {
    const { sendPasswordResetEmail } = await import(
      'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js'
    );
    await sendPasswordResetEmail(auth, email);
    showMessage(elements.authDialogMessage, 'If an account exists for that email, a password reset link was sent.');
  } catch (error) {
    console.error('[AUTH] Password reset failed.', error);
    showMessage(elements.authDialogMessage, firebaseAuthErrorMessage(error, 'login'), 'error');
  } finally {
    authRequestInProgress = false;
    elements.authPasswordReset.disabled = false;
  }
});

elements.authResendVerification.addEventListener('click', async () => {
  if (!auth?.currentUser || authRequestInProgress) return;
  authRequestInProgress = true;
  elements.authResendVerification.disabled = true;
  try {
    const { sendEmailVerification } = await import(
      'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js'
    );
    await sendEmailVerification(auth.currentUser);
    showMessage(elements.authDialogMessage, 'Verification email sent. Check your inbox and spam folder.');
  } catch (error) {
    console.error('[AUTH] Verification email resend failed.', error);
    showMessage(elements.authDialogMessage, firebaseAuthErrorMessage(error, 'login'), 'error');
  } finally {
    authRequestInProgress = false;
    elements.authResendVerification.disabled = false;
  }
});

elements.authConfirmVerification.addEventListener('click', async () => {
  const user = auth?.currentUser;
  if (!user || authRequestInProgress) return;
  authRequestInProgress = true;
  elements.authConfirmVerification.disabled = true;
  try {
    const { reload } = await import('https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js');
    await reload(user);
    if (!user.emailVerified) {
      showMessage(elements.authDialogMessage, 'Email is not verified yet. Open the link in your inbox, then try again.');
      return;
    }
    authToken = await user.getIdToken(true);
    elements.authDialog.close();
    showMessage(elements.accountMessage, 'Email verified. Loading your account…');
    await refreshState();
    await refreshAccountProfile(true);
  } catch (error) {
    console.error('[AUTH] Email verification refresh failed.', error);
    showMessage(elements.authDialogMessage, 'Could not confirm verification. Sign out and log in again.', 'error');
  } finally {
    authRequestInProgress = false;
    elements.authConfirmVerification.disabled = false;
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
    elements.createAccount.disabled = true;
    elements.authGoogle.disabled = true;
    showMessage(elements.accountMessage, 'Sign-in is temporarily unavailable.');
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
      elements.signIn.disabled = !auth;
      elements.createAccount.disabled = !auth;
      const hasSupportedProvider = Boolean(user?.providerData.some((provider) =>
        provider.providerId === 'google.com' || provider.providerId === 'password'
      ));
      const emailVerificationRequired = Boolean(
        user && !user.emailVerified &&
        user.providerData.some((provider) => provider.providerId === 'password')
      );
      const verifiedEmailAccount = Boolean(user?.emailVerified && hasSupportedProvider);
      const verificationRequired = emailVerificationRequired;
      const verifiedAccount = verifiedEmailAccount;
      elements.authVerificationActions.hidden = !emailVerificationRequired;
      elements.authModeTabs.hidden = verificationRequired;
      elements.authEmailForm.hidden = verificationRequired;
      elements.authPasswordReset.hidden = verificationRequired;
      elements.authDivider.hidden = verificationRequired;
      elements.authGoogle.hidden = verificationRequired;
      if (emailVerificationRequired) {
        elements.authDialogTitle.textContent = 'Verify your email';
        if (!elements.authDialog.open) elements.authDialog.showModal();
      }
      let tokenError = null;
      try {
        authToken = verifiedAccount ? await user.getIdToken() : null;
      } catch (error) {
        authToken = null;
        tokenError = error;
        console.error('[AUTH] Could not obtain a Firebase ID token.', error);
      }
      elements.profileStatus.textContent = verifiedAccount
        ? user.email ?? 'Verified account'
        : emailVerificationRequired ? 'Email verification required'
          : user ? 'Verification required' : 'Guest';
      elements.vfsSignIn.hidden = Boolean(authToken);
      if (!user) {
        selectedSportsMarkets = [];
        renderSportsAccumulatorSelections();
        selectedVfsMarkets = [];
        wagerHistory.AVIATOR = [];
        wagerHistory.FOOTBALL = [];
        wagerHistory.VFS = [];
        wagerHistoryLoaded.AVIATOR = false;
        wagerHistoryLoaded.FOOTBALL = false;
        wagerHistoryLoaded.VFS = false;
        ledgerEntries = [];
        ledgerPage = 0;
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
        elements.aviatorStakeTwo.value = '';
        elements.autoCashoutTwo.value = '';
        syncAviatorPanelWagers([]);
        selectSlipType('none');
        renderWagerHistory();
        renderLedgerHistory();
      }
      if (accountSignupRequested && verifiedAccount) {
        accountSignupRequested = false;
        setActiveView('account');
      }
      showMessage(
        elements.vfsMessage,
        verifiedAccount
          ? 'Wagers close when the countdown ends.'
          : 'Browse scheduled rounds and results. Sign in to place a wager.'
      );
      updateVirtualFootballAction();
      showMessage(
        elements.accountMessage,
        verifiedAccount
          ? 'Loading your account…'
          : emailVerificationRequired
            ? 'Verify your email address to unlock wagering and your promo balance.'
            : user
              ? 'Use a supported verified account to unlock account features.'
              : 'Sign in to view your account.'
      );
      await refreshState();
      await refreshCasinoRounds();
      if (activeView === 'on-demand') await refreshOnDemandFootball();
      if (verifiedAccount && activeView === 'account') {
        await Promise.all([
          refreshAccountProfile(true),
          refreshLedger(),
          ...['AVIATOR', 'FOOTBALL', 'VFS'].map((type) => refreshWagerHistory(type))
        ]);
      }
      if (tokenError) {
        showMessage(elements.accountMessage, 'Sign-in could not be completed. Please try again.', 'error');
      }
    });
  } catch (error) {
    console.error('[AUTH] Firebase initialization failed.', error);
    elements.signIn.disabled = true;
    elements.createAccount.disabled = true;
    elements.authGoogle.disabled = true;
    showMessage(elements.accountMessage, 'Sign-in is temporarily unavailable. Please try again later.', 'error');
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
setActiveView(initialLink?.dataset.view ?? initialHubLink?.dataset.openView ?? 'markets', initialLink ?? undefined);
elements.practiceMatch.hidden = true;
void refreshState();
void refreshVirtualFootballState();
void initializeFirebaseAuth();
if (activeView === 'on-demand') void refreshOnDemandFootball();
connectRoundSocket();
window.setInterval(refreshState, 3000);
window.setInterval(() => {
  if (activeView === 'vfs') void refreshVirtualFootballState();
}, 2000);
window.setInterval(() => {
  if (activeView === 'on-demand') void refreshOnDemandFootball();
}, 2000);
window.setInterval(() => {
  if (activeView !== 'vfs') void refreshVirtualFootballState();
}, 15_000);
window.setInterval(updateClock, 1000);
function animatePractice(timestamp) {
  renderFlightAnimation(timestamp);
  if (activeView === 'vfs') renderPracticeMatch(timestamp);
  if (activeView === 'on-demand') renderOnDemandActionAnimation(timestamp);
  window.requestAnimationFrame(animatePractice);
}
window.requestAnimationFrame(animatePractice);
