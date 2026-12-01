"use strict";
/**
 * Aura DIMS - Server-Authorized Durable Device Operations & Private Previews
 * Company: Aurainteract Private Limited
 * Product: Aura Digital Information Management System (Aura DIMS)
 *
 * Implements:
 * - Scoped user operation requests (Admin + assigned Department Head; Admin-only for REBOOT)
 * - Transactional single-flight device claiming with lease expiry and retry limits
 * - Device-owned progress and terminal result reporting with idempotency
 * - Post-reconnect reboot verification using bootId / uptime reset evidence
 * - Private on-demand software preview upload, previous-preview cleanup, and time-limited signed URLs
 *
 * Terminology: Always use "digital display" in all user-facing copy and logs.
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.expireStaleOperationsScheduled = exports.retryDisplayOperation = exports.cancelDisplayOperation = exports.renewOperationLease = exports.reportDeviceShutdown = exports.discardDisplayPreview = exports.getDisplayPreviewUrl = exports.uploadDevicePreview = exports.reportDeviceOperation = exports.claimDeviceOperation = exports.listDisplayOperations = exports.requestDisplayOperation = exports.OPERATION_MAX_RUNTIME_SECONDS = exports.ALLOWED_DIAGNOSTIC_ACTIONS = void 0;
exports.assertActiveDeviceForDisplay = assertActiveDeviceForDisplay;
exports.sanitizeHardwareMetrics = sanitizeHardwareMetrics;
exports.sanitizeCapabilities = sanitizeCapabilities;
exports.sanitizeAssetProgress = sanitizeAssetProgress;
exports.sanitizeCacheInventory = sanitizeCacheInventory;
exports.reconcileAndCountOperationsOnHeartbeat = reconcileAndCountOperationsOnHeartbeat;
const crypto = __importStar(require("node:crypto"));
const admin = __importStar(require("firebase-admin"));
const firestore_1 = require("firebase-admin/firestore");
const https_1 = require("firebase-functions/v2/https");
const scheduler_1 = require("firebase-functions/v2/scheduler");
const common_js_1 = require("./common.js");
const credentials_js_1 = require("./credentials.js");
const displayModel_js_1 = require("./displayModel.js");
const fleetAdmin_js_1 = require("./fleetAdmin.js");
const operational_js_1 = require("./operational.js");
const opts = { region: 'asia-south1', cors: true };
const ALLOWED_OPERATION_TYPES = new Set([
    'SYNC_NOW',
    'REFRESH_RENDERER',
    'CAPTURE_PREVIEW',
    'SAFE_CLEANUP_CACHE',
    'REBOOT',
    'RESTART_PLAYER',
    'RUN_DIAGNOSTICS',
    'EXEC_COMMAND',
    'SCAN_WIFI',
    'CONNECT_WIFI',
    'UNPAIR',
]);
exports.ALLOWED_DIAGNOSTIC_ACTIONS = new Set([
    'SYSTEM_INFO',
    'NETWORK_IPS',
    'PING',
    'DISK',
    'MEMORY',
    'SERVICE_STATUS',
    'PLAYER_LOGS',
    'CPU_TEMP',
]);
exports.OPERATION_MAX_RUNTIME_SECONDS = {
    SYNC_NOW: 180,
    REFRESH_RENDERER: 30,
    CAPTURE_PREVIEW: 60,
    SAFE_CLEANUP_CACHE: 60,
    REBOOT: 120,
    RESTART_PLAYER: 60,
    RUN_DIAGNOSTICS: 30,
    EXEC_COMMAND: 30,
    SCAN_WIFI: 30,
    CONNECT_WIFI: 60,
    UNPAIR: 30,
};
const ACTIVE_OPERATION_STATES = new Set([
    'queued',
    'claimed',
    'in_progress',
    'awaiting_reconnect',
]);
function operationsCol(displayId) {
    return common_js_1.db.collection(displayModel_js_1.COL.displays).doc(displayId).collection('operations');
}
/**
 * Verifies that the caller is the active enrolled device for `displayId`
 * and that the digital display is in `active` lifecycle state.
 */
async function assertActiveDeviceForDisplay(auth, displayId) {
    if (!auth || !auth.uid) {
        throw new https_1.HttpsError('unauthenticated', 'Device authentication required.');
    }
    const [sDoc, dDoc] = await Promise.all([
        common_js_1.db.collection(displayModel_js_1.COL.secrets).doc(displayId).get(),
        common_js_1.db.collection(displayModel_js_1.COL.displays).doc(displayId).get(),
    ]);
    if (!sDoc.exists || sDoc.data()?.activeDeviceUid !== auth.uid) {
        throw new https_1.HttpsError('permission-denied', 'Device identity does not match this digital display.');
    }
    if (!dDoc.exists) {
        throw new https_1.HttpsError('not-found', 'Digital display not found.');
    }
    const displayData = dDoc.data();
    if (displayData.lifecycle !== 'active') {
        throw new https_1.HttpsError('permission-denied', `Digital display is not active (${displayData.lifecycle}).`);
    }
    return { deviceUid: auth.uid, displayData };
}
/**
 * Sanitizes and bounds optional real hardware metrics from a digital display heartbeat.
 */
function sanitizeHardwareMetrics(raw, serverNowIso) {
    if (!raw || typeof raw !== 'object')
        return null;
    const numOrNull = (val, min, max) => {
        if (typeof val !== 'number' || !Number.isFinite(val))
            return null;
        if (val < min || val > max)
            return null;
        return val;
    };
    const strOrNull = (val, maxLen) => {
        if (typeof val !== 'string')
            return null;
        const trimmed = val.trim();
        return trimmed.length > 0 && trimmed.length <= maxLen ? trimmed : null;
    };
    return {
        cpuTempCelsius: numOrNull(raw.cpuTempCelsius, -40, 150),
        memoryUsedBytes: numOrNull(raw.memoryUsedBytes, 0, 1024 * 1024 * 1024 * 1024),
        memoryTotalBytes: numOrNull(raw.memoryTotalBytes, 0, 1024 * 1024 * 1024 * 1024),
        diskFreeBytes: numOrNull(raw.diskFreeBytes, 0, 64 * 1024 * 1024 * 1024 * 1024),
        diskTotalBytes: numOrNull(raw.diskTotalBytes, 0, 64 * 1024 * 1024 * 1024 * 1024),
        osPlatform: strOrNull(raw.osPlatform, 32),
        osRelease: strOrNull(raw.osRelease, 64),
        arch: strOrNull(raw.arch, 32),
        bootId: strOrNull(raw.bootId, 64),
        observedAt: strOrNull(raw.observedAt, 64) || serverNowIso,
    };
}
/**
 * Sanitizes and bounds versioned device capability advertisements.
 */
