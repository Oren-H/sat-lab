/**
 * Browser-side experiment runner: a pool of Web Workers pulling jobs from a
 * queue. Each worker warms up its JIT first, then runs one job (one instance,
 * every selected solver) at a time. Cancelling terminates the workers, which
 * stops even a solver that is mid-run.
 */

import { planJobs } from './plan';
import type { CheckedResult } from '../solvers';
import type { ExperimentConfig, FromWorker, Job, RunRecord, SolveRequest, ToWorker } from './types';

export interface RunnerHandlers {
  onRecords: (records: RunRecord[], done: number, total: number) => void;
  onPhase?: (phase: 'warming-up' | 'running') => void;
  onFinish: (status: 'done' | 'cancelled' | 'error', error?: string) => void;
}

export function defaultWorkerCount(): number {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
  return Math.max(1, Math.min(cores - 1, 8));
}

export class ExperimentRunner {
  private workers: Worker[] = [];
  private queue: Job[] = [];
  private done = 0;
  private total = 0;
  private stopped = false;
  private warmedUp = 0;

  constructor(
    private config: ExperimentConfig,
    private handlers: RunnerHandlers,
  ) {}

  start(): void {
    this.queue = planJobs(this.config);
    this.total = this.queue.length;
    const count = Math.max(1, Math.min(this.config.workers, this.total));
    this.handlers.onPhase?.('warming-up');
    for (let i = 0; i < count; i++) {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (e: MessageEvent<FromWorker>) => this.onMessage(worker, e.data);
      worker.onerror = (e) => this.fail(e.message || 'A worker crashed.');
      this.workers.push(worker);
      this.send(worker, { type: 'warmup', settings: this.config.solverSettings });
    }
  }

  cancel(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.terminate();
    this.handlers.onFinish('cancelled');
  }

  private send(worker: Worker, msg: ToWorker) {
    worker.postMessage(msg);
  }

  private onMessage(worker: Worker, msg: FromWorker) {
    if (this.stopped || msg.type === 'solved' || msg.type === 'solve-error') return;
    if (msg.type === 'ready') {
      if (++this.warmedUp === this.workers.length) this.handlers.onPhase?.('running');
      this.dispatch(worker);
      return;
    }
    if (msg.type === 'error') {
      this.fail(`Job ${msg.jobId} failed: ${msg.message}`);
      return;
    }
    this.done++;
    this.handlers.onRecords(msg.records, this.done, this.total);
    if (this.done === this.total) {
      this.stopped = true;
      this.terminate();
      this.handlers.onFinish('done');
      return;
    }
    this.dispatch(worker);
  }

  private dispatch(worker: Worker) {
    const job = this.queue.shift();
    if (!job) return;
    this.send(worker, { type: 'job', job });
  }

  private fail(message: string) {
    if (this.stopped) return;
    this.stopped = true;
    this.terminate();
    this.handlers.onFinish('error', message);
  }

  private terminate() {
    for (const w of this.workers) w.terminate();
    this.workers = [];
  }
}

/**
 * Solve a single formula in a fresh worker so the page stays responsive.
 * Returns the result and a cancel function.
 */
export function solveInWorker(
  request: Omit<SolveRequest, 'requestId'>,
): { promise: Promise<CheckedResult>; cancel: () => void } {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  let reject: (e: Error) => void = () => {};
  const promise = new Promise<CheckedResult>((res, rej) => {
    reject = rej;
    worker.onmessage = (e: MessageEvent<FromWorker>) => {
      const msg = e.data;
      if (msg.type === 'solved') res(msg.result);
      else if (msg.type === 'solve-error') rej(new Error(msg.message));
      else return;
      worker.terminate();
    };
    worker.onerror = (e) => {
      rej(new Error(e.message || 'Worker crashed'));
      worker.terminate();
    };
  });
  worker.postMessage({ type: 'solve', request: { ...request, requestId: 1 } } satisfies ToWorker);
  return {
    promise,
    cancel: () => {
      worker.terminate();
      reject(new Error('Cancelled'));
    },
  };
}
