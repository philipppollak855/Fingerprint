# Security Specification — AbdruckAtelier / AbdruckMobil (Multi-User & Team Isolation)

## 1. Core Data Invariants
1. **Strict Own-Data Isolation**: Every authenticated user sees ONLY their own cases (`ownerId == request.auth.uid`) and private settings (`/userSettings/{uid}`), unless they belong to a Team.
2. **Unique User-ID & PII Separation**: Each user owns one permanent `userCode` (`AT-XXXX-XXXX`). Private profile & email live in `/userProfiles/{uid}` (strictly owner-only). Exact-ID lookup for invites uses `/userDirectory/{userCode}` (`get` only, `list` forbidden, zero PII).
3. **Leader-Issued Invites Only**: Only a Team Leader (`teams/{teamId}.leaderUid == request.auth.uid`) can create or cancel invites at deterministic ID `/teamInvites/${teamId}__${targetUid}`.
4. **No Self-Joining Without Invite**: Creating `/teams/{teamId}/members/{uid}` as `'member'` requires a real `'pending'` invite at `/teamInvites/${teamId}__${uid}` transitioning atomically to `'accepted'`.
5. **Instant Revocation (Master Gate)**: Access to team cases, team case photos, team members, and team settings requires active existence of `/teams/{teamId}/members/{request.auth.uid}`. Removing a member revokes all team access immediately.
6. **Team Leader Governance**: Only the Team Leader can rename the team, send/cancel invites, remove members, transfer leadership to an existing member, or dissolve the team.

## 2. The Dirty Dozen Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Cross-User Case Read**: User B executes `get` or `list` on User A's private `/cases/{caseId}` -> DENIED.
2. **Unfiltered Case List Scrape**: User A queries `/cases` without `where('ownerId', '==', uid)` or `where('teamId', '==', myTeamId)` -> DENIED by `allow list`.
3. **PII Leak Attempt**: User B reads `/userProfiles/{uidA}` -> DENIED (`request.auth.uid == uid`).
4. **Directory Scraping**: User B runs `list` on `/userDirectory` -> DENIED (`allow list: if false`).
5. **UserCode Hijack**: User B overwrites or steals User A's `/userDirectory/AT-AAAA-BBBB` -> DENIED (`allow update` checks `existing().uid == request.auth.uid`).
6. **Uninvited Team Join**: User C writes `/teams/{teamA}/members/{uidC}` without a leader-issued pending invite -> DENIED.
7. **Self-Promotion to Leader**: Regular member updates own `/teams/{teamA}/members/{uidB}` setting `role: 'leader'` -> DENIED (`parentTeam().data.leaderUid == request.auth.uid`).
8. **Member Removing Teammate**: Regular member deletes `/teams/{teamA}/members/{uidC}` -> DENIED (only Leader or self-leave).
9. **Member Sending Invite**: Regular member creates `/teamInvites/{teamA}__{uidD}` -> DENIED (`isTeamLeader(incoming().teamId)`).
10. **Revoked Member Reading Team Case**: Removed ex-member queries `/cases` with old `teamId` -> DENIED (`exists(.../teams/{teamId}/members/{uid})` is false).
11. **Shadow Field Injection**: Any write to `/cases`, `/teams`, `/teamInvites`, `/userProfiles` containing extra key `isAdmin: true` -> DENIED (`hasOnly()` + `affectedKeys().hasOnly()`).
12. **Unverified Email / Timestamp Spoofing**: Request with `email_verified == false` or forged `createdAt != request.time` -> DENIED.
