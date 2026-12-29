import firebaseConfig from '../../firebase-applet-config.json';

/**
 * Direct Stateless Firestore REST API v1 Client
 * ---------------------------------------------------------------------------
 * Bypasses the Firebase JS SDK's stateful WebChannel / Long-Polling WriteStream
 * (which can deadlock permanently behind a single stalled mobile/WebView write
 * and bloats base64 images via URL-form-encoding).
 *
 * Every request is a standard HTTPS JSON `fetch()` with:
 * - Bearer Firebase Auth ID token (enforces 100% of `firestore.rules`)
 * - Atomic `updateTransforms` (`REQUEST_TIME`) for `createdAt` / `updatedAt`
 * - Genuine OS-level `AbortController` timeout + user cancellation
 * - Structured HTTP + Firestore status diagnostics
 */

export type FirestoreRestValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { stringValue: string }
  | { arrayValue: { values?: FirestoreRestValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreRestValue> } };

export interface FirestoreRestDocument {
  name?: string;
  fields?: Record<string, FirestoreRestValue>;
  createTime?: string;
  updateTime?: string;
}

export interface FirestoreRestWrite {
  update: {
    name: string;
    fields: Record<string, FirestoreRestValue>;
  };
  updateMask?: {
    fieldPaths: string[];
  };
  currentDocument?: {
    exists?: boolean;
  };
  updateTransforms?: Array<{
    fieldPath: string;
    setToServerValue: 'REQUEST_TIME';
  }>;
}

export class FirestoreRestError extends Error {
  readonly httpStatus: number;
  readonly firestoreStatus: string;
  readonly path: string;
  readonly operation: string;

  constructor(params: {
    httpStatus: number;
    firestoreStatus: string;
    message: string;
    path: string;
    operation: string;
  }) {
    super(params.message);
    this.name = 'FirestoreRestError';
    this.httpStatus = params.httpStatus;
    this.firestoreStatus = params.firestoreStatus;
    this.path = params.path;
    this.operation = params.operation;
  }
}

export interface FirestoreRestTarget {
  projectId: string;
  databaseId: string;
}

export const DEFAULT_FIRESTORE_REST_TARGET: FirestoreRestTarget = {
  projectId: firebaseConfig.projectId,
  databaseId: firebaseConfig.firestoreDatabaseId || '(default)',
};

export function buildFirestoreDocumentsBaseUrl(
  target: FirestoreRestTarget = DEFAULT_FIRESTORE_REST_TARGET,
): string {
  const project = encodeURIComponent(target.projectId);
  const database = encodeURIComponent(target.databaseId);
  return `https://firestore.googleapis.com/v1/projects/${project}/databases/${database}/documents`;
}

export function buildFirestoreDocumentName(
  docPath: string,
  target: FirestoreRestTarget = DEFAULT_FIRESTORE_REST_TARGET,
): string {
  const cleanPath = docPath.replace(/^\/+|\/+$/g, '');
  return `projects/${target.projectId}/databases/${target.databaseId}/documents/${cleanPath}`;
}

export function encodeFirestoreValue(value: unknown): FirestoreRestValue {
  if (value === null || value === undefined) {
    return { nullValue: null };
  }
  if (typeof value === 'boolean') {
    return { booleanValue: value };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return { integerValue: '0' };
    }
    if (Number.isInteger(value)) {
      return { integerValue: String(Object.is(value, -0) ? 0 : value) };
    }
    return { doubleValue: value };
  }
  if (typeof value === 'string') {
    return { stringValue: value };
  }
  if (Array.isArray(value)) {
    return {
      arrayValue: {
        values: value.filter((v) => v !== undefined).map((v) => encodeFirestoreValue(v)),
      },
    };
  }
  if (typeof value === 'object') {
    return {
      mapValue: {
        fields: encodeFirestoreFields(value as Record<string, unknown>),
      },
    };
  }
  return { stringValue: String(value) };
}

