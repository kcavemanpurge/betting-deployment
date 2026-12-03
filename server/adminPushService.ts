import type { Pool } from 'pg';
import { sendNotification, setVapidDetails, type PushSubscription } from 'web-push';
import { z } from 'zod';
import { DomainError } from './settlement.js';

const subscriptionSchema = z.object({
  endpoint: z.string().url().max(2048).refine(isSupportedPushEndpoint, 'Push endpoint host is not supported.'),
  expirationTime: z.number().nullable().optional(),
  keys: z.object({
    p256dh: z.string().min(1).max(256),
    auth: z.string().min(1).max(256)
  }).strict()
}).strict();

const supportedPushServiceHosts = [
  'fcm.googleapis.com',
  'push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com'
];

function isSupportedPushEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      supportedPushServiceHosts.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
  } catch {
    return false;
  }
}

export type AdminPushSubscription = z.infer<typeof subscriptionSchema>;

export function parseAdminPushSubscription(value: unknown): AdminPushSubscription {
  const parsed = subscriptionSchema.safeParse(value);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message ?? 'Invalid push subscription.', 400);
  }
  return parsed.data;
}

interface StoredSubscription {
  endpoint: string;
  subscription: PushSubscription;
}

export class AdminPushService {
  private readonly publicKey: string | null;
  private readonly enabled: boolean;

  constructor(private readonly pool: Pool, env: NodeJS.ProcessEnv = process.env) {
    const publicKey = env.VAPID_PUBLIC_KEY?.trim() ?? '';
    const privateKey = env.VAPID_PRIVATE_KEY?.trim() ?? '';
    const subject = env.VAPID_SUBJECT?.trim() ?? '';
    if (Boolean(publicKey) !== Boolean(privateKey)) {
      throw new Error('VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be configured together.');
    }

    this.enabled = Boolean(publicKey && privateKey);
    this.publicKey = this.enabled ? publicKey : null;
    if (!this.enabled) {
      console.warn('[ADMIN PUSH] VAPID is not configured; device notifications are disabled.');
      return;
    }
    if (!subject || !/^(mailto:|https:\/\/)/i.test(subject)) {
      throw new Error('VAPID_SUBJECT must be a mailto: or HTTPS URL when push is enabled.');
    }
    if (!/^[A-Za-z0-9_-]+$/.test(publicKey) || !/^[A-Za-z0-9_-]+$/.test(privateKey)) {
      throw new Error('VAPID keys must use URL-safe Base64 encoding.');
    }
    if (Buffer.from(publicKey, 'base64url').length !== 65 ||
        Buffer.from(privateKey, 'base64url').length !== 32) {
      throw new Error('VAPID public and private keys must decode to 65 and 32 bytes respectively.');
    }
    setVapidDetails(subject, publicKey, privateKey);
  }

  getPublicKey(): string {
    if (!this.enabled || !this.publicKey) {
      throw new DomainError('Device notifications are not configured on this service.', 503);
    }
    return this.publicKey;
  }

  async saveSubscription(adminUid: string, value: unknown): Promise<void> {
    const subscription = parseAdminPushSubscription(value);
    await this.pool.query(
      `INSERT INTO admin_push_subscriptions (admin_uid, endpoint, subscription)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (endpoint) DO UPDATE
       SET admin_uid = EXCLUDED.admin_uid,
           subscription = EXCLUDED.subscription,
           updated_at = NOW()`,
      [adminUid, subscription.endpoint, JSON.stringify(subscription)]
    );
  }

  async removeSubscription(adminUid: string, endpointValue: unknown): Promise<void> {
    const parsed = z.string().url().max(2048).refine(isSupportedPushEndpoint).safeParse(endpointValue);
    if (!parsed.success) throw new DomainError('A valid push endpoint is required.', 400);
    await this.pool.query(
      `DELETE FROM admin_push_subscriptions
       WHERE admin_uid = $1 AND endpoint = $2`,
      [adminUid, parsed.data]
    );
  }

  async notifyWithdrawal(withdrawalId: string): Promise<void> {
    if (!this.enabled) return;
    const result = await this.pool.query<StoredSubscription>(
      `SELECT endpoint, subscription
       FROM admin_push_subscriptions`
    );
    const payload = JSON.stringify({
      title: 'Sovereign Admin',
      body: 'A withdrawal request is waiting for review.',
      url: `/admin/withdrawals?id=${encodeURIComponent(withdrawalId)}&autoOpen=true`
    });

    await Promise.all(result.rows.map(async ({ endpoint, subscription }) => {
      try {
        await sendNotification(subscription, payload);
      } catch (error) {
        const statusCode = typeof error === 'object' && error !== null && 'statusCode' in error
          ? error.statusCode
          : undefined;
        if (statusCode === 404 || statusCode === 410) {
          await this.pool.query(
            'DELETE FROM admin_push_subscriptions WHERE endpoint = $1',
            [endpoint]
          );
          return;
        }
        console.error(
          '[ADMIN PUSH] Delivery failed.',
          statusCode ? `HTTP ${statusCode}` : 'provider error'
        );
      }
    }));
  }
}
