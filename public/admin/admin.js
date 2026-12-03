const config = window.SOVEREIGN_CONFIG ?? {};
const apiBaseUrl = String(config.apiBaseUrl ?? '').replace(/\/+$/, '') || window.location.origin;
const firebaseConfig = config.firebase ?? {};
const byId = (id) => document.getElementById(id);
let auth = null;
let currentUser = null;
let firebaseAuth = null;
let adminSocket = null;
let reconnectTimer = null;
let activeWithdrawal = null;
let authGeneration = 0;
let currentQueue = [];

const elements = {
  authPanel: byId('auth-panel'),
  authForm: byId('auth-form'),
  authEmail: byId('auth-email'),
  authPassword: byId('auth-password'),
  authMessage: byId('auth-message'),
  googleSignIn: byId('google-sign-in'),
  passwordReset: byId('password-reset'),
  dashboard: byId('dashboard'),
  dashboardMessage: byId('dashboard-message'),
  sessionState: byId('session-state'),
  adminEmail: byId('admin-email'),
  signOut: byId('sign-out'),
  queue: byId('withdrawal-queue'),
  queueCount: byId('queue-count'),
  realtimeState: byId('realtime-state'),
  refreshQueue: byId('refresh-queue'),
  pushToggle: byId('push-toggle'),
  dialog: byId('review-dialog'),
  reviewMessage: byId('review-message'),
  reviewAmount: byId('review-amount'),
  reviewRawUnits: byId('review-raw-units'),
  reviewUserId: byId('review-user-id'),
  reviewEmail: byId('review-email'),
  reviewKyc: byId('review-kyc'),
  reviewBalance: byId('review-balance'),
  reviewWallet: byId('review-wallet'),
  explorerLink: byId('explorer-link'),
  reviewRequestId: byId('review-request-id'),
  reviewCreated: byId('review-created'),
  approve: byId('approve-withdrawal'),
  reject: byId('begin-reject'),
  rejectForm: byId('reject-form'),
  rejectionReason: byId('rejection-reason')
};

function showMessage(element, message, kind = '') {
  element.textContent = message;
  element.dataset.kind = kind;
}

function formatMoney(value) {
  if (typeof value !== 'string' || !/^\d+(?:\.\d{1,4})?$/.test(value)) return '—';
  return `$${Number(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4
  })}`;
}

async function api(path, options = {}) {
  if (!currentUser) throw new Error('Sign in with an administrator account to continue.');
  const token = await currentUser.getIdToken();
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' })
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    cache: 'no-store'
  });
  if (response.status === 204) return null;
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(typeof payload?.error === 'string'
      ? payload.error
      : 'The service could not complete this request.');
  }
  return payload;
}

function createTextElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text;
  return element;
}

function renderQueue(withdrawals) {
  currentQueue = withdrawals;
  elements.queue.replaceChildren();
  elements.queueCount.textContent = String(withdrawals.length);
  if (!withdrawals.length) {
    const empty = createTextElement('div', 'empty-state', '');
    empty.append(
      createTextElement('strong', '', 'No pending withdrawal requests'),
      createTextElement('span', '', 'New requests will appear here and trigger an alert.')
    );
    elements.queue.append(empty);
    return;
  }

  for (const withdrawal of withdrawals) {
    const row = createTextElement('article', 'withdrawal-row', '');
    row.dataset.withdrawalId = withdrawal.withdrawalId;
    const person = createTextElement('div', 'withdrawal-person', '');
    const avatar = createTextElement(
      'span',
      'avatar',
      (withdrawal.displayName || withdrawal.email || 'U').slice(0, 1).toUpperCase()
    );
    avatar.setAttribute('aria-hidden', 'true');
    const identity = createTextElement('div', '', '');
    identity.append(
      createTextElement('strong', '', withdrawal.displayName || withdrawal.email || 'Unknown account'),
      createTextElement('small', '', withdrawal.email || withdrawal.userId)
    );
    person.append(avatar, identity);

    const summary = createTextElement('div', 'withdrawal-summary', '');
    const amount = createTextElement('div', '', '');
    amount.append(
      createTextElement('strong', '', formatMoney(withdrawal.amount)),
      createTextElement('small', '', new Date(withdrawal.createdAt).toLocaleString())
    );
    const review = createTextElement('button', 'button button-outline', 'Review');
    review.type = 'button';
    review.addEventListener('click', () => openReview(withdrawal));
    summary.append(amount, review);
    row.append(person, summary);
    elements.queue.append(row);
  }
}

