import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { DomainError } from './settlement.js';
import { approveWithdrawalRequest, rejectWithdrawalRequest, usdtRawUnits } from './withdrawals.js';

function createPool(status = 'PENDING_ADMIN_REVIEW') {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  const client = {
    async query(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      if (sql.includes('SELECT user_id, amount_units, status')) {
        return {
          rows: [{
            user_id: 'user-1',
            amount_units: '1000000',
            status
          }],
          rowCount: 1
        };
      }
      if (sql.startsWith('UPDATE users')) return { rows: [], rowCount: 1 };
      if (sql.includes('INSERT INTO ledger_entries')) return { rows: [], rowCount: 1 };
      if (sql.startsWith('UPDATE withdrawal_requests')) return { rows: [], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
    release() {}
  };
  return {
    pool: { connect: async () => client } as unknown as Pool,
    statements
  };
}

function createApprovalPool(status: string, kycStatus: string | null) {
  const statements: string[] = [];
  const client = {
    async query(sql: string) {
      statements.push(sql);
      if (sql.includes('SELECT w.status, k.status AS kyc_status')) {
        return { rows: [{ status, kyc_status: kycStatus }], rowCount: 1 };
      }
      if (sql.startsWith('UPDATE withdrawal_requests')) {
        return { rows: [{ withdrawal_id: 'withdrawal-1' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    release() {}
  };
  return {
    pool: { connect: async () => client } as unknown as Pool,
    statements
  };
}

test('USDT transfer units convert $100 from four-decimal ledger units to six-decimal raw units', () => {
  assert.equal(usdtRawUnits('1000000'), '100000000');
  assert.equal(usdtRawUnits('12345'), '1234500');
});

test('withdrawal approval requires the latest KYC submission to be approved', async () => {
  const { pool, statements } = createApprovalPool('PENDING_ADMIN_REVIEW', 'PENDING');
  await assert.rejects(
    approveWithdrawalRequest(pool, 'withdrawal-1', 'admin-1'),
    (error: unknown) => error instanceof DomainError && error.statusCode === 403
  );
  assert.ok(!statements.some((sql) => sql.startsWith('UPDATE withdrawal_requests')));
  assert.ok(statements.includes('ROLLBACK'));
});

test('approved KYC allows a pending withdrawal to enter dispatch review', async () => {
  const { pool, statements } = createApprovalPool('PENDING_ADMIN_REVIEW', 'APPROVED');
  const result = await approveWithdrawalRequest(pool, 'withdrawal-1', 'admin-1');

  assert.deepEqual(result, {
    withdrawalId: 'withdrawal-1',
    status: 'APPROVED_PENDING_DISPATCH'
  });
  assert.ok(statements.some((sql) => sql.startsWith('UPDATE withdrawal_requests')));
  assert.ok(statements.includes('COMMIT'));
});

test('withdrawal rejection refunds reserved funds and records the reason atomically', async () => {
  const { pool, statements } = createPool();
  const result = await rejectWithdrawalRequest(pool, 'withdrawal-1', 'admin-1', '  Details did not match.  ');

  assert.deepEqual(result, { withdrawalId: 'withdrawal-1', status: 'REJECTED' });
  assert.ok(statements.some(({ sql }) => sql === 'BEGIN'));
  const refund = statements.find(({ sql }) => sql.startsWith('UPDATE users'));
  assert.equal(refund?.values?.[0], 'user-1');
  assert.equal(refund?.values?.[1], '1000000');
  const ledger = statements.find(({ sql }) => sql.includes('INSERT INTO ledger_entries'));
  assert.equal(ledger?.values?.[1], '1000000');
  assert.equal(ledger?.values?.[2], 'withdrawal-refund:withdrawal-1');
  const rejection = statements.find(({ sql }) => sql.startsWith('UPDATE withdrawal_requests'));
  assert.equal(rejection?.values?.[1], 'admin-1');
  assert.equal(rejection?.values?.[2], 'Details did not match.');
  assert.ok(statements.some(({ sql }) => sql === 'COMMIT'));
});

test('withdrawal rejection cannot refund a request outside the pending review state', async () => {
  const { pool, statements } = createPool('APPROVED_PENDING_DISPATCH');
  await assert.rejects(
    rejectWithdrawalRequest(pool, 'withdrawal-1', 'admin-1', 'No longer pending.'),
    (error: unknown) => error instanceof DomainError && error.statusCode === 409
  );
  assert.ok(!statements.some(({ sql }) => sql.startsWith('UPDATE users')));
  assert.ok(!statements.some(({ sql }) => sql.includes('INSERT INTO ledger_entries')));
  assert.ok(statements.some(({ sql }) => sql === 'ROLLBACK'));
});

test('withdrawal rejection requires a non-empty audit reason', async () => {
  let connectCount = 0;
  const pool = {
    connect: async () => {
      connectCount += 1;
      throw new Error('Should not connect for an invalid reason.');
    }
  } as unknown as Pool;
  await assert.rejects(
    rejectWithdrawalRequest(pool, 'withdrawal-1', 'admin-1', '   '),
    (error: unknown) => error instanceof DomainError && error.statusCode === 400
  );
  assert.equal(connectCount, 0);
});
