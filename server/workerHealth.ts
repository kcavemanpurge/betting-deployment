export const monitoredWorkers = [
  'aviator-rounds',
  'sports-feed',
  'sports-results',
  'virtual-football',
  'withdrawal-dispatch'
] as const;

export type MonitoredWorker = typeof monitoredWorkers[number];
export type WorkerState =
  | 'STARTING'
  | 'STANDBY'
  | 'HEALTHY'
  | 'DEGRADED'
  | 'DISABLED'
  | 'STOPPED';

export interface WorkerHealthRecord {
  name: MonitoredWorker;
  state: WorkerState;
  startedAt: string | null;
  lastHeartbeatAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  consecutiveFailures: number;
  lastErrorType: string | null;
}

interface MutableWorkerHealth {
  state: WorkerState;
  startedAt: Date | null;
  lastHeartbeatAt: Date | null;
  lastSuccessAt: Date | null;
  lastFailureAt: Date | null;
  consecutiveFailures: number;
  lastErrorType: string | null;
}

function emptyWorkerHealth(): MutableWorkerHealth {
  return {
    state: 'STARTING',
    startedAt: null,
    lastHeartbeatAt: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    consecutiveFailures: 0,
    lastErrorType: null
  };
}

export class WorkerHealthRegistry {
  private readonly records = new Map<MonitoredWorker, MutableWorkerHealth>(
    monitoredWorkers.map((name) => [name, emptyWorkerHealth()])
  );

  start(name: MonitoredWorker): void {
    const record = this.record(name);
    const now = new Date();
    record.state = 'STARTING';
    record.startedAt = now;
    record.lastHeartbeatAt = now;
  }

  success(name: MonitoredWorker): void {
    const record = this.record(name);
    const now = new Date();
    record.state = 'HEALTHY';
    record.lastHeartbeatAt = now;
    record.lastSuccessAt = now;
    record.consecutiveFailures = 0;
    record.lastErrorType = null;
  }

  heartbeat(name: MonitoredWorker): void {
    this.record(name).lastHeartbeatAt = new Date();
  }

  standby(name: MonitoredWorker): void {
    const record = this.record(name);
    const now = new Date();
    record.state = 'STANDBY';
    record.startedAt ??= now;
    record.lastHeartbeatAt = now;
  }

  failure(name: MonitoredWorker, error: unknown): void {
    const record = this.record(name);
    const now = new Date();
    record.state = 'DEGRADED';
    record.lastHeartbeatAt = now;
    record.lastFailureAt = now;
    record.consecutiveFailures += 1;
    record.lastErrorType = error instanceof Error ? error.name : 'UnknownError';
  }

  disabled(name: MonitoredWorker): void {
    const record = this.record(name);
    record.state = 'DISABLED';
    record.lastHeartbeatAt = new Date();
  }

  stop(name: MonitoredWorker): void {
    const record = this.record(name);
    record.state = 'STOPPED';
    record.lastHeartbeatAt = new Date();
  }

  snapshot(): WorkerHealthRecord[] {
    return monitoredWorkers.map((name) => {
      const record = this.record(name);
      return {
        name,
        state: record.state,
        startedAt: record.startedAt?.toISOString() ?? null,
        lastHeartbeatAt: record.lastHeartbeatAt?.toISOString() ?? null,
        lastSuccessAt: record.lastSuccessAt?.toISOString() ?? null,
        lastFailureAt: record.lastFailureAt?.toISOString() ?? null,
        consecutiveFailures: record.consecutiveFailures,
        lastErrorType: record.lastErrorType
      };
    });
  }

  private record(name: MonitoredWorker): MutableWorkerHealth {
    const record = this.records.get(name);
    if (!record) throw new Error(`Unknown monitored worker: ${name}`);
    return record;
  }
}

export const workerHealth = new WorkerHealthRegistry();