async function loadQueue() {
  elements.refreshQueue.disabled = true;
  try {
    const payload = await api('/api/admin/withdrawals/pending');
    const withdrawals = Array.isArray(payload?.withdrawals) ? payload.withdrawals : [];
    renderQueue(withdrawals);
    showMessage(elements.dashboardMessage, '');

    const params = new URLSearchParams(window.location.search);
    const withdrawalId = params.get('id');
    if (withdrawalId && params.get('autoOpen') === 'true') {
      const request = withdrawals.find((item) => item.withdrawalId === withdrawalId);
      if (request) openReview(request);
      else showMessage(elements.dashboardMessage, 'That request is no longer awaiting review.', 'error');
    }
  } catch (error) {
    showMessage(elements.dashboardMessage, error.message, 'error');
  } finally {
    elements.refreshQueue.disabled = false;
  }
}

function openReview(withdrawal) {
  activeWithdrawal = withdrawal;
  elements.reviewAmount.textContent = `${formatMoney(withdrawal.amount)} USDT`;
  elements.reviewRawUnits.textContent = withdrawal.rawUnits || 'Unavailable';
  elements.reviewUserId.textContent = withdrawal.userId || 'Unavailable';
  elements.reviewEmail.textContent = withdrawal.email || 'Not provided';
  elements.reviewKyc.textContent = withdrawal.kycStatus || 'Unknown';
  elements.reviewBalance.textContent = `${formatMoney(withdrawal.remainingWithdrawableBalance)} USDT`;
  elements.reviewWallet.textContent = withdrawal.destinationAddress || 'Unavailable';
  elements.explorerLink.href = `https://explorer.solana.com/address/${encodeURIComponent(withdrawal.destinationAddress)}`;
  elements.reviewRequestId.textContent = withdrawal.withdrawalId;
  elements.reviewCreated.textContent = `Submitted ${new Date(withdrawal.createdAt).toLocaleString()}`;
  elements.reviewMessage.textContent = '';
  elements.rejectForm.hidden = true;
  elements.rejectionReason.value = '';
  elements.approve.disabled = false;
  elements.reject.disabled = false;
  if (!elements.dialog.open) elements.dialog.showModal();
}

function connectRealtime() {
  if (!currentUser) return;
  if (adminSocket && (adminSocket.readyState === WebSocket.OPEN ||
      adminSocket.readyState === WebSocket.CONNECTING)) return;
  const url = new URL(apiBaseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = '/ws/admin';
  url.search = '';
  const socket = new WebSocket(url);
  adminSocket = socket;
  elements.realtimeState.textContent = 'Connecting to authenticated alerts…';

  socket.addEventListener('open', async () => {
    try {
      if (!currentUser) return socket.close();
      socket.send(JSON.stringify({
        type: 'authenticate',
        token: await currentUser.getIdToken(true)
      }));
    } catch (error) {
      showMessage(elements.dashboardMessage, `Real-time authentication failed: ${error.message}`, 'error');
      socket.close();
    }
  });

  socket.addEventListener('message', async (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (message.type === 'ready') {
      elements.realtimeState.textContent = 'Authenticated · real-time alerts connected';
      return;
    }
    if (message.type === 'NEW_WITHDRAWAL_REQUEST' && typeof message.withdrawalId === 'string') {
      await loadQueue();
      const request = Array.from(elements.queue.children)
        .find((row) => row.dataset.withdrawalId === message.withdrawalId);
      const matching = currentQueue.find((item) => item.withdrawalId === message.withdrawalId);
      if (matching) openReview(matching);
      else showMessage(elements.dashboardMessage, 'A new withdrawal is waiting for review.', 'success');
      if (request) request.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  });

  socket.addEventListener('close', () => {
    if (adminSocket === socket) adminSocket = null;
    elements.realtimeState.textContent = 'Real-time alerts disconnected';
    window.clearTimeout(reconnectTimer);
    if (currentUser) reconnectTimer = window.setTimeout(connectRealtime, 3000);
  });
  socket.addEventListener('error', () => {
    elements.realtimeState.textContent = 'Real-time connection error; retrying…';
  });
}

async function enablePush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    throw new Error('This browser does not support Web Push notifications.');
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Notification permission was not granted.');

  const { publicKey } = await api('/api/admin/push/vapid-public-key');
  const registration = await navigator.serviceWorker.register('/admin/sw.js', { scope: '/admin/' });
  const subscription = await registration.pushManager.getSubscription() ??
    await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: decodeBase64Url(publicKey)
    });
  await api('/api/admin/push/subscriptions', {
    method: 'POST',
    body: subscription.toJSON()
  });
  elements.pushToggle.textContent = 'Disable device notifications';
  showMessage(elements.dashboardMessage, 'Device notifications are enabled for this browser.', 'success');
}

