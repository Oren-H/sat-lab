/**
 * Experiments are saved in this browser's IndexedDB, so they survive reloads.
 * Nothing leaves the machine: SAT Lab has no backend.
 */

import { createStore, del, get, set, update, type UseStore } from 'idb-keyval';
import type { Experiment, ExperimentMeta } from './types';

const INDEX_KEY = 'index';
let store: UseStore | null = null;

function db(): UseStore {
  store ??= createStore('sat-lab', 'experiments');
  return store;
}

export function toMeta(exp: Experiment): ExperimentMeta {
  return {
    id: exp.id,
    name: exp.config.name,
    createdAt: exp.createdAt,
    status: exp.status,
    runs: exp.records.length,
    points: exp.points.length,
    solvers: exp.config.solvers,
  };
}

export async function listExperiments(): Promise<ExperimentMeta[]> {
  try {
    const index = (await get<ExperimentMeta[]>(INDEX_KEY, db())) ?? [];
    return index.sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

export async function loadExperiment(id: string): Promise<Experiment | null> {
  try {
    const exp = (await get<Experiment>(`exp:${id}`, db())) ?? null;
    // A run that was still going when the page closed can never resume.
    if (exp && exp.status === 'running') exp.status = 'interrupted';
    return exp;
  } catch {
    return null;
  }
}

export async function saveExperiment(exp: Experiment): Promise<void> {
  try {
    await set(`exp:${exp.id}`, exp, db());
    const meta = toMeta(exp);
    await update<ExperimentMeta[]>(
      INDEX_KEY,
      (index = []) => [...index.filter((e) => e.id !== exp.id), meta],
      db(),
    );
  } catch (err) {
    console.warn('Could not save experiment', err);
  }
}

export async function deleteExperiment(id: string): Promise<void> {
  try {
    await del(`exp:${id}`, db());
    await update<ExperimentMeta[]>(INDEX_KEY, (index = []) => index.filter((e) => e.id !== id), db());
  } catch (err) {
    console.warn('Could not delete experiment', err);
  }
}

export function newExperimentId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