export function encodeFirestoreFields(
  obj: Record<string, unknown>,
): Record<string, FirestoreRestValue> {
  const out: Record<string, FirestoreRestValue> = {};
  for (const [key, val] of Object.entries(obj)) {
    if (val === undefined) continue;
    out[key] = encodeFirestoreValue(val);
  }
  return out;
}

export function decodeFirestoreValue(val: FirestoreRestValue | undefined): unknown {
  if (!val || typeof val !== 'object') return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return val.doubleValue;
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    return (val.arrayValue.values ?? []).map((item) => decodeFirestoreValue(item));
  }
  if ('mapValue' in val) {
    return decodeFirestoreFields(val.mapValue.fields);
  }
  return undefined;
}

export function decodeFirestoreFields(
  fields?: Record<string, FirestoreRestValue>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!fields) return out;
  for (const [key, val] of Object.entries(fields)) {
    out[key] = decodeFirestoreValue(val);
  }
  return out;
}

/**
 * Builds an atomic full-document write (equivalent to `setDoc`) with `REQUEST_TIME`
 * server timestamps applied in the same write operation.
 */
export function buildCreateOrReplaceWrite(params: {
  docPath: string;
  data: Record<string, unknown>;
  serverTimestampFields?: string[];
  target?: FirestoreRestTarget;
}): FirestoreRestWrite {
  const { docPath, data, serverTimestampFields = ['createdAt', 'updatedAt'], target } = params;
  const cleanData: Record<string, unknown> = {};
  const tsSet = new Set(serverTimestampFields);
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined || tsSet.has(k)) continue;
    cleanData[k] = v;
  }

  const write: FirestoreRestWrite = {
    update: {
      name: buildFirestoreDocumentName(docPath, target),
      fields: encodeFirestoreFields(cleanData),
    },
  };
  if (serverTimestampFields.length > 0) {
    write.updateTransforms = serverTimestampFields.map((fieldPath) => ({
      fieldPath,
      setToServerValue: 'REQUEST_TIME',
    }));
  }
  return write;
}

/**
 * Builds an atomic partial update write (equivalent to `updateDoc`) that strictly
 * touches only the specified fields plus `serverTimestampFields`, matching
 * `firestore.rules` `affectedKeys().hasOnly(...)` contracts.
 */
export function buildPatchWrite(params: {
  docPath: string;
  data: Record<string, unknown>;
  serverTimestampFields?: string[];
  target?: FirestoreRestTarget;
}): FirestoreRestWrite {
  const { docPath, data, serverTimestampFields = ['updatedAt'], target } = params;
  const cleanData: Record<string, unknown> = {};
  const tsSet = new Set(serverTimestampFields);
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined || tsSet.has(k)) continue;
    cleanData[k] = v;
  }

  const fieldPaths = Object.keys(cleanData);
  const write: FirestoreRestWrite = {
    update: {
      name: buildFirestoreDocumentName(docPath, target),
      fields: encodeFirestoreFields(cleanData),
    },
    updateMask: {
      fieldPaths,
    },
    currentDocument: {
      exists: true,
    },
  };
  if (serverTimestampFields.length > 0) {
    write.updateTransforms = serverTimestampFields.map((fieldPath) => ({
      fieldPath,
      setToServerValue: 'REQUEST_TIME',
    }));
  }
  return write;
}

export function isPermissionOrAuthRestError(err: unknown): boolean {
  if (!(err instanceof FirestoreRestError)) return false;
  return (
    err.httpStatus === 401 ||
    err.httpStatus === 403 ||
    err.firestoreStatus === 'UNAUTHENTICATED' ||
    err.firestoreStatus === 'PERMISSION_DENIED'
  );
}

