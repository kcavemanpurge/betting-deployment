export interface PingEdgeResult {
  ok: boolean;
  latencyMs: number;
  settlementWallet: string;
  timestamp: string;
}

export interface ApiActionResponse<T = Record<string, unknown>> {
  ok?: boolean;
  success?: boolean;
  error?: string;
  availableBalance?: number | string | null;
  balance?: number | string | null;
  updatedBalance?: number | string | null;
  settlementId?: string;
  timestamp?: string;
  settlements?: SettlementRecord[];
  source?: string;
  data?: T;
}

export interface RunAutomatedRoundInput {
  userId: string;
  wagerAmount: number | string;
  targetOdds: number | string;
}

export interface SettleWagerAutomatedInput {
  sessionId: string;
  userId: string;
  wagerAmount: number | string;
  multiplier: number | string;
  rail?: string;
  onBalanceUpdate?: (newBalance: number) => void;
}

export interface RequestAutomatedWithdrawalInput {
  userId: string;
  amount: number | string;
  rail: string;
  userWallet: string;
  settlementWallet?: string;
  onBalanceUpdate?: (newBalance: number) => void;
}

export interface SettlementRecord {
  id?: string;
  session_id?: string;
  user_id?: string;
  wager_amount?: number | string;
  multiplier?: number | string;
  payout_amount?: number | string;
  status?: string;
  created_at?: string;
}

export interface FetchSettlementLedgerResult {
  ok: boolean;
  settlements: SettlementRecord[];
  source?: string;
  error?: string;
}

function applyAuthoritativeBalance(
  res: Response,
  data: ApiActionResponse,
  onBalanceUpdate?: (newBalance: number) => void
): void {
  const authoritativeBalance =
    data.availableBalance ?? data.balance ?? data.updatedBalance;
  const parsed = Number(authoritativeBalance);
  if (
    res.ok &&
    Boolean(data.ok || data.success) &&
    typeof onBalanceUpdate === 'function' &&
    authoritativeBalance !== undefined &&
    authoritativeBalance !== null &&
    Number.isFinite(parsed)
  ) {
    onBalanceUpdate(parsed);
  }
}

export async function pingEdge(): Promise<PingEdgeResult> {
  const start = performance.now();
  const res = await fetch('/.netlify/functions/system?command=ping');
  const elapsed = Math.round(performance.now() - start);
  const data = (await res.json().catch(() => ({}))) as ApiActionResponse;
  return {
    ok: res.ok && Boolean(data.ok ?? data.success),
    latencyMs: typeof data.latencyMs === 'number' ? data.latencyMs : elapsed,
    settlementWallet: typeof data.settlementWallet === 'string' ? data.settlementWallet : '',
    timestamp: typeof data.timestamp === 'string' ? data.timestamp : new Date().toISOString(),
  };
}

export async function verifyDeployment(): Promise<ApiActionResponse> {
  const res = await fetch('/.netlify/functions/system', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: 'deploy' }),
  });
  return (await res.json().catch(() => ({
    ok: false,
    error: 'INVALID_JSON_RESPONSE',
  }))) as ApiActionResponse;
}

export async function fetchStatus(): Promise<ApiActionResponse> {
  const res = await fetch('/.netlify/functions/system?command=status');
  return (await res.json().catch(() => ({
    ok: false,
    error: 'INVALID_JSON_RESPONSE',
  }))) as ApiActionResponse;
}

export async function runAutomatedRound({
  userId,
  wagerAmount,
  targetOdds,
}: RunAutomatedRoundInput): Promise<ApiActionResponse> {
  const res = await fetch('/.netlify/functions/round', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      userId,
      wagerAmount: Number(wagerAmount),
      targetOdds: Number(targetOdds),
    }),
  });
  return (await res.json().catch(() => ({
    ok: false,
    error: 'INVALID_JSON_RESPONSE',
  }))) as ApiActionResponse;
}

export async function settleWagerAutomated({
  sessionId,
  userId,
  wagerAmount,
  multiplier,
  rail = 'HOT_WALLET',
  onBalanceUpdate,
}: SettleWagerAutomatedInput): Promise<ApiActionResponse> {
  const stake = Number(wagerAmount);
  const mult = Number(multiplier);
  const res = await fetch('/.netlify/functions/settle', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionId,
      userId,
      wagerAmount: stake,
      multiplier: mult,
      rail,
    }),
  });
  const data = (await res.json().catch(() => ({
    ok: false,
    error: 'INVALID_JSON_RESPONSE',
  }))) as ApiActionResponse;

  applyAuthoritativeBalance(res, data, onBalanceUpdate);
  return data;
}

export async function requestAutomatedWithdrawal({
  userId,
  amount,
  rail,
  userWallet,
  settlementWallet,
  onBalanceUpdate,
}: RequestAutomatedWithdrawalInput): Promise<ApiActionResponse> {
  const amt = Number(amount);
  const res = await fetch('/.netlify/functions/withdraw', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      userId,
      amount: amt,
      rail,
      userWallet,
      ...(settlementWallet ? { settlementWallet } : {}),
    }),
  });
  const data = (await res.json().catch(() => ({
    ok: false,
    error: 'INVALID_JSON_RESPONSE',
  }))) as ApiActionResponse;

  applyAuthoritativeBalance(res, data, onBalanceUpdate);
  return data;
}

export async function fetchSettlementLedger(
  userId = ''
): Promise<FetchSettlementLedgerResult> {
  const query = userId ? `?userId=${encodeURIComponent(userId)}` : '';
  const res = await fetch(`/.netlify/functions/settle${query}`);
  if (!res.ok) {
    return {
      ok: false,
      settlements: [],
      error: `LEDGER_FETCH_FAILED_${res.status}`,
    };
  }
  const data = (await res.json().catch(() => ({}))) as ApiActionResponse;
  return {
    ok: true,
    settlements: Array.isArray(data.settlements) ? data.settlements : [],
    source: typeof data.source === 'string' ? data.source : 'POSTGRES_LEDGER',
  };
}