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
let activeKycSubmission = null;
let authGeneration = 0;
let currentQueue = [];
let currentKycQueue = [];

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
  metricKycCount: byId('metric-kyc-count'),
  metricWithdrawalCount: byId('metric-withdrawal-count'),
  metricWithdrawalTotal: byId('metric-withdrawal-total'),
  accountsTab: byId('accounts-tab'),
  withdrawalsTab: byId('withdrawals-tab'),
  accountsPanel: byId('accounts-panel'),
  withdrawalsPanel: byId('withdrawals-panel'),
  accountsCount: byId('accounts-count'),
  accountsStatusCount: byId('accounts-status-count'),
  withdrawalsCount: byId('withdrawals-count'),
  accountQueue: byId('account-queue'),
  accountSearch: byId('account-search'),
  accountDocumentFilter: byId('account-document-filter'),
  withdrawalSearch: byId('withdrawal-search'),
  withdrawalKycFilter: byId('withdrawal-kyc-filter'),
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
  rejectionReason: byId('rejection-reason'),
  kycDialog: byId('kyc-review-dialog'),
  kycReviewName: byId('kyc-review-name'),
  kycReviewEmail: byId('kyc-review-email'),
  kycReviewUserId: byId('kyc-review-user-id'),
  kycReviewCountry: byId('kyc-review-country'),
  kycReviewDocumentType: byId('kyc-review-document-type'),
  kycReviewDocumentMime: byId('kyc-review-document-mime'),
  kycReviewDocumentHash: byId('kyc-review-document-hash'),
  kycReviewSubmissionId: byId('kyc-review-submission-id'),
  kycReviewSubmitted: byId('kyc-review-submitted'),
  kycReviewNote: byId('kyc-review-note'),
  kycReviewMessage: byId('kyc-review-message'),
  downloadKycDocument: byId('download-kyc-document'),
  approveKyc: byId('approve-kyc'),
  rejectKyc: byId('reject-kyc')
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

function formatTotalMoney(values) {
  const total = values.reduce((sum, value) => {
    if (typeof value !== 'string' || !/^\d+(?:\.\d{1,4})?$/.test(value)) return sum;
    const [whole, fraction = ''] = value.split('.');
    return sum + BigInt(whole) * 10000n + BigInt(fraction.padEnd(4, '0'));
  }, 0n);
  return `$${(total / 10000n).toLocaleString('en-US')}.${String(total % 10000n).padStart(4, '0')}`;
}

function matchesSearch(values, query) {
  const normalized = query.trim().toLocaleLowerCase();
  return !normalized || values.some((value) =>
    String(value ?? '').toLocaleLowerCase().includes(normalized)
  );
}

