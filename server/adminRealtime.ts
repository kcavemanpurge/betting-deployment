import type { IncomingMessage, Server } from 'node:http';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { WebSocket, WebSocketServer } from 'ws';
import { isSupportedVerifiedIdentity } from './authIdentity.js';

type TokenVerifier = (token: string) => Promise<DecodedIdToken>;

interface WithdrawalAlert {
  type: 'NEW_WITHDRAWAL_REQUEST';
  withdrawalId: string;
  createdAt: string;
}

interface AdminHandshake {
  type: 'authenticate';
  token: string;
}

function isHandshake(value: unknown): value is AdminHandshake {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return record.type === 'authenticate' &&
    typeof record.token === 'string' &&
    record.token.length > 0 &&
    record.token.length <= 8192;
}

function isAllowedOrigin(request: IncomingMessage, allowedOrigins: Set<string>): boolean {
  const origin = request.headers.origin;
  return !origin || allowedOrigins.size === 0 || allowedOrigins.has(origin);
}

export class AdminRealtime {
  private readonly clients = new Set<WebSocket>();
  private readonly webSocketServer = new WebSocketServer({
    noServer: true,
    maxPayload: 2048,
    perMessageDeflate: false
  });

  constructor(
    private readonly server: Server,
    private readonly allowedOrigins: Set<string>,
    private readonly verifyToken: TokenVerifier
  ) {
    this.server.on('upgrade', this.handleUpgrade);
    this.webSocketServer.on('connection', (socket) => this.authenticateSocket(socket));
  }

  private readonly handleUpgrade = (
    request: IncomingMessage,
    socket: import('node:stream').Duplex,
    head: Buffer
  ): void => {
    let pathname: string;
    try {
      pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
    } catch {
      return;
    }
    if (pathname !== '/ws/admin') return;
    if (!isAllowedOrigin(request, this.allowedOrigins)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    this.webSocketServer.handleUpgrade(request, socket, head, (client) => {
      this.webSocketServer.emit('connection', client, request);
    });
  };

  private authenticateSocket(socket: WebSocket): void {
    let authenticated = false;
    socket.on('error', (error) => {
      console.error('[ADMIN WS] Client connection error.', error);
      this.clients.delete(socket);
    });
    const timeout = setTimeout(() => {
      if (!authenticated) socket.close(1008, 'Admin authentication required.');
    }, 5000);
    socket.once('close', () => clearTimeout(timeout));
    socket.once('message', async (data, isBinary) => {
      if (isBinary || authenticated) {
        socket.close(1008, 'Invalid admin authentication message.');
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(data.toString());
      } catch {
        socket.close(1008, 'Invalid admin authentication message.');
        return;
      }
      if (!isHandshake(parsed)) {
        socket.close(1008, 'Invalid admin authentication message.');
        return;
      }
      try {
        const claims = await this.verifyToken(parsed.token);
        if (claims.admin !== true || !claims.uid || !claims.email ||
            !isSupportedVerifiedIdentity({
              uid: claims.uid,
              email: claims.email,
              emailVerified: claims.email_verified,
              phoneNumber: claims.phone_number,
              signInProvider: claims.firebase?.sign_in_provider
            })) {
          throw new Error('Admin claim missing.');
        }
        authenticated = true;
        clearTimeout(timeout);
        this.clients.add(socket);
        socket.send(JSON.stringify({ type: 'ready' }));
        socket.once('close', () => this.clients.delete(socket));
        socket.on('error', (error) => {
          console.error('[ADMIN WS] Client connection error.', error);
          this.clients.delete(socket);
        });
      } catch {
        socket.close(1008, 'Administrator access is required.');
      }
    });
  }

  publish(alert: WithdrawalAlert): void {
    const message = JSON.stringify(alert);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(message, (error) => {
          if (error) console.error('[ADMIN WS] Could not deliver withdrawal alert.', error);
        });
      }
    }
  }

  close(): void {
    this.server.off('upgrade', this.handleUpgrade);
    for (const client of this.clients) client.close(1001, 'Server shutting down.');
    this.clients.clear();
    this.webSocketServer.close();
  }
}
