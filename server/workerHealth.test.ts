import assert from 'node:assert/strict';
import test from 'node:test';
import { WorkerHealthRegistry } from './workerHealth.js';

test('worker health records failures without exposing error messages and recovers on success', () => {
  const registry = new WorkerHealthRegistry();
  registry.start('sports-results');
  registry.failure('sports-results', new Error('secret connection details'));

  const degraded = registry.snapshot().find((worker) => worker.name === 'sports-results');
  assert.equal(degraded?.state, 'DEGRADED');
  assert.equal(degraded?.consecutiveFailures, 1);
  assert.equal(degraded?.lastErrorType, 'Error');
  assert.doesNotMatch(JSON.stringify(degraded), /secret connection details/);

  registry.success('sports-results');
  const healthy = registry.snapshot().find((worker) => worker.name === 'sports-results');
  assert.equal(healthy?.state, 'HEALTHY');
  assert.equal(healthy?.consecutiveFailures, 0);
  assert.equal(healthy?.lastErrorType, null);
});

test('worker health reports a live feed instance that is waiting for the advisory lock', () => {
  const registry = new WorkerHealthRegistry();
  registry.standby('sports-feed');

  const standby = registry.snapshot().find((worker) => worker.name === 'sports-feed');
  assert.equal(standby?.state, 'STANDBY');
  assert.ok(standby?.startedAt);
  assert.ok(standby?.lastHeartbeatAt);
});
