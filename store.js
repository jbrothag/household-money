/* Household Money — storage. Everything lives in the signed-in owner's private subtree:
   data/users/<id>/<docId>. Doc ids:
     settings, imports, rules, budgets, payday, tx.<account>.<YYYY-MM>, corr.<YYYY-MM>, plan.<YYYY>  */
(function (root) {
'use strict';
const Store = {
  db: null, uid: null, docs: new Map(), version: 0, fromCache: true, connected: false,
  onChange: null, onTrouble: null, chains: new Map(), unsub: null, pending: 0,

  col() { return 'data/users/' + this.uid; },
  ref(id) { return this.db.doc(this.col() + '/' + id); },

  /* Subscribe once. Resolves on the first snapshot; rejects after timeoutMs with no answer. */
  connect(db, uid, timeoutMs) {
    this.db = db; this.uid = uid;
    return new Promise((resolve, reject) => {
      let first = true;
      const timer = setTimeout(() => { if (first) { first = false; reject(new Error('Your private storage did not answer within ' + Math.round(timeoutMs / 1000) + ' seconds.')); } }, timeoutMs);
      try {
        this.unsub = this.db.collection(this.col()).onSnapshot(snap => {
          const m = new Map();
          for (const d of snap.docs) if (d.exists) m.set(d.id, d.data());
          // keep optimistic local copies of docs with writes still in flight
          for (const [id, v] of this.docs) if (this.chains.has(id) && this.inflight(id)) m.set(id, v);
          this.docs = m; this.fromCache = !!(snap.metadata && snap.metadata.fromCache); this.connected = true; this.version++;
          if (first) { first = false; clearTimeout(timer); resolve(); } else if (this.onChange) this.onChange();
        }, err => {
          if (first) { first = false; clearTimeout(timer); reject(new Error(describeErr(err))); }
          else if (this.onTrouble) this.onTrouble(describeErr(err), err && err.code);
        });
      } catch (e) { clearTimeout(timer); reject(e); }
    });
  },
  inflight(id) { return (this._inflight || {})[id] > 0; },

  get(id) { return this.docs.has(id) ? this.docs.get(id) : null; },
  ids(prefix) { return [...this.docs.keys()].filter(k => k.startsWith(prefix)); },

  /* One write at a time per document. Local copy updates immediately. */
  put(id, data) {
    this.docs.set(id, data); this.version++;
    this._inflight = this._inflight || {}; this._inflight[id] = (this._inflight[id] || 0) + 1; this.pending++;
    const prev = this.chains.get(id) || Promise.resolve();
    const p = prev.catch(() => {}).then(() => withRetry(() => this.ref(id).set(clean(data)))).finally(() => { this._inflight[id]--; this.pending--; });
    this.chains.set(id, p);
    return p;
  },
  del(id) {
    this.docs.delete(id); this.version++;
    const prev = this.chains.get(id) || Promise.resolve();
    const p = prev.catch(() => {}).then(() => withRetry(() => this.ref(id).delete()));
    this.chains.set(id, p); return p;
  },

  /* Derived plain state for the engine. */
  state() {
    const s = this.get('settings') || {};
    const txns = [];
    for (const id of this.ids('tx.')) { const d = this.get(id); if (d && Array.isArray(d.items)) for (const t of d.items) txns.push(t); }
    const corr = {};
    for (const id of this.ids('corr.')) { const d = this.get(id); if (d && d.map) Object.assign(corr, d.map); }
    const plans = {};
    for (const id of this.ids('plan.')) plans[id.slice(5)] = this.get(id);
    return {
      accounts: s.accounts || [], settings: s, txns, corr,
      imports: (this.get('imports') || {}).list || [],
      rules: (this.get('rules') || {}).list || [],
      budgets: this.get('budgets') || { versions: [], once: {} },
      payday: this.get('payday') || null, plans,
    };
  },
};
function clean(o) { return JSON.parse(JSON.stringify(o)); }
function describeErr(e) {
  const c = e && e.code;
  if (c === 'quota_exceeded') return 'Your storage is full. ' + (e.message || '');
  if (c === 'resource_exhausted') return 'Too many saves at once. Wait a moment and try again.';
  if (c === 'revoked' || c === 'not_granted' || c === 'capability_disabled') return 'This page lost access to your private storage.';
  if (c === 'invalid_argument') return 'A save was refused: ' + (e.message || 'invalid data');
  if (c === 'unavailable') return 'Storage is temporarily unavailable.';
  return (e && (e.message || c)) || String(e);
}
async function withRetry(fn) {
  try { return await fn(); }
  catch (e) {
    if (e && (e.code === 'unavailable')) { await new Promise(r => setTimeout(r, 600 + Math.random() * 900)); return fn(); }
    throw e;
  }
}
Store.describeErr = describeErr;
root.Store = Store;
})(typeof self !== 'undefined' ? self : this);