function showEmptyState(container, title, description) {
  const empty = createTextElement('div', 'empty-state', '');
  empty.append(
    createTextElement('strong', '', title),
    createTextElement('span', '', description)
  );
  container.append(empty);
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
  elements.withdrawalsCount.textContent = String(withdrawals.length);
  elements.metricWithdrawalCount.textContent = String(withdrawals.length);
  elements.metricWithdrawalTotal.textContent = formatTotalMoney(
    withdrawals.map((withdrawal) => withdrawal.amount)
  );
  const search = elements.withdrawalSearch.value;
  const kycFilter = elements.withdrawalKycFilter.value;
  const visibleWithdrawals = withdrawals.filter((withdrawal) => {
    const matchesText = matchesSearch([
      withdrawal.displayName,
      withdrawal.email,
      withdrawal.userId,
      withdrawal.withdrawalId,
      withdrawal.destinationAddress
    ], search);
    const kycApproved = withdrawal.kycStatus === 'APPROVED';
    const matchesKyc = kycFilter === 'all' ||
      (kycFilter === 'approved' && kycApproved) ||
      (kycFilter === 'needs-review' && !kycApproved);
    return matchesText && matchesKyc;
  });
  if (!visibleWithdrawals.length) {
    showEmptyState(
      elements.queue,
      withdrawals.length ? 'No requests match these filters' : 'No pending withdrawal requests',
      withdrawals.length
        ? 'Try another search or clear the KYC filter.'
        : 'New requests will appear here and trigger an alert.'
    );
    return;
  }

  for (const withdrawal of visibleWithdrawals) {
    const row = createTextElement('article', 'withdrawal-row payout-row', '');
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
    const amount = createTextElement('div', 'withdrawal-amount', '');
    amount.append(
      createTextElement('strong', '', `${formatMoney(withdrawal.amount)} USDT`),
      createTextElement('small', '', `Balance after request: ${formatMoney(withdrawal.remainingWithdrawableBalance)} USDT`)
    );
    const requestInfo = createTextElement('div', 'request-info', '');
    const kycApproved = withdrawal.kycStatus === 'APPROVED';
    const badge = createTextElement(
      'span',
      `status-badge ${kycApproved ? 'status-approved' : 'status-review'}`,
      kycApproved ? 'KYC APPROVED' : `KYC ${withdrawal.kycStatus || 'UNKNOWN'}`
    );
    requestInfo.append(
      badge,
      createTextElement('small', '', `Submitted ${new Date(withdrawal.createdAt).toLocaleString()}`),
      createTextElement('small', 'wallet-preview', `To ${shortenAddress(withdrawal.destinationAddress)}`)
    );
    const review = createTextElement('button', 'button button-outline', 'Review request');
    review.type = 'button';
    review.addEventListener('click', () => openReview(withdrawal));
    summary.append(amount, requestInfo, review);
    row.append(person, summary);
    elements.queue.append(row);
  }
}

function shortenAddress(value) {
  if (typeof value !== 'string' || value.length < 15) return value || 'Wallet unavailable';
  return `${value.slice(0, 7)}…${value.slice(-6)}`;
}