async function disablePush() {
  const registration = await navigator.serviceWorker.getRegistration('/admin/');
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) {
    elements.pushToggle.textContent = 'Enable device notifications';
    return;
  }
  await api('/api/admin/push/subscriptions', {
    method: 'DELETE',
    body: { endpoint: subscription.endpoint }
  });
  await subscription.unsubscribe();
  elements.pushToggle.textContent = 'Enable device notifications';
  showMessage(elements.dashboardMessage, 'Device notifications have been disabled.', 'success');
}

function decodeBase64Url(value) {
  const padding = '='.repeat((4 - value.length % 4) % 4);
  const decoded = atob((value + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

async function updatePushButton() {
  if (!('serviceWorker' in navigator)) {
    elements.pushToggle.disabled = true;
    elements.pushToggle.textContent = 'Notifications unsupported';
    return;
  }
  const registration = await navigator.serviceWorker.getRegistration('/admin/');
  const subscription = await registration?.pushManager.getSubscription();
  elements.pushToggle.textContent = subscription
    ? 'Disable device notifications'
    : 'Enable device notifications';
}

async function initializeAdminPanel(user) {
  currentUser = user;
  const generation = ++authGeneration;
  elements.authPanel.hidden = Boolean(user);
  elements.dashboard.hidden = !user;
  elements.signOut.hidden = !user;
  elements.adminEmail.hidden = !user;
  elements.sessionState.textContent = user ? 'VERIFYING ADMIN ACCESS' : 'SIGN IN REQUIRED';
  elements.adminEmail.textContent = user?.email ?? '';
  if (adminSocket) {
    adminSocket.close(1000, 'Account changed.');
    adminSocket = null;
  }
  window.clearTimeout(reconnectTimer);
  if (!user) {
    elements.realtimeState.textContent = 'Real-time alerts disconnected';
    return;
  }

  try {
    await user.getIdToken(true);
    await loadQueue();
    if (generation !== authGeneration) return;
    elements.sessionState.textContent = 'ADMIN SESSION';
    await updatePushButton();
    connectRealtime();
  } catch (error) {
    elements.sessionState.textContent = 'ACCESS CHECK FAILED';
    showMessage(elements.dashboardMessage, error.message, 'error');
  }
}

elements.refreshQueue.addEventListener('click', loadQueue);
elements.pushToggle.addEventListener('click', async () => {
  elements.pushToggle.disabled = true;
  try {
    if (elements.pushToggle.textContent.startsWith('Disable')) await disablePush();
    else await enablePush();
  } catch (error) {
    showMessage(elements.dashboardMessage, error.message, 'error');
  } finally {
    elements.pushToggle.disabled = false;
  }
});

elements.signOut.addEventListener('click', async () => {
  if (!auth || !firebaseAuth) return;
  try {
    await firebaseAuth.signOut(auth);
  } catch (error) {
    showMessage(elements.dashboardMessage, `Sign out failed: ${error.message}`, 'error');
  }
});

elements.authForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!auth || !firebaseAuth) return;
  try {
    await firebaseAuth.signInWithEmailAndPassword(
      auth,
      elements.authEmail.value.trim(),
      elements.authPassword.value
    );
    elements.authPassword.value = '';
    showMessage(elements.authMessage, '');
  } catch (error) {
    showMessage(elements.authMessage, error.message, 'error');
  }
});

