import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Activity from 'lucide-react/dist/esm/icons/activity.js';
import ArrowDownToLine from 'lucide-react/dist/esm/icons/arrow-down-to-line.js';
import Bell from 'lucide-react/dist/esm/icons/bell.js';
import BellOff from 'lucide-react/dist/esm/icons/bell-off.js';
import Clock3 from 'lucide-react/dist/esm/icons/clock-3.js';
import Copy from 'lucide-react/dist/esm/icons/copy.js';
import ExternalLink from 'lucide-react/dist/esm/icons/external-link.js';
import FileCheck2 from 'lucide-react/dist/esm/icons/file-check-2.js';
import Fingerprint from 'lucide-react/dist/esm/icons/fingerprint.js';
import LoaderCircle from 'lucide-react/dist/esm/icons/loader-circle.js';
import LogOut from 'lucide-react/dist/esm/icons/log-out.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import Search from 'lucide-react/dist/esm/icons/search.js';
import ShieldCheck from 'lucide-react/dist/esm/icons/shield-check.js';
import UserRound from 'lucide-react/dist/esm/icons/user-round.js';
import WalletCards from 'lucide-react/dist/esm/icons/wallet-cards.js';
import X from 'lucide-react/dist/esm/icons/x.js';

const config = window.SOVEREIGN_CONFIG ?? {};
const apiBaseUrl = String(config.apiBaseUrl ?? '').replace(/\/+$/, '') || window.location.origin;
const firebaseConfig = config.firebase ?? {};

async function adminRequest(user, path, options = {}) {
  if (!user) throw new Error('Sign in with an administrator account to continue.');
  const token = await user.getIdToken();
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

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleString();
}

function matchesSearch(values, query) {
  const normalized = query.trim().toLocaleLowerCase();
  return !normalized || values.some((value) =>
    String(value ?? '').toLocaleLowerCase().includes(normalized)
  );
}

function shortenAddress(value) {
  if (typeof value !== 'string' || value.length < 15) return value || 'Wallet unavailable';
  return `${value.slice(0, 7)}…${value.slice(-6)}`;
}

