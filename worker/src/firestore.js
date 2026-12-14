// Minimal Firestore REST client. The Worker signs in as its own LifeForge account
// (email/password), so Firestore security rules decide exactly what it may read and write.

const toValue = (v) => {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  if ('timestamp' in v) return { timestampValue: v.timestamp }; // exact RFC 3339 string, microseconds kept
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toValue(x)])) } };
};

const fromValue = (v) => {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue; // keep full precision for watermarks
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromValue);
  if ('mapValue' in v) return fromFields(v.mapValue.fields);
  return undefined;
};
const fromFields = (f = {}) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, fromValue(v)]));
const toDoc = (d) => ({ path: d.name.split('/documents/')[1], data: fromFields(d.fields), updateTime: d.updateTime });

export class FirestoreError extends Error {
  constructor(status, body) { super(`firestore ${status}: ${body.slice(0, 200)}`); this.status = status; }
}

export function firestore({ projectId, apiKey, email, password, emulator = null, fetchFn = fetch }) {
  const fsBase = emulator ? `http://${emulator.firestore}` : 'https://firestore.googleapis.com';
  const authBase = emulator ? `http://${emulator.auth}/identitytoolkit.googleapis.com` : 'https://identitytoolkit.googleapis.com';
  const root = `projects/${projectId}/databases/(default)/documents`;
  let token = null, tokenExp = 0;

  async function auth() {
    if (token && Date.now() < tokenExp) return token;
    const res = await fetchFn(`${authBase}/v1/accounts:signInWithPassword?key=${apiKey}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    if (!res.ok) throw new FirestoreError(res.status, await res.text());
    const j = await res.json();
    token = j.idToken; tokenExp = Date.now() + (Number(j.expiresIn) - 120) * 1000;
    return token;
  }

  async function call(method, path, body) {
    const res = await fetchFn(`${fsBase}/v1/${path}`, {
      method, headers: { Authorization: `Bearer ${await auth()}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 404 && method === 'GET') return null;
    if (!res.ok) throw new FirestoreError(res.status, await res.text());
    return res.status === 204 ? null : res.json();
  }

  const where = (filters) => {
    const f = filters.map(([field, op, value]) => ({ fieldFilter: { field: { fieldPath: field }, op, value: toValue(value) } }));
    return f.length === 1 ? f[0] : { compositeFilter: { op: 'AND', filters: f } };
  };

  return {
    root,
    async get(path) { const d = await call('GET', `${root}/${path}`); return d && toDoc(d); },
    // filters: [[field, 'EQUAL'|'IN'|'GREATER_THAN', value]]
    async query(parent, collectionId, { filters = [], orderBy, limit, select, group = false } = {}) {
      const q = { from: [{ collectionId, allDescendants: group }] };
      if (filters.length) q.where = where(filters);
      if (orderBy) q.orderBy = [{ field: { fieldPath: orderBy }, direction: 'ASCENDING' }];
      if (limit) q.limit = limit;
      if (select) q.select = { fields: select.map((fieldPath) => ({ fieldPath })) };
      const rows = await call('POST', `${parent ? `${root}/${parent}` : root}:runQuery`, { structuredQuery: q });
      return rows.filter((r) => r.document).map((r) => toDoc(r.document));
    },
    // Partial update. `ifUpdateTime` makes it fail (FirestoreError 400/409) if someone else wrote first.
    async update(path, data, { ifUpdateTime, mustExist = true } = {}) {
      if (ifUpdateTime) {
        // A conditional write goes through commit, where the precondition travels in the body.
        await call('POST', `${root.split('/documents')[0]}/documents:commit`, { writes: [{
          update: { name: `${root}/${path}`, fields: toValue(data).mapValue.fields },
          updateMask: { fieldPaths: Object.keys(data) }, currentDocument: { updateTime: ifUpdateTime },
        }] });
        return null;
      }
      const mask = Object.keys(data).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`);
      if (mustExist) mask.push('currentDocument.exists=true');
      const d = await call('PATCH', `${root}/${path}?${mask.join('&')}`, { fields: toValue(data).mapValue.fields });
      return toDoc(d);
    },
    async remove(path) { await call('DELETE', `${root}/${path}`); },
  };
}