async function loadQueue() {
  elements.refreshQueue.disabled = true;
  try {
    const payload = await api('/api/admin/withdrawals/pending');
    const withdrawals = Array.isArray(payload?.withdrawals) ? payload.withdrawals : [];
    renderQueue(withdrawals);
    if (elements.dashboardMessage.dataset.kind === 'error') showMessage(elements.dashboardMessage, '');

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

function renderKycQueue(submissions) {
  currentKycQueue = submissions;
  elements.accountQueue.replaceChildren();
  elements.accountsCount.textContent = String(submissions.length);
  elements.accountsStatusCount.textContent = String(submissions.length);
  elements.metricKycCount.textContent = String(submissions.length);
  const search = elements.accountSearch.value;
  const documentFilter = elements.accountDocumentFilter.value;
  const visibleSubmissions = submissions.filter((submission) =>
    matchesSearch([
      submission.firstName,
      submission.lastName,
      submission.email,
      submission.userId,
      submission.submissionId
    ], search) &&
    (documentFilter === 'all' || submission.documentType === documentFilter)
  );
  if (!visibleSubmissions.length) {
    showEmptyState(
      elements.accountQueue,
      submissions.length ? 'No submissions match these filters' : 'No identity submissions awaiting review',
      submissions.length
        ? 'Try a different search or document type.'
        : 'New account verification requests will appear here.'
    );
    return;
  }

  for (const submission of visibleSubmissions) {
    const row = createTextElement('article', 'withdrawal-row kyc-row', '');
    row.dataset.submissionId = submission.submissionId;
    const details = createTextElement('div', 'kyc-details', '');
    const holder = [submission.firstName, submission.lastName].filter(Boolean).join(' ') ||
      'Account holder';
    details.append(
      createTextElement('strong', '', holder),
      createTextElement('small', '', `${submission.email || 'No email'} · ${submission.userId}`),
      createTextElement('small', '', `Country ${submission.countryCode} · ${submission.documentMime}`),
      createTextElement('small', '', `Submitted ${new Date(submission.submittedAt).toLocaleString()}`),
      createTextElement('small', 'submission-reference', `Submission ${submission.submissionId}`)
    );
    const actions = createTextElement('div', 'kyc-actions', '');
    actions.append(createTextElement('span', 'status-badge status-review', submission.documentType.replaceAll('_', ' ')));
    const review = createTextElement('button', 'button button-primary', 'Review identity');
    review.type = 'button';
    review.addEventListener('click', () => openKycReview(submission));
    actions.append(review);
    row.append(details, actions);
    elements.accountQueue.append(row);
  }
}

async function loadKycQueue() {
  try {
    const payload = await api('/api/admin/kyc/pending');
    const submissions = Array.isArray(payload?.submissions) ? payload.submissions : [];
    renderKycQueue(submissions);
  } catch (error) {
    elements.accountQueue.replaceChildren(
      createTextElement('p', 'message', error.message || 'Account review queue could not be loaded.')
    );
    showMessage(elements.dashboardMessage, error.message, 'error');
  }
}

async function refreshQueues() {
  await Promise.all([loadQueue(), loadKycQueue()]);
}

function setActiveQueue(queue) {
  const accountsActive = queue === 'accounts';
  elements.accountsTab.classList.toggle('active', accountsActive);
  elements.withdrawalsTab.classList.toggle('active', !accountsActive);
  elements.accountsTab.setAttribute('aria-selected', String(accountsActive));
  elements.withdrawalsTab.setAttribute('aria-selected', String(!accountsActive));
  elements.accountsPanel.hidden = !accountsActive;
  elements.withdrawalsPanel.hidden = accountsActive;
}

function openKycReview(submission) {
  activeKycSubmission = submission;
  elements.kycReviewName.textContent =
    [submission.firstName, submission.lastName].filter(Boolean).join(' ') || 'Account holder';
  elements.kycReviewEmail.textContent = submission.email || 'Not provided';
  elements.kycReviewUserId.textContent = submission.userId || 'Unavailable';
  elements.kycReviewCountry.textContent = submission.countryCode || 'Unavailable';
  elements.kycReviewDocumentType.textContent = submission.documentType || 'Unavailable';
  elements.kycReviewDocumentMime.textContent = submission.documentMime || 'Unavailable';
  elements.kycReviewDocumentHash.textContent = submission.documentSha256 || 'Unavailable';
  elements.kycReviewSubmissionId.textContent = submission.submissionId;
  elements.kycReviewSubmitted.textContent =
    `Submitted ${new Date(submission.submittedAt).toLocaleString()}`;
  elements.kycReviewNote.value = '';
  showMessage(elements.kycReviewMessage, '');
  elements.approveKyc.disabled = false;
  elements.rejectKyc.disabled = false;
  elements.downloadKycDocument.disabled = false;
  if (!elements.kycDialog.open) elements.kycDialog.showModal();
}

async function downloadIdentityDocument() {
  if (!currentUser || !activeKycSubmission) {
    throw new Error('Select an identity submission first.');
  }
  const token = await currentUser.getIdToken();
  const response = await fetch(
    `${apiBaseUrl}/api/admin/kyc/${encodeURIComponent(activeKycSubmission.submissionId)}/document`,
    { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' }
  );
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(typeof payload?.error === 'string'
      ? payload.error
      : 'Identity document could not be downloaded.');
  }
  const objectUrl = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = `identity-document-${activeKycSubmission.submissionId}`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
}

async function reviewKyc(status) {
  if (!activeKycSubmission) return;
  const reviewNote = elements.kycReviewNote.value.trim();
  if (status === 'REJECTED' && !reviewNote) {
    showMessage(elements.kycReviewMessage, 'Enter a reason before rejecting identity verification.', 'error');
    elements.kycReviewNote.focus();
    return;
  }

  elements.approveKyc.disabled = true;
  elements.rejectKyc.disabled = true;
  elements.downloadKycDocument.disabled = true;
  showMessage(elements.kycReviewMessage, status === 'APPROVED'
    ? 'Approving identity verification…'
    : 'Rejecting identity verification…');
  try {
    await api(`/api/admin/kyc/${encodeURIComponent(activeKycSubmission.submissionId)}/review`, {
      method: 'POST',
      body: { status, ...(reviewNote ? { reviewNote } : {}) }
    });
    const message = status === 'APPROVED'
      ? 'Identity verification approved. The account may now use services allowed for KYC-approved users.'
      : 'Identity verification rejected with the review reason recorded.';
    elements.kycDialog.close();
    activeKycSubmission = null;
    showMessage(elements.dashboardMessage, message, 'success');
    await refreshQueues();
  } catch (error) {
    showMessage(elements.kycReviewMessage, error.message, 'error');
  } finally {
    elements.approveKyc.disabled = false;
    elements.rejectKyc.disabled = false;
    elements.downloadKycDocument.disabled = false;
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
  showMessage(elements.reviewMessage, '');
  elements.rejectForm.hidden = true;
  elements.rejectionReason.value = '';
  const canApprove = withdrawal.kycStatus === 'APPROVED';
  elements.approve.disabled = !canApprove;
  elements.reject.disabled = false;
  if (!canApprove) {
    showMessage(elements.reviewMessage, 'Latest KYC status is not approved. Review the account first.', 'error');
  }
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
  elements.authPanel.hidden = false;
  elements.dashboard.hidden = true;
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
    showMessage(elements.authMessage, '');
    showMessage(elements.dashboardMessage, '');
    return;
  }

  try {
    await user.getIdToken(true);
    await api('/api/admin/withdrawals/pending');
    if (generation !== authGeneration) return;
    elements.sessionState.textContent = 'ADMIN SESSION';
    elements.authPanel.hidden = true;
    elements.dashboard.hidden = false;
    await refreshQueues();
    if (generation !== authGeneration) return;
    await updatePushButton();
    if (generation !== authGeneration) return;
    connectRealtime();
  } catch (error) {
    if (generation !== authGeneration) return;
    elements.sessionState.textContent = 'ACCESS CHECK FAILED';
    elements.authPanel.hidden = false;
    elements.dashboard.hidden = true;
    showMessage(elements.authMessage, error.message, 'error');
  }
}

elements.accountsTab.addEventListener('click', () => setActiveQueue('accounts'));
elements.withdrawalsTab.addEventListener('click', () => setActiveQueue('withdrawals'));
elements.refreshQueue.addEventListener('click', refreshQueues);
elements.accountSearch.addEventListener('input', () => renderKycQueue(currentKycQueue));
elements.accountDocumentFilter.addEventListener('change', () => renderKycQueue(currentKycQueue));
elements.withdrawalSearch.addEventListener('input', () => renderQueue(currentQueue));
elements.withdrawalKycFilter.addEventListener('change', () => renderQueue(currentQueue));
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

elements.downloadKycDocument.addEventListener('click', async () => {
  elements.downloadKycDocument.disabled = true;
  try {
    await downloadIdentityDocument();
    showMessage(elements.kycReviewMessage, 'Identity document downloaded. Access has been logged.', 'success');
  } catch (error) {
    showMessage(elements.kycReviewMessage, error.message, 'error');
  } finally {
    elements.downloadKycDocument.disabled = false;
  }
});
elements.approveKyc.addEventListener('click', () => void reviewKyc('APPROVED'));
elements.rejectKyc.addEventListener('click', () => void reviewKyc('REJECTED'));
byId('dismiss-kyc-review').addEventListener('click', () => elements.kycDialog.close());
elements.kycDialog.addEventListener('close', () => {
  activeKycSubmission = null;
  elements.kycReviewNote.value = '';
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