export function isRetryableRestError(err: unknown): boolean {
  if (err instanceof FirestoreRestError) {
    if (
      err.firestoreStatus === 'CANCELLED' ||
      err.firestoreStatus === 'RESOURCE_EXHAUSTED' ||
      err.httpStatus === 429
    ) {
      return false;
    }
    return (
      err.firestoreStatus === 'TIMEOUT' ||
      err.firestoreStatus === 'UNAVAILABLE' ||
      err.firestoreStatus === 'DEADLINE_EXCEEDED' ||
      err.firestoreStatus === 'ABORTED' ||
      err.firestoreStatus === 'NETWORK_ERROR' ||
      err.httpStatus === 408 ||
      err.httpStatus >= 500
    );
  }
  const lower = String((err as { message?: string })?.message ?? err ?? '').toLowerCase();
  return (
    lower.includes('timeout') ||
    lower.includes('zeitüberschreitung') ||
    lower.includes('network') ||
    lower.includes('failed to fetch') ||
    lower.includes('unavailable')
  );
}

async function fetchJsonWithAbort(params: {
  url: string;
  method: 'GET' | 'POST';
  idToken: string;
  body?: unknown;
  timeoutMs: number;
  path: string;
  operation: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<{ status: number; json: unknown; rawText: string }> {
  const {
    url,
    method,
    idToken,
    body,
    timeoutMs,
    path,
    operation,
    signal,
    fetchImpl = fetch,
  } = params;

  if (signal?.aborted) {
    throw new FirestoreRestError({
      httpStatus: 0,
      firestoreStatus: 'CANCELLED',
      message: 'Übertragung wurde abgebrochen.',
      path,
      operation,
    });
  }

  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  signal?.addEventListener('abort', onExternalAbort, { once: true });

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${idToken}`,
      Accept: 'application/json',
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetchImpl(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      signal: controller.signal,
    });

    const rawText = await res.text();
    let json: unknown = null;
    if (rawText) {
      try {
        json = JSON.parse(rawText);
      } catch {
        json = null;
      }
    }
    return { status: res.status, json, rawText };
  } catch (err) {
    if (err instanceof FirestoreRestError) throw err;
    if (signal?.aborted) {
      throw new FirestoreRestError({
        httpStatus: 0,
        firestoreStatus: 'CANCELLED',
        message: 'Übertragung wurde abgebrochen.',
        path,
        operation,
      });
    }
    if (timedOut || (err instanceof Error && err.name === 'AbortError')) {
      throw new FirestoreRestError({
        httpStatus: 408,
        firestoreStatus: 'TIMEOUT',
        message: `Zeitüberschreitung (${operation}, ${Math.round(timeoutMs / 1000)}s)`,
        path,
        operation,
      });
    }
    const detail = err instanceof Error ? err.message : String(err ?? 'Netzwerkfehler');
    throw new FirestoreRestError({
      httpStatus: 0,
      firestoreStatus: 'NETWORK_ERROR',
      message: `Netzwerkfehler (${operation}): ${detail}`,
      path,
      operation,
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

function parseFirestoreApiError(params: {
  httpStatus: number;
  json: unknown;
  rawText: string;
  path: string;
  operation: string;
}): FirestoreRestError {
  const { httpStatus, json, rawText, path, operation } = params;
  const errObj =
    json && typeof json === 'object' && 'error' in json
      ? ((json as { error?: { status?: string; message?: string } }).error ?? null)
      : Array.isArray(json) && json[0] && typeof json[0] === 'object' && 'error' in json[0]
        ? ((json[0] as { error?: { status?: string; message?: string } }).error ?? null)
        : null;

  const firestoreStatus =
    errObj?.status ||
    (httpStatus === 401
      ? 'UNAUTHENTICATED'
      : httpStatus === 403
        ? 'PERMISSION_DENIED'
        : httpStatus === 404
          ? 'NOT_FOUND'
          : httpStatus === 429
            ? 'RESOURCE_EXHAUSTED'
            : `HTTP_${httpStatus}`);

  const message =
    errObj?.message ||
    rawText.slice(0, 180) ||
    `Firestore REST HTTP ${httpStatus} (${firestoreStatus})`;

  return new FirestoreRestError({
    httpStatus,
    firestoreStatus,
    message,
    path,
    operation,
  });
}

/**
 * Reads a single Firestore document over stateless HTTPS REST.
 * Returns `{ exists: false, data: null }` on HTTP 404.
 */
export async function restGetDocument(params: {
  docPath: string;
  idToken: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  target?: FirestoreRestTarget;
  fetchImpl?: typeof fetch;
}): Promise<{ exists: boolean; data: Record<string, unknown> | null }> {
  const { docPath, idToken, timeoutMs = 12000, signal, target, fetchImpl } = params;
  const cleanPath = docPath.replace(/^\/+|\/+$/g, '');
  const encodedPath = cleanPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const url = `${buildFirestoreDocumentsBaseUrl(target)}/${encodedPath}`;

  const { status, json, rawText } = await fetchJsonWithAbort({
    url,
    method: 'GET',
    idToken,
    timeoutMs,
    path: cleanPath,
    operation: 'GET',
    signal,
    fetchImpl,
  });

  if (status === 404) {
    return { exists: false, data: null };
  }
  if (status < 200 || status >= 300) {
    throw parseFirestoreApiError({
      httpStatus: status,
      json,
      rawText,
      path: cleanPath,
      operation: 'GET',
    });
  }

  const docObj = json as FirestoreRestDocument | null;
  return {
    exists: true,
    data: decodeFirestoreFields(docObj?.fields),
  };
}

/**
 * Lists existing photo document IDs inside `cases/{caseDocId}/photos` using a bounded
 * structured query (`where('caseId', '==', caseDocId)` + `limit(50)`) that satisfies
 * `firestore.rules` `allow list` constraints verbatim.
 */
export async function restListCasePhotoIds(params: {
  caseDocId: string;
  idToken: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  target?: FirestoreRestTarget;
  fetchImpl?: typeof fetch;
}): Promise<string[]> {
  const { caseDocId, idToken, timeoutMs = 12000, signal, target, fetchImpl } = params;
  const parentPath = `cases/${caseDocId}`;
  const url = `${buildFirestoreDocumentsBaseUrl(target)}/cases/${encodeURIComponent(caseDocId)}:runQuery`;

  const body = {
    structuredQuery: {
      select: {
        fields: [{ fieldPath: 'caseId' }],
      },
      from: [{ collectionId: 'photos' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'caseId' },
          op: 'EQUAL',
          value: { stringValue: caseDocId },
        },
      },
      limit: 50,
    },
  };

  const { status, json, rawText } = await fetchJsonWithAbort({
    url,
    method: 'POST',
    idToken,
    body,
    timeoutMs,
    path: `${parentPath}/photos`,
    operation: 'LIST',
    signal,
    fetchImpl,
  });

  if (status < 200 || status >= 300) {
    throw parseFirestoreApiError({
      httpStatus: status,
      json,
      rawText,
      path: `${parentPath}/photos`,
      operation: 'LIST',
    });
  }

  const ids: string[] = [];
  if (Array.isArray(json)) {
    for (const row of json) {
      const docName =
        row && typeof row === 'object' && 'document' in row
          ? (row as { document?: { name?: string } }).document?.name
          : undefined;
      if (typeof docName === 'string' && docName.includes('/photos/')) {
        const id = docName.split('/').pop();
        if (id) ids.push(id);
      }
    }
  }
  return ids;
}

/**
 * Commits one or more atomic Firestore writes over stateless HTTPS REST (`documents:commit`).
 */
export async function restCommitWrites(params: {
  writes: FirestoreRestWrite[];
  idToken: string;
  path: string;
  operation: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  target?: FirestoreRestTarget;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const {
    writes,
    idToken,
    path,
    operation,
    timeoutMs = 20000,
    signal,
    target,
    fetchImpl,
  } = params;
  const url = `${buildFirestoreDocumentsBaseUrl(target)}:commit`;

  const { status, json, rawText } = await fetchJsonWithAbort({
    url,
    method: 'POST',
    idToken,
    body: { writes },
    timeoutMs,
    path,
    operation,
    signal,
    fetchImpl,
  });

  if (status < 200 || status >= 300) {
    throw parseFirestoreApiError({
      httpStatus: status,
      json,
      rawText,
      path,
      operation,
    });
  }
}
