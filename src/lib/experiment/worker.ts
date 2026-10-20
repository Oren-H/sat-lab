/// <reference lib="webworker" />
import { runSolver } from '../solvers';
import { executeJob, warmUp } from './execute';
import type { FromWorker, ToWorker } from './types';

const post = (msg: FromWorker) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg);
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

self.onmessage = (event: MessageEvent<ToWorker>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'warmup':
      try {
        warmUp(msg.settings);
      } finally {
        post({ type: 'ready' });
      }
      return;
    case 'job':
      try {
        post({ type: 'result', jobId: msg.job.jobId, records: executeJob(msg.job) });
      } catch (err) {
        post({ type: 'error', jobId: msg.job.jobId, message: message(err) });
      }
      return;
    case 'solve': {
      const r = msg.request;
      try {
        const result = runSolver(r.solver, { numVars: r.numVars, clauses: r.clauses }, r.timeLimitMs, r.settings, r.seed);
        post({ type: 'solved', requestId: r.requestId, result });
      } catch (err) {
        post({ type: 'solve-error', requestId: r.requestId, message: message(err) });
      }
      return;
    }
  }
};