function sanitizeCapabilities(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const strArray = (arr, maxItems, allowed) => {
        if (!Array.isArray(arr))
            return [];
        const out = [];
        for (const item of arr.slice(0, maxItems)) {
            if (typeof item === 'string' && item.trim().length <= 64) {
                if (!allowed || allowed.has(item)) {
                    out.push(item);
                }
            }
        }
        return out;
    };
    const strOrNull = (val, maxLen = 240) => {
        if (typeof val !== 'string')
            return null;
        const trimmed = val.trim();
        return trimmed.length > 0 ? trimmed.slice(0, maxLen) : null;
    };
    return {
        schemaVersion: '1.0',
        protocolVersion: strOrNull(raw.protocolVersion, 32) || '1.0',
        agentVersion: strOrNull(raw.agentVersion, 32) || '1.0.0',
        rendererVersion: strOrNull(raw.rendererVersion, 32) || '1.0.0',
        visualDesigns: Boolean(raw.visualDesigns),
        supportedMediaTypes: strArray(raw.supportedMediaTypes, 4, new Set(['image', 'video'])),
        supportedOrientations: strArray(raw.supportedOrientations, 2, new Set(['landscape', 'portrait'])),
        supportedFonts: strArray(raw.supportedFonts, 20),
        capturePreview: Boolean(raw.capturePreview),
        capturePreviewReason: strOrNull(raw.capturePreviewReason),
        refreshRenderer: Boolean(raw.refreshRenderer),
        refreshRendererReason: strOrNull(raw.refreshRendererReason),
        reboot: Boolean(raw.reboot),
        rebootReason: strOrNull(raw.rebootReason),
        safeCacheCleanup: Boolean(raw.safeCacheCleanup ?? true),
        restartPlayer: Boolean(raw.restartPlayer),
        restartPlayerReason: strOrNull(raw.restartPlayerReason),
        runDiagnostics: Boolean(raw.runDiagnostics),
        runDiagnosticsReason: strOrNull(raw.runDiagnosticsReason),
        supportedOperationTypes: strArray(raw.supportedOperationTypes, 12, new Set(['SYNC_NOW', 'REFRESH_RENDERER', 'CAPTURE_PREVIEW', 'SAFE_CLEANUP_CACHE', 'REBOOT', 'RESTART_PLAYER', 'RUN_DIAGNOSTICS', 'EXEC_COMMAND', 'SCAN_WIFI', 'CONNECT_WIFI', 'UNPAIR'])),
    };
}
/**
 * Sanitizes and bounds per-asset transfer progress items (max 100 entries).
 */
function sanitizeAssetProgress(raw) {
    if (!Array.isArray(raw))
        return null;
    const allowedStages = new Set(['queued', 'downloading', 'verifying', 'ready', 'failed']);
    return raw.slice(0, 100).map((item) => {
        const sizeBytes = Math.max(0, Number(item.sizeBytes || 0));
        const bytesTransferred = Math.max(0, Math.min(sizeBytes || Number.MAX_SAFE_INTEGER, Number(item.bytesTransferred || 0)));
        const progressPercent = Math.max(0, Math.min(100, Number(item.progressPercent || 0)));
        const stage = allowedStages.has(item.stage) ? item.stage : 'queued';
        return {
            publicationId: String(item.publicationId || '').slice(0, 128),
            assetId: String(item.assetId || '').slice(0, 128),
            fileName: String(item.fileName || item.assetId || '').slice(0, 200),
            sizeBytes,
            bytesTransferred,
            progressPercent,
            checksumSha256: String(item.checksumSha256 || '').slice(0, 64).toLowerCase(),
            verifiedChecksumSha256: item.verifiedChecksumSha256
                ? String(item.verifiedChecksumSha256).slice(0, 64).toLowerCase()
                : null,
            stage,
            fromCache: Boolean(item.fromCache),
            updatedAt: String(item.updatedAt || new Date().toISOString()).slice(0, 64),
            errorMessage: item.errorMessage ? String(item.errorMessage).slice(0, 300) : null,
        };
    });
}
/**
 * Sanitizes and bounds cache inventory summary (max 100 items).
 */
function sanitizeCacheInventory(raw, serverNowIso) {
    if (!raw || typeof raw !== 'object')
        return null;
    const allowedRefs = new Set(['active', 'previous', 'staged', 'unreferenced']);
    const items = Array.isArray(raw.items)
        ? raw.items.slice(0, 100).map((it) => ({
            checksumSha256: String(it.checksumSha256 || '').slice(0, 64).toLowerCase(),
            assetIds: Array.isArray(it.assetIds)
                ? it.assetIds.slice(0, 20).map((x) => String(x).slice(0, 128))
                : [],
            fileNames: Array.isArray(it.fileNames)
                ? it.fileNames.slice(0, 20).map((x) => String(x).slice(0, 200))
                : [],
            sizeBytes: Math.max(0, Number(it.sizeBytes || 0)),
            verifiedAt: String(it.verifiedAt || serverNowIso).slice(0, 64),
            lastUsedAt: String(it.lastUsedAt || serverNowIso).slice(0, 64),
            references: Array.isArray(it.references)
                ? it.references.filter((r) => allowedRefs.has(r)).slice(0, 4)
                : ['unreferenced'],
        }))
        : [];
    return {
        reportedAt: String(raw.reportedAt || serverNowIso).slice(0, 64),
        activePublicationId: raw.activePublicationId ? String(raw.activePublicationId).slice(0, 128) : null,
        previousPublicationId: raw.previousPublicationId ? String(raw.previousPublicationId).slice(0, 128) : null,
        stagedPublicationIds: Array.isArray(raw.stagedPublicationIds)
            ? raw.stagedPublicationIds.slice(0, 10).map((x) => String(x).slice(0, 128))
            : [],
        totalItems: Math.max(0, Number(raw.totalItems ?? items.length)),
        totalBytes: Math.max(0, Number(raw.totalBytes || 0)),
        referencedBytes: Math.max(0, Number(raw.referencedBytes || 0)),
        unreferencedBytes: Math.max(0, Number(raw.unreferencedBytes || 0)),
        items,
    };
}
/**
 * Sweeps expired operations, reconciles `awaiting_reconnect` REBOOT operations when
 * heartbeat evidence (`bootId` change or `uptimeSeconds` reset) arrives, and returns
 * the count of queued operations waiting to be claimed.
 */
