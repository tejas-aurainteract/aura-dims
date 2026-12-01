# Aura DIMS — Current-State Architecture & Codebase Audit

**Audit Scope:** Strictly read-only, current-state documentation of the Aura DIMS codebase on branch `feature/multi-tenant`. No multi-tenant design or refactoring proposals are included.
**Security & Redaction Policy:** Zero secret values, API keys, Brevo keys, passwords, tokens, or Firebase config values are included in this document. Hardcoded credential/key findings are cited by **file path and line number only**.
**Terminology Note:** All prose refers to hardware endpoints as **digital displays**; exact code identifiers (such as `Tv` icon imports or `displayId`) are cited verbatim in backticks.

---

## 1. Architecture

### 1.1 Monorepo & Folder Structure
Aura DIMS is a private `pnpm` monorepo (`package.json:1-45`, `pnpm-workspace.yaml:1-5`, `pnpm@10.30.1`, TypeScript `5.7.3`) organized into four workspace packages:

```text
aura-dims/
├── apps/web/                     # @aura-dims/web — Vite + React + TypeScript + Tailwind SPA
│   ├── src/
│   │   ├── components/           # Auth, Common, Content, Designs, Displays, Layout, Media, Playlists, Rollout, Schedules
│   │   ├── contexts/             # AuthContext.tsx (auth + user/department profile state)
│   │   ├── lib/                  # firebase.ts, api.ts, mediaUpload.ts, slideRasterizer.ts
│   │   └── pages/                # 19 page components (15 routed, 4 unused placeholder files)
│   └── vercel.json               # Secondary Vercel SPA rewrite config
├── functions/                    # @aura-dims/functions — Firebase Cloud Functions v2 (Node 24, ESM/NodeNext)
│   ├── src/                      # index.ts, common.ts, operational.ts, credentials.ts, displayModel.ts,
│   │                             # emailService.ts, projectsAdmin.ts, mediaAdmin.ts, designAdmin.ts,
│   │                             # publishingAdmin.ts, fleetAdmin.ts, deviceOperations.ts, rolloutAdmin.ts
│   └── src/migrations/           # CLI/library Admin SDK migration & seeder scripts (not Cloud Functions)
├── packages/display-schema/      # @aura-dims/display-schema — Shared domain types, validators, constraints
├── player/                       # @aura-dims/player — Raspberry Pi digital display runtime
│   ├── src/agent/                # Node.js daemon (auth, sync, loopback server, captive portal, Wi-Fi, ops)
│   ├── src/renderer/             # Offline fullscreen HTML/CSS/JS signage renderer + bundled fonts + fallback
│   ├── setup/server.cjs          # Legacy captive setup script
│   └── systemd/                  # Systemd unit files, logrotate, sudoers, reboot helper
├── scripts/                      # Admin/staging bootstrap, seeding, and Cloud Run IAM helper scripts
├── tests/                        # Vitest rules/unit/player tests & Playwright E2E tests
├── docs/                         # 19 existing architecture/deployment/runbook markdown files
├── firebase.json                 # Hosting, Functions, Firestore/Storage rules & indexes, Emulator config
├── firestore.rules               # Firestore Security Rules
├── storage.rules                 # Cloud Storage Security Rules
├── firestore.indexes.json        # 42 Firestore composite indexes
├── vercel.json                   # Root Vercel build & SPA rewrite config
└── .firebaserc                   # Firebase project aliases (default/development/staging/production/live)
```

### 1.2 Frontend (`apps/web`)
- **Framework & Build:** React `19.0.0`, Vite `6.1.0`, TypeScript `5.7.3`, Tailwind CSS `3.4.17`, `lucide-react`, bundled `@fontsource/{inter,noto-sans-devanagari,noto-sans-gujarati}` (`apps/web/package.json:1-43`, `apps/web/vite.config.ts:1-22`). Entry point `apps/web/src/main.tsx:1-17` mounts `<App />` into `#root` (`apps/web/index.html:1-15`).
- **Routing:** `react-router-dom` `7.2.0` `<BrowserRouter>` in `apps/web/src/App.tsx:1-142` with `<ProtectedRoute>` (`apps/web/src/components/Auth/ProtectedRoute.tsx:22-83`) and `<Layout>` (`apps/web/src/components/Layout/Layout.tsx:6-18` wrapping `Sidebar`, `Header`, and `<Outlet />`).
- **State Management:** No Redux/Zustand/React Query. Global auth/profile state is managed via React Context (`apps/web/src/contexts/AuthContext.tsx:41-233`); all page/modal data uses local `useState`/`useEffect` hooks paired with Cloud Function calls and Firestore `onSnapshot` subscriptions.
- **How Frontend Calls Backend:**
  - **Firebase Callable Functions (`httpsCallable`):** `apps/web/src/lib/api.ts:1-758` wraps **89 Cloud Functions** via `httpsCallable(functions, '<name>')` (region hardcoded to `'asia-south1'` in `apps/web/src/lib/firebase.ts:73`). `apps/web/src/lib/firebase.ts:132` additionally calls `healthCheck` via `httpsCallable`. There are **no** Express or custom REST endpoints called by the frontend (`DeviceMaintenanceModal.tsx:207` uses `fetch` only to retrieve a signed Storage preview URL).
  - **Direct Firebase Client SDK Firestore Reads:** 13 frontend files query Firestore directly via `getDoc`, `getDocs`, or `onSnapshot`: `AuthContext.tsx`, `DashboardPage.tsx`, `DisplaysPage.tsx`, `ProjectsPage.tsx`, `ProjectDetailPage.tsx`, `ContentPage.tsx`, `AssetsPage.tsx`, `UsersPage.tsx`, `SettingsPage.tsx`, `DeviceMaintenanceModal.tsx`, `DeviceWifiModal.tsx`, `MediaLibraryView.tsx`, `BulkAssignmentModal.tsx` (plus `CreateScheduleModal.tsx:192-202` via dynamic import).
  - **Direct Firebase Client SDK Firestore Writes:** `apps/web/src/pages/AssetsPage.tsx:344` (`setDoc` on `asset_folders`), `AssetsPage.tsx:380` (`deleteDoc` on `asset_folders`), and `AssetsPage.tsx:487` (`updateDoc` on `assets/{id}`, which fails under `firestore.rules:79` and is silently caught at line `490`).
  - **Direct Firebase Client SDK Storage Writes:** `apps/web/src/lib/mediaUpload.ts:270` (`uploadBytesResumable` to `staging/...`) and `apps/web/src/lib/slideRasterizer.ts:363,368` (`uploadBytes` + `getDownloadURL` to `renders/...`).

### 1.3 Backend (`functions`)
- **Runtime & Framework:** Firebase Cloud Functions **v2** (`firebase-functions@^6.3.2`) on **Node 24** (`functions/package.json:1-33`), compiled with TypeScript `NodeNext` (`functions/tsconfig.json:1-19`). **No Express server** is installed or used anywhere.
- **SDK Usage:** Strictly **Firebase Admin SDK** (`firebase-admin@^13.1.0`, `firebase-admin/firestore`) initialized in `functions/src/common.ts:15-18`. Zero Firebase Client SDK imports exist in `functions/src/`.
- **Function Inventory:** **110 Cloud Functions** are defined across 8 modules, of which **109 are exported** from `functions/src/index.ts` (`fleetAdmin.ts:209` `setSiteStatus` is defined/exported in `fleetAdmin.ts` but **not** re-exported in `functions/src/index.ts:1108-1130`):
  - **108 `onCall`** (`firebase-functions/v2/https`, `region: 'asia-south1'`, `cors: true`; `finalizeMediaUpload` overrides `memory: '1GiB', timeoutSeconds: 120` at `mediaAdmin.ts:502`).
  - **1 `onRequest`** (`apiHealth` at `functions/src/index.ts:137-150`, public HTTP JSON health probe).
  - **1 `onSchedule`** (`expireStaleOperationsScheduled` at `functions/src/deviceOperations.ts:1757-1762`, `'every 5 minutes'`, `asia-south1`, `Asia/Kolkata`).
- **Secrets Mechanism:** `defineSecret` / `defineString` are **NOT FOUND** in `functions/src/`. All secrets and operational thresholds are read from `process.env.*`. `maxInstances` is **NOT FOUND** in any function options (contrary to `docs/deployment-production.md:56`).
- **Shared Package Packaging:** `functions/package.json` depends on `@aura-dims/display-schema` via a locally packed tarball `file:aura-dims-display-schema-0.1.0.tgz` rebuilt by `pnpm run build:functions` (`package.json:11`, `firebase.json:20-22`).

### 1.4 Raspberry Pi Player Code in Repo (`player/`)
- Package `@aura-dims/player` (`player/package.json:1-26`), Node.js ESM (`"type": "module"`), using **Firebase Client SDK** (`firebase@^11.3.1`, no Admin SDK) and `ws`.
- **Agent (`player/src/agent/`):** `index.ts` (CLI/daemon entry), `config.ts` (env/path/mode config), `transport.ts` (HTTPS callable & IdentityToolkit REST client), `identity.ts` (credential persistence & Firebase Auth custom-token login), `pendingEnrollment.ts` & `enrollmentWorker.ts` (store-and-forward pairing), `syncEngine.ts` (manifest download, content-addressable cache, double SHA-256 verification, atomic activation), `localServer.ts` (loopback `127.0.0.1:8090` HTTP server for Chromium), `supervision.ts` (timers, heartbeats, AP fallback, local unpair), `operationsAgent.ts` (real-time Firestore listener + durable command execution), `hardwareAdapter.ts` (Linux telemetry, Wayland `grim`/X11 `scrot` capture, reboot), `wifiManager.ts` (`nmcli` + persistent `wifi-profiles.json` + AP hotspot), `captivePortal.ts` (Port 80/8080 onboarding HTTP server + RFC 8910 API), `logger.ts`.
- **Renderer (`player/src/renderer/`):** `index.html`, `renderer.js`, `renderer.css`, `qr.js`, `fallback.html`, `fallback.png`, and bundled `.woff2` fonts (`Inter`, `Noto Sans Devanagari`, `Noto Sans Gujarati`).
- **Legacy & OS Assets:** `player/setup/server.cjs` (legacy Node setup server), `player/systemd/` (4 systemd service templates, logrotate, sudoers, reboot helper).

### 1.5 Environment Variables & Config Files (Names Only — No Values)

#### Config & `.env*` Filenames Present in Workspace
- Root: `.env.example`, `.firebaserc`, `firebase.json`, `firestore.rules`, `storage.rules`, `firestore.indexes.json`, `vercel.json`, `package.json`, `pnpm-workspace.yaml`, `playwright.config.ts`, `vitest.config.ts`
- `apps/web/`: `.env.example`, `.env.local`, `.env.production`, `.env.staging`, `vercel.json`, `vite.config.ts`, `package.json`, `tsconfig.json`, `tsconfig.node.json`
- `functions/`: `.env`, `.env.aura-dims`, `.env.local`, `package.json`, `tsconfig.json`
- `packages/display-schema/`: `package.json`, `tsconfig.json`
- `player/`: `package.json`, `tsconfig.json`, `systemd/aura-dims-player.service`, `systemd/aura-dims-kiosk.service`, `systemd/auradims-agent.service`, `systemd/auradims-kiosk.service`, `systemd/auradims-logrotate.conf`, `systemd/aura-dims.sudoers`, `systemd/aura-dims-reboot`

