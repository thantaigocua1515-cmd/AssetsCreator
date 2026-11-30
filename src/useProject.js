import { useCallback, useEffect, useRef, useState } from 'react';
import { sampleProject, sendJson } from './project';

export function useProject(notify) {
  const [project, setProject] = useState(sampleProject);
  const [history, setHistory] = useState({ undo: [], redo: [] });
  const [status, setStatus] = useState('Connecting');
  const [setupProblem, setSetupProblem] = useState(null);
  const state = useRef({ project, rev: null, dirty: false, busy: false });
  const update = useCallback((value, previous) => {
    if (value.width * value.height * value.frames.length * value.layers.length > 2_000_000) {
      notify('Project limit reached. Reduce the number of frames, layers, or pixels.');
      return false;
    }
    state.current.project = value;
    state.current.dirty = true;
    setProject(value);
    if (previous) setHistory(h => ({ undo: [...h.undo.slice(-29), previous], redo: [] }));
    return true;
  }, [notify]);
  const commit = useCallback(fn => {
    const current = state.current.project;
    const next = structuredClone(current);
    fn(next);
    return update(next, current);
  }, [update]);

  function restore(direction) {
    const saved = history[direction].at(-1);
    if (!saved) return;
    const opposite = direction === 'undo' ? 'redo' : 'undo';
    const current = state.current.project;
    update(saved);
    setHistory(h => ({ [direction]: h[direction].slice(0,-1), [opposite]: [...h[opposite], current] }));
  }

  useEffect(() => {
    let alive = true;
    async function sync() {
      const current = state.current;
      if (current.busy) return;
      if (!current.dirty && current.hosted && Date.now() - (current.lastRead || 0) < 5000) return;
      if (current.locked) return;
      if (current.blockedProject === current.project) return;
      current.busy = true;
      try {
        if (current.dirty && current.rev !== null) {
          const pending = current.project;
          const response = await sendJson('/api/project','PUT',{ revision:current.rev, project:pending });
          if (response.status === 401) {
            current.locked = true;
            setStatus('Sign in required');
            return;
          }
          if (response.status === 409) {
            const { revision } = await response.json();
            current.rev = revision;
            setStatus('Conflict');
            notify('An agent changed the project. Your current edits are held locally. Use Save local changes or Reload server version in the MCP panel.');
            current.conflict = true;
            return;
          }
          if (!response.ok) {
            if (response.status === 413) {
              setStatus('Project too large to save');
              current.blockedProject = pending;
              notify('Hosted save limit reached. Export your editable project to keep a backup, or reduce the project size.');
              return;
            }
            throw new Error('Save failed');
          }
          current.rev = (await response.json()).revision;
          if (current.project === pending) current.dirty = false;
        } else {
          const query = current.rev === null ? '' : '?revision=' + current.rev;
          const response = await fetch('/api/project' + query,{ cache:'no-store' });
          current.lastRead = Date.now();
          if (response.status === 304) {
            setStatus(current.hosted ? 'Saved to cloud' : 'Saved locally');
            return;
          }
          if (response.status === 401) {
            current.locked = true;
            setStatus('Sign in required');
            return;
          }
          if (response.status === 503) {
            current.hosted = true;
            const details = await response.json().catch(() => null);
            setSetupProblem(typeof details?.error === 'string' ? details.error : null);
            setStatus('Cloud setup required');
            return;
          }
          if (!response.ok) throw new Error('Project unavailable');
          const { revision, project, hosted } = await response.json();
          current.hosted = hosted;
          if (alive && (current.rev === null || revision !== current.rev)) {
            current.rev = revision;
            if (!current.dirty) {
              current.project = project;
              setProject(project);
              setHistory({ undo: [], redo: [] });
            }
          }
        }
        if (alive) setStatus(current.hosted ? 'Saved to cloud' : 'Saved locally');
      } catch {
        if (alive) setStatus('Offline • changes in memory');
      } finally { current.busy = false; }
    }
    const timer = setInterval(() => { if (!state.current.conflict) sync(); }, 900);
    sync();
    return () => { alive = false; clearInterval(timer); };
  }, [notify]);

  async function signIn(token) {
    const response = await sendJson('/api/session','POST',{ token });
    if (!response.ok) throw new Error('Invalid workspace access key.');
    const current = state.current;
    current.locked = false;
    current.lastRead = 0;
    if (current.rev === null) current.dirty = false;
    setStatus('Connecting');
  }

  function resolveConflict(keepLocal) {
    state.current.conflict = false;
    if (!keepLocal) {
      state.current.dirty = false;
      state.current.rev = null;
    }
    setStatus('Connecting');
  }
  return { project, commit, update, restore, history, status, setupProblem, resolveConflict, signIn, hosted:state.current.hosted };
}