function decodeBase64Url(value) {
  const padding = '='.repeat((4 - value.length % 4) % 4);
  const decoded = atob((value + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

function MessageBanner({ message, onDismiss }) {
  if (!message?.text) return null;
  const tone = message.kind === 'error'
    ? 'border-rose-400/30 bg-rose-400/10 text-rose-200'
    : message.kind === 'success'
      ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
      : 'border-cyan-400/25 bg-cyan-400/10 text-cyan-100';
  return (
    <div role="status" aria-live="polite" className={`flex items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm ${tone}`}>
      <span>{message.text}</span>
      <button type="button" onClick={onDismiss} aria-label="Dismiss message" className="shrink-0 rounded p-0.5 hover:bg-white/10">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

function MetricCard({ label, value, detail, icon: Icon, tone }) {
  const iconTone = tone === 'amber'
    ? 'bg-amber-400/10 text-amber-300'
    : tone === 'emerald'
      ? 'bg-emerald-400/10 text-emerald-300'
      : 'bg-cyan-400/10 text-cyan-300';
  return (
    <article className="relative overflow-hidden rounded-xl border border-slate-700/80 bg-slate-900/80 p-5 shadow-lg shadow-black/10">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[.16em] text-slate-400">{label}</p>
          <strong className="mt-3 block text-3xl font-bold tracking-tight text-white tabular-nums">{value}</strong>
        </div>
        <span className={`grid h-10 w-10 place-items-center rounded-lg ${iconTone}`}>
          <Icon className="h-5 w-5" />
        </span>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-slate-400">{detail}</p>
      <span aria-hidden="true" className="absolute -bottom-12 -right-7 h-28 w-28 rounded-full border border-white/[.04]" />
    </article>
  );
}

function Modal({ title, eyebrow, status, onClose, children }) {
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-slate-950/80 p-3 backdrop-blur-sm sm:p-6"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section role="dialog" aria-modal="true" aria-labelledby="modal-title" className="my-auto w-full max-w-2xl overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl shadow-black/50">
        <header className="flex items-start justify-between gap-4 border-b border-slate-700/80 px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <p className="text-[10px] font-extrabold uppercase tracking-[.18em] text-cyan-300">{eyebrow}</p>
            <h2 id="modal-title" className="mt-1 text-lg font-bold text-white">{title}</h2>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {status && <span className="rounded-full border border-amber-300/30 bg-amber-300/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-amber-200">{status}</span>}
            <button type="button" onClick={onClose} aria-label="Close dialog" className="grid h-9 w-9 place-items-center rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800">
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>
        <div className="max-h-[calc(100vh-7rem)] overflow-y-auto p-5 sm:p-6">{children}</div>
      </section>
    </div>
  );
}

function ReviewField({ label, children, wide = false }) {
  return (
    <div className={`min-w-0 rounded-lg border border-slate-700/70 bg-slate-950/40 p-3 ${wide ? 'sm:col-span-2' : ''}`}>
      <p className="text-[10px] font-bold uppercase tracking-[.12em] text-slate-400">{label}</p>
      <div className="mt-2 break-words text-sm text-slate-100">{children}</div>
    </div>
  );
}

function AdminApp() {
  const [firebaseClient, setFirebaseClient] = useState(null);
  const [firebaseState, setFirebaseState] = useState('loading');
  const [firebaseError, setFirebaseError] = useState('');
  const [user, setUser] = useState(null);
  const [authBusy, setAuthBusy] = useState(true);
  const [adminVerified, setAdminVerified] = useState(false);
  const [authMessage, setAuthMessage] = useState(null);
  const [dashboardMessage, setDashboardMessage] = useState(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [phoneCode, setPhoneCode] = useState('');
  const [phoneCodeSent, setPhoneCodeSent] = useState(false);
  const [phoneConfirmation, setPhoneConfirmation] = useState(null);
  const [phoneVerifier, setPhoneVerifier] = useState(null);
  const [authAction, setAuthAction] = useState('');
  const [withdrawals, setWithdrawals] = useState([]);
  const [withdrawalActivity, setWithdrawalActivity] = useState([]);
  const [submissions, setSubmissions] = useState([]);
  const [activeQueue, setActiveQueue] = useState('accounts');
  const [withdrawalSearch, setWithdrawalSearch] = useState('');
  const [withdrawalKycFilter, setWithdrawalKycFilter] = useState('all');
  const [accountSearch, setAccountSearch] = useState('');
  const [documentFilter, setDocumentFilter] = useState('all');
  const [refreshing, setRefreshing] = useState(false);
  const [operationsHealth, setOperationsHealth] = useState(null);
  const [operationsHealthError, setOperationsHealthError] = useState('');
  const [operationsRefreshing, setOperationsRefreshing] = useState(false);
  const [realtimeState, setRealtimeState] = useState('Waiting for administrator session');
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushSupported, setPushSupported] = useState(true);
  const [pushBusy, setPushBusy] = useState(false);
  const [selectedWithdrawal, setSelectedWithdrawal] = useState(null);
  const [selectedSubmission, setSelectedSubmission] = useState(null);
  const [withdrawalMessage, setWithdrawalMessage] = useState(null);
  const [kycMessage, setKycMessage] = useState(null);
  const [rejectingWithdrawal, setRejectingWithdrawal] = useState(false);
  const [withdrawalReason, setWithdrawalReason] = useState('');
  const [kycNote, setKycNote] = useState('');
  const [reviewBusy, setReviewBusy] = useState('');
  const autoOpenedRef = useRef(false);
  const withdrawalsRef = useRef(withdrawals);

  useEffect(() => {
    withdrawalsRef.current = withdrawals;
  }, [withdrawals]);

  useEffect(() => {
    let active = true;
    if (!firebaseConfig.apiKey || !firebaseConfig.projectId ||
        !firebaseConfig.authDomain || !firebaseConfig.appId) {
      setFirebaseState('error');
      setFirebaseError('Firebase web configuration is missing for this deployment.');
      setAuthBusy(false);
      return () => { active = false; };
    }

    let unsubscribe;
    const initializeFirebase = async () => {
      try {
        const [appModule, authModule] = await Promise.all([
          import(/* @vite-ignore */ 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js'),
          import(/* @vite-ignore */ 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js')
        ]);
        if (!active) return;
        const app = appModule.getApps()[0] ?? appModule.initializeApp(firebaseConfig);
        const auth = authModule.getAuth(app);
        setFirebaseClient({
          auth,
          signInWithEmailAndPassword: authModule.signInWithEmailAndPassword,
          signInWithPopup: authModule.signInWithPopup,
          GoogleAuthProvider: authModule.GoogleAuthProvider,
          RecaptchaVerifier: authModule.RecaptchaVerifier,
          linkWithPhoneNumber: authModule.linkWithPhoneNumber,
          sendPasswordResetEmail: authModule.sendPasswordResetEmail,
          signOut: authModule.signOut
        });
        setFirebaseState('ready');
        unsubscribe = authModule.onAuthStateChanged(
          auth,
          (nextUser) => {
            if (active) {
              setAdminVerified(false);
              setAuthBusy(Boolean(nextUser));
              setUser(nextUser);
            }
          },
          (error) => {
            if (!active) return;
            setFirebaseState('error');
            setFirebaseError(error.message || 'Firebase authentication could not be initialized.');
            setAuthBusy(false);
          }
        );
      } catch (error) {
        if (!active) return;
        setFirebaseState('error');
        setFirebaseError(error instanceof Error ? error.message : 'Firebase authentication could not be initialized.');
        setAuthBusy(false);
      }
    };
    void initializeFirebase();
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (!user) {
      setAdminVerified(false);
      setAuthBusy(false);
      setWithdrawals([]);
      setWithdrawalActivity([]);
      setSubmissions([]);
      setOperationsHealth(null);
      setOperationsHealthError('');
      setRealtimeState('Waiting for administrator session');
      setDashboardMessage(null);
      return () => { active = false; };
    }

    if (user.emailVerified && !user.phoneNumber) {
      setAdminVerified(false);
      setAuthBusy(false);
      setAuthMessage(null);
      return () => { active = false; };
    }

    setAuthBusy(true);
    setAdminVerified(false);
    setOperationsHealth(null);
    setOperationsHealthError('');
    setDashboardMessage(null);
    (async () => {
      try {
        await user.getIdToken(true);
        await adminRequest(user, '/api/admin/withdrawals/pending');
        if (active) setAdminVerified(true);
      } catch (error) {
        if (active) {
          setAuthMessage({ kind: 'error', text: error.message || 'Administrator access could not be verified.' });
          setAdminVerified(false);
        }
      } finally {
        if (active) setAuthBusy(false);
      }
    })();
    return () => { active = false; };
  }, [user]);

  const refreshQueues = useCallback(async () => {
    if (!user) return null;
    setRefreshing(true);
    try {
      const [withdrawalPayload, activityPayload, kycPayload] = await Promise.all([
        adminRequest(user, '/api/admin/withdrawals/pending'),
        adminRequest(user, '/api/admin/withdrawals/activity'),
        adminRequest(user, '/api/admin/kyc/pending')
      ]);
      const nextWithdrawals = Array.isArray(withdrawalPayload?.withdrawals)
        ? withdrawalPayload.withdrawals
        : [];
      const nextSubmissions = Array.isArray(kycPayload?.submissions)
        ? kycPayload.submissions
        : [];
      const nextActivity = Array.isArray(activityPayload?.withdrawals)
        ? activityPayload.withdrawals
        : [];
      setWithdrawals(nextWithdrawals);
      setWithdrawalActivity(nextActivity);
      setSubmissions(nextSubmissions);
      setDashboardMessage((current) => current?.kind === 'error' ? null : current);

      const params = new URLSearchParams(window.location.search);
      const withdrawalId = params.get('id');
      if (!autoOpenedRef.current && withdrawalId && params.get('autoOpen') === 'true') {
        autoOpenedRef.current = true;
        const request = nextWithdrawals.find((item) => item.withdrawalId === withdrawalId);
        if (request) {
          setActiveQueue('withdrawals');
          setSelectedWithdrawal(request);
        } else {
          setDashboardMessage({ kind: 'error', text: 'That request is no longer awaiting review.' });
        }
      }
      return {
        withdrawals: nextWithdrawals,
        activity: nextActivity,
        submissions: nextSubmissions
      };
    } catch (error) {
      setDashboardMessage({ kind: 'error', text: error.message || 'Review queues could not be loaded.' });
      return null;
    } finally {
      setRefreshing(false);
    }
  }, [user]);

  const refreshOperationsHealth = useCallback(async () => {
    if (!user) return;
    setOperationsRefreshing(true);
    try {
      const payload = await adminRequest(user, '/api/admin/operations/health');
      setOperationsHealth(payload);
      setOperationsHealthError('');
    } catch (error) {
      setOperationsHealthError(error.message || 'Operations health could not be loaded.');
    } finally {
      setOperationsRefreshing(false);
    }
  }, [user]);

  useEffect(() => {
    if (adminVerified) void refreshQueues();
  }, [adminVerified, refreshQueues]);

  useEffect(() => {
    if (!adminVerified) return undefined;
    void refreshOperationsHealth();
    const timer = window.setInterval(() => void refreshOperationsHealth(), 30_000);
    return () => window.clearInterval(timer);
  }, [adminVerified, refreshOperationsHealth]);

  useEffect(() => {
    if (!adminVerified) return undefined;
    let active = true;
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      setPushSupported(false);
      return undefined;
    }
    navigator.serviceWorker.register('/admin/sw.js', { scope: '/admin/' })
      .then((registration) => registration.pushManager.getSubscription())
      .then((subscription) => {
        if (active) setPushEnabled(Boolean(subscription));
      })
      .catch((error) => {
        console.error('[ADMIN PWA] Service worker registration failed.', error);
        if (active) setDashboardMessage({ kind: 'error', text: 'Device alerts could not be initialized.' });
      });
    return () => { active = false; };
  }, [adminVerified]);

  useEffect(() => {
    if (!adminVerified || !user) return undefined;
    let disposed = false;
    let socket;
    let retryTimer;
    const connect = () => {
      if (disposed) return;
      const url = new URL(apiBaseUrl);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.pathname = '/ws/admin';
      url.search = '';
      setRealtimeState('Connecting to authenticated alerts…');
      socket = new WebSocket(url);
      socket.addEventListener('open', async () => {
        try {
          if (disposed) return socket.close();
          socket.send(JSON.stringify({
            type: 'authenticate',
            token: await user.getIdToken(true)
          }));
        } catch (error) {
          if (!disposed) setDashboardMessage({ kind: 'error', text: `Real-time authentication failed: ${error.message}` });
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
          setRealtimeState('Authenticated · alerts connected');
        } else if (message.type === 'NEW_WITHDRAWAL_REQUEST' &&
                   typeof message.withdrawalId === 'string') {
          const result = await refreshQueues();
          const request = result?.withdrawals.find((item) =>
            item.withdrawalId === message.withdrawalId
          ) ?? withdrawalsRef.current.find((item) =>
            item.withdrawalId === message.withdrawalId
          );
          if (request) {
            setActiveQueue('withdrawals');
            setSelectedWithdrawal(request);
          } else {
            setDashboardMessage({ kind: 'success', text: 'A new withdrawal is waiting for review.' });
          }
        }
      });
      socket.addEventListener('close', () => {
        if (disposed) return;
        setRealtimeState('Alerts disconnected · reconnecting');
        retryTimer = window.setTimeout(connect, 3000);
      });
      socket.addEventListener('error', () => {
        if (!disposed) setRealtimeState('Connection error · retrying');
      });
    };
    connect();
    return () => {
      disposed = true;
      window.clearTimeout(retryTimer);
      socket?.close(1000, 'Admin app closed.');
    };
  }, [adminVerified, refreshQueues, user]);

  const visibleWithdrawals = useMemo(() => withdrawals.filter((withdrawal) => {
    const matchesText = matchesSearch([
      withdrawal.displayName,
      withdrawal.email,
      withdrawal.userId,
      withdrawal.withdrawalId,
      withdrawal.destinationAddress
    ], withdrawalSearch);
    const approved = withdrawal.kycStatus === 'APPROVED';
    const matchesKyc = withdrawalKycFilter === 'all' ||
      (withdrawalKycFilter === 'approved' && approved) ||
      (withdrawalKycFilter === 'needs-review' && !approved);
    return matchesText && matchesKyc;
  }), [withdrawals, withdrawalSearch, withdrawalKycFilter]);

  const visibleSubmissions = useMemo(() => submissions.filter((submission) =>
    matchesSearch([
      submission.firstName,
      submission.lastName,
      submission.email,
      submission.userId,
      submission.submissionId
    ], accountSearch) &&
    (documentFilter === 'all' || submission.documentType === documentFilter)
  ), [submissions, accountSearch, documentFilter]);

  const visibleWithdrawalActivity = useMemo(() => withdrawalActivity.filter((withdrawal) =>
    matchesSearch([
      withdrawal.displayName,
      withdrawal.email,
      withdrawal.userId,
      withdrawal.withdrawalId,
      withdrawal.destinationAddress,
      withdrawal.dispatchSignature,
      withdrawal.status
    ], withdrawalSearch)
  ), [withdrawalActivity, withdrawalSearch]);

  const setAuthError = (error) => {
    setAuthMessage({ kind: 'error', text: error.message || 'Authentication could not be completed.' });
  };

  const handleEmailSignIn = async (event) => {
    event.preventDefault();
    if (!firebaseClient) return;
    setAuthAction('signin');
    try {
      await firebaseClient.signInWithEmailAndPassword(
        firebaseClient.auth,
        email.trim(),
        password
      );
      setPassword('');
      setAuthMessage(null);
    } catch (error) {
      setAuthError(error);
    } finally {
      setAuthAction('');
    }
  };

  const handleGoogleSignIn = async () => {
    if (!firebaseClient) return;
    setAuthAction('google');
    try {
      await firebaseClient.signInWithPopup(
        firebaseClient.auth,
        new firebaseClient.GoogleAuthProvider()
      );
      setAuthMessage(null);
    } catch (error) {
      setAuthError(error);
    } finally {
      setAuthAction('');
    }
  };

  const handleSendPhoneCode = async () => {
    if (!firebaseClient || !user || !user.emailVerified || user.phoneNumber) return;
    if (!/^\+[1-9]\d{7,14}$/.test(phoneNumber.trim())) {
      setAuthMessage({ kind: 'error', text: 'Enter a valid phone number in international format, including its country code.' });
      return;
    }
    setAuthAction('phone');
    let verifier = null;
    try {
      phoneVerifier?.clear();
      setPhoneConfirmation(null);
      setPhoneCode('');
      setPhoneCodeSent(false);
      verifier = new firebaseClient.RecaptchaVerifier(
        firebaseClient.auth,
        'admin-phone-recaptcha',
        { size: 'invisible' }
      );
      setPhoneVerifier(verifier);
      const confirmation = await firebaseClient.linkWithPhoneNumber(
        user,
        phoneNumber.trim(),
        verifier
      );
      setPhoneConfirmation(confirmation);
      setPhoneCodeSent(true);
      setAuthMessage({ kind: 'success', text: 'SMS code sent. Enter it below to verify your mobile number.' });
    } catch (error) {
      verifier?.clear();
      setPhoneVerifier(null);
      setPhoneConfirmation(null);
      setPhoneCodeSent(false);
      setAuthError(error);
    } finally {
      setAuthAction('');
    }
  };

  const handleVerifyPhoneCode = async () => {
    if (!phoneConfirmation || authAction) return;
    if (!/^\d{6}$/.test(phoneCode.trim())) {
      setAuthMessage({ kind: 'error', text: 'Enter the six-digit code from the SMS.' });
      return;
    }
    setAuthAction('phone');
    try {
      const credential = await phoneConfirmation.confirm(phoneCode.trim());
      await credential.user.reload();
      if (!credential.user.phoneNumber) {
        throw new Error('Firebase did not return a verified phone number for this account.');
      }
      await credential.user.getIdToken(true);
      setUser(credential.user);
      setPhoneConfirmation(null);
      setPhoneCode('');
      setPhoneCodeSent(false);
      phoneVerifier?.clear();
      setPhoneVerifier(null);
      setAuthMessage({ kind: 'success', text: 'Phone verified. Checking administrator access…' });
    } catch (error) {
      setAuthError(error);
    } finally {
      setAuthAction('');
    }
  };

  const handlePasswordReset = async () => {
    if (!firebaseClient || !email.trim()) {
      setAuthMessage({ kind: 'error', text: 'Enter your email address first.' });
      return;
    }
    setAuthAction('reset');
    try {
      await firebaseClient.sendPasswordResetEmail(firebaseClient.auth, email.trim());
      setAuthMessage({ kind: 'success', text: 'If the account exists, a reset email has been sent.' });
    } catch (error) {
      setAuthError(error);
    } finally {
      setAuthAction('');
    }
  };

  const handleSignOut = async () => {
    if (!firebaseClient) return;
    try {
      await firebaseClient.signOut(firebaseClient.auth);
      setAuthMessage(null);
      phoneVerifier?.clear();
      setPhoneVerifier(null);
      setPhoneConfirmation(null);
      setPhoneCodeSent(false);
      setPhoneNumber('');
      setPhoneCode('');
    } catch (error) {
      setDashboardMessage({ kind: 'error', text: `Sign out failed: ${error.message}` });
    }
  };

  const handleApproveWithdrawal = async () => {
    if (!selectedWithdrawal) return;
    if (selectedWithdrawal.kycStatus !== 'APPROVED') {
      setWithdrawalMessage({ kind: 'error', text: 'Latest KYC status is not approved. Review the account first.' });
      return;
    }
    setReviewBusy('approve');
    setWithdrawalMessage({ kind: 'info', text: 'Submitting approval…' });
    try {
      await adminRequest(user, `/api/admin/withdrawals/${encodeURIComponent(selectedWithdrawal.withdrawalId)}/approve`, {
        method: 'POST',
        body: {}
      });
      setSelectedWithdrawal(null);
      setWithdrawalMessage(null);
      setDashboardMessage({ kind: 'success', text: 'Approved. The server worker will process the transfer.' });
      await refreshQueues();
    } catch (error) {
      setWithdrawalMessage({ kind: 'error', text: error.message });
    } finally {
      setReviewBusy('');
    }
  };

  const handleRejectWithdrawal = async (event) => {
    event.preventDefault();
    if (!selectedWithdrawal) return;
    const reason = withdrawalReason.trim();
    if (!reason) {
      setWithdrawalMessage({ kind: 'error', text: 'Enter a reason before rejecting this request.' });
      return;
    }
    setReviewBusy('reject');
    setWithdrawalMessage({ kind: 'info', text: 'Rejecting request and returning reserved funds…' });
    try {
      await adminRequest(user, `/api/admin/withdrawals/${encodeURIComponent(selectedWithdrawal.withdrawalId)}/reject`, {
        method: 'POST',
        body: { reason }
      });
      setSelectedWithdrawal(null);
      setRejectingWithdrawal(false);
      setWithdrawalReason('');
      setWithdrawalMessage(null);
      setDashboardMessage({ kind: 'success', text: 'Rejected. The reserved balance was refunded to the user.' });
      await refreshQueues();
    } catch (error) {
      setWithdrawalMessage({ kind: 'error', text: error.message });
    } finally {
      setReviewBusy('');
    }
  };

  const handleKycReview = async (status) => {
    if (!selectedSubmission) return;
    const reviewNote = kycNote.trim();
    if (status === 'REJECTED' && !reviewNote) {
      setKycMessage({ kind: 'error', text: 'Enter a reason before rejecting identity verification.' });
      return;
    }
    setReviewBusy(status.toLowerCase());
    setKycMessage({
      kind: 'info',
      text: status === 'APPROVED' ? 'Approving identity verification…' : 'Rejecting identity verification…'
    });
    try {
      await adminRequest(user, `/api/admin/kyc/${encodeURIComponent(selectedSubmission.submissionId)}/review`, {
        method: 'POST',
        body: { status, ...(reviewNote ? { reviewNote } : {}) }
      });
      setSelectedSubmission(null);
      setKycNote('');
      setKycMessage(null);
      setDashboardMessage({
        kind: 'success',
        text: status === 'APPROVED'
          ? 'Identity verification approved. This does not grant administrator access.'
          : 'Identity verification rejected with the review reason recorded.'
      });
      await refreshQueues();
    } catch (error) {
      setKycMessage({ kind: 'error', text: error.message });
    } finally {
      setReviewBusy('');
    }
  };

  const handleDownloadDocument = async () => {
    if (!selectedSubmission || !user) return;
    setReviewBusy('download');
    try {
      const token = await user.getIdToken();
      const response = await fetch(
        `${apiBaseUrl}/api/admin/kyc/${encodeURIComponent(selectedSubmission.submissionId)}/document`,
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
      link.download = `identity-document-${selectedSubmission.submissionId}`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
      setKycMessage({ kind: 'success', text: 'Identity document downloaded. Access has been logged.' });
    } catch (error) {
      setKycMessage({ kind: 'error', text: error.message });
    } finally {
      setReviewBusy('');
    }
  };

  const handleTogglePush = async () => {
    if (!user || !pushSupported) return;
    setPushBusy(true);
    try {
      const registration = await navigator.serviceWorker.register('/admin/sw.js', { scope: '/admin/' });
      const existing = await registration.pushManager.getSubscription();
      if (existing) {
        await adminRequest(user, '/api/admin/push/subscriptions', {
          method: 'DELETE',
          body: { endpoint: existing.endpoint }
        });
        await existing.unsubscribe();
        setPushEnabled(false);
        setDashboardMessage({ kind: 'success', text: 'Device notifications have been disabled.' });
      } else {
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') throw new Error('Notification permission was not granted.');
        const { publicKey } = await adminRequest(user, '/api/admin/push/vapid-public-key');
        const subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: decodeBase64Url(publicKey)
        });
        await adminRequest(user, '/api/admin/push/subscriptions', {
          method: 'POST',
          body: subscription.toJSON()
        });
        setPushEnabled(true);
        setDashboardMessage({ kind: 'success', text: 'Device notifications are enabled for this browser.' });
      }
    } catch (error) {
      setDashboardMessage({ kind: 'error', text: error.message || 'Notification settings could not be updated.' });
    } finally {
      setPushBusy(false);
    }
  };

  const handleCopyWallet = async () => {
    if (!selectedWithdrawal?.destinationAddress) return;
    try {
      await navigator.clipboard.writeText(selectedWithdrawal.destinationAddress);
      setWithdrawalMessage({ kind: 'success', text: 'Wallet address copied.' });
    } catch (error) {
      setWithdrawalMessage({ kind: 'error', text: `Could not copy wallet address: ${error.message}` });
    }
  };

  const closeWithdrawal = () => {
    if (reviewBusy) return;
    setSelectedWithdrawal(null);
    setRejectingWithdrawal(false);
    setWithdrawalReason('');
    setWithdrawalMessage(null);
  };

  const closeKyc = () => {
    if (reviewBusy) return;
    setSelectedSubmission(null);
    setKycNote('');
    setKycMessage(null);
  };

  if (!user || !adminVerified) {
    const verifying = firebaseState === 'loading' || authBusy;
    const phoneVerificationRequired = Boolean(user?.emailVerified && !user.phoneNumber);
    const accessDenied = Boolean(user && !authBusy && !adminVerified && !phoneVerificationRequired);
    return (
      <div className="grid min-h-screen place-items-center bg-[radial-gradient(ellipse_at_15%_0%,rgba(0,188,212,.12),transparent_38rem)] px-4 py-10">
        <main className="w-full max-w-md">
          <a href="/" className="mb-8 flex items-center gap-3 text-sm font-bold tracking-wide text-white">
            <span className="grid h-11 w-11 place-items-center rounded-xl bg-cyan-400 text-slate-950 shadow-lg shadow-cyan-950/30">
              <ShieldCheck className="h-6 w-6" />
            </span>
            <span>SOVEREIGN <span className="text-cyan-300">ADMIN</span><small className="mt-1 block text-[10px] font-medium tracking-[.15em] text-slate-400">ACCOUNT &amp; PAYOUT OPERATIONS</small></span>
          </a>
          <section className="rounded-2xl border border-slate-700 bg-slate-900/95 p-6 shadow-2xl shadow-black/30 sm:p-8">
            <p className="text-[10px] font-extrabold uppercase tracking-[.2em] text-cyan-300">
              {phoneVerificationRequired ? 'SMS verification required' : accessDenied ? 'Access restricted' : 'Protected workspace'}
            </p>
            <h1 className="mt-2 text-2xl font-bold tracking-tight text-white">
              {phoneVerificationRequired ? 'Verify your phone' : verifying ? 'Checking admin access' : accessDenied ? 'Administrator access required' : 'Sign in to review'}
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-400">
              {phoneVerificationRequired
                ? 'Google confirmed your email. Verify a mobile number by SMS before opening the withdrawal and identity-review console.'
                : verifying
                ? 'Verifying your Firebase identity and administrator permissions.'
                : accessDenied
                  ? 'This account does not have the required administrator claim. Sign out and use an authorized admin account.'
                  : 'Use a Firebase account with the verified admin: true claim.'}
            </p>

            {phoneVerificationRequired ? (
              <div className="mt-6 space-y-4">
                {authMessage && <MessageBanner message={authMessage} onDismiss={() => setAuthMessage(null)} />}
                <label className="block text-xs font-semibold text-slate-300" htmlFor="admin-phone-number">
                  Mobile number (international format)
                  <input
                    id="admin-phone-number"
                    type="tel"
                    autoComplete="tel"
                    inputMode="tel"
                    placeholder="+972501234567"
                    value={phoneNumber}
                    onChange={(event) => setPhoneNumber(event.target.value)}
                    className="mt-2 min-h-11 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white outline-none transition focus:border-cyan-400"
                  />
                </label>
                <button
                  type="button"
                  onClick={handleSendPhoneCode}
                  disabled={!firebaseClient || Boolean(authAction)}
                  className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-slate-700 px-4 text-sm font-bold text-slate-100 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {authAction === 'phone' && <LoaderCircle className="h-4 w-4 animate-spin" />}
                  {phoneCodeSent ? 'Resend SMS code' : 'Send SMS code'}
                </button>
                {phoneCodeSent && (
                  <>
                    <label className="block text-xs font-semibold text-slate-300" htmlFor="admin-phone-code">
                      SMS verification code
                      <input
                        id="admin-phone-code"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        value={phoneCode}
                        onChange={(event) => setPhoneCode(event.target.value)}
                        className="mt-2 min-h-11 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white outline-none transition focus:border-cyan-400"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={handleVerifyPhoneCode}
                      disabled={!phoneConfirmation || Boolean(authAction)}
                      className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-cyan-400 px-4 text-sm font-extrabold text-slate-950 transition hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Verify SMS code
                    </button>
                  </>
                )}
                <div id="admin-phone-recaptcha" />
                <button type="button" onClick={handleSignOut} className="w-full rounded-lg px-4 py-2 text-xs font-semibold text-slate-400 hover:bg-slate-800 hover:text-white">
                  Sign out and use another account
                </button>
              </div>
            ) : verifying ? (
              <div className="mt-7 flex items-center gap-3 rounded-lg border border-slate-700 bg-slate-950/60 p-4 text-sm text-slate-300">
                <LoaderCircle className="h-5 w-5 animate-spin text-cyan-300" /> Securing session…
              </div>
            ) : accessDenied ? (
              <div className="mt-6 space-y-3">
                <MessageBanner message={authMessage} onDismiss={() => setAuthMessage(null)} />
                <button type="button" onClick={handleSignOut} className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-cyan-400 px-4 py-3 text-sm font-bold text-slate-950 hover:bg-cyan-300">
                  <LogOut className="h-4 w-4" /> Sign out
                </button>
              </div>
            ) : (
              <form className="mt-6 space-y-4" onSubmit={handleEmailSignIn}>
                {(firebaseError || authMessage) && (
                  <MessageBanner
                    message={firebaseError ? { kind: 'error', text: firebaseError } : authMessage}
                    onDismiss={() => setAuthMessage(null)}
                  />
                )}
                <label className="block text-xs font-semibold text-slate-300" htmlFor="admin-email">
                  Email address
                  <input
                    id="admin-email"
                    type="email"
                    autoComplete="username"
                    maxLength={254}
                    required
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    className="mt-2 min-h-11 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white outline-none transition focus:border-cyan-400"
                  />
                </label>
                <label className="block text-xs font-semibold text-slate-300" htmlFor="admin-password">
                  Password
                  <input
                    id="admin-password"
                    type="password"
                    autoComplete="current-password"
                    minLength={6}
                    required
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    className="mt-2 min-h-11 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white outline-none transition focus:border-cyan-400"
                  />
                </label>
                <button
                  type="submit"
                  disabled={!firebaseClient || Boolean(authAction)}
                  className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-cyan-400 px-4 text-sm font-extrabold text-slate-950 transition hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {authAction === 'signin' && <LoaderCircle className="h-4 w-4 animate-spin" />}
                  Sign in securely
                </button>
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
                  <button type="button" onClick={handleGoogleSignIn} disabled={!firebaseClient || Boolean(authAction)} className="rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-50">
                    Continue with Google
                  </button>
                  <button type="button" onClick={handlePasswordReset} disabled={!firebaseClient || Boolean(authAction)} className="text-xs font-semibold text-cyan-300 hover:text-cyan-200 disabled:opacity-50">
                    Reset password
                  </button>
                </div>
              </form>
            )}
          </section>
          <p className="mt-4 flex items-start gap-2 px-1 text-[11px] leading-relaxed text-slate-500">
            <Fingerprint className="mt-0.5 h-4 w-4 shrink-0 text-cyan-400" />
            Identity approval verifies a customer only; it never grants administrator access.
          </p>
        </main>
      </div>
    );
  }

  const totalPending = formatTotalMoney(withdrawals.map((withdrawal) => withdrawal.amount));

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-slate-950/90 backdrop-blur-xl">
        <div className="mx-auto flex max-w-[1480px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <a href="/" aria-label="Sovereign Bets home" className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-cyan-400 text-slate-950">
              <ShieldCheck className="h-5 w-5" />
            </a>
            <div className="min-w-0">
              <p className="truncate text-sm font-extrabold tracking-wide text-white">SOVEREIGN <span className="text-cyan-300">ADMIN</span></p>
              <p className="hidden text-[10px] uppercase tracking-[.14em] text-slate-500 sm:block">Account &amp; payout operations</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="hidden max-w-48 truncate text-xs text-slate-400 sm:inline">{user.email}</span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wide text-emerald-200">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-300" /> Admin session
            </span>
            <button type="button" onClick={handleSignOut} className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-slate-700 px-3 text-xs font-semibold text-slate-300 hover:bg-slate-800">
              <LogOut className="h-3.5 w-3.5" /> Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1480px] space-y-6 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        <section className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div>
            <p className="text-[10px] font-extrabold uppercase tracking-[.2em] text-cyan-300">Operations console</p>
            <h1 className="mt-2 text-2xl font-bold tracking-tight text-white sm:text-3xl">Review workspace</h1>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-400">
              Triage identity checks and withdrawal requests. Each decision is authenticated and recorded.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleTogglePush}
              disabled={pushBusy || !pushSupported}
              className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs font-semibold text-slate-200 hover:border-slate-600 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {pushBusy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : pushEnabled ? <BellOff className="h-4 w-4" /> : <Bell className="h-4 w-4" />}
              {pushSupported ? pushEnabled ? 'Disable alerts' : 'Enable alerts' : 'Alerts unsupported'}
            </button>
            <button
              type="button"
              onClick={() => void refreshQueues()}
              disabled={refreshing}
              className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-cyan-400 px-3 text-xs font-extrabold text-slate-950 hover:bg-cyan-300 disabled:cursor-wait disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} /> Refresh queues
            </button>
          </div>
        </section>

        <section aria-label="Review workload summary" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <MetricCard label="Identity reviews" value={submissions.length} detail="Submissions waiting for a decision" icon={Fingerprint} />
          <MetricCard label="Withdrawal requests" value={withdrawals.length} detail={`${totalPending} USDT pending review`} icon={WalletCards} tone="amber" />
          <MetricCard label="Live admin alerts" value={realtimeState.includes('connected') ? 'LIVE' : '—'} detail={realtimeState} icon={Activity} tone="emerald" />
        </section>

        <section aria-label="Worker and results health" className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 shadow-xl shadow-black/10 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-[10px] font-extrabold uppercase tracking-[.16em] text-cyan-300">Runtime monitoring</p>
              <h2 className="mt-1 text-base font-bold text-white">Database &amp; worker health</h2>
              <p className="mt-1 text-xs text-slate-400">
                Results sync and background workers · refreshes every 30 seconds
              </p>
            </div>
            <button
              type="button"
              onClick={() => void refreshOperationsHealth()}
              disabled={operationsRefreshing}
              className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-slate-700 px-3 text-xs font-semibold text-slate-200 hover:bg-slate-800 disabled:cursor-wait disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${operationsRefreshing ? 'animate-spin' : ''}`} /> Check now
            </button>
          </div>
          {operationsHealthError ? (
            <p role="alert" className="mt-4 rounded-lg border border-rose-400/25 bg-rose-400/10 px-3 py-2 text-xs text-rose-200">
              {operationsHealthError}
            </p>
          ) : operationsHealth ? (
            <>
              <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-slate-800 pb-3 text-xs">
                <span className={`font-bold uppercase tracking-wide ${operationsHealth.database?.status === 'healthy' ? 'text-emerald-300' : 'text-rose-300'}`}>
                  PostgreSQL: {operationsHealth.database?.status || 'unknown'}
                  {typeof operationsHealth.database?.latencyMs === 'number' && ` · ${operationsHealth.database.latencyMs} ms`}
                </span>
                <span className={`font-bold uppercase tracking-wide ${operationsHealth.status === 'healthy' ? 'text-emerald-300' : 'text-amber-200'}`}>
                  System: {operationsHealth.status || 'unknown'}
                </span>
                <span className="text-slate-500">Checked {formatDate(operationsHealth.checkedAt)}</span>
              </div>
              <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {(operationsHealth.workers || []).map((worker) => {
                  const tone = worker.state === 'HEALTHY'
                    ? 'text-emerald-300'
                    : worker.state === 'STANDBY'
                      ? 'text-sky-300'
                    : worker.state === 'DEGRADED' || worker.state === 'DISABLED'
                      ? 'text-amber-200'
                      : 'text-slate-300';
                  const workerLabel = {
                    'aviator-rounds': 'Aviator rounds',
                    'sports-feed': 'Sports odds feed',
                    'sports-results': 'Sports results sync',
                    'virtual-football': 'Virtual football',
                    'withdrawal-dispatch': 'Approved withdrawal dispatch'
                  }[worker.name] || worker.name;
                  return (
                    <article key={worker.name} className="rounded-lg border border-slate-800 bg-slate-950/45 p-3">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-xs font-semibold text-slate-100">{workerLabel}</h3>
                        <span className={`text-[10px] font-extrabold uppercase tracking-wide ${tone}`}>{worker.state}</span>
                      </div>
                      <p className="mt-2 text-[10px] text-slate-500">
                        Heartbeat: {worker.lastHeartbeatAt ? formatDate(worker.lastHeartbeatAt) : 'Not yet recorded'}
                        <span className="text-slate-700"> · </span>
                        Last success: {worker.lastSuccessAt ? formatDate(worker.lastSuccessAt) : 'Not yet recorded'}
                      </p>
                      {worker.lastFailureAt && (
                        <p className="mt-1 text-[10px] text-amber-200">
                          Last failure: {formatDate(worker.lastFailureAt)}
                          {worker.lastErrorType ? ` · ${worker.lastErrorType}` : ''}
                          {worker.consecutiveFailures > 0 ? ` · ${worker.consecutiveFailures} consecutive` : ''}
                        </p>
                      )}
                    </article>
                  );
                })}
              </div>
            </>
          ) : (
            <p className="mt-4 text-xs text-slate-400">Loading database and worker status…</p>
          )}
        </section>

        <MessageBanner message={dashboardMessage} onDismiss={() => setDashboardMessage(null)} />

        <section className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/60 shadow-xl shadow-black/10">
          <div className="flex flex-col gap-3 border-b border-slate-800 px-4 pt-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <div className="flex gap-2" role="tablist" aria-label="Admin review queues">
              <button
                id="accounts-tab"
                role="tab"
                aria-selected={activeQueue === 'accounts'}
                aria-controls="accounts-panel"
                type="button"
                onClick={() => setActiveQueue('accounts')}
                className={`inline-flex min-h-10 items-center gap-2 border-b-2 px-3 text-xs font-bold transition ${activeQueue === 'accounts' ? 'border-cyan-300 text-cyan-200' : 'border-transparent text-slate-400 hover:text-white'}`}
              >
                <Fingerprint className="h-4 w-4" /> Account verification
                <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] tabular-nums">{submissions.length}</span>
              </button>
              <button
                id="withdrawals-tab"
                role="tab"
                aria-selected={activeQueue === 'withdrawals'}
                aria-controls="withdrawals-panel"
                type="button"
                onClick={() => setActiveQueue('withdrawals')}
                className={`inline-flex min-h-10 items-center gap-2 border-b-2 px-3 text-xs font-bold transition ${activeQueue === 'withdrawals' ? 'border-cyan-300 text-cyan-200' : 'border-transparent text-slate-400 hover:text-white'}`}
              >
                <WalletCards className="h-4 w-4" /> Withdrawals
                <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] tabular-nums">{withdrawals.length}</span>
              </button>
            </div>
            <div className="flex items-center gap-2 pb-3 text-[10px] font-bold uppercase tracking-[.12em] text-slate-500 sm:pb-0">
              <Clock3 className="h-3.5 w-3.5" />
              {activeQueue === 'accounts' ? 'Identity review queue' : 'Payout review queue'}
            </div>
          </div>

          {activeQueue === 'accounts' ? (
            <div id="accounts-panel" role="tabpanel" aria-labelledby="accounts-tab">
              <div className="flex flex-col gap-3 border-b border-slate-800/80 bg-slate-950/30 p-4 sm:flex-row sm:items-end">
                <label className="relative min-w-0 flex-1 text-[10px] font-bold uppercase tracking-wide text-slate-400">
                  Search accounts
                  <Search className="pointer-events-none absolute bottom-3 left-3 h-4 w-4 text-slate-500" />
                  <input
                    type="search"
                    value={accountSearch}
                    onChange={(event) => setAccountSearch(event.target.value)}
                    placeholder="Name, email or user ID"
                    className="mt-1.5 min-h-10 w-full rounded-lg border border-slate-700 bg-slate-950 pl-9 pr-3 text-sm font-normal normal-case tracking-normal text-slate-100 outline-none placeholder:text-slate-600 focus:border-cyan-400"
                  />
                </label>
                <label className="text-[10px] font-bold uppercase tracking-wide text-slate-400">
                  Document type
                  <select value={documentFilter} onChange={(event) => setDocumentFilter(event.target.value)} className="mt-1.5 min-h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-xs text-slate-200 outline-none focus:border-cyan-400 sm:w-48">
                    <option value="all">All types</option>
                    <option value="PASSPORT">Passport</option>
                    <option value="NATIONAL_ID">National ID</option>
                    <option value="DRIVERS_LICENSE">Driver&apos;s license</option>
                  </select>
                </label>
              </div>
              <div className="space-y-2 p-3 sm:p-4" aria-live="polite">
                {visibleSubmissions.length ? visibleSubmissions.map((submission) => {
                  const name = [submission.firstName, submission.lastName].filter(Boolean).join(' ') || 'Account holder';
                  return (
                    <article key={submission.submissionId} className="grid gap-4 rounded-lg border border-slate-800 bg-slate-950/45 p-4 transition hover:border-slate-700 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                      <div className="flex min-w-0 items-start gap-3">
                        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-cyan-400/10 text-cyan-200"><UserRound className="h-5 w-5" /></span>
                        <div className="min-w-0">
                          <h3 className="break-words text-sm font-bold text-white">{name}</h3>
                          <p className="mt-1 break-all text-xs text-slate-400">{submission.email || 'No email'} <span className="text-slate-600">·</span> {submission.userId}</p>
                          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-500">
                            <span>{submission.countryCode} · {String(submission.documentType || '').replaceAll('_', ' ')}</span>
                            <span>{formatDate(submission.submittedAt)}</span>
                          </div>
                        </div>
                      </div>
                      <button type="button" onClick={() => { setSelectedSubmission(submission); setKycNote(''); setKycMessage(null); }} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-cyan-400/30 bg-cyan-400/10 px-4 text-xs font-bold text-cyan-100 hover:bg-cyan-400/15">
                        <FileCheck2 className="h-4 w-4" /> Review identity
                      </button>
                    </article>
                  );
                }) : (
                  <div className="rounded-lg border border-dashed border-slate-700 px-5 py-10 text-center">
                    <Fingerprint className="mx-auto h-7 w-7 text-slate-600" />
                    <p className="mt-3 text-sm font-semibold text-slate-300">{submissions.length ? 'No submissions match these filters' : refreshing ? 'Loading identity reviews…' : 'No identity submissions awaiting review'}</p>
                    <p className="mt-1 text-xs text-slate-500">{submissions.length ? 'Try another search or document type.' : 'New account verification requests will appear here.'}</p>
                  </div>
                )}
              </div>
              <p className="border-t border-slate-800 px-4 py-3 text-[11px] leading-relaxed text-slate-500">
                <strong className="text-slate-300">Privacy:</strong> Download identity documents only when needed; every document access is recorded for audit.
              </p>
            </div>
          ) : (
            <div id="withdrawals-panel" role="tabpanel" aria-labelledby="withdrawals-tab">
              <div className="flex flex-col gap-3 border-b border-slate-800/80 bg-slate-950/30 p-4 sm:flex-row sm:items-end">
                <label className="relative min-w-0 flex-1 text-[10px] font-bold uppercase tracking-wide text-slate-400">
                  Search requests
                  <Search className="pointer-events-none absolute bottom-3 left-3 h-4 w-4 text-slate-500" />
                  <input
                    type="search"
                    value={withdrawalSearch}
                    onChange={(event) => setWithdrawalSearch(event.target.value)}
                    placeholder="User, email, wallet or request ID"
                    className="mt-1.5 min-h-10 w-full rounded-lg border border-slate-700 bg-slate-950 pl-9 pr-3 text-sm font-normal normal-case tracking-normal text-slate-100 outline-none placeholder:text-slate-600 focus:border-cyan-400"
                  />
                </label>
                <label className="text-[10px] font-bold uppercase tracking-wide text-slate-400">
                  KYC status
                  <select value={withdrawalKycFilter} onChange={(event) => setWithdrawalKycFilter(event.target.value)} className="mt-1.5 min-h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-xs text-slate-200 outline-none focus:border-cyan-400 sm:w-48">
                    <option value="all">All requests</option>
                    <option value="approved">KYC approved</option>
                    <option value="needs-review">KYC needs review</option>
                  </select>
                </label>
              </div>
              <div className="space-y-2 p-3 sm:p-4" aria-live="polite">
                {visibleWithdrawals.length ? visibleWithdrawals.map((withdrawal) => {
                  const approved = withdrawal.kycStatus === 'APPROVED';
                  return (
                    <article key={withdrawal.withdrawalId} className="grid gap-4 rounded-lg border border-slate-800 bg-slate-950/45 p-4 transition hover:border-slate-700 lg:grid-cols-[minmax(0,1fr)_minmax(210px,.8fr)_auto] lg:items-center">
                      <div className="flex min-w-0 items-start gap-3">
                        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-slate-800 text-cyan-200"><UserRound className="h-5 w-5" /></span>
                        <div className="min-w-0">
                          <h3 className="truncate text-sm font-bold text-white">{withdrawal.displayName || withdrawal.email || 'Unknown account'}</h3>
                          <p className="mt-1 break-all text-xs text-slate-400">{withdrawal.email || withdrawal.userId}</p>
                          <p className="mt-2 break-all font-mono text-[10px] text-slate-500">{withdrawal.withdrawalId}</p>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-3 lg:block">
                        <div>
                          <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Requested amount</p>
                          <p className="mt-1 text-sm font-bold tabular-nums text-emerald-300">{formatMoney(withdrawal.amount)} USDT</p>
                          <p className="mt-1 text-[10px] text-slate-500">After request: {formatMoney(withdrawal.remainingWithdrawableBalance)} USDT</p>
                        </div>
                        <div className="lg:mt-2">
                          <span className={`inline-flex rounded-full border px-2 py-1 text-[9px] font-bold uppercase tracking-wide ${approved ? 'border-emerald-400/25 bg-emerald-400/10 text-emerald-200' : 'border-amber-300/25 bg-amber-300/10 text-amber-100'}`}>
                            KYC {withdrawal.kycStatus || 'UNKNOWN'}
                          </span>
                          <p className="mt-1.5 truncate font-mono text-[10px] text-slate-500">To {shortenAddress(withdrawal.destinationAddress)}</p>
                        </div>
                      </div>
                      <button type="button" onClick={() => { setSelectedWithdrawal(withdrawal); setWithdrawalMessage(null); setRejectingWithdrawal(false); setWithdrawalReason(''); }} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-700 px-4 text-xs font-bold text-slate-100 hover:border-cyan-400/40 hover:bg-cyan-400/5">
                        Review request <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                    </article>
                  );
                }) : (
                  <div className="rounded-lg border border-dashed border-slate-700 px-5 py-10 text-center">
                    <WalletCards className="mx-auto h-7 w-7 text-slate-600" />
                    <p className="mt-3 text-sm font-semibold text-slate-300">{withdrawals.length ? 'No requests match these filters' : refreshing ? 'Loading withdrawal requests…' : 'No pending withdrawal requests'}</p>
                    <p className="mt-1 text-xs text-slate-500">{withdrawals.length ? 'Try another search or clear the KYC filter.' : 'New requests appear here and trigger an alert.'}</p>
                  </div>
                )}
              </div>
              <p className="border-t border-slate-800 px-4 py-3 text-[11px] leading-relaxed text-slate-500">
                <strong className="text-slate-300">Payout controls:</strong> Approval queues a transfer for the payout worker; it is not proof of on-chain payment. Independently verify identity and destination details.
              </p>
              <section aria-labelledby="withdrawal-activity-title" className="border-t border-slate-800">
                <div className="flex flex-wrap items-end justify-between gap-2 px-4 pt-5 sm:px-5">
                  <div>
                    <h2 id="withdrawal-activity-title" className="text-sm font-bold text-white">Dispatch activity</h2>
                    <p className="mt-1 text-[11px] text-slate-500">Follow approved requests through broadcast, confirmation, rejection, or failure.</p>
                  </div>
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                    Showing {visibleWithdrawalActivity.length} of {withdrawalActivity.length}
                  </span>
                </div>
                <div className="space-y-2 p-3 sm:p-4" aria-live="polite">
                  {visibleWithdrawalActivity.length ? visibleWithdrawalActivity.map((withdrawal) => {
                    const failed = withdrawal.status === 'FAILED' || withdrawal.status === 'REJECTED';
                    const confirmed = withdrawal.status === 'CONFIRMED' || withdrawal.status === 'DISPATCHED';
                    const statusTone = failed
                      ? 'border-rose-400/25 bg-rose-400/10 text-rose-200'
                      : confirmed
                        ? 'border-emerald-400/25 bg-emerald-400/10 text-emerald-200'
                        : 'border-cyan-400/25 bg-cyan-400/10 text-cyan-100';
                    const lastActivity = withdrawal.confirmedAt || withdrawal.broadcastAt ||
                      withdrawal.approvedAt || withdrawal.rejectedAt || withdrawal.createdAt;
                    return (
                      <article key={withdrawal.withdrawalId} className="grid gap-3 rounded-lg border border-slate-800 bg-slate-950/45 p-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`rounded-full border px-2 py-1 text-[9px] font-bold uppercase tracking-wide ${statusTone}`}>
                              {String(withdrawal.status).replaceAll('_', ' ')}
                            </span>
                            <span className="text-xs font-bold tabular-nums text-emerald-200">{formatMoney(withdrawal.amount)} USDT</span>
                            <span className="text-[10px] text-slate-500">{formatDate(lastActivity)}</span>
                          </div>
                          <p className="mt-2 truncate text-xs font-semibold text-slate-200">
                            {withdrawal.displayName || withdrawal.email || withdrawal.userId}
                            <span className="ml-2 font-normal text-slate-500">to {shortenAddress(withdrawal.destinationAddress)}</span>
                          </p>
                          <p className="mt-1 break-all font-mono text-[10px] text-slate-600">{withdrawal.withdrawalId}</p>
                          {withdrawal.dispatchError && (
                            <p className="mt-2 break-words text-xs text-amber-200">Dispatch note: {withdrawal.dispatchError}</p>
                          )}
                          {withdrawal.rejectionReason && (
                            <p className="mt-2 break-words text-xs text-rose-200">Rejection reason: {withdrawal.rejectionReason}</p>
                          )}
                        </div>
                        {withdrawal.dispatchSignature && (
                          <a
                            href={`https://explorer.solana.com/tx/${encodeURIComponent(withdrawal.dispatchSignature)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-slate-700 px-3 text-[10px] font-semibold text-cyan-200 hover:border-cyan-400/40 hover:bg-cyan-400/5"
                          >
                            View transaction <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </article>
                    );
                  }) : (
                    <div className="rounded-lg border border-dashed border-slate-700 px-5 py-7 text-center">
                      <p className="text-sm font-semibold text-slate-300">
                        {withdrawalActivity.length ? 'No activity matches this search.' : 'No approved or completed withdrawals yet.'}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">Once a request leaves manual review, its dispatch status and transaction link will appear here.</p>
                    </div>
                  )}
                </div>
              </section>
            </div>
          )}
        </section>
      </main>

      {selectedWithdrawal && (
        <Modal
          title="Withdrawal request"
          eyebrow="Manual payout review"
          status="Pending review"
          onClose={closeWithdrawal}
        >
          <div className="grid gap-2 sm:grid-cols-2">
            <ReviewField label="Requested amount">{formatMoney(selectedWithdrawal.amount)} USDT</ReviewField>
            <ReviewField label="USDT raw units · 6 decimals">{selectedWithdrawal.rawUnits || 'Unavailable'}</ReviewField>
            <ReviewField label="User ID">{selectedWithdrawal.userId || 'Unavailable'}</ReviewField>
            <ReviewField label="Email">{selectedWithdrawal.email || 'Not provided'}</ReviewField>
            <ReviewField label="Identity verification">{selectedWithdrawal.kycStatus || 'Unknown'}</ReviewField>
            <ReviewField label="Remaining withdrawable balance">{formatMoney(selectedWithdrawal.remainingWithdrawableBalance)} USDT</ReviewField>
            <ReviewField label="Destination wallet" wide>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <code className="break-all text-xs text-cyan-100">{selectedWithdrawal.destinationAddress || 'Unavailable'}</code>
                <button type="button" onClick={handleCopyWallet} className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-slate-700 px-2.5 text-xs text-slate-200 hover:bg-slate-800">
                  <Copy className="h-3.5 w-3.5" /> Copy
                </button>
              </div>
              {selectedWithdrawal.destinationAddress && (
                <a
                  className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-cyan-300 hover:text-cyan-200"
                  href={`https://explorer.solana.com/address/${encodeURIComponent(selectedWithdrawal.destinationAddress)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Open in Solana Explorer <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </ReviewField>
            <ReviewField label="Request details" wide>
              <code className="block break-all text-xs text-slate-300">{selectedWithdrawal.withdrawalId}</code>
              <span className="mt-1 block text-xs text-slate-400">Submitted {formatDate(selectedWithdrawal.createdAt)}</span>
            </ReviewField>
          </div>
          <div className="mt-4 rounded-lg border border-amber-300/20 bg-amber-300/[.06] p-3 text-xs leading-relaxed text-amber-100/80">
            <strong>Risk flags:</strong> Automated risk scoring is unavailable; this console does not infer risk flags.
          </div>
          <MessageBanner message={withdrawalMessage} onDismiss={() => setWithdrawalMessage(null)} />
          {rejectingWithdrawal && (
            <form onSubmit={handleRejectWithdrawal} className="mt-4 space-y-3 border-t border-slate-800 pt-4">
              <label htmlFor="withdrawal-rejection-reason" className="block text-xs font-bold text-slate-200">Reason for rejection <span className="font-normal text-slate-400">(required for audit)</span></label>
              <textarea
                id="withdrawal-rejection-reason"
                value={withdrawalReason}
                onChange={(event) => setWithdrawalReason(event.target.value)}
                maxLength={500}
                required
                rows={3}
                className="w-full resize-y rounded-lg border border-slate-700 bg-slate-950 p-3 text-sm text-white outline-none focus:border-cyan-400"
              />
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <button type="button" onClick={() => { setRejectingWithdrawal(false); setWithdrawalReason(''); }} className="min-h-10 rounded-lg border border-slate-700 px-4 text-xs font-bold text-slate-200 hover:bg-slate-800">Cancel</button>
                <button type="submit" disabled={Boolean(reviewBusy)} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-rose-500 px-4 text-xs font-extrabold text-white hover:bg-rose-400 disabled:opacity-60">
                  {reviewBusy === 'reject' && <LoaderCircle className="h-4 w-4 animate-spin" />} Confirm rejection &amp; refund
                </button>
              </div>
            </form>
          )}
          {!rejectingWithdrawal && (
            <div className="mt-5 flex flex-col-reverse gap-2 border-t border-slate-800 pt-4 sm:flex-row sm:justify-end">
              <button type="button" onClick={closeWithdrawal} disabled={Boolean(reviewBusy)} className="min-h-10 rounded-lg border border-slate-700 px-4 text-xs font-bold text-slate-200 hover:bg-slate-800 disabled:opacity-50">Dismiss</button>
              <button type="button" onClick={() => setRejectingWithdrawal(true)} disabled={Boolean(reviewBusy)} className="min-h-10 rounded-lg border border-rose-400/25 bg-rose-400/10 px-4 text-xs font-bold text-rose-200 hover:bg-rose-400/15 disabled:opacity-50">Reject &amp; refund</button>
              <button type="button" onClick={handleApproveWithdrawal} disabled={Boolean(reviewBusy) || selectedWithdrawal.kycStatus !== 'APPROVED'} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-cyan-400 px-4 text-xs font-extrabold text-slate-950 hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-40">
                {reviewBusy === 'approve' && <LoaderCircle className="h-4 w-4 animate-spin" />} Approve &amp; queue dispatch
              </button>
            </div>
          )}
        </Modal>
      )}

      {selectedSubmission && (
        <Modal
          title="Account verification"
          eyebrow="Identity review"
          status="Pending KYC"
          onClose={closeKyc}
        >
          <div className="grid gap-2 sm:grid-cols-2">
            <ReviewField label="Account holder">{[selectedSubmission.firstName, selectedSubmission.lastName].filter(Boolean).join(' ') || 'Account holder'}</ReviewField>
            <ReviewField label="Email">{selectedSubmission.email || 'Not provided'}</ReviewField>
            <ReviewField label="User ID">{selectedSubmission.userId || 'Unavailable'}</ReviewField>
            <ReviewField label="Country">{selectedSubmission.countryCode || 'Unavailable'}</ReviewField>
            <ReviewField label="Document type">{String(selectedSubmission.documentType || 'Unavailable').replaceAll('_', ' ')}</ReviewField>
            <ReviewField label="Document MIME type">{selectedSubmission.documentMime || 'Unavailable'}</ReviewField>
            <ReviewField label="Document SHA-256" wide><code className="break-all text-xs text-slate-300">{selectedSubmission.documentSha256 || 'Unavailable'}</code></ReviewField>
            <ReviewField label="Submission" wide>
              <code className="break-all text-xs text-slate-300">{selectedSubmission.submissionId}</code>
              <span className="mt-1 block text-xs text-slate-400">Submitted {formatDate(selectedSubmission.submittedAt)}</span>
            </ReviewField>
          </div>
          <div className="mt-4 rounded-lg border border-amber-300/20 bg-amber-300/[.06] p-3 text-xs leading-relaxed text-amber-100/80">
            <strong>Review carefully:</strong> Confirm the submitted document belongs to the account holder and is readable and valid for the selected country.
          </div>
          <MessageBanner message={kycMessage} onDismiss={() => setKycMessage(null)} />
          <div className="mt-4">
            <button type="button" onClick={handleDownloadDocument} disabled={Boolean(reviewBusy)} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-700 px-3 text-xs font-bold text-slate-200 hover:bg-slate-800 disabled:opacity-50">
              {reviewBusy === 'download' ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <ArrowDownToLine className="h-4 w-4" />}
              Download identity document
            </button>
          </div>
          <label htmlFor="kyc-review-note" className="mt-4 block text-xs font-bold text-slate-200">Review note <span className="font-normal text-slate-400">(required when rejecting)</span></label>
          <textarea
            id="kyc-review-note"
            value={kycNote}
            onChange={(event) => setKycNote(event.target.value)}
            maxLength={500}
            rows={3}
            placeholder="Record the verification decision or rejection reason"
            className="mt-2 w-full resize-y rounded-lg border border-slate-700 bg-slate-950 p-3 text-sm text-white outline-none placeholder:text-slate-600 focus:border-cyan-400"
          />
          <div className="mt-5 flex flex-col-reverse gap-2 border-t border-slate-800 pt-4 sm:flex-row sm:justify-end">
            <button type="button" onClick={closeKyc} disabled={Boolean(reviewBusy)} className="min-h-10 rounded-lg border border-slate-700 px-4 text-xs font-bold text-slate-200 hover:bg-slate-800 disabled:opacity-50">Dismiss</button>
            <button type="button" onClick={() => void handleKycReview('REJECTED')} disabled={Boolean(reviewBusy)} className="min-h-10 rounded-lg border border-rose-400/25 bg-rose-400/10 px-4 text-xs font-bold text-rose-200 hover:bg-rose-400/15 disabled:opacity-50">Reject verification</button>
            <button type="button" onClick={() => void handleKycReview('APPROVED')} disabled={Boolean(reviewBusy)} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-cyan-400 px-4 text-xs font-extrabold text-slate-950 hover:bg-cyan-300 disabled:opacity-50">
              {reviewBusy === 'approved' && <LoaderCircle className="h-4 w-4 animate-spin" />} Approve identity
            </button>
          </div>
        </Modal>
      )}

      <footer className="border-t border-slate-800 px-4 py-5 text-center text-[10px] text-slate-600">
        Protected admin console · Identity and payout decisions are audited
      </footer>
    </div>
  );
}

export { AdminApp };