#### Environment Variable Names Referenced in Source Code
- **Frontend (`apps/web/src/lib/firebase.ts:23-85`, `App.tsx:36`, `Sidebar.tsx:54`, `vite-env.d.ts:19-20`):**
  - Vite built-ins: `DEV`, `MODE`
  - Firebase & Emulators: `VITE_USE_FIREBASE_EMULATOR`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_MEASUREMENT_ID`, `VITE_FIREBASE_AUTH_EMULATOR_URL`, `VITE_FIREBASE_FIRESTORE_EMULATOR_HOST`, `VITE_FIREBASE_FIRESTORE_EMULATOR_PORT`, `VITE_FIREBASE_STORAGE_EMULATOR_HOST`, `VITE_FIREBASE_STORAGE_EMULATOR_PORT`, `VITE_FIREBASE_FUNCTIONS_EMULATOR_HOST`, `VITE_FIREBASE_FUNCTIONS_EMULATOR_PORT`
  - Declared in `vite-env.d.ts` (unreferenced): `VITE_APP_TIMEZONE`, `VITE_APP_DEFAULT_LANG`
- **Backend (`functions/src/`):**
  - Auth/Secrets/Email/Platform: `AURA_CREDENTIAL_PEPPER` (`credentials.ts:27`), `BREVO_API_KEY` (`emailService.ts:37`), `BREVO_SENDER_EMAIL` (`emailService.ts:38`), `BREVO_SENDER_NAME` (`emailService.ts:39`), `GCLOUD_PROJECT` (`index.ts:118,146`, `migrations/seedGeneralProjects.ts:69-70,111`), `FUNCTIONS_EMULATOR` (`credentials.ts:29`, `index.ts:117,147`, `fleetAdmin.ts:992`, `deviceOperations.ts:1405`), `STORAGE_EMULATOR_HOST`, `FIREBASE_STORAGE_EMULATOR_HOST`, `FIRESTORE_EMULATOR_HOST`, `FIREBASE_AUTH_EMULATOR_HOST`
  - Operational tuning (`operational.ts:39-52`): `AURA_PAIRING_CODE_TTL_SECONDS`, `AURA_ONLINE_WINDOW_SECONDS`, `AURA_HEARTBEAT_INTERVAL_SECONDS`, `AURA_MIN_HEARTBEAT_WRITE_SECONDS`, `AURA_PAIRING_FAILURE_LIMIT`, `AURA_PAIRING_FAILURE_WINDOW_SECONDS`, `AURA_DEVICE_SIGNIN_LIMIT`, `AURA_DEVICE_SIGNIN_WINDOW_SECONDS`, `AURA_OPERATION_TTL_SECONDS`, `AURA_OPERATION_REBOOT_TTL_SECONDS`, `AURA_OPERATION_CLAIM_LEASE_SECONDS`, `AURA_OPERATION_REQUEST_LIMIT`, `AURA_OPERATION_REQUEST_WINDOW_SECONDS`, `AURA_PREVIEW_RETENTION_SECONDS`
- **Player (`player/src/agent/`):**
  - `AURA_DATA_DIR`, `AURA_PLAYER_PORT`, `AURA_TRANSPORT_MODE`, `AURA_REBOOT_HELPER`, `AURA_PORTAL_PASSWORD`, `NODE_ENV`, `DEBUG`, `FIREBASE_PROJECT_ID`, `GCLOUD_PROJECT`, `FIREBASE_REGION`, `FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_STORAGE_BUCKET`, `FIREBASE_FUNCTIONS_BASE_URL`, `FIREBASE_FUNCTIONS_EMULATOR_HOST`, `FIREBASE_AUTH_EMULATOR_HOST`, `STORAGE_EMULATOR_HOST`, `FIRESTORE_EMULATOR_HOST`, `PATH`, `WAYLAND_DISPLAY`, `DISPLAY`, `XDG_RUNTIME_DIR`.
  - *(Note: `player/systemd/aura-dims-player.service:17-21` sets `AURA_FUNCTIONS_REGION`, `AURA_PLAYER_HOST`, `AURA_PLAYER_DATA_DIR`, `AURA_MIN_FREE_DISK_BYTES`, none of which are read by `player/src/agent/config.ts`.)*
- **Scripts (`scripts/`):** `GCLOUD_PROJECT`, `FIREBASE_PROJECT_ID`, `FIRESTORE_EMULATOR_HOST`, `FIREBASE_AUTH_EMULATOR_HOST`, `FIREBASE_STORAGE_EMULATOR_HOST`, `FORCE_EMULATOR_BOOTSTRAP`, `ADMIN_EMAIL`, `ADMIN_NAME`, `ADMIN_PASSWORD`, `AURA_STAGING_PROJECT_ID`, `AURA_STAGING_ADMIN_EMAIL`, `AURA_STAGING_CONFIRM`, `USERPROFILE`.

---

## 2. Data Model

Firestore contains **24 top-level collections**, **2 subcollections** (26 paths total), and **1 global singleton document** (`/systemMetadata/counts`). **No `orgId` or `tenantId` exists on any collection.**
Collections explicitly **NOT FOUND**: `settings` (`SettingsPage.tsx:79` reads only `departments`), `mail` / `notifications` (Brevo HTTP API only), `mediaAssets` (named `assets`), `organizations` / `tenants`.

### 2.1 Collections, Subcollections & Singleton Documents

| Collection / Path | Doc ID Strategy | Key Fields & Schema Source | Relationships | Writers |
| :--- | :--- | :--- | :--- | :--- |
| `/users/{userId}` | Firebase Auth UID | `uid`, `email`, `displayName`, `role` (`'admin' \| 'department_head' \| 'creator' \| 'viewer'`), `departmentId`, `status` (`'active' \| 'inactive'`), `canDirectPublish?`, `createdAt`, `updatedAt`, `lastLoginAt?` (`display-schema:78-89`) | `departmentId` -> `/departments` | Admin SDK (`index.ts:327,358,547,572,727`, `publishingAdmin.ts:2050`) |
| `/departments/{departmentId}` | Auto-ID | `id`, `name`, `code` (unique uppercase), `status` (`'active' \| 'inactive'`), `siteIds?`, `createdAt`, `updatedAt` (`display-schema:68-76`) | Parent scope for users, projects, displays, content | Admin SDK (`index.ts:912,963,1018`) |
| `/projects/{projectId}` | `proj_general_{deptId}` or `proj_{uuid}` | `id`, `departmentId`, `name`, `description`, `status` (`'active' \| 'archived'`), `isGeneral?`, `createdBy`, `createdAt`, `updatedAt`, `archivedAt?`, `archivedBy?` (`display-schema:3260-3272`) | `departmentId` -> `/departments`; parent of `members` | Admin SDK (`projectsAdmin.ts:86,258,329,401`) |
| `/projects/{projectId}/members/{uid}` | User UID | `uid`, `projectId`, `role` (`'lead' \| 'member' \| 'viewer'`), `addedBy`, `addedAt`, `updatedAt`, `userEmail?`, `userDisplayName?`, `userCompanyRole?` (`display-schema:3274-3284`) | `uid` -> `/users`, `projectId` -> `/projects` (queried via `collectionGroup('members')` at `index.ts:199`) | Admin SDK (`projectsAdmin.ts:273,563,632,688`, `index.ts:191,204,208`) |
| `/sites/{siteId}` | Auto-ID | `id`, `name`, `nameLower`, `location`, `status`, `createdBy`, `createdAt`, `updatedAt` (`display-schema:46-54`) | Referenced by `displayGroups`, `displays`, `plannedInstallations` | Admin SDK (`fleetAdmin.ts:173,197,230`) |
| `/displayGroups/{groupId}` | Auto-ID | `id`, `name`, `siteId`, `description`, `status`, `createdBy`, `createdAt`, `updatedAt` (`display-schema:57-66`) | `siteId` -> `/sites`; referenced by `displays.groupIds[]` | Admin SDK (`fleetAdmin.ts:259,285,307`) |
| `/displays/{displayId}` | Auto-ID | `id`, `name`, `nameLower`, `siteId`, `locationDescription`, `departmentId`, `groupIds[]`, `orientation`, `configuredResolution`, `lifecycle` (`pending_enrollment \| active \| suspended \| retired`), `desiredPublicationId`, `currentPublicationId`, `readyPublicationId`, `activePublicationId`, `presentedPublicationId`, `firstPresentedAt`, `deliveryStage`, `lastSyncAt`, `lastActiveAt`, `lastDeliveryError`, `lastPreview`, `lastHeartbeatAt`, `reported`, `enrolledAt`, `commissioningStatus`, `commissionedAt`, `commissionedBy`, `installationRef`, `installationOwner`, `assignedUserIds[]`, `publishedScheduleId/Title/Window`, `publishedPlaylistTitle`, `publicationUpdatedAt`, `createdBy`, `createdAt`, `updatedAt` (`display-schema:260-297`) | `siteId` -> `/sites`, `departmentId` -> `/departments`, `groupIds[]` -> `/displayGroups`, `*PublicationId` -> `/publications`; 1:1 with `displaySecrets` & `commissioning`; parent of `operations` | Admin SDK (`fleetAdmin.ts`, `deviceOperations.ts`, `publishingAdmin.ts`, `rolloutAdmin.ts`) |
| `/displays/{displayId}/operations/{opId}` | UUID | `id`, `displayId`, `departmentId`, `type` (11 values incl. `UNPAIR`), `state` (`queued \| claimed \| in_progress \| awaiting_reconnect \| succeeded \| failed \| expired \| cancelled`), `requestedBy`, `requestedByRole`, `requestedAt`, `expiresAt`, `idempotencyKey`, `reason`, `claimLeaseId`, `claimExpiresAt`, `attemptCount`, `maxAttempts`, `maxRuntimeSeconds`, `preRebootBootId`, `preRebootUptimeSeconds`, `diagnosticAction`, `retryOf`, `command`, `output`, `exitCode`, `resultSummary`, `errorCode`, `errorMessage`, `previewMetadata`, `wifiSsid`, `wifiPassword` (plaintext until terminal `succeeded`/`failed`), `wifiPriority`, `wifiNetworks`, `wifiConnectedSsid`, `cleanupSummary`, `updatedAt` (`display-schema:2908-2952`) | Parent `/displays/{displayId}`; watched via `onSnapshot` by Pi player (`operationsAgent.ts:109`) and web UI | Admin SDK (`deviceOperations.ts`) |
| `/displayAssignments/{displayId}__{uid}` | `${displayId}__${uid}` | `displayId`, `uid`, `departmentId`, `assignedBy`, `assignedAt` (`display-schema:317-324`) | `displayId` -> `/displays`, `uid` -> `/users`, `departmentId` -> `/departments` | Admin SDK (`fleetAdmin.ts:687,719`, `displayModel.ts:225,268`, `rolloutAdmin.ts:822,850`) |
| `/displaySecrets/{displayId}` | `displayId` (1:1) | `displayId`, `activeDeviceUid` (`dvc_<hex>`), `credentialVerifier` (HMAC-SHA256), `credentialGeneration`, `pairingCodeVerifier`, `pairingCodeExpiresAt`, `enrolledAt` (`fleetAdmin.ts:363-370,795-805`) | 1:1 `/displays`; `pairingCodeVerifier` -> `/pairingCodes` (denied to all clients) | Admin SDK (`fleetAdmin.ts`, `rolloutAdmin.ts:529,1309`) |
| `/pairingCodes/{verifier}` | HMAC-SHA256 of code | `displayId`, `expiresAt`, `consumedAt`, `createdBy`, `createdAt` (`fleetAdmin.ts:626-632,794`) | `displayId` -> `/displays` (denied to all clients) | Admin SDK (`fleetAdmin.ts:499,551,625-626,794`) |
| `/rateLimits/{key}` | 40-char SHA-256 of `scope:value` | `windowStart`, `count`, `expiresAt` (`credentials.ts:97-102`) | Internal rate limiter for pairing, device sign-in, op requests (denied to all clients) | Admin SDK (`credentials.ts:75,88`) |
| `/plannedInstallations/{id}` | Auto-ID | `id`, `installationRef` (unique), `name`, `siteId`, `locationDescription`, `departmentId`, `orientation`, `configuredResolution`, `groupIds[]`, `installationOwner`, `installationWave`, `commissioningStatus`, `commissioningDate`, `notes`, `blockers[]`, `displayId`, `createdAt`, `updatedAt`, `createdBy` (`display-schema:2492-2519`) | `siteId` -> `/sites`, `departmentId` -> `/departments`, `displayId` -> `/displays` | Admin SDK (`rolloutAdmin.ts:575,1195,1250,1340`) |
| `/commissioning/{displayId}` | `displayId` (1:1) | `displayId`, `status`, `checklist` (12 items), `commissionedAt`, `commissionedBy`, `notes`, `blockers[]`, `installationOwner`, `updatedAt` (`display-schema:2354-2365`) | 1:1 `/displays` (no explicit rule; denied by catch-all) | Admin SDK (`rolloutAdmin.ts:540,916,1058,1113,1320`) |
| `/assets/{assetId}` | UUID | `id`, `title`, `description`, `tags[]`, `fileName`, `mediaType`, `mimeType`, `fileSizeBytes`, `checksumSha256`, `dimensions`, `durationSeconds`, `videoCodec`, `audioCodec`, `departmentId`, `ownerDepartmentId`, `ownerProjectId`, `projectId?`, `ownerId`, `uploaderDisplayName`, `storagePath`, `stagingPath?`, `thumbnailPath`, `status` (`awaiting_upload \| validating \| ready \| failed \| archived`), `failureReason`, `intentExpiresAt`, `kind` (`displayable \| reference`), `visibility` (`project \| department \| shared \| global`), `sharedWith[]`, `accessScopes[]`, `globalApprovalState` (`none \| pending \| approved \| rejected`), `createdAt`, `updatedAt`, `validatedAt`, `archivedAt` (`display-schema:383-427`) | `departmentId`/`ownerDepartmentId` -> `/departments`, `ownerProjectId` -> `/projects` *(mismatch: `initiateMediaUpload` writes `ownerProjectId`, not `projectId`, while `listMediaAssets:1077` & `setMediaArchivedStatus:991` read `projectId`)* | Admin SDK (`mediaAdmin.ts`, `projectsAdmin.ts:827`, `publishingAdmin.ts:1522,1529`); broken client write attempt at `AssetsPage.tsx:487` |
| `/asset_folders/{folderId}` | `folder_{Date.now()}` | `id`, `name`, `createdBy`, `createdAt`, `departmentId?` (`AssetsPage.tsx:52-58`, **not** in `display-schema`) | Linked to assets via `tags` entry `folder:{folderId}` | **Web Client SDK ONLY** (`AssetsPage.tsx:344,380`) |
| `/designs/{designId}` | `des-{ts}-{hex}` | `id`, `title`, `description`, `orientation`, `dimensions`, `departmentId`, `projectId?`, `ownerId`, `status` (`draft \| archived`), `revision`, `slideCount`, `referencedAssetIds[]`, `thumbnailSvg?`, `schemaVersion`, `document` (`slides[]` incl. `renderedImageUrl`, `renderedAssetId`), `createdAt`, `updatedAt` (`display-schema:1021-1043`) | `departmentId` -> `/departments`, `projectId` -> `/projects`, `referencedAssetIds[]` -> `/assets` | Admin SDK (`designAdmin.ts`) |
| `/designRevisions/{revId}` | Auto-ID | Immutable snapshot of `/designs/{id}` + `designId`, `revisionNumber`, `assetManifest[]`, `requiredFonts[]`, `contentHash` (SHA-256), `createdAt`, `createdBy` (`display-schema:1385-1404`) | `designId` -> `/designs`; referenced by `playlistRevisions` | Admin SDK (`publishingAdmin.ts:355,892`) |
| `/templates/{templateId}` | `tpl-{ts}-{hex}` or fixed starter ID | `id`, `title`, `description`, `category`, `scope` (`global \| department`), `departmentId`, `orientation`, `dimensions`, `schemaVersion`, `status` (`active \| archived`), `document`, `thumbnailSvg?`, `createdBy`, `createdAt`, `updatedAt` (`display-schema:1048-1064`) | `departmentId` -> `/departments` (if dept-scoped) | Admin SDK (`designAdmin.ts:881,1016,2393,2396`) |
| `/playlists/{playlistId}` | Auto-ID | `id`, `title`, `description`, `departmentId`, `projectId?`, `orientation`, `items[]`, `totalDurationSeconds`, `isArchived`, `ownerId`, `ownerDisplayName`, `revision`, `createdAt`, `updatedAt` (`display-schema:1417-1432`) | `departmentId` -> `/departments`, `projectId` -> `/projects`, `items[].designId` -> `/designs` | Admin SDK (`publishingAdmin.ts:550,637,742`) |
| `/playlistRevisions/{revId}` | Auto-ID | Immutable snapshot of `/playlists/{id}` + `playlistId`, `revisionNumber`, `items[]` (with `designRevisionId`), `referencedAssetIds[]`, `assetManifest[]`, `requiredFonts[]`, `contentHash`, `createdAt`, `createdBy` (`display-schema:1444-1460`) | `playlistId` -> `/playlists`, `items[].designRevisionId` -> `/designRevisions` | Admin SDK (`publishingAdmin.ts:827`) |
| `/schedules/{scheduleId}` | Auto-ID | `id`, `title`, `departmentId`, `projectId?`, `playlistRevisionId`, `playlistTitle`, `approvalId`, `targetDisplayIds[]`, `targetDisplayNames?`, `orientation`, `scheduleRule` (`timezone: 'Asia/Kolkata'`, `priority: 1..10`, `overrideExpiresAt`), `fallbackConfig`, `status` (`draft \| awaiting_approval \| approved \| active \| withdrawn \| superseded \| expired`), `publishedPublicationId?`, `ownerId`, `ownerDisplayName`, `createdAt`, `updatedAt` (`display-schema:1540-1561`) | `departmentId`, `projectId`, `playlistRevisionId`, `approvalId`, `targetDisplayIds[]`, `publishedPublicationId` | Admin SDK (`publishingAdmin.ts`) |
| `/approvals/{approvalId}` | Auto-ID | **Polymorphic:** (1) Schedule approval (`playlistRevisionId`, `playlistTitle`, `departmentId`, `targetDisplayIds[]`, `scheduleRule`, `priority`, `status`: `draft \| pending_review \| approved \| rejected \| withdrawn \| superseded`, `submittedBy`, `submittedByName`, `decision`, `rejectionReason`, `history[]`, `scheduleId?` — `display-schema:1507-1529`); (2) Asset global-visibility approval (`type: 'asset_global_visibility'`, `assetId`, `assetTitle`, `projectId`, `departmentId`, `requesterUid`, `requesterEmail`, `requesterDisplayName`, `status: 'pending_review'` — `mediaAdmin.ts:454-476`) | `scheduleId` -> `/schedules` OR `assetId` -> `/assets`; `departmentId` -> `/departments` | Admin SDK (`publishingAdmin.ts:1185,1386,1495,1608`, `mediaAdmin.ts:454`) |
| `/publications/{pubId}` | Auto-ID | `id`, `manifestVersion: '1.0'`, `displayId` (primary `displayIds[0]`), `displayName`, `scheduleId`, `playlistRevisionId`, `departmentId`, `orientation`, `storagePath`, `manifestChecksumSha256`, `status`, `idempotencyKey`, `generatedAt`, `expiresAt`, `timezone: 'Asia/Kolkata'`, `createdAt`, `updatedAt` (`display-schema:1570-1589`). *(Note: `targetedDisplayIds` is read at `rolloutAdmin.ts:1381` but never written by `preparePublication`.)* | `displayId` -> `/displays`, `scheduleId` -> `/schedules`, `playlistRevisionId` -> `/playlistRevisions` | Admin SDK (`publishingAdmin.ts:1933`) |
| `/auditEvents/{eventId}` | Auto-ID or `audit-{ts}-{hex}` | `actorId`, `action`, `targetId`, `targetType`, `previousState`, `newState`, `metadata` (or `details` in `mediaAdmin.ts:216`), `timestamp` (mixed `serverTimestamp()` vs ISO string) (`display-schema:474-484`) | Append-only audit log | Admin SDK across all function modules |
| `/systemMetadata/counts` *(Global Singleton)* | Literal `'counts'` | `activeAdminCount`, `totalUserCount`, `activeDepartmentCount` (schema only, never updated), `updatedAt` (`display-schema:500-505`, `index.ts:297-355,489-570,692-725`) | Enforces deployment-wide Last-Admin invariant | Admin SDK (`index.ts:297,489,692`) |

### 2.2 Firestore Indexes (`firestore.indexes.json`)
`firestore.indexes.json:1-352` defines **42 composite indexes** (all `queryScope: "COLLECTION"`, **zero** `fieldOverrides`, and **zero** tenant/org fields):
- **`assets` (10):** `(departmentId, createdAt DESC)`, `(departmentId, mediaType, createdAt DESC)`, `(departmentId, status, createdAt DESC)`, `(status, createdAt DESC)`, `(mediaType, createdAt DESC)`, `(mediaType, status, createdAt DESC)`, `(status, intentExpiresAt ASC)`, `(projectId, createdAt DESC)`, `(accessScopes CONTAINS, createdAt DESC)`, `(departmentId, accessScopes CONTAINS, createdAt DESC)`.
- **`designs` (6):** `(departmentId, updatedAt DESC)`, `(departmentId, status, updatedAt DESC)`, `(departmentId, orientation, updatedAt DESC)`, `(status, updatedAt DESC)`, `(orientation, updatedAt DESC)`, `(projectId, updatedAt DESC)`.
- **`templates` (7):** `(status, updatedAt DESC)`, `(category, updatedAt DESC)`, `(orientation, updatedAt DESC)`, `(status, category, updatedAt DESC)`, `(status, orientation, updatedAt DESC)`, `(scope, updatedAt DESC)`, `(departmentId, updatedAt DESC)`.
- **`playlists` (4):** `(departmentId, updatedAt DESC)`, `(departmentId, orientation, updatedAt DESC)`, `(orientation, updatedAt DESC)`, `(projectId, updatedAt DESC)`.
- **`approvals` (3):** `(departmentId, createdAt DESC)`, `(departmentId, status, createdAt DESC)`, `(status, createdAt DESC)`.
- **`schedules` (4):** `(departmentId, updatedAt DESC)`, `(departmentId, status, updatedAt DESC)`, `(status, updatedAt DESC)`, `(projectId, updatedAt DESC)`.
- **`publications` (2):** `(displayId, createdAt DESC)`, `(departmentId, createdAt DESC)`.
- **`designRevisions` (2):** `(designId, createdAt DESC)`, `(departmentId, createdAt DESC)`.
- **`playlistRevisions` (2):** `(playlistId, createdAt DESC)`, `(departmentId, createdAt DESC)`.
- **`projects` (2):** `(departmentId, updatedAt DESC)`, `(status, updatedAt DESC)`.
- **Unindexed queries noted in code:** `collectionGroup('members').where('uid', '==', uid)` (`index.ts:199` has no `COLLECTION_GROUP` override in `firestore.indexes.json`), `users(departmentId, role, status)` (`index.ts:305`), `publications(idempotencyKey, scheduleId)` (`publishingAdmin.ts:1734`), `assets(ownerProjectId, status != 'archived')` (`projectsAdmin.ts:481`), `schedules(projectId, status)` (`projectsAdmin.ts:383`), `displays(orientation, lifecycle, departmentId)` (`CreateScheduleModal.tsx:193`).

---

## 3. Auth and Roles

### 3.1 How Login Works
- Public self-signup is disabled (`apps/web/src/pages/LoginPage.tsx:177-183`).
- Users authenticate with email/password via Firebase Client Auth (`signInWithEmailAndPassword` in `apps/web/src/contexts/AuthContext.tsx:129-167`).
- On `onAuthStateChanged`, `AuthContext.tsx:50-95` (`fetchUserProfile`) reads Firestore `/users/{uid}` (with a fallback query on `/users` by lowercased `email`, lines `61-69`), then reads `/departments/{departmentId}`.
- If no active Firestore profile exists (`status !== 'active'`), `ProtectedRoute.tsx:49-52` redirects to `/access-denied`.

### 3.2 Where Roles Are Stored & How They Sync
- **Authoritative store:** Firestore `/users/{uid}` (`role`, `departmentId`, `status`, `canDirectPublish`).
- **Mirrored in Firebase Auth custom claims:** Set by Admin SDK via `setCustomUserClaims`:
  - Human users (`index.ts:391-395,624-628,745-749`): `{ role, departmentId, active }`.
  - Direct publish toggle (`publishingAdmin.ts:2059-2062`): merges `canDirectPublish` into existing claims. *(Note: subsequent `updateUser` or `setUserActiveStatus` calls overwrite claims with only `{ role, departmentId, active }`, dropping `canDirectPublish` from token claims.)*
  - Device principals (`fleetAdmin.ts:838-842,899-903`): `{ role: 'device', displayId, principal: 'device' }`.
- **Token refresh:** Backend calls `admin.auth().revokeRefreshTokens(uid)` on role/dept change or deactivation (`index.ts:378,602,632,737`). Frontend **never** calls `getIdToken(true)` (`AuthContext.tsx:98-105` only re-reads Firestore).
- **Important inconsistency in `getAuthenticatedCaller`:** `common.ts:45-71` (used by `projectsAdmin`, `fleetAdmin`, `deviceOperations`, `rolloutAdmin`) rejects device principals and rejects `department_head` callers whose department is `inactive`; local copies in `index.ts:57-73`, `mediaAdmin.ts:136-152`, `designAdmin.ts:62-78`, and `publishingAdmin.ts:103-119` do **not** check `isDevicePrincipal` or inactive department status.

### 3.3 Exact Role Enums in Code
- **Organization roles (`packages/display-schema/src/index.ts:32`):**
  `UserRole = 'admin' | 'department_head' | 'creator' | 'viewer'`
  *(There is **no** `'department_member'` enum value; `'creator'` and `'viewer'` are labeled `"Department Member"` in `Header.tsx:86` and `"Department Member (Contributor/Viewer)"` in `emailService.ts:235-236`.)*
- **Project roles (`packages/display-schema/src/index.ts:3258`):**
  `ProjectMemberRole = 'lead' | 'member' | 'viewer'` (`PROJECT_ROLE_LEVELS`: `lead: 3`, `member: 2`, `viewer: 1` at `projectsAdmin.ts:135-139`; UI labels: `lead` = **"Publisher"**, `member` = **"Contributor"**, `viewer` = **"Viewer"**).
- **Project role resolution (`projectsAdmin.ts:147-197`, `assertProjectRole`):** Org `admin` gets implicit `'lead'` everywhere; org `department_head` gets implicit `'lead'` inside own department's projects; `'creator'` and `'viewer'` must match `project.departmentId` and hold a `/projects/{projectId}/members/{uid}` doc with sufficient level. Note: `validateProjectRoleCeiling` (`projectsAdmin.ts:95-98`) is an **empty no-op**, so an org `viewer` can be assigned project `lead`.

### 3.4 Permission Enforcement Matrix — Frontend Routes & Pages

| Route / Page | File | Frontend Check | Direct Firestore/Storage Used | Enforcement Layer & Flags |
| :--- | :--- | :--- | :--- | :--- |
| `/login`, `/forgot-password`, `/access-denied` | `App.tsx:43-45` | Public | `requestPasswordReset` (public) | Public |
| `/` (`DashboardPage`) | `App.tsx:67`, `DashboardPage.tsx` | Any active user | **Direct unscoped `getDocs` on `displays` (`:62`) & `designs` (`:84`)**; callables `listMediaAssets/Designs/Approvals/Schedules` | **FLAG (Frontend-only / Broken):** Links to `/content`, `/approvals`, `/schedules` shown to all roles; mislabels `creator`/`viewer` as `"Department Head"` (`:162`); `designs` direct read denied by rules for `creator`/`viewer`. |
| `/displays` (`DisplaysPage`) | `App.tsx:68`, `DisplaysPage.tsx` | Any active user; `canManageHardware = isAdmin \|\| isHead` (`:112`); Admin-only register/pair/unpair/bulk/assign | Direct `onSnapshot` on `displays`, `schedules`, `operations`; `getDocs` on `sites`, `departments` | **FLAG (Frontend-only):** `DeviceMaintenanceModal.tsx:683-764` disables Reboot/AP/Clear-WiFi/Unpair for `!isAdmin` on Tab 1, **but Tab 2 Terminal (`EXEC_COMMAND`, `:524-534,906-1107`) is NOT hidden from HOD** (backend `requestDisplayOperation:515` blocks `EXEC_COMMAND` for non-admins, so backend catches it). `DisplayDetailsDrawer.tsx:660-668` exposes `"Run Safe Cache Cleanup"` to ALL roles including viewers (backend blocks non-HOD/non-admin). `DeviceMaintenanceModal.tsx:303` calls direct `resetEnrollment` instead of confirmed `UNPAIR`. |
| `/projects` (`ProjectsPage`) | `App.tsx:69`, `ProjectsPage.tsx` | Any active user; Create button gated by `ALLOWED_PROJECT_CREATOR_ROLES` (`admin`, `department_head`, `:58`) | Direct `getDocs(collection(db, 'departments'))` (`:64`); `listProjects` callable | Backend (`createProject`) + Frontend |
| `/projects/:projectId` (`ProjectDetailPage`) | `App.tsx:70`, `ProjectDetailPage.tsx` | Any active user; derives `isProjectLead`/`isContributor`/`isViewer` (`:106-124`) | Direct `getDoc` on `projects/{id}` (`:136`), `departments/{id}` (`:150`), and `getDocs` on `users` (`:183-188`) | **FLAG (Frontend-only gaps):** `MediaLibraryView.tsx:654` passes `isReadOnly` instead of `isItemReadOnly` to `MediaDetailModal` (lets Contributors/Publishers edit other projects' assets in same dept; `updateMediaMetadata` has no project role check on backend!). `DesignsView.tsx:322,442` lets Viewers click title to open `/content/editor/:id`. `CreateScheduleModal.tsx:587` checks `assignedUserIds` (blocking Publishers/Contributors from selecting displays!). `SchedulesListView.tsx:503,558` exposes Publish/Withdraw buttons to Contributors. |
| `/content/editor/:designId` (`DesignEditorPage`) | `App.tsx:48-55`, `DesignEditorPage.tsx` | Any active user (no `allowedRoles`); derives `isReadOnlyViewer` (`:148-164`) | Direct Storage `uploadBytes` (`slideRasterizer.ts:363`) | **FLAG (Frontend-only gaps):** `isReadOnlyViewer` stays `false` if design lacks `projectId` or user not in member list; `EditorHeader.tsx:184-196` Orientation button NOT gated (AND backend `convertDesignOrientation` has NO project role check!); `Ctrl+S` (`:370-373`) bypasses `isReadOnlyViewer` and uploads to Storage `renders/`. |
| `/content` (`ContentPage`) | `App.tsx:72-79`, `ContentPage.tsx` | `<ProtectedRoute allowedRoles={['admin', 'department_head']}>` | Direct `getDocs(collection(db, 'departments'))` (Admin, `:42`) | **FLAG (Frontend-only route block):** `creator`/`viewer` blocked only in frontend router; underlying `listDesigns`/`listPlaylists`/`listTemplates` callables allow `creator`/`viewer`. |
| `/assets` (`AssetsPage`) | `App.tsx:81-88`, `AssetsPage.tsx` | `<ProtectedRoute allowedRoles={['admin', 'department_head']}>` | Direct `onSnapshot` on `asset_folders` (`:129`), `getDocs` on `departments` (`:150`), **direct `setDoc`/`deleteDoc` on `asset_folders` (`:344,380`)**, broken `updateDoc` on `assets` (`:487`) | **FLAG (Frontend-only / Rules gap):** `asset_folders` write rule (`firestore.rules:230-233`) has NO department check — HOD can overwrite/delete other departments' or global custom folders. |
| `/schedules` (`SchedulesPage`) | `App.tsx:90-97`, `SchedulesPage.tsx` | `<ProtectedRoute allowedRoles={['admin', 'department_head']}>` | `CreateScheduleModal.tsx:192` direct `getDocs` on `displays` | **FLAG:** `SchedulesPage.tsx:5` omits `canPublish` prop, so HOD without `canDirectPublish` cannot direct-publish on `/schedules` even though `ProjectDetailPage` & backend `preparePublication` allow HOD to direct-publish! |
| `/approvals` (`ApprovalsPage`) | `App.tsx:99-106`, `ApprovalsView.tsx`, `ApprovalReviewModal.tsx` | `<ProtectedRoute allowedRoles={['admin', 'department_head']}>`; Approve/Reject buttons `isAdmin` ONLY | None (uses `listApprovals`, `reviewApproval`, `withdrawApproval`) | Backend (`reviewApproval` = `assertAdminCaller`) + Frontend. **FLAG:** HOD sees `"Withdraw"` on ALL pending items in their dept (`ApprovalsView.tsx:356`), not only own submissions. |
| `/users` (`UsersPage`) | `App.tsx:109-116`, `UsersPage.tsx` | `<ProtectedRoute requiredRole="admin">` (Admin ONLY) | Direct `onSnapshot` on `users` (`:108`) & `departments` (`:126`) | Backend (`assertAdminCaller`) + Frontend + Rules (`users` admin read). |
| `/settings` (`SettingsPage`) | `App.tsx:118`, `SettingsPage.tsx` | Any active user; Departments tab `isAdmin` only | Direct `onSnapshot` on `departments` (Admin, `:79`) | Backend (`create/update/setDepartmentStatus` = `assertAdminCaller`) + Frontend. |
| `/dev/diagnostics` (`DiagnosticsPage`) | `App.tsx:121`, `DiagnosticsPage.tsx` | Mounted only when `import.meta.env.DEV`; **no role guard** | None (`healthCheck`, `sendTestEmail`) | **FLAG (Frontend-only dev guard):** Any active user in dev mode can open route; `sendTestEmail` enforced Admin-only in backend (`index.ts:1190`). |

### 3.5 Permission Enforcement — Backend Cloud Functions Summary (110 Defined, 109 Exported)
- **Public / Unauthenticated (5):** `healthCheck`, `apiHealth`, `requestPasswordReset` (`index.ts`), `redeemPairingCode`, `deviceSignIn` (`fleetAdmin.ts`, HMAC + rate-limited).
- **Admin-Only (`assertAdminCaller`) (40):**
  - `index.ts`: `provisionUser`, `updateUser`, `setUserActiveStatus`, `triggerPasswordReset`, `createDepartment`, `updateDepartment`, `setDepartmentStatus`, `sendTestEmail`.
  - `mediaAdmin.ts`: `cleanupExpiredUploads`.
  - `designAdmin.ts`: `seedStarterTemplates` (plus `createTemplate` when `scope === 'global'`).
  - `publishingAdmin.ts`: `reviewApproval`, `setUserDirectPublishPermission`.
  - `fleetAdmin.ts`: `createSite`, `updateSite`, `setSiteStatus` *(unexported)*, `createDisplayGroup`, `updateDisplayGroup`, `setDisplayGroupStatus`, `registerDisplay`, `updateDisplay`, `setDisplayLifecycle`, `resetEnrollment`, `generateDisplayPairingCode`, `assignDisplayUser`, `unassignDisplayUser`, `listUserAssignments`.
  - `rolloutAdmin.ts`: `preflightBulkDisplayImport`, `executeBulkDisplayImport`, `preflightBulkAssignDisplays`, `executeBulkAssignDisplays`, `updateCommissioningCheck`, `finalizeCommissioning`, `listPlannedInstallations`, `createPlannedInstallation`, `updatePlannedInstallation`, `convertPlannedToRegistered`.
  - `deviceOperations.ts`: `requestDisplayOperation` for `REBOOT`, `RESTART_PLAYER`, `EXEC_COMMAND`, `UNPAIR`.
- **Admin or Department Head (`role in ['admin', 'department_head']`) (7):**
  - `projectsAdmin.ts`: `createProject`, `archiveProject` (same dept).
  - `deviceOperations.ts`: `requestDisplayOperation` (for `SYNC_NOW`, `REFRESH_RENDERER`, `CAPTURE_PREVIEW`, `SAFE_CLEANUP_CACHE`, `RUN_DIAGNOSTICS`, `SCAN_WIFI`, `CONNECT_WIFI`), `discardDisplayPreview`, `cancelDisplayOperation`, `retryDisplayOperation` (**gap:** `retryDisplayOperation:1646` omits `assertAdminCaller` when retrying failed `REBOOT`/`RESTART_PLAYER`/`EXEC_COMMAND`!).
- **Project-Role Gated (`assertProjectRole` / `assertProjectManageAccess`) (14):**
  - `projectsAdmin.ts`: `updateProject`, `addProjectMember`, `removeProjectMember`, `updateProjectMemberRole` (Admin, same-dept HOD, or project `lead`); `listProjectMembers` (**bug at `:728`:** allows any user from any dept to list members of another dept's General project).
  - `mediaAdmin.ts`: `initiateMediaUpload` (`member`, **bypassed if `projectId` omitted -> General**); `setMediaArchivedStatus` (`lead`, **bug at `:991`:** reads `asset.projectId` instead of `ownerProjectId`, blocking non-HOD Publishers).
  - `designAdmin.ts`: `createDesign` (`member`, **bypassed if `projectId` omitted**), `updateDesign` (`member`), `duplicateDesign` (`member`), `setDesignArchivedStatus` (`lead`).
  - `publishingAdmin.ts`: `createPlaylist` (`member`, **bypassed if `projectId` omitted**), `updatePlaylist` (`member`), `getPlaylist` (**bug at `:668`:** requires `lead` just to read!), `setPlaylistArchivedStatus` (`lead`), `createSchedule` (`member`, **bypassed if `projectId` omitted**), `updateSchedule` (`member`), `preparePublication` (direct publish requires Admin, `canDirectPublish`, or `lead`; else `approved`).
- **Department-Scoped Only (NO Project-Role or Viewer Restriction!) (21):**
  - `mediaAdmin.ts`: `finalizeMediaUpload`, `getMediaPreviewUrl` *(blocks cross-dept even for `shared`/`global`!)*, `updateMediaMetadata` *(viewers can edit!)*, `listMediaAssets` *(**bug at `:1078`:** `scope: 'all'` lets any non-admin list all assets across all depts!)*.
  - `designAdmin.ts`: `getDesign`, `listDesigns` *(**bug at `:583`:** passing `projectId` skips dept/member check)*, `convertDesignOrientation` *(viewers can mutate!)*, `listTemplates`, `createTemplate` *(dept templates unguarded for viewers & arbitrary `departmentId` at `:841`)*, `instantiateTemplate` *(no `projectId` or role check)*, `setTemplateArchivedStatus`.
  - `publishingAdmin.ts`: `createDesignRevision`, `listDesignRevisions` *(**bug at `:404`:** only filters `department_head`, letting `creator`/`viewer` read cross-dept)*, `getDesignRevision`, `listPlaylists` *(same `projectId` bypass)*, `createPlaylistRevision`, `getPlaylistRevision`, `getSchedule`, `listSchedules` *(same `projectId` bypass)*, `setScheduleStatus` *(no role/transition guard!)*, `submitForApproval`, `withdrawApproval`, `listApprovals` *(same `creator`/`viewer` cross-dept bypass at `:1641`)*, `getApproval`, `rollbackPublication`, `evaluateSchedulePreview`.
  - `fleetAdmin.ts`: `listDisplays` *(**bug at `:1271`:** only filters `department_head`, letting `creator`/`viewer` read all depts)*, `getDisplay`.
  - `rolloutAdmin.ts`: `getCommissioningChecklist`, `getPublicationRolloutProgress`, `retryPublicationTarget` *(any same-dept role including `viewer` can retry)*.
  - `deviceOperations.ts`: `listDisplayOperations`, `getDisplayPreviewUrl`.
  - `projectsAdmin.ts`: `listProjects`, `moveAssetProject` *(Admin for cross-dept; Admin/HOD/asset `ownerId` for same-dept)*.
- **Device-Authenticated (`activeDeviceUid === auth.uid`) (9):**
  - `fleetAdmin.ts`: `getDevicePublication`, `getDevicePublicationManifest`, `reportDeviceDelivery` *(missing `lifecycle === 'active'` check)*, `reportDeviceHeartbeat`.
  - `deviceOperations.ts`: `claimDeviceOperation`, `renewOperationLease`, `reportDeviceOperation`, `uploadDevicePreview`, `reportDeviceShutdown`.
- **Scheduled / Internal (1):** `expireStaleOperationsScheduled` (`deviceOperations.ts:1757`).

### 3.6 Firestore & Storage Rules Enforcement Gaps
- **Firestore Rules (`firestore.rules:10-250`):**
  - `isAdmin()` / `isDepartmentHead()` use `(claim) || (Firestore doc)`, so revoked/demoted users retain rule access until ID token expiry (~1h).
  - `/departments`, `/sites`, `/displayGroups`, and `/projects/{id}/members` are **readable by ANY authenticated principal (`isAuthenticated()`), including enrolled devices** (`:60,118,210,216`).
  - `/designs`, `/designRevisions`, `/playlists`, `/playlistRevisions`, `/approvals`, `/schedules`, `/publications`, `/displayAssignments`, `/plannedInstallations` only allow `isAdmin() || isDepartmentHead()` — `creator` and `viewer` cannot read them directly.
  - `/asset_folders` allows `create, update, delete` for any `isAdmin() || isDepartmentHead()` **with zero department scoping** (`:230-233`).
  - `/displays/{id}/operations` allows any same-department user to read plaintext `wifiPassword` while a `CONNECT_WIFI` op is active (`:189-196`, `deviceOperations.ts:727`).
- **Storage Rules (`storage.rules:9-84`):**
  - Claims-only helpers `isAdmin()` and `isDepartmentHead(deptId)` **completely exclude `creator` role** — **`creator` users (Project Publishers & Contributors) are blocked by Storage rules from uploading to `/staging/{departmentId}/...`** (`storage.rules:29`)!
  - `/renders/{departmentId}/{designId}/{fileName}` has `allow read: if true` (**world-public**) and permits **any authenticated user** (including viewers/devices) to write arbitrary files of unlimited size/type when `departmentId == 'global'` (`storage.rules:63-68`).

---

## 4. Business Flows (Step-by-Step)

### 4.1 Project Creation and Member Assignment
1. **Default General Project:** Automatically created via `ensureGeneralProject` (`projectsAdmin.ts:55-88`) with deterministic ID `proj_general_{departmentId}` (`isGeneral: true`) whenever a department is created (`index.ts:914`), a user is provisioned/updated (`index.ts:401,648`), or a legacy call omits `projectId`.
2. **Custom Project Creation:** Admin or Department Head clicks Create on `apps/web/src/pages/ProjectsPage.tsx:58,136` -> `api.createProject` (`api.ts:683`) -> `projectsAdmin.ts:203-286`: validates active department (HOD restricted to own `caller.departmentId`), writes `/projects/proj_{uuid}`, auto-enrolls creator as `role: 'lead'` in `/projects/{id}/members/{uid}`, writes `project.create` audit event.
3. **Member Assignment / Role Update / Removal:**
   - Inside `apps/web/src/pages/ProjectDetailPage.tsx` (Members tab, gated by `canManageProject`), clicking Add Member queries Firestore `/users` directly (`:183-188`), then calls `api.addProjectMember` (`projectsAdmin.ts:506-591`): verifies `assertProjectManageAccess` (Admin, same-dept HOD, or project `lead`), requires active target user in same department (or Admin), writes `/projects/{id}/members/{uid}`, logs audit, and dispatches Brevo `sendProjectMemberAddedEmail` (`emailService.ts:425-454`).
   - Role changes call `api.updateProjectMemberRole` (`projectsAdmin.ts:647-705`); removals call `api.removeProjectMember` (`projectsAdmin.ts:593-645`, blocking removal of a `department_head` from their own General project).
   - **Auto-sync on user changes (`index.ts:196-219`):** Changing a user's department deletes all project memberships from their old department via `collectionGroup('members')` and enrolls them in the new department's General project; deactivating a user deletes all their project memberships.

### 4.2 Asset Upload, Visibility Levels, Global-Asset Approval & Duplicate Detection
1. **Client Pre-validation (`apps/web/src/lib/mediaUpload.ts:43-192`):** Enforces `image/jpeg`, `image/png`, `video/mp4`; max 20 MB / 40 MP for images; max 200 MB / 600 s / 1920x1080 or 1080x1920 for videos.
2. **Initiate (`UploadMediaModal.tsx` / `AssetsPage.tsx` -> `api.initiateMediaUpload` -> `mediaAdmin.ts:229-495`):**
   - Resolves `targetDeptId` and `targetProjectId` (checks `assertProjectRole(..., 'member')` when `projectId` supplied; defaults to `proj_general_{deptId}` without role check if omitted).
   - Visibility enum (`display-schema:375`): `'project' | 'department' | 'shared' | 'global'`.
   - Computes `accessScopes[]` via `computeAccessScopes` (`mediaAdmin.ts:55-89`): always `proj:{ownerProjectId}`, plus `dept:{ownerDepartmentId}` (if `'department'`), `dept:{id}`/`proj:{id}` targets (if `'shared'`), or `'global'` (only when `globalApprovalState === 'approved'`).
   - Creates `/assets/{uuid}` in `status: 'awaiting_upload'` with `stagingPath: staging/{deptId}/{assetId}/{sanitized}` and 30-min `intentExpiresAt`.
3. **Direct Upload to Storage (`mediaUpload.ts:269-276`):** Resumable client upload to `staging/{deptId}/{assetId}/{sanitized}` (subject to `storage.rules:27-32`, which currently blocks `creator` role).
4. **Server Finalization (`api.finalizeMediaUpload` -> `mediaAdmin.ts:501-826`, 1 GiB RAM, 120s timeout):**
   - Downloads staging file to `os.tmpdir()`, computes SHA-256 (`:567`), verifies binary magic bytes (`:175-200`).
   - Images validated via `sharp` (`<= 40 MP`) + 400x400 WebP thumbnail generated (`:582-615`).
   - Videos probed via `ffprobe` (strictly requires `h264`, optional `aac`, `<= 600s`, `<= 1920x1080` or `1080x1920`; **no transcoding**) + WebP poster frame extracted via `ffmpeg` (`:616-710`).
   - Promotes files to `media/{deptId}/{assetId}/original.{ext}` and `thumbnails/{deptId}/{assetId}/thumb.webp`, deletes staging object, sets Firestore `status: 'ready'`.
5. **Global-Asset Approval Flow:**
   - Only triggered during `initiateMediaUpload` when `visibility === 'global'` (`mediaAdmin.ts:318-332,453-477`):
     - If caller is `admin`: sets `visibility: 'global'` and `globalApprovalState: 'approved'` immediately *(bug at `mediaAdmin.ts:402`: passes `'none'` instead of `globalApprovalState` to `computeAccessScopes`, omitting `'global'` from `accessScopes`!)*.
     - If non-admin: forces `visibility: 'project'`, `globalApprovalState: 'pending'`, and creates `/approvals/{id}` with `type: 'asset_global_visibility'`, `status: 'pending_review'` (no submission email sent).
   - Reviewed exclusively by **Admin** via `reviewApproval` (`publishingAdmin.ts:1442-1571`): on `'approved'`, updates `/assets/{assetId}` to `visibility: 'global'`, `globalApprovalState: 'approved'`, adds `'global'` to `accessScopes`; on `'rejected'`, sets `globalApprovalState: 'rejected'`. Emails submitter via `sendApprovalDecisionEmail`.
6. **Duplicate Detection:** **NOT FOUND.** SHA-256 is stored on every asset (`checksumSha256`) solely for offline player verification; there is no duplicate check on upload.

### 4.3 Designs and Playlists
- **Designs (`apps/web/src/components/Designs/DesignsView.tsx`, `pages/DesignEditorPage.tsx`, `functions/src/designAdmin.ts`):**
  - Created via `createDesign` (`designAdmin.ts:178-307`) or instantiated from `/templates` via `instantiateTemplate` (`:898-984`).
  - Edited in `DesignEditorPage.tsx`, which rasterizes each slide to WebP (`slideRasterizer.ts:353-369` -> `renders/{dept}/{designId}/{slideId}.webp`), then calls `updateDesign` (`designAdmin.ts:344-436`) with optimistic concurrency (`expectedRevision`) and `canUseAsset` validation on every referenced asset (`designAdmin.ts:108-140`).
  - Orientation conversion via `convertDesignOrientation` (`designAdmin.ts:653-756`) scales element coordinates between `1920x1080` and `1080x1920`. Archiving via `setDesignArchivedStatus` (`:530-569`, requires `lead`).
  - Frozen immutable snapshots created in `/designRevisions` via `createDesignRevision` / `freezeDesignInternal` (`publishingAdmin.ts:277-390,851-916`) with SHA-256 `contentHash` and `assetManifest`.
- **Playlists (`apps/web/src/components/Playlists/PlaylistsView.tsx`, `functions/src/publishingAdmin.ts:454-934`):**
  - Ordered sequences of same-orientation designs (`createPlaylist`, `updatePlaylist` with optimistic `revision`, `setPlaylistArchivedStatus` requiring `lead`).
  - Freezing via `createPlaylistRevision` / `freezePlaylistRevisionInternal` (`publishingAdmin.ts:759-849`) automatically freezes every constituent design into `/designRevisions` and stores an immutable `/playlistRevisions/{id}` snapshot.
  - **No pessimistic edit locking** exists on designs or playlists.

### 4.4 Schedules, Approvals, Direct Publish & Reaching Digital Displays
1. **Draft Schedule (`CreateScheduleModal.tsx` -> `api.createSchedule` -> `publishingAdmin.ts:1007-1125`):**
   - Freezes playlist into a `playlistRevisionId`, validates `scheduleRule` (`Asia/Kolkata`, `priority` 1..10; blocks `priority >= 10` for `department_head`), validates targets via `validateAndResolveTargets` (`:940-1005`), writes `/schedules/{id}` with `status: 'draft'`.
   - Editing an `approved`/`active` schedule via `updateSchedule` (`:1176-1191`) by a user without direct publish resets `status: 'draft'` and marks prior approval `'superseded'`.
2. **Submit for Approval (`SchedulesListView.tsx` -> `api.submitForApproval` -> `publishingAdmin.ts:1330-1440`):**
   - Creates `/approvals/{id}` (`status: 'pending_review'`), updates schedule `status: 'awaiting_approval'`, emails all active `admin`s globally and same-dept `department_head`s via `sendApprovalSubmittedEmail`.
3. **Approve / Reject / Withdraw:**
   - **Approve / Reject (`ApprovalReviewModal.tsx` -> `api.reviewApproval` -> `publishingAdmin.ts:1442-1571`):** **Admin-only** (`assertAdminCaller`). Sets approval to `'approved'` or `'rejected'` (reason required), sets schedule to `'approved'` or `'draft'`, emails submitter via `sendApprovalDecisionEmail`.
   - **Withdraw (`ApprovalsView.tsx` -> `api.withdrawApproval` -> `publishingAdmin.ts:1573-1630`):** Sets pending approval and schedule to `'withdrawn'`.
4. **Direct Publish & Manifest Compilation (`SchedulesListView.tsx` -> `api.preparePublication` -> `publishingAdmin.ts:1696-1982`):**
   - Direct publish authorized if `caller.role === 'admin'`, `caller.canDirectPublish === true`, or `assertProjectRole(caller, schedule.projectId, 'lead')` (includes same-dept `department_head` and Project Publisher). Otherwise requires `schedule.status === 'approved'`.
   - Checks `idempotencyKey`, runs `detectScheduleConflicts` against `approved`/`active` schedules in the same department, auto-re-freezes latest playlist for direct publishers (`:1791-1802`), runs `canUseAsset` preflight on every asset (`:1830-1847`), compiles `DetailedPublicationManifest` (v1.0, `Asia/Kolkata`, SHA-256 integrity checksum), uploads `packages/{primaryDisplayId}/{pubId}/manifest.json` to GCS, writes `/publications/{pubId}`, sets schedule `status: 'active'`, and atomically batch-updates `desiredPublicationId` / `currentPublicationId` on every target `/displays/{dId}`.
5. **Reaching Digital Displays:**
   - Each Raspberry Pi polls `getDevicePublication` every 15s (`syncEngine.ts:278-337`, `fleetAdmin.ts:915-949`) -> detects new `desiredPublicationId` -> calls `getDevicePublicationManifest` (`fleetAdmin.ts:951-1030`) -> downloads & double-SHA-256-verifies assets -> atomically swaps `active.json` -> reports `'downloading' -> 'verifying' -> 'ready' -> 'active'` via `reportDeviceDelivery` (`fleetAdmin.ts:1032-1124`) -> local `renderer.js` hot-reloads within 3s.

### 4.5 The Approvals Page (`/approvals`)
- **Route Access:** `admin` and `department_head` only (`App.tsx:99-106`, `Sidebar.tsx:43`). Project roles cannot open `/approvals`.
- **Items Shown (`ApprovalsView.tsx:63-66,297-326`):** Returns all `/approvals` docs for Admin, or department-scoped for HOD — both **schedule submissions** and **`asset_global_visibility` requests**. *(Bug at `ApprovalsView.tsx:114-118`: search filter calls `.toLowerCase()` on `playlistTitle` and `submittedByName` without null checks, which can crash on asset global-visibility docs.)*
- **Who Can Approve What:**
  - **Admin:** Can approve or reject **both** schedule approvals and global-asset visibility approvals (`ApprovalsView.tsx:338`, `ApprovalReviewModal.tsx:341-359`, enforced by `assertAdminCaller` in `publishingAdmin.ts:1445`).
  - **Department Head:** **Cannot approve or reject anything** (neither frontend buttons nor backend permission exist). Can only view details and click `"Withdraw"` (`ApprovalsView.tsx:356`, shown for any pending item in their department).

### 4.6 User Invitation, Onboarding & Password Reset
- **Invitation / Provisioning (`UsersPage.tsx:152-208` -> `api.provisionUser` -> `index.ts:226-472`):** Admin-only. Creates Firebase Auth user (`emailVerified: true`, supplied temp password or random 24-byte secret), transactionally writes `/users/{uid}` and increments `/systemMetadata/counts`, enforces 1 active `department_head` per department (optional `replaceExistingHead` demotes prior head to `creator` + revokes their refresh tokens), sets custom claims `{ role, departmentId, active: true }`, auto-enrolls non-admins in `proj_general_{deptId}`, generates Firebase password setup link via `generatePasswordResetLink`, sends Brevo `sendUserWelcomeEmail`, and returns `setupLink` to the Admin UI.
- **Admin Password Reset (`UsersPage.tsx:381-420` -> `api.triggerPasswordReset` -> `index.ts:777-820`):** Admin-only; generates reset link, emails via Brevo `sendPasswordResetEmail`, returns `resetLink` to UI.
- **Self-Service Password Reset (`ForgotPasswordPage.tsx:22-42` -> `AuthContext.tsx:185-200` -> `api.requestPasswordReset` -> `index.ts:826-871`):** Public unauthenticated callable; generates Firebase reset link, sends Brevo `sendPasswordResetEmail`, catches all errors and returns generic non-enumerating success message. Frontend falls back to client SDK `sendPasswordResetEmail` if callable fails.

---

## 5. File Storage

### 5.1 Buckets
- Single default Firebase Cloud Storage bucket per Firebase project:
  - Web: `VITE_FIREBASE_STORAGE_BUCKET || '${projectId}.firebasestorage.app'` (`apps/web/src/lib/firebase.ts:60`).
  - Player: `FIREBASE_STORAGE_BUCKET || '${projectId}.firebasestorage.app'` (`player/src/agent/config.ts:154-157`).
  - Functions: `admin.storage().bucket()` (`mediaAdmin.ts:537`, `fleetAdmin.ts:982`, `deviceOperations.ts:1273`, `publishingAdmin.ts:1901`); emulator URL fallbacks default to `'demo-aura-dims.appspot.com'` (`mediaAdmin.ts:870`, `fleetAdmin.ts:995`, `deviceOperations.ts:1411`).

### 5.2 Path Structure, Download URLs, Limits, Thumbnails & Deletion

| Path Pattern | URL Generation | Size / Format Limits | Thumbnails & Deletion |
| :--- | :--- | :--- | :--- |
| `staging/{departmentId}/{assetId}/{sanitizedFileName}` | None (transient upload target) | Rules: `>0`, `<=200 MB`, `image/jpeg`, `image/png`, `video/mp4` (`storage.rules:30-32`). Server: images `<=20 MB`/`40 MP`, videos `<=200 MB`/`600s`/`H.264+AAC`/`<=1080p` (`mediaAdmin.ts:363-385,587-687`). | Deleted on finalize success (`mediaAdmin.ts:744`), on failure (`:811`), or by admin `cleanupExpiredUploads` after 30m TTL (`:1230`). |
| `media/{departmentId}/{assetId}/original.{ext}` | Web preview (`getMediaPreviewUrl`, `mediaAdmin.ts:880`): **15-min signed URL** (prod) / tokenless emulator URL. Device sync (`getDevicePublicationManifest`, `fleetAdmin.ts:1017-1023`): **1-hour signed URL** (prod) with fallback to `https://storage.googleapis.com/${bucket}/${path}` on error / emulator URL with download token. | Validated by `finalizeMediaUpload` (no transcoding). | **Never deleted** (soft-archive only in Firestore; `moveAssetProject` does not move the Storage object). |
| `thumbnails/{departmentId}/{assetId}/thumb.webp` | Same as `media/` via `getMediaPreviewUrl({ kind: 'thumbnail' })`. | Derived WebP `<=400px` (`sharp` q80 for images; `ffmpeg` frame at `00:00:01` for videos, `mediaAdmin.ts:610-615,689-709`). | **Never deleted.** |
| `renders/{departmentId}/{designId}/{slideId}.webp` | **Persistent `getDownloadURL` token URL** (`slideRasterizer.ts:368`) stored in `DesignSlide.renderedImageUrl` + **`allow read: if true`** (world-public!). | **None** in `storage.rules` (client writes WebP with `public, max-age=31536000`). | **Never deleted** (orphaned `.webp` files remain if slides/designs are deleted). |
| `previews/{displayId}/{operationId}.{ext}` | `getDisplayPreviewUrl` (`deviceOperations.ts:1427`): **15-min signed URL** (prod) / emulator token URL. | `1B..2 MB`, `image/jpeg` or `image/png` (`deviceOperations.ts:1217-1235`); 24h retention metadata. | Previous preview auto-deleted on new upload (`:1288-1295`); explicit deletion via `discardDisplayPreview` (`:1445-1481`). |
| `packages/{primaryDisplayId}/{publicationId}/manifest.json` | Not exposed by URL (read by Admin SDK in `getDevicePublicationManifest`, `fleetAdmin.ts:982-990`). | None enforced. | **Never deleted.** |

