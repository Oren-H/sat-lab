import { useCallback, useEffect, useRef, useState } from 'react';
import { autoName, experimentPoints, planJobs } from '../lib/experiment/plan';
import { findPreset, PRESETS } from '../lib/experiment/presets';
import { defaultWorkerCount, ExperimentRunner } from '../lib/experiment/runner';
import { deleteExperiment, listExperiments, loadExperiment, newExperimentId, saveExperiment } from '../lib/experiment/storage';
import type { Experiment, ExperimentConfig, ExperimentMeta, RunRecord } from '../lib/experiment/types';
import { SOLVERS } from '../lib/solvers/types';
import ConfigPanel from './ConfigPanel';
import ResultsView, { type RunProgress } from './ResultsView';
import { Badge, Icon, Segmented } from './ui';

const DRAFT_KEY = 'sat-lab:draft-config';
const FLUSH_MS = 400;
const SAVE_MS = 5000;

function initialConfig(workers: number): ExperimentConfig {
  const params = new URLSearchParams(window.location.search);
  const preset = findPreset(params.get('preset'));
  if (preset) return { ...structuredClone(preset.config), name: '', workers };
  try {
    const draft = localStorage.getItem(DRAFT_KEY);
    if (draft) return { ...JSON.parse(draft), workers: Math.min(JSON.parse(draft).workers ?? workers, workers) };
  } catch {
    /* storage unavailable or corrupt: fall through */
  }
  return { ...structuredClone(PRESETS[0].config), name: '', workers };
}

function setHash(id: string | null) {
  const url = new URL(window.location.href);
  url.hash = id ? `exp=${id}` : '';
  url.searchParams.delete('preset');
  window.history.replaceState(null, '', url);
}

