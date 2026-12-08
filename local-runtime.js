/* Household Money — on-device runtime for the stand-alone iPhone app.
   Provides the same small storage API the app uses inside Claude, backed by IndexedDB on this device.
   Nothing here talks to a server. */
(function () {
  'use strict';
  window.__LOCAL_APP = true;
  const DBN = 'household-money', STORE = 'docs', PREFIX = 'data/users/local/';
  const mem = new Map(); const listeners = [];
  let idb = null;
  function open() {
    return new Promise((res, rej) => {
      let r; try { r = indexedDB.open(DBN, 1); } catch (e) { rej(e); return; }
      r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error || new Error('IndexedDB unavailable'));
      r.onblocked = () => rej(new Error('Storage is busy in another window. Close other copies of the app.'));
    });
  }
  function tx(mode, fn) {
    return new Promise((res, rej) => {
      const t = idb.transaction(STORE, mode); const st = t.objectStore(STORE); const out = fn(st);
      t.oncomplete = () => res(out && out.result !== undefined ? out.result : undefined);
      t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('Save was cancelled'));
    });
  }
  const ready = (async () => {
    idb = await open();
    await new Promise((res, rej) => {
      const t = idb.transaction(STORE, 'readonly'); const rq = t.objectStore(STORE).openCursor();
      rq.onsuccess = () => { const c = rq.result; if (c) { mem.set(c.key, c.value); c.continue(); } else res(); };
      rq.onerror = () => rej(rq.error);
    });
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
  })();
  const notify = () => setTimeout(() => { for (const l of listeners.slice()) try { l(); } catch (e) { console.error(e); } }, 0);
  const snapDoc = (path, v) => ({ id: path.split('/').pop(), exists: true, data: () => JSON.parse(JSON.stringify(v)), metadata: { fromCache: false, hasPendingWrites: false } });
  function snapOf(cpath) {
    const depth = cpath.split('/').length + 1;
    const docs = [...mem.keys()].filter(k => k.startsWith(cpath + '/') && k.split('/').length === depth).sort().map(k => snapDoc(k, mem.get(k)));
    return { docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false, hasPendingWrites: false }, docChanges: () => [] };
  }
  const db = {
    doc(path) {
      return {
        path, id: path.split('/').pop(),
        async get() { await ready; return mem.has(path) ? snapDoc(path, mem.get(path)) : { id: this.id, exists: false, data: () => undefined, metadata: {} }; },
        async set(v) { await ready; const c = JSON.parse(JSON.stringify(v)); mem.set(path, c); await tx('readwrite', st => st.put(c, path)); notify(); },
        async update(v) { await ready; if (!mem.has(path)) throw { code: 'invalid_argument', message: 'missing' }; const c = Object.assign({}, mem.get(path), JSON.parse(JSON.stringify(v))); mem.set(path, c); await tx('readwrite', st => st.put(c, path)); notify(); },
        async delete() { await ready; mem.delete(path); await tx('readwrite', st => st.delete(path)); notify(); },
      };
    },
    collection(cpath) {
      return {
        path: cpath,
        async get() { await ready; return snapOf(cpath); },
        onSnapshot(next, err) {
          const l = () => next(snapOf(cpath)); listeners.push(l);
          ready.then(l, e => err && err({ code: 'unavailable', message: (e && e.message) || String(e) }));
          return () => { const i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); };
        },
        doc(id) { return db.doc(cpath + '/' + id); },
      };
    },
  };
  const user = { isOwner: async () => true, id: async () => 'local', canEdit: async () => true, can: async () => true, me: async () => ({ id: 'local' }) };
  window.claude = { use: async name => { if (name === 'db') { await ready; return db; } if (name === 'user') return user; return null; } };
  /* Backup and restore helpers used by the app's settings screen. */
  window.__localStore = {
    async all() { await ready; const o = {}; for (const [k, v] of mem) if (k.startsWith(PREFIX)) o[k.slice(PREFIX.length)] = v; return o; },
    async replaceAll(docs) {
      await ready;
      await tx('readwrite', st => { st.clear(); for (const [id, v] of Object.entries(docs)) if (/^[A-Za-z0-9_.~:@+-]+$/.test(id) && v && typeof v === 'object') st.put(v, PREFIX + id); });
      mem.clear(); for (const [id, v] of Object.entries(docs)) if (/^[A-Za-z0-9_.~:@+-]+$/.test(id) && v && typeof v === 'object') mem.set(PREFIX + id, JSON.parse(JSON.stringify(v)));
      notify();
    },
    async estimate() { try { return navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null; } catch (e) { return null; } },
    async persisted() { try { return navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null; } catch (e) { return null; } },
  };
})();