### 5.3 Storage Rules (`storage.rules:1-86`)
- Helpers (`storage.rules:9-24`) check **custom claims only** (`token.role == 'admin'`, `token.role == 'department_head' && token.departmentId == deptId`, `token.active == true`).
- `/staging/{departmentId}/{assetId}/{fileName}`: `create`/`read` for Admin or same-dept HOD only (blocks `creator`!), `update`/`delete` denied.
- `/media/{departmentId}/...` & `/thumbnails/{departmentId}/...`: `read` for Admin or same-dept HOD only; `write: if false`.
- `/renders/{departmentId}/{designId}/{fileName}`: **`read: if true`** (public!); `create, update` for Admin, same-dept HOD, or **any authenticated user if `departmentId == 'global'`** (`:64-68`); `delete` for Admin or same-dept HOD.
- `/previews/{displayId}/...` and `/{allPaths=**}` (incl. `packages/`): `read, write: if false` (Admin SDK only).

---

## 6. Devices and Pairing

### 6.1 Complete Pairing Flow
1. **Registration (`DisplaysPage.tsx` -> `registerDisplay`, `fleetAdmin.ts:329-383`):** Admin registers a digital display bound to an active `siteId`, `departmentId`, and `groupIds[]`. Creates `/displays/{id}` (`lifecycle: 'pending_enrollment'`) and `/displaySecrets/{id}` (`credentialGeneration: 0`).
2. **Code Generation (`generateDisplayPairingCode`, `fleetAdmin.ts:601-655`):** Admin-only, requires `lifecycle === 'pending_enrollment'`. Generates a 10-character CSPRNG code from a 31-character unambiguous alphabet (`credentials.ts:33-39`), computes HMAC-SHA256 `pairingCodeVerifier(code)` using `AURA_CREDENTIAL_PEPPER` (`credentials.ts:42-44`), stores `/pairingCodes/{verifier}` with TTL `pairingCodeTtlSeconds` (default 600s, `operational.ts:39`), and records `{ pairingCodeVerifier, pairingCodeExpiresAt }` on `/displaySecrets/{displayId}`. Plaintext code is returned once and never stored.
3. **Who Claims It & Entry Points on the Raspberry Pi:**
   - **Mobile Captive Portal (primary store-and-forward flow):** An unprovisioned Pi starts AP mode (`Aura-<Last4MAC>`, `wifiManager.ts:98-118,846-926`) and `CaptivePortalServer` on `0.0.0.0:80` (with `sysctl` unlock or fallback to `8080`, `captivePortal.ts:70-123`). Technician scans QR / joins AP, opens `http://10.42.0.1/setup`, and submits target Wi-Fi + pairing code to `POST /api/wifi/connect` (`captivePortal.ts:280-410`) or `POST /api/enrollment/pending` (`:441-541`). The player atomically saves `credentials/pending-enrollment.json` (mode `0600` + `fsync`, `pendingEnrollment.ts:196-213`), switches to client Wi-Fi, and `EnrollmentWorker` (`enrollmentWorker.ts:131-344`, 15s tick + backoff) calls `identity.pairWithCode()` once internet is verified.
   - **CLI Flag:** `--pair <CODE>` (`player/src/agent/index.ts:93-109`) writes `pending-enrollment.json` (`source: 'cli'`) and immediately kicks `EnrollmentWorker`.
   - **Direct API:** `POST /api/pair` on `localServer.ts:356-387` (used by `?debug=1` in `renderer.js:212`) and `captivePortal.ts:544-628`.