async function reconcileAndCountOperationsOnHeartbeat(params) {
    const { displayId, deviceUid, bootId, uptimeSeconds } = params;
    const nowMs = params.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const col = operationsCol(displayId);
    const snaps = await col.orderBy('requestedAt', 'desc').limit(30).get();
    if (snaps.empty)
        return 0;
    let pendingCount = 0;
    const batch = common_js_1.db.batch();
    let hasWrites = false;
    for (const doc of snaps.docs) {
        const op = doc.data();
        if (!ACTIVE_OPERATION_STATES.has(op.state))
            continue;
        const expiresMs = new Date(op.expiresAt).getTime();
        // Reconcile awaiting_reconnect REBOOT first if evidence of reboot is present
        if (op.type === 'REBOOT' && op.state === 'awaiting_reconnect') {
            const bootIdChanged = Boolean(op.preRebootBootId && bootId) && op.preRebootBootId !== bootId;
            const uptimeReset = typeof op.preRebootUptimeSeconds === 'number' &&
                typeof uptimeSeconds === 'number' &&
                uptimeSeconds < op.preRebootUptimeSeconds;
            if (bootIdChanged || uptimeReset) {
                const summary = `Verified digital display reconnect after OS reboot (uptime ${uptimeSeconds ?? 'unknown'}s${bootId ? `, bootId ${bootId.slice(0, 8)}` : ''}).`;
                batch.update(doc.ref, {
                    state: 'succeeded',
                    resultSummary: summary,
                    completedAt: nowIso,
                    updatedAt: nowIso,
                });
                batch.create(common_js_1.db.collection('auditEvents').doc(), (0, common_js_1.buildAuditRecord)({
                    actorId: deviceUid,
                    action: 'display.operation_completed',
                    targetId: op.id,
                    targetType: 'display_operation',
                    newState: {
                        displayId,
                        type: op.type,
                        state: 'succeeded',
                        resultSummary: summary,
                    },
                }));
                hasWrites = true;
                continue;
            }
        }
        // Reconcile awaiting_reconnect RESTART_PLAYER upon successful heartbeat
        if (op.type === 'RESTART_PLAYER' && op.state === 'awaiting_reconnect') {
            const summary = `Verified digital display player service restart (reconnected with uptime ${uptimeSeconds ?? 'unknown'}s).`;
            batch.update(doc.ref, {
                state: 'succeeded',
                resultSummary: summary,
                completedAt: nowIso,
                updatedAt: nowIso,
            });
            batch.create(common_js_1.db.collection('auditEvents').doc(), (0, common_js_1.buildAuditRecord)({
                actorId: deviceUid,
                action: 'display.operation_completed',
                targetId: op.id,
                targetType: 'display_operation',
                newState: {
                    displayId,
                    type: op.type,
                    state: 'succeeded',
                    resultSummary: summary,
                },
            }));
            hasWrites = true;
            continue;
        }
        // Expire past-TTL operations
        if (Number.isFinite(expiresMs) && nowMs >= expiresMs) {
            batch.update(doc.ref, {
                state: 'expired',
                errorCode: 'OPERATION_EXPIRED',
                errorMessage: `Operation expired at ${op.expiresAt}.`,
                completedAt: nowIso,
                updatedAt: nowIso,
            });
            hasWrites = true;
            continue;
        }
        // Check claim lease timeout
        if ((op.state === 'claimed' || op.state === 'in_progress') &&
            op.claimExpiresAt &&
            nowMs >= new Date(op.claimExpiresAt).getTime()) {
            if (op.type !== 'REBOOT' && op.attemptCount < op.maxAttempts) {
                batch.update(doc.ref, {
                    state: 'queued',
                    claimLeaseId: null,
                    claimExpiresAt: null,
                    updatedAt: nowIso,
                });
                hasWrites = true;
                pendingCount += 1;
            }
            else {
                batch.update(doc.ref, {
                    state: 'failed',
                    errorCode: 'CLAIM_LEASE_EXPIRED',
                    errorMessage: 'Digital display did not complete the operation before its claim lease expired.',
                    completedAt: nowIso,
                    updatedAt: nowIso,
                });
                hasWrites = true;
            }
            continue;
        }
        if (op.state === 'queued') {
            pendingCount += 1;
        }
    }
    if (hasWrites) {
        await batch.commit();
    }
    return pendingCount;
}
// ---------------------------------------------------------------------------
// 1. User Callable: requestDisplayOperation
// ---------------------------------------------------------------------------
exports.requestDisplayOperation = (0, https_1.onCall)(opts, async (request) => {
    const caller = await (0, common_js_1.getAuthenticatedCaller)(request.auth);
    const displayId = (0, common_js_1.requireId)(request.data?.displayId, 'Display ID');
    const rawType = String(request.data?.type || '').trim();
    if (!ALLOWED_OPERATION_TYPES.has(rawType)) {
        throw new https_1.HttpsError('invalid-argument', `Unsupported or forbidden digital display operation type: "${rawType}".`);
    }
    // Diagnostic Action Validation
    if (rawType === 'RUN_DIAGNOSTICS') {
        const action = request.data?.diagnosticAction;
        if (!action || !exports.ALLOWED_DIAGNOSTIC_ACTIONS.has(action)) {
            throw new https_1.HttpsError('invalid-argument', `Invalid or missing diagnostic action: "${action}". Allowed: ${Array.from(exports.ALLOWED_DIAGNOSTIC_ACTIONS).join(', ')}.`);
        }
    }
    // EXEC_COMMAND, REBOOT, RESTART_PLAYER, and UNPAIR require Admin permission
    if (rawType === 'EXEC_COMMAND' || rawType === 'REBOOT' || rawType === 'RESTART_PLAYER' || rawType === 'UNPAIR') {
        await (0, common_js_1.assertAdminCaller)(request.auth);
        if (rawType === 'REBOOT' && request.data?.confirmed !== true) {
            throw new https_1.HttpsError('invalid-argument', 'Explicit confirmation (confirmed: true) is required before requesting a digital display reboot.');
        }
        if (rawType === 'UNPAIR' && request.data?.confirmed !== true) {
            throw new https_1.HttpsError('invalid-argument', 'Explicit confirmation (confirmed: true) is required before unpairing a digital display.');
        }
        if (rawType === 'EXEC_COMMAND' && (!request.data?.command || !String(request.data.command).trim())) {
            throw new https_1.HttpsError('invalid-argument', 'A command string is required for EXEC_COMMAND operations.');
        }
    }
    // CONNECT_WIFI requires valid SSID
    if (rawType === 'CONNECT_WIFI') {
        const ssid = String(request.data?.wifiSsid || '').trim();
        if (!ssid) {
            throw new https_1.HttpsError('invalid-argument', 'A Wi-Fi network SSID (wifiSsid) is required for CONNECT_WIFI operations.');
        }
    }
    // Enforce Admin or assigned Department Head scope
    if (caller.role !== 'admin' && caller.role !== 'department_head') {
        throw new https_1.HttpsError('permission-denied', 'Only Administrators and Department Heads can request device operations.');
    }
    const displaySnap = await (0, displayModel_js_1.loadAuthorizedDisplay)(caller, displayId);
    const displayData = displaySnap.data();
    if (displayData.lifecycle !== 'active') {
        throw new https_1.HttpsError('failed-precondition', `Operations can only be requested for active digital displays (current status: ${displayData.lifecycle}).`);
    }
    // Confirmed online unpair strictly requires the digital display to be currently online
    if (rawType === 'UNPAIR') {
        const connectivity = (0, operational_js_1.deriveConnectivity)((0, common_js_1.toMillis)(displayData.lastHeartbeatAt), Date.now(), (0, operational_js_1.getConfig)().onlineWindowSeconds);
        if (connectivity !== 'online') {
            throw new https_1.HttpsError('failed-precondition', `Digital display "${displayData.name}" must be online to unpair. Please ensure it is powered on and connected to the internet.`);
        }
    }
    // Check advertised device capabilities & player version
    const reportedCaps = displayData.reported?.capabilities;
    // Capability gating for player operations
    if (reportedCaps) {
        if (rawType === 'RESTART_PLAYER' && reportedCaps.restartPlayer === false) {
            throw new https_1.HttpsError('failed-precondition', reportedCaps.restartPlayerReason ||
                `Digital display "${displayData.name}" does not support restarting player service.`);
        }
        if (rawType === 'RUN_DIAGNOSTICS' && reportedCaps.runDiagnostics === false) {
            throw new https_1.HttpsError('failed-precondition', reportedCaps.runDiagnosticsReason ||
                `Digital display "${displayData.name}" does not support diagnostics.`);
        }
    }
    if (reportedCaps) {
        if (rawType === 'CAPTURE_PREVIEW' && !reportedCaps.capturePreview) {
            throw new https_1.HttpsError('failed-precondition', reportedCaps.capturePreviewReason ||
                'Preview capture is not supported by this digital display.');
        }
        if (rawType === 'REFRESH_RENDERER' && !reportedCaps.refreshRenderer) {
            throw new https_1.HttpsError('failed-precondition', reportedCaps.refreshRendererReason ||
                'Renderer refresh is not supported by this digital display.');
        }
        if (rawType === 'REBOOT' && !reportedCaps.reboot) {
            throw new https_1.HttpsError('failed-precondition', reportedCaps.rebootReason ||
                'Controlled OS reboot is not supported by this digital display.');
        }
    }
    // Rate limit operation requests per caller + display
    const cfg = (0, operational_js_1.getConfig)();
    const rateKey = (0, credentials_js_1.hashClientKey)('request_display_op', `${caller.uid}:${displayId}`);
    await (0, credentials_js_1.checkRateLimit)(rateKey, cfg.operationRequestWindowSeconds, cfg.operationRequestLimit);
    await (0, credentials_js_1.recordRateLimitHit)(rateKey, cfg.operationRequestWindowSeconds, cfg.operationRequestLimit);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const ttlSeconds = rawType === 'UNPAIR'
        ? 45
        : rawType === 'REBOOT'
            ? cfg.operationRebootTtlSeconds
            : cfg.operationDefaultTtlSeconds;
    const expiresAtIso = new Date(nowMs + ttlSeconds * 1000).toISOString();
    const idempotencyKey = request.data?.idempotencyKey
        ? String(request.data.idempotencyKey).trim().slice(0, 128)
        : null;
    const reason = request.data?.reason
        ? String(request.data.reason).trim().slice(0, 500)
        : null;
    const col = operationsCol(displayId);
    return common_js_1.db.runTransaction(async (tx) => {
        const recentSnap = await tx.get(col.where('state', 'in', ['queued', 'claimed', 'in_progress', 'awaiting_reconnect']));
        for (const doc of recentSnap.docs) {
            const existing = doc.data();
            if (!ACTIVE_OPERATION_STATES.has(existing.state))
                continue;
            // Expire stale operations encountered during transaction
            if (nowMs >= new Date(existing.expiresAt).getTime()) {
                tx.update(doc.ref, {
                    state: 'expired',
                    errorCode: 'OPERATION_EXPIRED',
                    errorMessage: `Operation expired at ${existing.expiresAt}.`,
                    completedAt: nowIso,
                    updatedAt: nowIso,
                });
                continue;
            }
            // Deduplicate matching active operation type or idempotencyKey
            const isMatchingOp = (rawType === 'RUN_DIAGNOSTICS' && existing.type === 'RUN_DIAGNOSTICS' && existing.diagnosticAction === request.data?.diagnosticAction) ||
                (rawType === 'EXEC_COMMAND' && existing.type === 'EXEC_COMMAND' && existing.command === (request.data?.command || '').trim()) ||
                (rawType !== 'RUN_DIAGNOSTICS' && rawType !== 'EXEC_COMMAND' && existing.type === rawType) ||
                (idempotencyKey && existing.idempotencyKey === idempotencyKey);
            if (isMatchingOp) {
                return {
                    operation: existing,
                    deduplicated: true,
                };
            }
        }
        const operationId = crypto.randomUUID();
        const isNonIdempotent = rawType === 'REBOOT' || rawType === 'RESTART_PLAYER' || rawType === 'RUN_DIAGNOSTICS' || rawType === 'EXEC_COMMAND' || rawType === 'UNPAIR';
        const newOp = {
            id: operationId,
            displayId,
            departmentId: String(displayData.departmentId || ''),
            type: rawType,
            diagnosticAction: rawType === 'RUN_DIAGNOSTICS' ? request.data?.diagnosticAction : null,
            state: 'queued',
            requestedBy: caller.uid,
            requestedByRole: caller.role,
            requestedAt: nowIso,
            expiresAt: expiresAtIso,
            idempotencyKey,
            reason,
            claimedAt: null,
            claimLeaseId: null,
            claimExpiresAt: null,
            attemptCount: 0,
            maxAttempts: isNonIdempotent ? 1 : 3,
            maxRuntimeSeconds: exports.OPERATION_MAX_RUNTIME_SECONDS[rawType] || 60,
            startedAt: null,
            completedAt: null,
            preRebootBootId: rawType === 'REBOOT'
                ? (displayData.reported?.hardwareMetrics?.bootId ??
                    displayData.reported?.metrics?.bootId ??
                    null)
                : null,
            preRebootUptimeSeconds: rawType === 'REBOOT' && typeof displayData.reported?.uptimeSeconds === 'number'
                ? displayData.reported.uptimeSeconds
                : null,
            command: rawType === 'EXEC_COMMAND' && request.data?.command ? String(request.data.command).trim().slice(0, 1000) : null,
            output: null,
            exitCode: null,
            resultSummary: null,
            errorCode: null,
            errorMessage: null,
            previewMetadata: null,
            cleanupSummary: null,
            wifiSsid: rawType === 'CONNECT_WIFI' && request.data?.wifiSsid ? String(request.data.wifiSsid).trim() : null,
            wifiPassword: rawType === 'CONNECT_WIFI' && request.data?.wifiPassword ? String(request.data.wifiPassword) : null,
            wifiPriority: rawType === 'CONNECT_WIFI' && typeof request.data?.wifiPriority === 'number' ? request.data.wifiPriority : null,
            wifiNetworks: null,
            wifiConnectedSsid: null,
            updatedAt: nowIso,
        };
        tx.create(col.doc(operationId), newOp);
        tx.create(common_js_1.db.collection('auditEvents').doc(), (0, common_js_1.buildAuditRecord)({
            actorId: caller.uid,
            action: 'display.operation_requested',
            targetId: operationId,
            targetType: 'display_operation',
            newState: {
                displayId,
                departmentId: newOp.departmentId,
                type: rawType,
                expiresAt: expiresAtIso,
                reason,
            },
        }));
        return {
            operation: newOp,
            deduplicated: false,
        };
    });
});
// ---------------------------------------------------------------------------
// 2. User Callable: listDisplayOperations
// ---------------------------------------------------------------------------
exports.listDisplayOperations = (0, https_1.onCall)(opts, async (request) => {
    const caller = await (0, common_js_1.getAuthenticatedCaller)(request.auth);
    const displayId = (0, common_js_1.requireId)(request.data?.displayId, 'Display ID');
    await (0, displayModel_js_1.loadAuthorizedDisplay)(caller, displayId);
    const limit = Math.max(1, Math.min(50, Number(request.data?.limit || 25)));
    const col = operationsCol(displayId);
    const snap = await col.orderBy('requestedAt', 'desc').limit(limit).get();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const operations = [];
    const batch = common_js_1.db.batch();
    let hasExpiredUpdates = false;
    for (const doc of snap.docs) {
        const op = doc.data();
        if (ACTIVE_OPERATION_STATES.has(op.state) &&
            nowMs >= new Date(op.expiresAt).getTime()) {
            const expiredOp = {
                ...op,
                state: 'expired',
                errorCode: 'OPERATION_EXPIRED',
                errorMessage: `Operation expired at ${op.expiresAt}.`,
                completedAt: nowIso,
                updatedAt: nowIso,
            };
            batch.update(doc.ref, {
                state: 'expired',
                errorCode: 'OPERATION_EXPIRED',
                errorMessage: expiredOp.errorMessage,
                completedAt: nowIso,
                updatedAt: nowIso,
            });
            hasExpiredUpdates = true;
            operations.push(expiredOp);
        }
        else {
            operations.push(op);
        }
    }
    if (hasExpiredUpdates) {
        await batch.commit();
    }
    return { operations };
});
// ---------------------------------------------------------------------------
// 3. Device Callable: claimDeviceOperation
// ---------------------------------------------------------------------------
exports.claimDeviceOperation = (0, https_1.onCall)(opts, async (request) => {
    const displayId = (0, common_js_1.requireId)(request.data?.displayId, 'Display ID');
    const { deviceUid } = await assertActiveDeviceForDisplay(request.auth, displayId);
    const capabilities = sanitizeCapabilities(request.data?.capabilities);
    const cfg = (0, operational_js_1.getConfig)();
    const col = operationsCol(displayId);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const claimedOp = await common_js_1.db.runTransaction(async (tx) => {
        const snap = await tx.get(col.where('state', 'in', ['queued', 'claimed', 'in_progress', 'awaiting_reconnect']));
        if (snap.empty)
            return null;
        // Process active operations oldest-first (FIFO queue)
        const sortedDocs = [...snap.docs].sort((a, b) => {
            const aTime = a.data().requestedAt || '';
            const bTime = b.data().requestedAt || '';
            return aTime.localeCompare(bTime);
        });
        let candidateDoc = null;
        let candidateOp = null;
        for (const doc of sortedDocs) {
            const op = doc.data();
            if (!ACTIVE_OPERATION_STATES.has(op.state))
                continue;
            // 1. Check overall operation TTL expiry
            if (nowMs >= new Date(op.expiresAt).getTime()) {
                tx.update(doc.ref, {
                    state: 'expired',
                    errorCode: 'OPERATION_EXPIRED',
                    errorMessage: `Operation expired at ${op.expiresAt}.`,
                    completedAt: nowIso,
                    updatedAt: nowIso,
                });
                continue;
            }
            // 2. If an operation is awaiting_reconnect, block new claims until reconciled or expired
            if (op.state === 'awaiting_reconnect') {
                return null;
            }
            // 3. If an operation is currently claimed or in_progress
            if (op.state === 'claimed' || op.state === 'in_progress') {
                const leaseExpiresMs = op.claimExpiresAt
                    ? new Date(op.claimExpiresAt).getTime()
                    : 0;
                if (leaseExpiresMs > nowMs) {
                    // Single-flight: another active lease is still valid
                    return null;
                }
                // Lease expired: destructive operations (REBOOT) never auto-retry
                if (op.type === 'REBOOT' || op.type === 'UNPAIR' || op.attemptCount >= op.maxAttempts) {
                    tx.update(doc.ref, {
                        state: 'failed',
                        errorCode: 'CLAIM_LEASE_EXPIRED',
                        errorMessage: 'Operation claim lease expired before completion and maximum attempts were reached.',
                        completedAt: nowIso,
                        updatedAt: nowIso,
                    });
                    continue;
                }
                // Non-destructive operation with remaining attempts can be re-claimed
                if (!candidateDoc) {
                    candidateDoc = doc;
                    candidateOp = op;
                }
                continue;
            }
            // 4. Queued operation
            if (op.state === 'queued' && !candidateDoc) {
                candidateDoc = doc;
                candidateOp = op;
            }
        }
        if (!candidateDoc || !candidateOp) {
            return null;
        }
        // Check capability compatibility before granting lease
        if (capabilities) {
            let unsupportedReason = null;
            if (candidateOp.type === 'CAPTURE_PREVIEW' && !capabilities.capturePreview) {
                unsupportedReason =
                    capabilities.capturePreviewReason ||
                        'Preview capture is not supported on this digital display.';
            }
            else if (candidateOp.type === 'REFRESH_RENDERER' && !capabilities.refreshRenderer) {
                unsupportedReason =
                    capabilities.refreshRendererReason ||
                        'Renderer refresh is not supported on this digital display.';
            }
            else if (candidateOp.type === 'REBOOT' && !capabilities.reboot) {
                unsupportedReason =
                    capabilities.rebootReason ||
                        'Controlled reboot is not supported on this digital display.';
            }
            else if (candidateOp.type === 'RESTART_PLAYER' && capabilities.restartPlayer === false) {
                unsupportedReason =
                    capabilities.restartPlayerReason ||
                        'Restarting player service is not supported on this digital display.';
            }
            else if (candidateOp.type === 'RUN_DIAGNOSTICS' && capabilities.runDiagnostics === false) {
                unsupportedReason =
                    capabilities.runDiagnosticsReason ||
                        'Diagnostics are not supported on this digital display.';
            }
            if (unsupportedReason) {
                tx.update(candidateDoc.ref, {
                    state: 'failed',
                    errorCode: 'UNSUPPORTED_CAPABILITY',
                    errorMessage: unsupportedReason,
                    completedAt: nowIso,
                    updatedAt: nowIso,
                });
                tx.create(common_js_1.db.collection('auditEvents').doc(), (0, common_js_1.buildAuditRecord)({
                    actorId: deviceUid,
                    action: 'display.operation_failed',
                    targetId: candidateOp.id,
                    targetType: 'display_operation',
                    newState: {
                        displayId,
                        type: candidateOp.type,
                        state: 'failed',
                        errorCode: 'UNSUPPORTED_CAPABILITY',
                        errorMessage: unsupportedReason,
                    },
                }));
                return null;
            }
        }
        const claimLeaseId = crypto.randomUUID();
        const claimExpiresAt = new Date(nowMs + cfg.operationClaimLeaseSeconds * 1000).toISOString();
        const nextAttempt = (candidateOp.attemptCount || 0) + 1;
        const updated = {
            ...candidateOp,
            state: 'claimed',
            claimedAt: nowIso,
            claimLeaseId,
            claimExpiresAt,
            attemptCount: nextAttempt,
            updatedAt: nowIso,
        };
        tx.update(candidateDoc.ref, {
            state: 'claimed',
            claimedAt: nowIso,
            claimLeaseId,
            claimExpiresAt,
            attemptCount: nextAttempt,
            updatedAt: nowIso,
        });
        return updated;
    });
    return {
        operation: claimedOp,
        serverTimestamp: nowIso,
    };
});
// ---------------------------------------------------------------------------
// 4. Device Callable: reportDeviceOperation
// ---------------------------------------------------------------------------
exports.reportDeviceOperation = (0, https_1.onCall)(opts, async (request) => {
    const displayId = (0, common_js_1.requireId)(request.data?.displayId, 'Display ID');
    const operationId = (0, common_js_1.requireId)(request.data?.operationId, 'Operation ID');
    const claimLeaseId = (0, common_js_1.requireId)(request.data?.claimLeaseId, 'Claim Lease ID');
    const nextState = request.data?.state;
    const allowedStates = new Set([
        'in_progress',
        'awaiting_reconnect',
        'succeeded',
        'failed',
    ]);
    if (!nextState || !allowedStates.has(nextState)) {
        throw new https_1.HttpsError('invalid-argument', `Invalid operation state: "${String(nextState)}".`);
    }
    const { deviceUid } = await assertActiveDeviceForDisplay(request.auth, displayId);
    const opRef = operationsCol(displayId).doc(operationId);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const cfg = (0, operational_js_1.getConfig)();
    const updatedOp = await common_js_1.db.runTransaction(async (tx) => {
        const snap = await tx.get(opRef);
        if (!snap.exists) {
            throw new https_1.HttpsError('not-found', 'Device operation not found.');
        }
        const op = snap.data();
        // Idempotent re-report for the same lease when already terminal
        if ((op.state === 'succeeded' || op.state === 'failed') &&
            op.claimLeaseId === claimLeaseId) {
            return op;
        }
        // Late report tolerance: allow completion if claimLeaseId matches, even if claimExpiresAt expired
        if (op.claimLeaseId !== claimLeaseId) {
            if (op.state === 'succeeded' || op.state === 'failed') {
                return op; // Idempotent return
            }
            throw new https_1.HttpsError('failed-precondition', 'Operation claimLeaseId does not match the active lease for this digital display operation.');
        }
        // Safety invariant: A newly claimed REBOOT command can never be marked 'succeeded'
        // prior to entering 'awaiting_reconnect' and verifying a post-reboot reconnect.
        const effectiveState = op.type === 'REBOOT' && nextState === 'succeeded' && op.state !== 'awaiting_reconnect'
            ? 'awaiting_reconnect'
            : nextState;
        if (nowMs >= new Date(op.expiresAt).getTime() &&
            effectiveState !== 'succeeded' &&
            effectiveState !== 'failed') {
            const expired = {
                ...op,
                state: 'expired',
                errorCode: 'OPERATION_EXPIRED',
                errorMessage: `Operation expired at ${op.expiresAt}.`,
                completedAt: nowIso,
                updatedAt: nowIso,
            };
            tx.update(opRef, {
                state: 'expired',
                errorCode: 'OPERATION_EXPIRED',
                errorMessage: expired.errorMessage,
                completedAt: nowIso,
                updatedAt: nowIso,
            });
            return expired;
        }
        const resultSummary = request.data?.resultSummary
            ? String(request.data.resultSummary).trim().slice(0, 500)
            : op.resultSummary || null;
        const errorCode = request.data?.errorCode
            ? String(request.data.errorCode).trim().slice(0, 64)
            : effectiveState === 'failed'
                ? op.errorCode || 'OPERATION_FAILED'
                : null;
        const errorMessage = request.data?.errorMessage
            ? String(request.data.errorMessage).trim().slice(0, 500)
            : effectiveState === 'failed'
                ? op.errorMessage || 'Operation failed on digital display.'
                : null;
        const isTerminal = effectiveState === 'succeeded' || effectiveState === 'failed';
        const claimExpiresAt = effectiveState === 'in_progress'
            ? new Date(nowMs + cfg.operationClaimLeaseSeconds * 1000).toISOString()
            : op.claimExpiresAt || null;
        const updated = {
            ...op,
            state: effectiveState,
            startedAt: op.startedAt || nowIso,
            completedAt: isTerminal ? nowIso : null,
            claimExpiresAt,
            resultSummary,
            output: request.data?.output !== undefined
                ? (request.data.output ? String(request.data.output).slice(0, 1024 * 64) : null)
                : (op.output ?? null),
            exitCode: request.data?.exitCode !== undefined ? request.data.exitCode : (op.exitCode ?? null),
            errorCode,
            errorMessage,
            preRebootBootId: request.data?.preRebootBootId !== undefined
                ? request.data.preRebootBootId
                : op.preRebootBootId ?? null,
            preRebootUptimeSeconds: request.data?.preRebootUptimeSeconds !== undefined
                ? request.data.preRebootUptimeSeconds
                : op.preRebootUptimeSeconds ?? null,
            cleanupSummary: request.data?.cleanupSummary !== undefined
                ? request.data.cleanupSummary
                : op.cleanupSummary ?? null,
            wifiNetworks: request.data?.wifiNetworks !== undefined
                ? request.data.wifiNetworks
                : (op.wifiNetworks ?? null),
            wifiConnectedSsid: request.data?.wifiConnectedSsid !== undefined
                ? request.data.wifiConnectedSsid
                : (op.wifiConnectedSsid ?? null),
            updatedAt: nowIso,
        };
        tx.update(opRef, {
            state: updated.state,
            startedAt: updated.startedAt,
            completedAt: updated.completedAt,
            claimExpiresAt: updated.claimExpiresAt,
            resultSummary: updated.resultSummary,
            output: updated.output,
            exitCode: updated.exitCode,
            errorCode: updated.errorCode,
            errorMessage: updated.errorMessage,
            preRebootBootId: updated.preRebootBootId,
            preRebootUptimeSeconds: updated.preRebootUptimeSeconds,
            cleanupSummary: updated.cleanupSummary,
            wifiNetworks: updated.wifiNetworks,
            wifiConnectedSsid: updated.wifiConnectedSsid,
            ...(isTerminal && op.wifiPassword ? { wifiPassword: firestore_1.FieldValue.delete() } : {}),
            updatedAt: nowIso,
        });
        if (isTerminal) {
            tx.create(common_js_1.db.collection('auditEvents').doc(), (0, common_js_1.buildAuditRecord)({
                actorId: deviceUid,
                action: effectiveState === 'succeeded'
                    ? 'display.operation_completed'
                    : 'display.operation_failed',
                targetId: operationId,
                targetType: 'display_operation',
                newState: {
                    displayId,
                    type: op.type,
                    state: effectiveState,
                    resultSummary,
                    errorCode,
                    errorMessage,
                },
            }));
        }
        return updated;
    });
    // Two-phase confirmed unpair: ONLY finalize cloud unpair & revoke credentials
    // AFTER the digital display has explicitly confirmed receipt of the UNPAIR command.
    if (updatedOp.type === 'UNPAIR' && updatedOp.state === 'succeeded') {
        await (0, fleetAdmin_js_1.finalizeDisplayUnpair)(displayId, updatedOp.requestedBy, {
            operationId: updatedOp.id,
            confirmedByDeviceUid: deviceUid,
            mode: 'confirmed_online_unpair',
        });
    }
    return {
        operation: updatedOp,
        serverReceivedAt: nowIso,
    };
});
// ---------------------------------------------------------------------------
// 5. Device Callable: uploadDevicePreview
// ---------------------------------------------------------------------------
exports.uploadDevicePreview = (0, https_1.onCall)(opts, async (request) => {
    const displayId = (0, common_js_1.requireId)(request.data?.displayId, 'Display ID');
    const operationId = (0, common_js_1.requireId)(request.data?.operationId, 'Operation ID');
    const claimLeaseId = (0, common_js_1.requireId)(request.data?.claimLeaseId, 'Claim Lease ID');
    const mimeType = request.data?.mimeType;
    if (mimeType !== 'image/jpeg' && mimeType !== 'image/png') {
        throw new https_1.HttpsError('invalid-argument', 'Preview mimeType must be "image/jpeg" or "image/png".');
    }
    const imageBase64 = request.data?.imageBase64;
    if (!imageBase64 || typeof imageBase64 !== 'string') {
        throw new https_1.HttpsError('invalid-argument', 'imageBase64 is required.');
    }
    const buffer = Buffer.from(imageBase64, 'base64');
    if (buffer.length <= 0 || buffer.length > 2 * 1024 * 1024) {
        throw new https_1.HttpsError('invalid-argument', `Preview image size (${buffer.length} bytes) must be between 1 byte and 2 MB.`);
    }
    const { deviceUid, displayData } = await assertActiveDeviceForDisplay(request.auth, displayId);
    const opRef = operationsCol(displayId).doc(operationId);
    const opSnap = await opRef.get();
    if (!opSnap.exists) {
        throw new https_1.HttpsError('not-found', 'Preview capture operation not found.');
    }
    const op = opSnap.data();
    if (op.type !== 'CAPTURE_PREVIEW') {
        throw new https_1.HttpsError('failed-precondition', 'Operation is not a CAPTURE_PREVIEW operation.');
    }
    if (op.claimLeaseId !== claimLeaseId) {
        throw new https_1.HttpsError('failed-precondition', 'Operation claimLeaseId does not match the active lease.');
    }
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const cfg = (0, operational_js_1.getConfig)();
    const expiresAtIso = new Date(nowMs + cfg.previewRetentionSeconds * 1000).toISOString();
    const ext = mimeType === 'image/png' ? 'png' : 'jpg';
    const storagePath = `previews/${displayId}/${operationId}.${ext}`;
    const downloadToken = crypto.randomUUID();
    const bucket = admin.storage().bucket();
    const file = bucket.file(storagePath);
    await file.save(buffer, {
        contentType: mimeType,
        metadata: {
            metadata: {
                displayId,
                operationId,
                capturedAt: nowIso,
                firebaseStorageDownloadTokens: downloadToken,
            },
        },
    });
    // Clean up previous preview file in Storage so previews do not accumulate unboundedly
    const previousPreview = displayData.lastPreview;
    if (previousPreview?.storagePath && previousPreview.storagePath !== storagePath) {
        try {
            await bucket.file(previousPreview.storagePath).delete({ ignoreNotFound: true });
        }
        catch {
            // Ignore cleanup error
        }
    }
    const previewMeta = {
        operationId,
        storagePath,
        mimeType,
        sizeBytes: buffer.length,
        width: typeof request.data?.width === 'number' ? request.data.width : null,
        height: typeof request.data?.height === 'number' ? request.data.height : null,
        capturedAt: nowIso,
        uploadedAt: nowIso,
        expiresAt: expiresAtIso,
        requestedBy: op.requestedBy,
    };
    const summary = `Captured on-demand software preview (${Math.round(buffer.length / 1024)} KB) from digital display.`;
    const updatedOp = {
        ...op,
        state: 'succeeded',
        startedAt: op.startedAt || nowIso,
        completedAt: nowIso,
        resultSummary: summary,
        previewMetadata: previewMeta,
        updatedAt: nowIso,
    };
    const dRef = common_js_1.db.collection(displayModel_js_1.COL.displays).doc(displayId);
    const batch = common_js_1.db.batch();
    batch.update(opRef, {
        state: 'succeeded',
        startedAt: updatedOp.startedAt,
        completedAt: nowIso,
        resultSummary: summary,
        previewMetadata: previewMeta,
        updatedAt: nowIso,
    });
    batch.update(dRef, {
        lastPreview: previewMeta,
        updatedAt: firestore_1.FieldValue.serverTimestamp(),
    });
    batch.create(common_js_1.db.collection('auditEvents').doc(), (0, common_js_1.buildAuditRecord)({
        actorId: deviceUid,
        action: 'display.preview_captured',
        targetId: operationId,
        targetType: 'display_preview',
        newState: {
            displayId,
            operationId,
            storagePath,
            sizeBytes: buffer.length,
            expiresAt: expiresAtIso,
        },
    }));
    await batch.commit();
    return {
        preview: previewMeta,
        operation: updatedOp,
    };
});
// ---------------------------------------------------------------------------
// 6. User Callable: getDisplayPreviewUrl
// ---------------------------------------------------------------------------
exports.getDisplayPreviewUrl = (0, https_1.onCall)(opts, async (request) => {
    const caller = await (0, common_js_1.getAuthenticatedCaller)(request.auth);
    const displayId = (0, common_js_1.requireId)(request.data?.displayId, 'Display ID');
    const displaySnap = await (0, displayModel_js_1.loadAuthorizedDisplay)(caller, displayId);
    const displayData = displaySnap.data();
    const preview = displayData.lastPreview;
    if (!preview || !preview.storagePath) {
        throw new https_1.HttpsError('not-found', 'No software preview has been captured for this digital display yet.');
    }
    const nowMs = Date.now();
    if (preview.expiresAt && nowMs >= new Date(preview.expiresAt).getTime()) {
        throw new https_1.HttpsError('failed-precondition', 'The most recent software preview for this digital display has expired. Request a new preview capture.');
    }
    const bucket = admin.storage().bucket();
    const file = bucket.file(preview.storagePath);
    const [exists] = await file.exists();
    if (!exists) {
        throw new https_1.HttpsError('not-found', 'Preview image file is no longer available in private storage.');
    }
    const urlExpiresAt = new Date(nowMs + 15 * 60 * 1000).toISOString();
    const isEmulator = Boolean(process.env.STORAGE_EMULATOR_HOST) ||
        Boolean(process.env.FIREBASE_STORAGE_EMULATOR_HOST) ||
        process.env.FUNCTIONS_EMULATOR === 'true';
    const rawHost = process.env.STORAGE_EMULATOR_HOST ||
        process.env.FIREBASE_STORAGE_EMULATOR_HOST ||
        '127.0.0.1:9199';
    const storageHost = rawHost.replace(/^https?:\/\//, '');
    const bucketName = bucket.name || 'demo-aura-dims.appspot.com';
    let url;
    if (isEmulator) {
        let token = 'aura-dims-preview-token';
        try {
            const [metadata] = await file.getMetadata();
            const m = metadata?.metadata;
            token = m?.firebaseStorageDownloadTokens || token;
        }
        catch {
            // Ignore metadata error
        }
        url = `http://${storageHost}/v0/b/${bucketName}/o/${encodeURIComponent(preview.storagePath)}?alt=media&token=${encodeURIComponent(token)}`;
    }
    else {
        const [signedUrl] = await file.getSignedUrl({
            action: 'read',
            expires: urlExpiresAt,
        });
        url = signedUrl;
    }
    return {
        url,
        expiresAt: urlExpiresAt,
        preview,
    };
});
// ---------------------------------------------------------------------------
// 6b. User Callable: discardDisplayPreview
// ---------------------------------------------------------------------------
exports.discardDisplayPreview = (0, https_1.onCall)(opts, async (request) => {
    const caller = await (0, common_js_1.getAuthenticatedCaller)(request.auth);
    if (caller.role !== 'admin' && caller.role !== 'department_head') {
        throw new https_1.HttpsError('permission-denied', 'Only Administrators and Department Heads can discard display previews.');
    }
    const displayId = (0, common_js_1.requireId)(request.data?.displayId, 'Display ID');
    const displaySnap = await (0, displayModel_js_1.loadAuthorizedDisplay)(caller, displayId);
    const displayData = displaySnap.data();
    const preview = displayData.lastPreview;
    let deletedPath = null;
    if (preview?.storagePath) {
        try {
            const bucket = admin.storage().bucket();
            await bucket.file(preview.storagePath).delete({ ignoreNotFound: true });
            deletedPath = preview.storagePath;
        }
        catch {
            // Ignore not-found errors
        }
    }
    await displaySnap.ref.update({
        lastPreview: null,
        updatedAt: firestore_1.FieldValue.serverTimestamp(),
    });
    return {
        success: true,
        deletedPath,
    };
});
// ---------------------------------------------------------------------------
// 7. Device Callable: reportDeviceShutdown
// ---------------------------------------------------------------------------
exports.reportDeviceShutdown = (0, https_1.onCall)(opts, async (request) => {
    const displayId = (0, common_js_1.requireId)(request.data?.displayId, 'Display ID');
    const reason = request.data?.reason
        ? String(request.data.reason).slice(0, 200)
        : 'Device shutdown or restart initiated';
    await assertActiveDeviceForDisplay(request.auth, displayId);
    const displayRef = common_js_1.db.collection(displayModel_js_1.COL.displays).doc(displayId);
    const nowIso = new Date().toISOString();
    await displayRef.update({
        lastHeartbeatAt: null,
        'reported.playback.isPlaying': false,
        'reported.deliveryStage': 'offline',
        'reported.shutdownReason': reason,
        'reported.shutdownAt': nowIso,
        updatedAt: firestore_1.FieldValue.serverTimestamp(),
    });
    return { success: true };
});
// ---------------------------------------------------------------------------
// 8. Device Callable: renewOperationLease
// ---------------------------------------------------------------------------
exports.renewOperationLease = (0, https_1.onCall)(opts, async (request) => {
    const displayId = (0, common_js_1.requireId)(request.data?.displayId, 'Display ID');
    const operationId = (0, common_js_1.requireId)(request.data?.operationId, 'Operation ID');
    const claimLeaseId = (0, common_js_1.requireId)(request.data?.claimLeaseId, 'Claim Lease ID');
    await assertActiveDeviceForDisplay(request.auth, displayId);
    const opRef = operationsCol(displayId).doc(operationId);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const cfg = (0, operational_js_1.getConfig)();
    return common_js_1.db.runTransaction(async (tx) => {
        const snap = await tx.get(opRef);
        if (!snap.exists) {
            throw new https_1.HttpsError('not-found', 'Operation not found.');
        }
        const op = snap.data();
        if (op.claimLeaseId !== claimLeaseId) {
            throw new https_1.HttpsError('failed-precondition', 'Claim lease does not match.');
        }
        if (op.state !== 'claimed' && op.state !== 'in_progress') {
            throw new https_1.HttpsError('failed-precondition', `Cannot extend lease in state "${op.state}".`);
        }
        const startedAtMs = op.startedAt ? new Date(op.startedAt).getTime() : (op.claimedAt ? new Date(op.claimedAt).getTime() : nowMs);
        const maxRuntime = (op.maxRuntimeSeconds ?? exports.OPERATION_MAX_RUNTIME_SECONDS[op.type] ?? 90) * 1000;
        if (nowMs - startedAtMs > maxRuntime) {
            tx.update(opRef, {
                state: 'failed',
                errorCode: 'OPERATION_TIMED_OUT',
                errorMessage: `Operation exceeded maximum runtime limit of ${Math.round(maxRuntime / 1000)}s.`,
                completedAt: nowIso,
                updatedAt: nowIso,
            });
            throw new https_1.HttpsError('deadline-exceeded', 'Operation exceeded maximum runtime limit.');
        }
        const newExpiresAt = new Date(nowMs + cfg.operationClaimLeaseSeconds * 1000).toISOString();
        tx.update(opRef, {
            claimExpiresAt: newExpiresAt,
            updatedAt: nowIso,
        });
        return {
            claimExpiresAt: newExpiresAt,
            serverTimestamp: nowIso,
        };
    });
});
// ---------------------------------------------------------------------------
// 9. User Callable: cancelDisplayOperation
// ---------------------------------------------------------------------------
exports.cancelDisplayOperation = (0, https_1.onCall)(opts, async (request) => {
    const caller = await (0, common_js_1.getAuthenticatedCaller)(request.auth);
    if (caller.role !== 'admin' && caller.role !== 'department_head') {
        throw new https_1.HttpsError('permission-denied', 'Only Administrators and Department Heads can cancel device operations.');
    }
    const displayId = (0, common_js_1.requireId)(request.data?.displayId, 'Display ID');
    const operationId = (0, common_js_1.requireId)(request.data?.operationId, 'Operation ID');
    const reason = request.data?.reason ? String(request.data.reason).trim().slice(0, 300) : 'Cancelled by operator.';
    await (0, displayModel_js_1.loadAuthorizedDisplay)(caller, displayId);
    const opRef = operationsCol(displayId).doc(operationId);
    const nowIso = new Date().toISOString();
    return common_js_1.db.runTransaction(async (tx) => {
        const snap = await tx.get(opRef);
        if (!snap.exists) {
            throw new https_1.HttpsError('not-found', 'Operation not found.');
        }
        const op = snap.data();
        if (op.state !== 'queued') {
            throw new https_1.HttpsError('failed-precondition', `Only queued operations can be cancelled. Current state is "${op.state}".`);
        }
        const cancelled = {
            ...op,
            state: 'cancelled',
            resultSummary: reason,
            completedAt: nowIso,
            updatedAt: nowIso,
        };
        tx.update(opRef, {
            state: 'cancelled',
            resultSummary: reason,
            completedAt: nowIso,
            updatedAt: nowIso,
        });
        tx.create(common_js_1.db.collection('auditEvents').doc(), (0, common_js_1.buildAuditRecord)({
            actorId: caller.uid,
            action: 'display.operation_cancelled',
            targetId: operationId,
            targetType: 'display_operation',
            newState: {
                displayId,
                type: op.type,
                state: 'cancelled',
                reason,
            },
        }));
        return { operation: cancelled };
    });
});
// ---------------------------------------------------------------------------
// 10. User Callable: retryDisplayOperation
// ---------------------------------------------------------------------------
exports.retryDisplayOperation = (0, https_1.onCall)(opts, async (request) => {
    const caller = await (0, common_js_1.getAuthenticatedCaller)(request.auth);
    if (caller.role !== 'admin' && caller.role !== 'department_head') {
        throw new https_1.HttpsError('permission-denied', 'Only Administrators and Department Heads can retry device operations.');
    }
    const displayId = (0, common_js_1.requireId)(request.data?.displayId, 'Display ID');
    const operationId = (0, common_js_1.requireId)(request.data?.operationId, 'Operation ID');
    const displaySnap = await (0, displayModel_js_1.loadAuthorizedDisplay)(caller, displayId);
    const displayData = displaySnap.data();
    const opRef = operationsCol(displayId).doc(operationId);
    const originalSnap = await opRef.get();
    if (!originalSnap.exists) {
        throw new https_1.HttpsError('not-found', 'Original operation not found.');
    }
    const original = originalSnap.data();
    if (original.type === 'UNPAIR') {
        throw new https_1.HttpsError('failed-precondition', 'Unpair operations must be requested explicitly from the digital display controls.');
    }
    const terminalStates = new Set(['failed', 'expired', 'cancelled']);
    if (!terminalStates.has(original.state)) {
        throw new https_1.HttpsError('failed-precondition', `Cannot retry operation in active state "${original.state}".`);
    }
    // Capability check
    const reportedCaps = displayData.reported?.capabilities;
    if (reportedCaps) {
        if (original.type === 'RESTART_PLAYER' && reportedCaps.restartPlayer === false) {
            throw new https_1.HttpsError('failed-precondition', reportedCaps.restartPlayerReason ||
                `Digital display "${displayData.name}" does not support restarting player service.`);
        }
        if (original.type === 'RUN_DIAGNOSTICS' && reportedCaps.runDiagnostics === false) {
            throw new https_1.HttpsError('failed-precondition', reportedCaps.runDiagnosticsReason ||
                `Digital display "${displayData.name}" does not support diagnostics.`);
        }
    }
    const newOpId = crypto.randomUUID();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const cfg = (0, operational_js_1.getConfig)();
    const ttlSeconds = original.type === 'REBOOT' ? cfg.operationRebootTtlSeconds : cfg.operationDefaultTtlSeconds;
    const isNonIdempotent = original.type === 'REBOOT' || original.type === 'RESTART_PLAYER' || original.type === 'RUN_DIAGNOSTICS';
    const newOp = {
        id: newOpId,
        retryOf: original.id,
        displayId,
        departmentId: String(displayData.departmentId || ''),
        type: original.type,
        diagnosticAction: original.diagnosticAction || null,
        state: 'queued',
        requestedBy: caller.uid,
        requestedByRole: caller.role,
        requestedAt: nowIso,
        expiresAt: new Date(nowMs + ttlSeconds * 1000).toISOString(),
        idempotencyKey: null,
        reason: `Manual retry of operation ${original.id}.`,
        claimedAt: null,
        claimLeaseId: null,
        claimExpiresAt: null,
        attemptCount: 0,
        maxAttempts: isNonIdempotent ? 1 : 3,
        maxRuntimeSeconds: original.maxRuntimeSeconds || exports.OPERATION_MAX_RUNTIME_SECONDS[original.type] || 60,
        startedAt: null,
        completedAt: null,
        preRebootBootId: null,
        preRebootUptimeSeconds: null,
        resultSummary: null,
        command: null,
        output: null,
        exitCode: null,
        errorCode: null,
        errorMessage: null,
        previewMetadata: null,
        cleanupSummary: null,
        updatedAt: nowIso,
    };
    await operationsCol(displayId).doc(newOpId).set(newOp);
    await common_js_1.db.collection('auditEvents').add((0, common_js_1.buildAuditRecord)({
        actorId: caller.uid,
        action: 'display.operation_retried',
        targetId: newOpId,
        targetType: 'display_operation',
        newState: {
            displayId,
            retryOf: original.id,
            type: original.type,
        },
    }));
    return { operation: newOp };
});
// ---------------------------------------------------------------------------
// 11. Scheduled Sweeper: expireStaleOperationsScheduled
// ---------------------------------------------------------------------------
exports.expireStaleOperationsScheduled = (0, scheduler_1.onSchedule)({
    schedule: 'every 5 minutes',
    region: 'asia-south1',
    timeZone: 'Asia/Kolkata',
}, async () => {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const displaysSnap = await common_js_1.db.collection(displayModel_js_1.COL.displays).where('lifecycle', '==', 'active').get();
    for (const dispDoc of displaysSnap.docs) {
        const opsCol = operationsCol(dispDoc.id);
        const activeOps = await opsCol
            .where('state', 'in', ['queued', 'claimed', 'in_progress', 'awaiting_reconnect'])
            .limit(20)
            .get();
        if (activeOps.empty)
            continue;
        const batch = common_js_1.db.batch();
        let hasWrites = false;
        for (const opDoc of activeOps.docs) {
            const op = opDoc.data();
            const expiresMs = new Date(op.expiresAt).getTime();
            if (nowMs >= expiresMs) {
                batch.update(opDoc.ref, {
                    state: 'expired',
                    errorCode: 'OPERATION_EXPIRED',
                    errorMessage: `Operation expired at ${op.expiresAt} while digital display was offline.`,
                    completedAt: nowIso,
                    updatedAt: nowIso,
                });
                hasWrites = true;
            }
            else if ((op.state === 'claimed' || op.state === 'in_progress') &&
                op.claimExpiresAt &&
                nowMs >= new Date(op.claimExpiresAt).getTime()) {
                if (op.attemptCount < op.maxAttempts) {
                    batch.update(opDoc.ref, {
                        state: 'queued',
                        claimLeaseId: null,
                        claimExpiresAt: null,
                        updatedAt: nowIso,
                    });
                    hasWrites = true;
                }
                else {
                    batch.update(opDoc.ref, {
                        state: 'failed',
                        errorCode: 'CLAIM_LEASE_EXPIRED',
                        errorMessage: 'Digital display did not complete operation before claim lease expired.',
                        completedAt: nowIso,
                        updatedAt: nowIso,
                    });
                    hasWrites = true;
                }
            }
        }
        if (hasWrites) {
            await batch.commit();
        }
    }
});
//# sourceMappingURL=deviceOperations.js.map