elements.googleSignIn.addEventListener('click', async () => {
  if (!auth || !firebaseAuth) return;
  try {
    await firebaseAuth.signInWithPopup(auth, new firebaseAuth.GoogleAuthProvider());
    showMessage(elements.authMessage, '');
  } catch (error) {
    showMessage(elements.authMessage, error.message, 'error');
  }
});

elements.passwordReset.addEventListener('click', async () => {
  if (!auth || !firebaseAuth || !elements.authEmail.value.trim()) {
    showMessage(elements.authMessage, 'Enter your email address first.', 'error');
    return;
  }
  try {
    await firebaseAuth.sendPasswordResetEmail(auth, elements.authEmail.value.trim());
    showMessage(elements.authMessage, 'If the account exists, a reset email has been sent.', 'success');
  } catch (error) {
    showMessage(elements.authMessage, error.message, 'error');
  }
});

elements.approve.addEventListener('click', async () => {
  if (!activeWithdrawal) return;
  elements.approve.disabled = true;
  elements.reject.disabled = true;
  showMessage(elements.reviewMessage, 'Submitting approval…');
  try {
    await api(`/api/admin/withdrawals/${encodeURIComponent(activeWithdrawal.withdrawalId)}/approve`, {
      method: 'POST',
      body: {}
    });
    elements.dialog.close();
    activeWithdrawal = null;
    showMessage(elements.dashboardMessage, 'Approved. The server worker will process the transfer.', 'success');
    await loadQueue();
  } catch (error) {
    showMessage(elements.reviewMessage, error.message, 'error');
    elements.approve.disabled = false;
    elements.reject.disabled = false;
  }
});

elements.reject.addEventListener('click', () => {
  elements.rejectForm.hidden = false;
  elements.rejectionReason.focus();
});
byId('cancel-reject').addEventListener('click', () => {
  elements.rejectForm.hidden = true;
  elements.rejectionReason.value = '';
});
elements.rejectForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!activeWithdrawal) return;
  const reason = elements.rejectionReason.value.trim();
  if (!reason) {
    elements.rejectionReason.focus();
    return;
  }
  elements.approve.disabled = true;
  elements.reject.disabled = true;
  showMessage(elements.reviewMessage, 'Rejecting request and returning reserved funds…');
  try {
    await api(`/api/admin/withdrawals/${encodeURIComponent(activeWithdrawal.withdrawalId)}/reject`, {
      method: 'POST',
      body: { reason }
    });
    elements.dialog.close();
    activeWithdrawal = null;
    showMessage(elements.dashboardMessage, 'Rejected. The reserved balance was refunded to the user.', 'success');
    await loadQueue();
  } catch (error) {
    showMessage(elements.reviewMessage, error.message, 'error');
    elements.approve.disabled = false;
    elements.reject.disabled = false;
  }
});

byId('dismiss-review').addEventListener('click', () => elements.dialog.close());
byId('copy-wallet').addEventListener('click', async () => {
  if (!activeWithdrawal?.destinationAddress) return;
  try {
    await navigator.clipboard.writeText(activeWithdrawal.destinationAddress);
    showMessage(elements.reviewMessage, 'Wallet address copied.', 'success');
  } catch (error) {
    showMessage(elements.reviewMessage, `Could not copy wallet address: ${error.message}`, 'error');
  }
});

if (!firebaseConfig.apiKey || !firebaseConfig.projectId ||
    !firebaseConfig.authDomain || !firebaseConfig.appId) {
  showMessage(elements.authMessage, 'Firebase web configuration is missing for this deployment.', 'error');
  elements.authForm.querySelector('button').disabled = true;
  elements.googleSignIn.disabled = true;
} else {
  Promise.all([
    import('https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js'),
    import('https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js')
  ]).then(([appModule, authModule]) => {
    firebaseAuth = authModule;
    const app = appModule.getApps()[0] ?? appModule.initializeApp(firebaseConfig);
    auth = authModule.getAuth(app);
    authModule.onAuthStateChanged(auth, initializeAdminPanel);
  }).catch((error) => {
    console.error('[ADMIN AUTH] Firebase initialization failed.', error);
    showMessage(elements.authMessage, 'Admin sign-in could not be initialized.', 'error');
  });
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/admin/sw.js', { scope: '/admin/' })
      .catch((error) => console.error('[ADMIN PWA] Service worker registration failed.', error));
  });
}