4. **Cloud Redemption (`redeemPairingCode`, `fleetAdmin.ts:746-856`):** Public unauthenticated callable (IP rate-limited: 10 failures / 300s). Computes HMAC verifier, verifies `/pairingCodes/{verifier}` exists, is unconsumed, and is unexpired. Generates a 32-byte base64url `deviceSecret` (`credentials.ts:46-48`) and `deviceUid = dvc_<16 random bytes hex>` (`credentials.ts:61-63`). Transactionally marks `pairingCodes/{verifier}.consumedAt`, writes `activeDeviceUid` + HMAC `credentialVerifier` + `credentialGeneration + 1` to `/displaySecrets/{displayId}`, sets `/displays/{displayId}` to `lifecycle: 'active'`, creates Firebase Auth user `deviceUid` with custom claims `{ role: 'device', displayId, principal: 'device' }`, and returns **`{ displayId, deviceSecret, customToken }`**.
5. **Local Storage (`identity.ts:59-63,148-168`):** Player atomically saves `{ displayId, deviceSecret, deviceUid, enrolledAt }` to `{dataDir}/credentials/device-credentials.json` (mode `0600` inside mode `0700` dir; `/data/app/aura-dims/credentials/device-credentials.json` on Aura Kiosk OS).

### 6.2 How a Raspberry Pi Authenticates
- **Initial / Reconnect Sign-In (`identity.ts:170-329`, `fleetAdmin.ts:858-913`):** Calls public callable `deviceSignIn({ displayId, deviceSecret })` (rate-limited per `displayId:clientIp`, 30 / 600s; constant-time HMAC comparison via `verifiersEqual`). Returns a fresh `{ customToken }` with `{ role: 'device', displayId, principal: 'device' }`.
- **Token Exchange & Renewal (`identity.ts:174-186`, `transport.ts:151-191,207-232`):** Calls Firebase Client Auth `signInWithCustomToken(auth, customToken)` (fallback: direct IdentityToolkit REST `accounts:signInWithCustomToken`), caches ID token for 50 minutes, and attaches `Authorization: Bearer {idToken}` to authenticated callables. On HTTP `401`/`UNAUTHENTICATED`, refreshes once via `getValidIdToken(true)` and retries.
- **Backend Verification:** Every device callable verifies `request.auth.uid === displaySecrets/{displayId}.activeDeviceUid` and `display.lifecycle === 'active'` (`deviceOperations.ts:127-160`, `fleetAdmin.ts:915-1263`; note `reportDeviceDelivery` at `fleetAdmin.ts:1032-1124` omits the `lifecycle === 'active'` check).