export default function LabApp() {
  const maxWorkers = Math.max(1, navigator.hardwareConcurrency || 4);
  const [config, setConfig] = useState<ExperimentConfig>(() => initialConfig(defaultWorkerCount()));
  const [exp, setExp] = useState<Experiment | null>(null);
  const [history, setHistory] = useState<ExperimentMeta[]>([]);
  const [progress, setProgress] = useState<RunProgress | null>(null);
  const [tab, setTab] = useState<'configure' | 'history'>('configure');

  const runner = useRef<ExperimentRunner | null>(null);
  const buffer = useRef<RunRecord[]>([]);
  const live = useRef<Experiment | null>(null);
  const progressRef = useRef<RunProgress | null>(null);
  /** Id of the experiment on screen; live updates only repaint when it is the running one. */
  const viewedId = useRef<string | null>(null);
  viewedId.current = exp?.id ?? null;

  const refreshHistory = useCallback(async () => setHistory(await listExperiments()), []);

  useEffect(() => {
    refreshHistory();
    const m = window.location.hash.match(/exp=([\w-]+)/);
    if (m) loadExperiment(m[1]).then((e) => e && setExp(e));
  }, [refreshHistory]);

  useEffect(() => {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(config));
    } catch {
      /* ignore */
    }
  }, [config]);

  // Warn before leaving mid-run.
  useEffect(() => {
    if (!progress) return;
    const handler = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [progress]);

  const flush = useCallback(() => {
    const cur = live.current;
    if (!cur) return;
    if (buffer.current.length) {
      cur.records = cur.records.concat(buffer.current);
      buffer.current = [];
    }
    if (viewedId.current === cur.id) setExp({ ...cur });
    setProgress(progressRef.current ? { ...progressRef.current } : null);
  }, []);

  const run = useCallback(() => {
    if (runner.current) return;
    const named: ExperimentConfig = { ...config, name: config.name.trim() || autoName(config) };
    const e: Experiment = {
      id: newExperimentId(),
      createdAt: Date.now(),
      finishedAt: null,
      status: 'running',
      config: named,
      points: experimentPoints(named),
      records: [],
      totalJobs: planJobs(named).length,
      env: { cores: navigator.hardwareConcurrency || 0, userAgent: navigator.userAgent },
    };
    live.current = e;
    buffer.current = [];
    progressRef.current = { done: 0, total: e.totalJobs, phase: 'warming-up', startedAt: Date.now() };
    setExp({ ...e });
    setProgress({ ...progressRef.current });
    setHash(e.id);
    saveExperiment(e).then(refreshHistory);

    const flushTimer = window.setInterval(flush, FLUSH_MS);
    const saveTimer = window.setInterval(() => live.current && saveExperiment({ ...live.current, records: live.current.records.concat(buffer.current) }), SAVE_MS);

    const r = new ExperimentRunner(named, {
      onPhase: (phase) => {
        if (progressRef.current) {
          progressRef.current.phase = phase;
          if (phase === 'running') progressRef.current.startedAt = Date.now();
        }
      },
      onRecords: (records, done) => {
        buffer.current.push(...records);
        if (progressRef.current) progressRef.current.done = done;
      },
      onFinish: (status, error) => {
        window.clearInterval(flushTimer);
        window.clearInterval(saveTimer);
        runner.current = null;
        const cur = live.current!;
        cur.records = cur.records.concat(buffer.current);
        buffer.current = [];
        cur.status = status;
        cur.finishedAt = Date.now();
        if (error) cur.error = error;
        progressRef.current = null;
        if (viewedId.current === cur.id) setExp({ ...cur });
        setProgress(null);
        saveExperiment(cur).then(refreshHistory);
      },
    });
    runner.current = r;
    r.start();
  }, [config, flush, refreshHistory]);

  const open = async (id: string) => {
    if (runner.current && live.current?.id === id) {
      setExp({ ...live.current });
      return;
    }
    const e = await loadExperiment(id);
    if (e) {
      setExp(e);
      setHash(id);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const remove = async (id: string) => {
    if (runner.current && live.current?.id === id) return;
    const meta = history.find((h) => h.id === id);
    if (!window.confirm(`Delete “${meta?.name ?? 'this experiment'}” from this browser? This cannot be undone.`)) return;
    await deleteExperiment(id);
    if (exp?.id === id) {
      setExp(null);
      setHash(null);
    }
    refreshHistory();
  };

  const rename = async (name: string) => {
    if (!exp) return;
    const next = { ...exp, config: { ...exp.config, name } };
    if (live.current?.id === exp.id) live.current.config.name = name;
    setExp(next);
    await saveExperiment(next);
    refreshHistory();
  };

  const viewing = exp && runner.current && live.current?.id === exp.id ? progress : null;

  return (
    <div className="lab">
      <aside className="lab__side">
        <Segmented
          label="Panel"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'configure', label: 'New experiment' },
            { value: 'history', label: `Saved (${history.length})` },
          ]}
        />
        {tab === 'configure' ? (
          <ConfigPanel config={config} onChange={setConfig} onRun={run} running={!!progress} maxWorkers={maxWorkers} />
        ) : (
          <div className="history">
            {history.length === 0 ? (
              <p className="hint">Experiments you run are saved in this browser and listed here.</p>
            ) : (
              <ul>
                {history.map((h) => (
                  <li key={h.id} className={exp?.id === h.id ? 'is-current' : ''}>
                    <button type="button" className="history__open" onClick={() => open(h.id)}>
                      <span className="history__name">{h.name}</span>
                      <span className="history__meta">
                        {new Date(h.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} ·{' '}
                        {h.runs.toLocaleString()} runs · {h.solvers.map((s) => SOLVERS[s].short).join(', ')}
                        {h.status !== 'done' && (
                          <>
                            {' '}
                            <Badge tone={h.status === 'running' ? 'neutral' : 'warn'}>{h.status}</Badge>
                          </>
                        )}
                      </span>
                    </button>
                    <button type="button" className="btn btn--ghost btn--icon" title="Delete" onClick={() => remove(h.id)}>
                      <Icon name="trash" size={14} />
                      <span className="sr-only">Delete {h.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="hint">Saved in this browser’s storage only. Download a bundle to keep results elsewhere.</p>
          </div>
        )}
      </aside>

      <main className="lab__main" id="results">
        {exp ? (
          <ResultsView
            key={exp.id}
            exp={exp}
            progress={viewing}
            onCancel={() => runner.current?.cancel()}
            onEdit={() => {
              setConfig({ ...structuredClone(exp.config), workers: Math.min(exp.config.workers, maxWorkers) });
              setTab('configure');
            }}
            onDelete={() => remove(exp.id)}
            onRename={rename}
          />
        ) : (
          <div className="lab__welcome">
            <h2>Design an experiment, then run it.</h2>
            <p>
              Pick a preset or set your own generator parameters on the left. Every run happens in your browser across {defaultWorkerCount()} parallel workers; results
              are saved here and can be downloaded as CSV, JSON, SVG charts and DIMACS files.
            </p>
            <div className="preset-grid">
              {PRESETS.map((p) => (
                <button
                  type="button"
                  key={p.id}
                  className="preset-card"
                  onClick={() => {
                    setConfig({ ...structuredClone(p.config), name: '', workers: config.workers });
                    setTab('configure');
                  }}
                >
                  <strong>{p.title}</strong>
                  <span>{p.blurb}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
