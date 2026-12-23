# Security Specification (Phase 0 — Payload-First Security TDD)

## 1. Data Invariants
1. **Default Deny & Verified Identity**: Unauthenticated users and unverified email accounts (`email_verified != true`) are denied all read/write access to all collections.
2. **Strict Ownership Isolation (PII Protection)**: Case records (`/cases/{caseId}`), fingerprint photos (`/cases/{caseId}/photos/{photoId}`), and settings (`/userSettings/{userId}`) contain sensitive personal & biometric data. Only the owning verified user (`ownerId == request.auth.uid`) or verified bootstrapped admin (`philipp.pollak855@gmail.com` or `/admins/{uid}`) may read or mutate them.
3. **Master Gate on Subcollections**: A `/cases/{caseId}/photos/{photoId}` document can NEVER be read, created, updated, or deleted unless its parent `/cases/{caseId}` document exists and belongs to the requesting user (or verified admin).
4. **Immutable Fields & Temporal Integrity**: `ownerId`, `caseId`, and `createdAt` are strictly immutable after creation. `createdAt` (on create) and `updatedAt` (on create & update) MUST equal `request.time`.
5. **Terminal State Protection**: Once a case reaches `status == 'erledigt'`, non-admin updates cannot reopen or mutate workflow fields (admin override permitted for corrections).
6. **Strict Schema & Volumetric Caps**: Every string has explicit `.size()` bounds; every document enforces `keys().hasAll(...) && keys().hasOnly(...)` on create and `affectedKeys().hasOnly(...)` + `isValid[Entity](incoming())` on update; document IDs match `^[a-zA-Z0-9_\-]+$` (`<= 128` chars).
7. **Zero Client Privilege Escalation**: `/admins/{uid}` is completely non-writable from client SDKs (`allow write: if false`).

## 2. The "Dirty Dozen" Adversarial Payloads (All MUST Return PERMISSION_DENIED)
1. **Unauthenticated Case Read**: `GET /cases/case-1` with `auth: null` -> DENIED.
2. **Unverified Email Admin Spoof**: `GET /cases/case-1` with `{ uid: 'evil', email: 'philipp.pollak855@gmail.com', email_verified: false }` -> DENIED.
3. **Cross-Tenant Case List Scraping**: `LIST /cases` without matching `ownerId == request.auth.uid` as non-admin -> DENIED.
4. **Identity Spoofing on Create**: `CREATE /cases/case-2` with `ownerId: 'victim-uid'` while signed in as `'attacker-uid'` -> DENIED.
5. **Ghost / Shadow Field Injection**: `CREATE /cases/case-3` including extra field `isAdmin: true` -> DENIED (`keys().hasOnly(...)`).
6. **ID Poisoning Attack**: `CREATE /cases/<200-char-invalid-id!@#>` -> DENIED (`isValidId`).
7. **Client-Forged Timestamp**: `CREATE /cases/case-4` with `createdAt: Timestamp(2020-01-01)` != `request.time` -> DENIED.
8. **Orphaned Photo Creation**: `CREATE /cases/nonexistent/photos/p1` when parent `/cases/nonexistent` does not exist -> DENIED (`exists` + `get` Master Gate).
9. **Cross-Owner Photo Hijack**: `CREATE /cases/victim-case/photos/p1` as `'attacker-uid'` -> DENIED (parent `ownerId != request.auth.uid`).
10. **Terminal State Bypass**: `UPDATE /cases/done-case` changing `status` from `'erledigt'` to `'neu'` as non-admin -> DENIED.
11. **Value Poisoning on Allowed Update Field**: `UPDATE /cases/case-1` setting `notes` to a `boolean` or >500-char string -> DENIED (`isValidCaseRecord(incoming())`).
12. **Admin Escalation Write**: `CREATE /admins/attacker-uid` with `{ role: 'admin' }` -> DENIED (`allow write: if false`).