### 6.3 Fetching Schedules & Assets and Offline Playback
- **Sync Polling (`syncEngine.ts:278-337`, 15s interval):** Calls `getDevicePublication({ displayId })`. If `desiredPublicationId === null`, deletes local `active.json`; if new, invokes `synchronizePublication()`.
- **Manifest & Assets (`syncEngine.ts:354-840`, `fleetAdmin.ts:951-1030`):**
  1. Reports `'downloading'` via `reportDeviceDelivery`.
  2. Calls `getDevicePublicationManifest({ displayId, publicationId })` -> receives `DetailedPublicationManifest` + 1-hour signed `assetUrls`.
  3. Validates orientation/capability compatibility and bounds (`maxFileCount: 100`, `maxFileSizeBytes: 200 MB`, `maxPackageSizeBytes: 500 MB`, `minFreeDiskBytes: 50 MB`).
  4. Checks content-addressable `cache/{sha256}` (verifying size & recomputing SHA-256 on hit). Downloads misses to `.part` files via HTTPS allowlist (`transport.ts:96-146`), verifying exact size and streaming SHA-256, `fsync()`, then moving into `staging/{pubId}/assets/{assetId}` and `cache/{sha256}`. Automatically refreshes signed URLs once on `401`/`403`.
  5. Reports `'verifying'` and re-verifies SHA-256 of every staged asset from disk.
  6. Re-checks `getDevicePublication` to abort stale mid-download races; reports `'ready'`; atomically moves `staging/{pubId}` -> `versions/{pubId}`, saves previous active pointer to `previous.json`, atomically swaps `active.json`, runs `runSafeCacheCleanup()`, and reports `'active'`.
