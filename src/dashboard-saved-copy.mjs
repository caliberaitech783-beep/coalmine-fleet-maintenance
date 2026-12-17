// The last Dashboard request list loaded on this device, so that opening or reloading the
// Dashboard shows numbers at once while the first load confirms them (dashboard-request-data.mjs).
//
// Only the live part (open requests and the last 40 days) is kept, one entry per login. The
// loader shows an entry only to the same login, ignores it once it is a day old, deletes it on
// any authentication or permission failure, and every entry is deleted on sign-out. IndexedDB is
// used because the list is larger than localStorage allows; without it nothing is saved.

const DATABASE = "caliber-pulse-dashboard";
const STORE = "request-lists";

function openDatabase(indexedDB) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Dashboard saved copy is blocked by another tab."));
  });
}

function run(indexedDB, mode, operate) {
  return openDatabase(indexedDB).then((database) => new Promise((resolve, reject) => {
    let result;
    const transaction = database.transaction(STORE, mode);
    const request = operate(transaction.objectStore(STORE));
    if (request) request.onsuccess = () => { result = request.result; };
    transaction.oncomplete = () => { database.close(); resolve(result); };
    transaction.onerror = transaction.onabort = () => { database.close(); reject(transaction.error); };
  }));
}

const entryKey = (login) => String(login || "").trim().toLowerCase();

export function createDashboardSavedCopy({indexedDB = globalThis.indexedDB} = {}) {
  if (!indexedDB || typeof indexedDB.open !== "function") return null;
  return {
    read: (login) => entryKey(login) ? run(indexedDB, "readonly", (store) => store.get(entryKey(login))).then((value) => value ?? null) : Promise.resolve(null),
    write: (login, copy) => entryKey(login) ? run(indexedDB, "readwrite", (store) => store.put(copy, entryKey(login))) : Promise.resolve(),
    remove: (login) => entryKey(login) ? run(indexedDB, "readwrite", (store) => store.delete(entryKey(login))) : Promise.resolve(),
    clear: () => run(indexedDB, "readwrite", (store) => store.clear()),
  };
}

// Sign-out removes every saved list on this device, whoever saved it.
export function clearDashboardSavedCopies({indexedDB = globalThis.indexedDB} = {}) {
  const copies = createDashboardSavedCopy({indexedDB});
  return copies ? copies.clear().catch(() => {}) : Promise.resolve();
}