- **Local Loopback & Renderer (`localServer.ts`, `renderer.js`):**
  - Chromium loads `http://127.0.0.1:8090/` (loopback-only, strict `Host`/`Origin` validation + CSP, `localServer.ts:147-179`).
  - `renderer.js` polls `/api/status` every 3s, evaluates `scheduleRule` locally using the Pi's hardware clock in `Asia/Kolkata` (`renderer.js:688-736`), renders dual-buffered slides/videos with a 15s preparation watchdog and audio-then-muted video fallback, and shows `fallback.png` when no schedule window is active. *(Known bugs in `renderer.js`: overnight `daysOfWeek` checks post-midnight day at `:717-719`; `hour12: false` can emit `24:xx` at `:700`; `slide.renderedImageUrl` fallback at `:553` can reference a remote Storage URL.)*

### 6.4 Heartbeat & Telemetry
- **Intervals (`supervision.ts:215-245`):** Heartbeat every 30s (+ initial at 2s); graceful `reportDeviceShutdown` on `SIGINT`/`SIGTERM` (`index.ts:142-166`).
- **Telemetry Collected (`hardwareAdapter.ts`, `supervision.ts:490-557`):** `appVersion`, `rendererVersion`, `uptimeSeconds`, `bootId` (`/proc/sys/kernel/random/boot_id`), CPU temperature (`/sys/class/thermal/thermal_zone0/temp`), memory (`/proc/meminfo`), disk (`fs.statfsSync(config.dataDir)`), `capabilities`, delivery/publication IDs, `assetProgress`, `cacheInventory`, `playback`, `rendererHealth`, `lastError`.
- **Cloud Handling (`reportDeviceHeartbeat`, `fleetAdmin.ts:1126-1263`):** Updates `/displays/{displayId}` (`lastHeartbeatAt`, `reported`, delivery fields), reconciles `awaiting_reconnect` `REBOOT`/`RESTART_PLAYER` operations via `reconcileAndCountOperationsOnHeartbeat` (`deviceOperations.ts:339-482`), and returns `pendingOperationCount`.

### 6.5 Maintenance Actions (Reboot, Wi-Fi, Diagnostics, Previews)
- **Dispatch Mechanism:** Real-time Firestore `onSnapshot` listener on `/displays/{displayId}/operations` where `state == 'queued'` (`operationsAgent.ts:91-130`), backed by 1.5s polling + heartbeat count wake-up. Single-flight FIFO claiming (`claimDeviceOperation`) with 90s renewable leases (`renewOperationLease`) and local deduplication ledger (`operations-ledger.json`, 200 entries).
- **Actions (`operationsAgent.ts:514-1011`, `deviceOperations.ts:73-109`):**
  - `SYNC_NOW`, `REFRESH_RENDERER`, `SAFE_CLEANUP_CACHE`, `CAPTURE_PREVIEW` (Wayland `grim` or X11 `scrot`, <=2 MB uploaded via `uploadDevicePreview`), `RUN_DIAGNOSTICS` (8 allowlisted `execFile` commands).
  - `REBOOT` (Admin-only, `confirmed: true`): records `awaiting_reconnect` + `preRebootBootId`/`preRebootUptimeSeconds` before invoking `config.rebootHelperPath` or `sudo /usr/bin/systemctl reboot`; verified on next heartbeat when `bootId` changes or uptime drops.
  - `RESTART_PLAYER` (Admin-only): detached `sudo /usr/bin/systemctl restart aura-player`.
  - `SCAN_WIFI` & `CONNECT_WIFI`: via `WifiManager` (`nmcli` + persistent `credentials/wifi-profiles.json` + 30s internet probe + rollback to prior SSID on failure). Note `DeviceWifiModal.tsx:179-193` instead submits `EXEC_COMMAND` with `sudo nmcli dev wifi connect ... password "..."`.
  - `EXEC_COMMAND` (Admin-only on backend): runs arbitrary shell string via `child_process.exec(rawCmd, { shell: '/bin/bash' })` (`operationsAgent.ts:839-907`).
  - `UNPAIR` (Admin-only, `confirmed: true`, online-only, 45s TTL).

### 6.6 Device-to-Department Assignment
- Every digital display belongs to exactly one `departmentId` (`registerDisplay`, `updateDisplay`). Changing `departmentId` transactionally revokes incompatible `/displayAssignments/{displayId}__{uid}` entries (`displayModel.ts:209-241`).
- **Department Head assignment** is tracked in `/displayAssignments/{displayId}__{uid}` (`fleetAdmin.ts:661-739`, `rolloutAdmin.ts:783-879`).
- **State & Enforcement Drift Found:**
  - `rolloutAdmin.ts:821-833` (`executeBulkAssignDisplays`) writes **both** `/displayAssignments` and `/displays/{id}.assignedUserIds`, whereas `fleetAdmin.ts:687` (`assignDisplayUser`) writes **only** `/displayAssignments`.
  - `displayModel.ts:143-145` (`loadAuthorizedDisplay`) grants access to **any user whose `departmentId` matches `display.departmentId`** without requiring a `/displayAssignments` record (contradicting the comment at `displayModel.ts:127-130`).

### 6.7 What Happens on Unpair or Re-Pair
1. **Confirmed Online Remote `UNPAIR` (`DisplaysPage.tsx:545-603` -> `deviceOperations.ts:566-578,1190-1196` -> `operationsAgent.ts:969-996`):**
   - Cloud verifies digital display is `active` and `online`, queues `UNPAIR` (45s TTL).
   - Pi claims `UNPAIR`, calls `reportDeviceOperation(state: 'succeeded')` **first** to confirm receipt.
   - Cloud receives ACK and invokes `finalizeDisplayUnpair` (`fleetAdmin.ts:533-592`): clears `/displaySecrets`, increments `credentialGeneration`, resets `/displays/{id}` to `lifecycle: 'pending_enrollment'`, and revokes/disables Firebase Auth `deviceUid`.
   - Pi schedules `this.onUnpairRequested` after 400ms. **Bug found (`player/src/agent/index.ts:71-90`):** `index.ts` constructs `OperationsAgent` **without** passing `onUnpairRequested` into it, and `Supervisor` (`supervision.ts:75-86`) only attaches `onUnpairRequested` in the fallback branch when no `operationsAgent` is passed — so `onUnpairRequested` is `undefined` at runtime, and the Pi falls back to Path #2 below on the next 403 poll!
2. **Direct Cloud Reset (`DeviceMaintenanceModal.tsx:303` -> `resetEnrollment`, `fleetAdmin.ts:594-599`) & `403 Revoked` Auto-Reset (`transport.ts:270-280`, `identity.ts:118-132`, `supervision.ts:90-94,167-197`):**
   - `resetEnrollment` immediately runs `finalizeDisplayUnpair` without device confirmation.
   - On the next authenticated call or `deviceSignIn` returning `403` revocation (excluding `suspended`), `identity.markRevoked()` triggers `Supervisor.performLocalUnpair()`: detaches Firestore listener, deletes `device-credentials.json` & `pending-enrollment.json`, calls `syncEngine.clearActivePlayback()`, starts AP Mode + Captive Portal (port 80), and refreshes the renderer to the QR setup view.
3. **Local Captive Portal Unpair & Re-Pair (`captivePortal.ts:332-340,631-673`):**
   - `POST /api/unpair` wipes local credentials, pending enrollment, and active playback pointers (does **not** notify cloud or detach realtime listener).
   - Re-pairing via `POST /api/wifi/connect` clears old local credentials, saves new `pending-enrollment.json`, connects Wi-Fi, and redeems via `EnrollmentWorker`.

---

## 7. Email

- **Provider & Transport:** Brevo transactional HTTP REST API (`https://api.brevo.com/v3/smtp/email`) invoked via native `fetch` with a 10-second `AbortController` timeout in `functions/src/emailService.ts:34-105` (`sendBrevoEmail`).
- **Environment Variable Names (`functions/src/emailService.ts:36-41`, names only):**
  - `BREVO_API_KEY` — Brevo API key (required; if unset, logs warning and returns `{ success: false }` without throwing).
  - `BREVO_SENDER_EMAIL` — Sender address (hardcoded default fallback at `emailService.ts:38`).
  - `BREVO_SENDER_NAME` — Sender display name (hardcoded default fallback at `emailService.ts:39`).
- **Template Location:** All HTML templates are inline JavaScript template literals in `functions/src/emailService.ts`, wrapped in `wrapEmailTemplate(contentHtml, titleText)` (`emailService.ts:110-216`). No external template files or Brevo server-side template IDs exist.
- **All Email Flows Implemented:**
  1. **User Invite / Onboarding (`sendUserWelcomeEmail`, `emailService.ts:231-275`):** Called from `provisionUser` (`index.ts:424-431`). Includes role display name, department, optional plaintext `temporaryPassword`, and Firebase Auth password-setup link.
  2. **Password Reset (`sendPasswordResetEmail`, `emailService.ts:287-312`):** Called from admin `triggerPasswordReset` (`index.ts:797-801`) and public self-service `requestPasswordReset` (`index.ts:848-852`). Includes Firebase Auth reset link.
  3. **Schedule Approval Submitted (`sendApprovalSubmittedEmail`, `emailService.ts:328-352`):** Called from `submitForApproval` (`publishingAdmin.ts:1422-1430`). Sent to all active `admin`s globally and active `department_head`s in the schedule's department. *(Not sent when a global asset approval is submitted.)*
  4. **Approval Decision (`sendApprovalDecisionEmail`, `emailService.ts:368-411`):** Called from `reviewApproval` (`publishingAdmin.ts:1553-1561`). Sent to submitter with Approved/Rejected status and optional rejection reason (fires for both schedule and global-asset approvals, though copy assumes broadcast schedules).
  5. **Project Member Added (`sendProjectMemberAddedEmail`, `emailService.ts:425-454`):** Called from `addProjectMember` (`projectsAdmin.ts:577-583`).
  6. **Diagnostics Test Email (`sendTestEmail`, `index.ts:1189-1207`):** Admin-only callable invoked from `DiagnosticsPage.tsx:36-39`; calls `sendBrevoEmail` directly.
- **Error Resilience:** All callers wrap email dispatch in `try/catch` so Brevo failures never abort Firestore/Auth mutations (`index.ts:432,802,861`, `projectsAdmin.ts:585`, `publishingAdmin.ts:1434,1565`). Frontend self-service reset falls back to Firebase Client SDK `sendPasswordResetEmail` on error (`AuthContext.tsx:191-198`).

---

## 8. Single-Tenant Assumptions

Every place in the current codebase that assumes a single organization:

### 8.1 Zero Tenant / Organization Partitioning
- **0 occurrences** of `orgId`, `organizationId`, `tenantId`, `companyId`, or `workspaceId` in `packages/display-schema/src/index.ts`, `firestore.rules`, `storage.rules`, `firestore.indexes.json`, or any Cloud Function collection path.
- Custom claims carry only `{ role, departmentId, active, canDirectPublish }` for humans (`index.ts:391-395`, `publishingAdmin.ts:2059`) and `{ role: 'device', displayId, principal: 'device' }` for digital displays (`fleetAdmin.ts:838-842`). `role === 'admin'` is a deployment-wide superuser.

### 8.2 Hardcoded Organization Names, Branding, Project IDs, Region & Timezone
- **Company/Product Branding (`"Aurainteract Private Limited"` / `"Aura DIMS"`):** Hardcoded across `apps/web/index.html:8`, `LoginPage.tsx:73-80`, `Sidebar.tsx:72-76,121-126`, `SettingsPage.tsx:304-337`, `ProtectedRoute.tsx:34`, `functions/src/index.ts:122-124,142-143`, `emailService.ts:38-39,70,202-210`, `designAdmin.ts:1048-2347` (8 starter templates referencing Gujarat/Vadodara/IST), `packages/display-schema/src/index.ts:2027`, `player/src/agent/captivePortal.ts`, `player/src/renderer/{index.html,fallback.html,renderer.js}`, `DiagnosticsPage.tsx:26,243`, and `scripts/*.ts`.
- **Hardcoded Project IDs & Fallbacks:** `'aura-dims'` (`player/src/agent/config.ts:126`, `apps/web/src/lib/api.ts:746`, `scripts/grant-all-functions-invoker.mjs:18`, `scripts/seed-live-defaults.ts:13`), `'demo-aura-dims'` (`firebase.ts:30`, `index.ts:118,146`, `mediaAdmin.ts:870`, `fleetAdmin.ts:995`, `deviceOperations.ts:1411`, `player/systemd/auradims-agent.service:15`), `'dept-general'` (`designAdmin.ts:922`), AP SSID prefix `'Aura'` / `'Aura-AP'` (`wifiManager.ts`, `localServer.ts`).
- **Hardcoded Region & Timezone:** `'asia-south1'` (`firebase.ts:73`, `common.ts:20`, `index.ts:47`, `deviceOperations.ts:1760`, `player/src/agent/config.ts:128`); `'Asia/Kolkata'` / `'+05:30'` as TypeScript literal type and runtime constant (`display-schema:449,1472,1586,1599`, `publishingAdmin.ts:96,1853,1871,1928`, `renderer.js:688-736`, `SettingsPage.tsx:278`).

### 8.3 Singleton Global Settings, Metadata & Credentials
- **Firestore singleton `/systemMetadata/counts`** (`index.ts:297,489,692`): single global `activeAdminCount` and `totalUserCount`.
- **Single global environment secrets/config:** one `AURA_CREDENTIAL_PEPPER` (`credentials.ts:27`), one `BREVO_API_KEY` + sender identity (`emailService.ts:37-39`), one `OperationalConfig` (`operational.ts:37-54`), one Storage bucket (`admin.storage().bucket()`).

### 8.4 Unscoped Queries & Collection-Wide Reads
- **Backend unscoped scans:**
  - `publishingAdmin.ts:1412-1416` (`submitForApproval`): queries ALL active `admin`s in `/users` globally to email them.
  - `rolloutAdmin.ts:204-209,676,1396-1397`: reads entire `sites`, `departments`, `plannedInstallations`, `displays` collections.
  - `deviceOperations.ts:1767` (`expireStaleOperationsScheduled`): scans all `active` `displays` across the entire database every 5 minutes.
  - `fleetAdmin.ts:1140` (`reportDeviceHeartbeat`): queries `displaySecrets` globally by `activeDeviceUid`.
  - `index.ts:199` (`collectionGroup('members').where('uid', '==', uid)`): global collectionGroup scan.
  - `fleetAdmin.ts:1271`, `publishingAdmin.ts:404,1641`, `designAdmin.ts:583`, `publishingAdmin.ts:683,1251`, `mediaAdmin.ts:1078`: unscoped reads for Admin (and via role/filter bugs, even for `creator`/`viewer`).
  - `migrations/seedGeneralProjects.ts:150,155,190`: global scans of `departments`, `users`, `auditEvents`.
- **Frontend collection-wide reads:**
  - `DashboardPage.tsx:62,84` (`displays`, `designs`), `DisplaysPage.tsx:257,285,297,436` (`schedules`, `sites`, `departments`, `displays`), `UsersPage.tsx:108,126` (`users`, `departments`), `ProjectsPage.tsx:64`, `AssetsPage.tsx:129,150` (`asset_folders`, `departments`), `MediaLibraryView.tsx:99` (`departments`), `ContentPage.tsx:42`, `SettingsPage.tsx:79`, `ProjectDetailPage.tsx:184` (`users`).

### 8.5 Unique Constraints & Deterministic IDs That Would Collide Across Organizations
- **Email (`users` & Firebase Auth):** Single Firebase Auth user pool (`index.ts:260-276`); `/users/{uid}` is global and `AuthContext.tsx:61` queries `/users` globally by `email` — a user email can belong to only one org/department.
- **Department Code (`departments.code`):** Checked for uniqueness across the entire `/departments` collection (`index.ts:897,957`).
- **Pairing Codes (`/pairingCodes/{verifier}`):** Global root collection keyed solely by HMAC of the 10-char code (`fleetAdmin.ts:626`); `redeemPairingCode` takes no organization identifier.
- **Installation Reference (`installationRef`):** Enforced globally unique across all `plannedInstallations` and `displays` (`rolloutAdmin.ts:238-246,489-492,1186-1189`).
- **Asset Hash (`checksumSha256`):** No uniqueness constraint in Firestore (duplicate detection is NOT FOUND), though player cache is keyed locally by `cache/{sha256}` (per-device only).
- **Deterministic Document IDs:** `projects/proj_general_{departmentId}` (`projectsAdmin.ts:60`), `templates/{starterId}` (`designAdmin.ts:2370`), `displayAssignments/{displayId}__{uid}` (`displayModel.ts:38`), `systemMetadata/counts`.
- **Global Scope Tokens:** `'global'` in `assets.accessScopes` (`mediaAdmin.ts:85`, `publishingAdmin.ts:203`) and `templates.scope === 'global'` (`designAdmin.ts:834`) span the entire Firebase project.

### 8.6 Public URLs & Org-Unaware Security Rules
- **Public Storage Path:** `storage.rules:63` (`match /renders/{departmentId}/{designId}/{fileName}` -> `allow read: if true;`) exposes rendered slide `.webp` images publicly with no authentication or tenant isolation; `slideRasterizer.ts:368` stores persistent `getDownloadURL` links in Firestore.
- **Fallback Public Storage URL:** `fleetAdmin.ts:1023` falls back to `https://storage.googleapis.com/${bucketName}/${a.storagePath}` if `getSignedUrl` throws.
- **Org-Unaware Firestore Rules (`firestore.rules`):** `/departments`, `/sites`, `/displayGroups`, `/projects/{id}/members` allow `read: if isAuthenticated()` (any user or enrolled device globally); `isAdmin()` has global read across every collection; `asset_folders` allows any HOD to read/write/delete any folder globally.
- **Org-Unaware Storage Rules (`storage.rules`):** Bucket paths use `staging/{departmentId}`, `media/{departmentId}`, `thumbnails/{departmentId}`, `renders/{departmentId}`, `previews/{displayId}`, `packages/{displayId}` with no tenant prefix; `renders/global/*` is writable by any authenticated user.

### 8.7 Background / Scheduled Jobs
- **`expireStaleOperationsScheduled` (`deviceOperations.ts:1757-1824`):** Single scheduled job (`every 5 minutes`, `asia-south1`, `Asia/Kolkata`) that scans all `displays` with `lifecycle == 'active'` across the entire Firestore database with no tenant partitioning.
- *(No other `onSchedule`, Pub/Sub, or Firestore trigger functions exist in `functions/src/`.)*

---

## 9. Deployment

### 9.1 How Components Are Deployed Today
- **Frontend (`apps/web`):** Configured for **both Vercel and Firebase Hosting**:
  - **Vercel:** Root `vercel.json:1-12` (`framework: "vite"`, `buildCommand: "pnpm run build"`, `outputDirectory: "apps/web/dist"`, SPA rewrite `/(.*) -> /index.html`); duplicate SPA rewrite at `apps/web/vercel.json:1-8`.
  - **Firebase Hosting:** `firebase.json:25-66` serves `apps/web/dist` with SPA rewrite, CSP/security headers, and immutable asset caching. CLI scripts in `package.json:28-30` deploy/rollback staging hosting.
- **Backend (`functions`):** Deployed via Firebase CLI (`firebase deploy --only functions`, `firebase.json:9-23`). Predeploy hook runs `pnpm run build:functions` (`package.json:11`: builds `@aura-dims/display-schema`, packs tarball into `functions/`, builds `@aura-dims/functions`). `docs/deployment-production.md:95-97` notes running `node scripts/grant-all-functions-invoker.mjs` after deploy to grant `roles/run.invoker` to `allUsers` on Cloud Run v2 endpoints (script hardcodes `'aura-dims'` at `:18`).
- **Firestore Rules, Storage Rules & Indexes:** Defined in `firebase.json:2-8` (`firestore.rules`, `firestore.indexes.json`, `storage.rules`); deployed manually via `firebase deploy --only firestore:rules,storage`, `firestore:indexes` (`package.json:25-26`, `docs/deployment-production.md:86-90`).
- **CI/CD Pipelines (`.github/workflows`, etc.):** **NOT FOUND** in the repository (deployments are manual CLI commands or Vercel Git integration).
- **Raspberry Pi Player (`player/`):** Deployed directly onto Pi hardware (under `/data/app/player/` on Aura Kiosk OS with systemd unit; repo also contains `player/systemd/` templates referencing `/opt/aura-dims/player`).

### 9.2 How Dev, Staging & Prod Environments Are Separated
- **Firebase Project Aliases (`.firebaserc:1-9`):**
  - `default` & `development` -> `demo-aura-dims` (local Firebase Emulator Suite: Auth `9099`, Firestore `8080`, Functions `5001`, Storage `9199`, Hosting `5000`, UI `4000`, `firebase.json:67-94`).
  - `staging` -> `aura-dims-staging`
  - `production` -> `aura-dims-prod`
  - `live` -> `aura-dims` *(Note: active live env/scripts `functions/.env.aura-dims`, `scripts/grant-all-functions-invoker.mjs:18`, `scripts/seed-live-defaults.ts:13`, `player/src/agent/config.ts:126`, and `apps/web/src/lib/api.ts:746` target `aura-dims`, whereas `docs/deployment-production.md:6,23` documents `aura-dims-prod`.)*
- **Frontend Mode Switch (`apps/web/src/lib/firebase.ts:23-53`):** Uses Vite modes (`apps/web/.env.local`, `.env.staging`, `.env.production` via `build:staging` / `build:production` in `apps/web/package.json:9-10`). In `DEV`/`test`, defaults to emulators unless `VITE_USE_FIREBASE_EMULATOR === 'false'`; in built modes, defaults to cloud unless `VITE_USE_FIREBASE_EMULATOR === 'true'`, and refuses `demo-*` project IDs in cloud mode.
- **Backend Env Separation:** Firebase CLI loads `functions/.env` + `functions/.env.<projectId>` + `functions/.env.local`. Emulator detection uses `FUNCTIONS_EMULATOR === 'true'` and `STORAGE_EMULATOR_HOST` / `FIREBASE_STORAGE_EMULATOR_HOST`.
- **Player Mode Switch (`player/src/agent/config.ts:61-133`):** Explicit `AURA_TRANSPORT_MODE` (`'emulator' | 'cloud'`); validates `demo-*` in emulator mode and HTTPS + non-demo project/key in cloud mode *(though cloud defaults fall back to `'aura-dims'` and a hardcoded Web API key at `:126,132`)*.

---

## 10. Differences From Intended Design

Comparison of the current codebase against the requested authorization matrix:

### 10.1 Administrator (`role: 'admin'`) — Intended: Full access everywhere
- **Matches:** Full access to all frontend routes, Cloud Functions, Firestore reads, and Storage rules.
- **Mismatches / Bugs Found:**
  1. **Admin cannot use assets across scopes in `preparePublication` / `createDesign`:** `canUseAsset` (`publishingAdmin.ts:163-236`) checks `accessScopes` without an Admin bypass, and `initiateMediaUpload` (`mediaAdmin.ts:402`) passes `'none'` instead of `'approved'` to `computeAccessScopes` when Admin uploads a `'global'` asset — so even Admin-uploaded global assets lack `'global'` in `accessScopes`.
  2. **Add User modal (`UsersPage.tsx:774-775`):** Admin cannot select `'admin'` or `'viewer'` during initial user provisioning (only `'creator'` and `'department_head'`); changing to `'admin'` or `'viewer'` requires editing the user afterward (`:881-884`).

### 10.2 Department Head (`role: 'department_head'`)
- **Intended: No `/users`:**
  - **Matches:** Blocked in `App.tsx:112` (`requiredRole="admin"`), hidden in `Sidebar.tsx:44`, and all user-management Cloud Functions enforce `assertAdminCaller`.
- **Intended: Own-department Assets Hub and Global Content:**
  - **Mismatches:**
    1. **`asset_folders` has zero department scoping (`firestore.rules:230-233`, `AssetsPage.tsx:280,380,855`):** HOD can read, overwrite, and delete folders belonging to **other departments** or global folders via direct client writes.
    2. **Cross-dept preview blocked for `shared`/`global` assets (`mediaAdmin.ts:850`):** `getMediaPreviewUrl` checks `caller.departmentId === asset.departmentId` and rejects previews of shared/global assets owned by another department.
    3. **`listMediaAssets` `scope: 'all'` bypass (`mediaAdmin.ts:1078`):** Any non-admin passing `scope: 'all'` can list all assets across all departments.
    4. **Global content & `listDesigns`/`listPlaylists`/`listSchedules` bypass (`designAdmin.ts:583`, `publishingAdmin.ts:683,1251`):** Passing any `projectId` bypasses department scoping.
    5. **`createTemplate` dept spoof (`designAdmin.ts:841`):** Non-admin can supply another department's `departmentId`.
- **Intended: Display maintenance and Wi-Fi for assigned digital displays ONLY:**
  - **Mismatches (MAJOR):**
    1. **Frontend (`DisplaysPage.tsx:112,1640`):** `canManageHardware = isAdmin || isHead` exposes Maintenance, Wi-Fi, and Commissioning on **ALL digital displays in the HOD's department**, NOT only displays assigned in `displayAssignments`/`assignedUserIds`.
    2. **Backend (`displayModel.ts:143-145`):** `loadAuthorizedDisplay` (used by `requestDisplayOperation`, `cancelDisplayOperation`, `retryDisplayOperation`, `discardDisplayPreview`, `getDisplay`) grants access to **any user in `display.departmentId`** without requiring a `displayAssignments` record!
    3. **Terminal / Admin-op escalation gaps:** `DeviceMaintenanceModal.tsx:524-534,906-1107` exposes the `Terminal` (`EXEC_COMMAND`) tab to HOD (blocked by `requestDisplayOperation:515` on backend); however, `retryDisplayOperation` (`deviceOperations.ts:1646`) does **not** check `assertAdminCaller`, allowing HOD to retry failed/expired Admin-only `REBOOT`/`RESTART_PLAYER`/`EXEC_COMMAND` operations, and `cancelDisplayOperation` (`:1575`) lets HOD cancel Admin-queued ops.
    4. **Wi-Fi via `EXEC_COMMAND` (`DeviceWifiModal.tsx:179-193`):** Because `DeviceWifiModal` sends `EXEC_COMMAND` instead of `CONNECT_WIFI`, and `requestDisplayOperation:515` restricts `EXEC_COMMAND` to Admin only, **HOD's Wi-Fi connect modal will fail with `permission-denied` on the backend** even for assigned displays!
- **Intended: Full access inside own department's projects:**
  - **Mismatches:**
    1. **Schedules direct publish inconsistency:** `SchedulesPage.tsx:5` omits `canPublish`, so HOD cannot direct-publish on `/schedules` unless `userProfile.canDirectPublish === true`, even though `ProjectDetailPage.tsx:569` sets `canPublish=true` and `preparePublication` (`publishingAdmin.ts:1718`) permits HOD as implicit `'lead'`.
    2. **Approvals page:** HOD **cannot approve or reject** Contributor schedule submissions inside their own department (`reviewApproval` at `publishingAdmin.ts:1445` and `ApprovalsView.tsx:338` / `ApprovalReviewModal.tsx:341` are strictly `admin`-only). Yet HOD sees `"Withdraw"` on all pending department approvals (`ApprovalsView.tsx:356`).

### 10.3 Project Publisher (code: org `creator`/`viewer` + project `lead`)
- **Intended: Manage members, direct publish schedules, upload & manage assets, create & edit designs and playlists:**
  - **Mismatches (MAJOR):**
    1. **Cannot upload assets to Firebase Storage (`storage.rules:29`):** `storage.rules` only allows `admin` and `department_head` to write to `/staging/{departmentId}/...` (and `/renders/{departmentId}/...` except `'global'`). Any Project Publisher with org role `creator` is **blocked by Storage rules** from uploading media!
    2. **Cannot archive assets (`mediaAdmin.ts:991`):** `setMediaArchivedStatus` checks `asset.projectId`, which `initiateMediaUpload` never writes (`ownerProjectId` is written instead), denying non-HOD Project Publishers.
    3. **Cannot select target digital displays when creating a schedule (`CreateScheduleModal.tsx:208,587`):** Frontend disables every digital display where `userProfile.uid` is not in `assignedUserIds`, and `BulkAssignmentModal.tsx:64` only assigns `department_head` users — locking Publishers out of selecting displays!
    4. **Cannot manage members on General project (`ProjectDetailPage.tsx:121`):** Frontend sets `canManageProject = false` on `isGeneral` projects for non-HOD Publishers (even though backend `assertProjectManageAccess` allows project `lead`).
    5. **Cannot open `/approvals` (`App.tsx:102`)** and cannot view `/assets` or `/content` top-level routes (only inside `/projects/:projectId`).
    6. **Over-scoped media editing in UI (`MediaLibraryView.tsx:654`, `MediaDetailModal.tsx:282`):** Switching to the Department tab lets Publishers/Contributors edit metadata of other projects' assets (and `updateMediaMetadata` has no project role check on backend).

### 10.4 Project Contributor (code: org `creator` + project `member`)
- **Intended: Upload & manage assets, create & edit designs & playlists, draft schedules & submit for approval, NO direct publish:**
  - **Mismatches (MAJOR):**
    1. **Blocked from uploading assets by Storage rules (`storage.rules:29`):** Same `creator` exclusion as Project Publisher!
    2. **Blocked from reading playlists via `getPlaylist` (`publishingAdmin.ts:668`):** `getPlaylist` erroneously calls `assertProjectRole(..., 'lead')`, blocking Contributors (`member`) from reading playlists!
    3. **Blocked from selecting digital displays in `CreateScheduleModal.tsx:208,587`:** Same `assignedUserIds` bug as Publisher; meanwhile backend `validateAndResolveTargets` (`publishingAdmin.ts:977`) only validates display department/assignment for `department_head`, letting `creator` bypass backend display scoping completely!
    4. **Frontend exposes Publish, Withdraw, and Retry to Contributors:** `SchedulesListView.tsx:503` shows `"Publish Package"` on `approved` schedules (backend `preparePublication:1728` also permits Contributors to trigger publication once `status === 'approved'`); `SchedulesListView.tsx:558` shows `"Withdraw"` on `active` schedules; `PublicationRolloutModal.tsx:229,297` shows `"Retry Target"` (and `rolloutAdmin.ts:1475` allows it).
    5. **Direct Firestore reads denied on several collections (`firestore.rules:83-175`):** `creator` cannot directly read `/designs`, `/playlists`, `/schedules`, `/approvals`, `/publications` (breaking `DashboardPage.tsx:84` and `DisplaysPage.tsx:259` direct queries).
    6. **Cross-department backend query leaks:** `listDesignRevisions` (`publishingAdmin.ts:404`), `listApprovals` (`publishingAdmin.ts:1641`), and `listDisplays` (`fleetAdmin.ts:1271`) only filter `departmentId` when `caller.role === 'department_head'`, leaving `creator` unscoped!

### 10.5 Project Viewer (code: org `creator`/`viewer` + project `viewer`)
- **Intended: Read-only assets & schedules, preview-only designs & playlists:**
  - **Mismatches (MAJOR):**
    1. **Can mutate data on backend endpoints missing `assertProjectRole`:**
       - `initiateMediaUpload`, `createDesign`, `createPlaylist`, `createSchedule` all omit `assertProjectRole` when `projectId` is omitted (defaulting to General project).
       - `updateMediaMetadata` (`mediaAdmin.ts:901`), `convertDesignOrientation` (`designAdmin.ts:653`), `createDesignRevision` (`publishingAdmin.ts:277`), `createPlaylistRevision` (`:841`), `setScheduleStatus` (`:1292`), `submitForApproval` (`:1330`), `withdrawApproval` (`:1573`), `rollbackPublication` (`:1984`), `retryPublicationTarget` (`rolloutAdmin.ts:1475`), `createTemplate`/`instantiateTemplate`/`setTemplateArchivedStatus` (`designAdmin.ts:820-1028`) all lack project-role (`member`/`lead`) checks and allow same-department `viewer`s to mutate!
    2. **Blocked from reading playlists (`publishingAdmin.ts:668`):** `getPlaylist` requires `'lead'`, blocking Viewers from previewing playlists via that callable.
    3. **Frontend editor & Storage bypasses:** Clicking a design title in `DesignsView.tsx:322,442` opens `/content/editor/:designId` (instead of preview); inside `DesignEditorPage`, `EditorHeader.tsx:184-196` leaves Orientation Conversion clickable (which succeeds on backend!) and `Ctrl+S` (`DesignEditorPage.tsx:370-373`) bypasses `isReadOnlyViewer` and uploads to `renders/`.
    4. **Role ceiling not enforced (`projectsAdmin.ts:95-98`):** `validateProjectRoleCeiling` is a no-op, so an org `viewer` can be assigned project `lead` (Publisher).
    5. **Cross-department backend read leaks:** Same `listDisplays`, `listDesignRevisions`, `listApprovals`, `listMediaAssets(scope:'all')`, `listProjectMembers(general)` gaps as above.

### 10.6 All Project Roles on Digital Displays Fleet
- **Intended: View-only on the digital displays fleet:**
  - **Mismatches:**
    1. **Frontend button leak (`DisplayDetailsDrawer.tsx:660-668`):** Tab 3 (`Verified Cache & Files`) exposes `"Run Safe Cache Cleanup"` to ALL roles (including Project Contributors and Viewers); backend `requestDisplayOperation:543` rejects it with `permission-denied`.
    2. **Backend `listDisplays` cross-department leak (`fleetAdmin.ts:1271-1278`):** `creator` and `viewer` can call `listDisplays` without `departmentId` and view digital displays from **all** departments, not just their own.
    3. **Backend `rollbackPublication` & `retryPublicationTarget`:** Both allow any same-department user (`creator` or `viewer`) to mutate digital display publication pointers (`publishingAdmin.ts:1984`, `rolloutAdmin.ts:1475`).

---

## Open Questions I Could Not Answer From the Code

1. **Production Firebase Project Identity (`aura-dims` vs `aura-dims-prod`):** `.firebaserc` maps `live` -> `aura-dims` and `production` -> `aura-dims-prod`. Active env files/scripts (`functions/.env.aura-dims`, `scripts/grant-all-functions-invoker.mjs:18`, `player/src/agent/config.ts:126`, `apps/web/src/lib/api.ts:746`) target `aura-dims`, while `docs/deployment-production.md` targets `aura-dims-prod`. Which Firebase project is authoritative for live production vs staging is **UNCLEAR** from the repo alone.
2. **Actual Production Frontend Host (Vercel vs Firebase Hosting):** Both `vercel.json` (plus `apps/web/vercel.json`) and `firebase.json` (`hosting`) are actively configured; there is no CI/CD workflow in `.github/` to confirm which host(s) are auto-deployed on push or which custom domain points where.
3. **Production Environment Variable Configuration & Secrets Management:** `functions/.env*` and `apps/web/.env*` were intentionally not read, and `defineSecret` is not used in `functions/src/`. How `AURA_CREDENTIAL_PEPPER` and `BREVO_API_KEY` are synced across `staging`, `production`, and `live` deployments (and whether `AURA_*` tuning overrides are set in production) is **UNCLEAR** from code.
4. **Live Firestore Indexes in Cloud vs `firestore.indexes.json`:** `functions/src/index.ts:199` executes `collectionGroup('members').where('uid', '==', uid)`, and several multi-field queries (`users`, `publications`, `displays`, `assets.ownerProjectId`) lack entries in `firestore.indexes.json`. Whether those indexes were created manually in the Firebase Console is **UNCLEAR**.
5. **Intended Approver for Contributor Schedules:** The code restricts `reviewApproval` strictly to org `admin` (`publishingAdmin.ts:1445`, `ApprovalReviewModal.tsx:341`), yet `submitForApproval` (`publishingAdmin.ts:1412-1420`) emails both `admin` and same-department `department_head`. Whether Department Heads (or Project Publishers) are supposed to approve Contributor schedules or only Admins is **UNCLEAR**.
6. **`userProfile.canDirectPublish` Management:** `setUserDirectPublishPermission` exists in `publishingAdmin.ts:2033-2077` and `apps/web/src/lib/api.ts:496-500`, but no UI control in `apps/web/src/pages/` calls it (`NOT FOUND`). Whether this flag is legacy or toggled manually in Firestore is **UNCLEAR**.
7. **Status of `player/setup/server.cjs` and Legacy Systemd Units:** `player/setup/server.cjs` and 4 differing unit files in `player/systemd/` (referencing `/opt/aura-dims/player` and unused `AURA_*` env vars) coexist with `player/src/agent/captivePortal.ts` and `/data/app/player/` on Aura Kiosk OS. Which units/scripts are still used for factory SD-card imaging is **UNCLEAR**.
8. **Unexported `setSiteStatus` & Unused Placeholder Pages:** `fleetAdmin.ts:209` defines `setSiteStatus` without exporting it in `functions/src/index.ts`, and 4 placeholder pages (`ContentCreatorPage.tsx`, `ContentLibraryPage.tsx`, `TemplatesPage.tsx`, `UsersAndRolesPage.tsx`) remain in `apps/web/src/pages/`. Whether they are deprecated remnants awaiting removal is **UNCLEAR**.
