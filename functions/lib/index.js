"use strict";
/**
 * Aura DIMS - Backend Cloud Functions (v2)
 * Company: Aurainteract Private Limited
 * Product: Aura Digital Information Management System (Aura DIMS)
 *
 * Scope: Privileged Administrative Operations & Departmental Governance
 * Enforces explicit caller authorization on all Admin SDK mutations.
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
exports.getApproval = exports.listApprovals = exports.withdrawApproval = exports.reviewApproval = exports.submitForApproval = exports.setScheduleStatus = exports.listSchedules = exports.getSchedule = exports.updateSchedule = exports.createSchedule = exports.getPlaylistRevision = exports.createPlaylistRevision = exports.setPlaylistArchivedStatus = exports.listPlaylists = exports.getPlaylist = exports.updatePlaylist = exports.createPlaylist = exports.getDesignRevision = exports.listDesignRevisions = exports.createDesignRevision = exports.seedStarterTemplates = exports.setTemplateArchivedStatus = exports.instantiateTemplate = exports.createTemplate = exports.listTemplates = exports.convertDesignOrientation = exports.listDesigns = exports.setDesignArchivedStatus = exports.duplicateDesign = exports.updateDesign = exports.getDesign = exports.createDesign = exports.cleanupExpiredUploads = exports.listMediaAssets = exports.setMediaArchivedStatus = exports.updateMediaMetadata = exports.getMediaPreviewUrl = exports.finalizeMediaUpload = exports.initiateMediaUpload = exports.setDepartmentStatus = exports.updateDepartment = exports.createDepartment = exports.requestPasswordReset = exports.triggerPasswordReset = exports.setUserActiveStatus = exports.updateUser = exports.provisionUser = exports.ensureGeneralProject = exports.apiHealth = exports.healthCheck = void 0;
exports.reportDeviceShutdown = exports.discardDisplayPreview = exports.getDisplayPreviewUrl = exports.uploadDevicePreview = exports.expireStaleOperationsScheduled = exports.retryDisplayOperation = exports.cancelDisplayOperation = exports.reportDeviceOperation = exports.renewOperationLease = exports.claimDeviceOperation = exports.listDisplayOperations = exports.requestDisplayOperation = exports.retryPublicationTarget = exports.getPublicationRolloutProgress = exports.convertPlannedToRegistered = exports.updatePlannedInstallation = exports.createPlannedInstallation = exports.listPlannedInstallations = exports.finalizeCommissioning = exports.updateCommissioningCheck = exports.getCommissioningChecklist = exports.executeBulkAssignDisplays = exports.preflightBulkAssignDisplays = exports.executeBulkDisplayImport = exports.preflightBulkDisplayImport = exports.getDisplay = exports.listDisplays = exports.reportDeviceHeartbeat = exports.reportDeviceDelivery = exports.getDevicePublicationManifest = exports.getDevicePublication = exports.deviceSignIn = exports.redeemPairingCode = exports.listUserAssignments = exports.unassignDisplayUser = exports.assignDisplayUser = exports.generateDisplayPairingCode = exports.resetEnrollment = exports.setDisplayLifecycle = exports.updateDisplay = exports.registerDisplay = exports.setDisplayGroupStatus = exports.updateDisplayGroup = exports.createDisplayGroup = exports.updateSite = exports.createSite = exports.evaluateSchedulePreview = exports.setUserDirectPublishPermission = exports.rollbackPublication = exports.preparePublication = void 0;
exports.sendTestEmail = exports.ALLOWED_PROJECT_CREATOR_ROLES = exports.moveAssetProject = exports.listProjectMembers = exports.updateProjectMemberRole = exports.removeProjectMember = exports.addProjectMember = exports.listProjects = exports.archiveProject = exports.updateProject = exports.createProject = void 0;
const https_1 = require("firebase-functions/v2/https");
const admin = __importStar(require("firebase-admin"));
const firestore_1 = require("firebase-admin/firestore");
const crypto = __importStar(require("node:crypto"));
const emailService_js_1 = require("./emailService.js");
// Initialize Firebase Admin SDK once
if (admin.apps.length === 0) {
    admin.initializeApp();
}
const db = admin.firestore();
const REGION = 'asia-south1'; // India (Mumbai) regional target
// ==============================================================================
// Helper Functions for Authorization and Invariant Enforcement
// ==============================================================================
/**
 * Validates caller authentication and retrieves caller profile from Firestore.
 * Does not rely on client claims alone for privileged checks.
 */
async function getAuthenticatedCaller(auth) {
    if (!auth || !auth.uid) {
        throw new https_1.HttpsError('unauthenticated', 'The operation requires an authenticated user session.');
    }
    const callerDoc = await db.collection('users').doc(auth.uid).get();
    if (!callerDoc.exists) {
        throw new https_1.HttpsError('permission-denied', 'No authorized user profile exists for this account.');
    }
    const profile = callerDoc.data();
    if (profile.status !== 'active') {
        throw new https_1.HttpsError('permission-denied', 'The user account has been deactivated.');
    }
    return profile;
}
/**
 * Asserts that the caller is an active Administrator.
 */
async function assertAdminCaller(auth) {
    const caller = await getAuthenticatedCaller(auth);
    if (caller.role !== 'admin') {
        throw new https_1.HttpsError('permission-denied', 'Only System Administrators can execute this operation.');
    }
    return caller;
}
/**
 * Writes an append-only audit event to `/auditEvents` collection.
 */
async function writeAuditLog(params) {
    await db.collection('auditEvents').add({
        actorId: params.actorId,
        action: params.action,
        targetId: params.targetId,
        targetType: params.targetType,
        previousState: params.previousState || null,
        newState: params.newState || null,
        metadata: params.metadata || {},
        timestamp: firestore_1.FieldValue.serverTimestamp(),
    });
}
// ==============================================================================
// Public Diagnostic & Health Check Endpoints
// ==============================================================================
exports.healthCheck = (0, https_1.onCall)({ cors: true, region: REGION }, async (request) => {
    const isEmulator = process.env.FUNCTIONS_EMULATOR === 'true';
    const projectId = process.env.GCLOUD_PROJECT || 'demo-aura-dims';
    return {
        status: 'healthy',
        service: 'Aura DIMS Cloud Functions (v2)',
        product: 'Aura Digital Information Management System',
        company: 'Aurainteract Private Limited',
        timezone: 'Asia/Kolkata',
        timestamp: new Date().toISOString(),
        emulator: isEmulator,
        projectId,
        authContext: {
            authenticated: !!request.auth,
            uid: request.auth?.uid || null,
        },
    };
});
exports.apiHealth = (0, https_1.onRequest)({ cors: true, region: REGION }, (req, res) => {
    res.status(200).json({
        status: 'ok',
        service: 'Aura DIMS HTTP Gateway',
        company: 'Aurainteract Private Limited',
        timezone: 'Asia/Kolkata',
        timestamp: new Date().toISOString(),
        projectId: process.env.GCLOUD_PROJECT || 'demo-aura-dims',
        emulator: process.env.FUNCTIONS_EMULATOR === 'true',
    });
});
// ==============================================================================
// Project Enrollment & Department Membership Helpers
// ==============================================================================
var projectsAdmin_1 = require("./projectsAdmin");
Object.defineProperty(exports, "ensureGeneralProject", { enumerable: true, get: function () { return projectsAdmin_1.ensureGeneralProject; } });
const projectsAdmin_2 = require("./projectsAdmin");
/**
 * Automatically enrolls a user into their department's default General project.
 */
async function enrollUserInGeneralProject(uid, departmentId, userProfile, actorId) {
    await (0, projectsAdmin_2.ensureGeneralProject)(departmentId, undefined, actorId);
    const generalProjectId = `proj_general_${departmentId}`;
    const now = new Date().toISOString();
    let memberRole = 'member';
    if (userProfile.role === 'admin' || userProfile.role === 'department_head') {
        memberRole = 'lead';
    }
    else if (userProfile.role === 'viewer') {
        memberRole = 'viewer';
    }
    const memberRef = db.collection('projects').doc(generalProjectId).collection('members').doc(uid);
    const memberData = {
        uid,
        projectId: generalProjectId,
        role: memberRole,
        addedBy: actorId,
        addedAt: now,
        updatedAt: now,
        userEmail: userProfile.email,
        userDisplayName: userProfile.displayName,
        userCompanyRole: userProfile.role,
    };
    await memberRef.set(memberData, { merge: true });
}
/**
 * Removes user memberships from all projects in a specific department (or all projects).
 */
async function removeUserFromDepartmentProjects(uid, departmentId) {
    try {
        const memberSnaps = await db.collectionGroup('members').where('uid', '==', uid).get();
        for (const doc of memberSnaps.docs) {
            const pRef = doc.ref.parent.parent;
            if (pRef) {
                if (!departmentId) {
                    await doc.ref.delete();
                }
                else {
                    const pDoc = await pRef.get();
                    if (pDoc.exists && pDoc.data()?.departmentId === departmentId) {
                        await doc.ref.delete();
                    }
                }
            }
        }
    }
    catch (err) {
        console.warn('[removeUserFromDepartmentProjects] Failed to cleanup project memberships:', err);
    }
}
// ==============================================================================
// Admin User Provisioning and Lifecycle Operations
// ==============================================================================
/**
 * Provisions a new user account.
 * Accessible strictly to active System Administrators.
 */
exports.provisionUser = (0, https_1.onCall)({ cors: true, region: REGION }, async (request) => {
    const caller = await assertAdminCaller(request.auth);
    const { email, displayName, role, departmentId, temporaryPassword, replaceExistingHead } = request.data;
    // Validation
    if (!email || !email.includes('@')) {
        throw new https_1.HttpsError('invalid-argument', 'A valid email address is required.');
    }
    if (!displayName || !displayName.trim()) {
        throw new https_1.HttpsError('invalid-argument', 'Display name is required.');
    }
    if (role !== 'admin' && role !== 'department_head' && role !== 'creator' && role !== 'viewer') {
        throw new https_1.HttpsError('invalid-argument', 'Role must be "admin", "department_head", "creator", or "viewer".');
    }
    const cleanEmail = email.trim().toLowerCase();
    const cleanName = displayName.trim();
    // Department Head, Creator, and Viewer must be assigned to an active department
    if (role !== 'admin') {
        if (!departmentId) {
            throw new https_1.HttpsError('invalid-argument', `Role "${role}" must be assigned to a department.`);
        }
        const deptDoc = await db.collection('departments').doc(departmentId).get();
        if (!deptDoc.exists || deptDoc.data().status !== 'active') {
            throw new https_1.HttpsError('failed-precondition', 'Assigned department does not exist or is inactive.');
        }
    }
    let authUser;
    let isNewAuth = false;
    // Check if user exists in Firebase Authentication
    try {
        authUser = await admin.auth().getUserByEmail(cleanEmail);
        if (temporaryPassword && temporaryPassword.length >= 6) {
            await admin.auth().updateUser(authUser.uid, { password: temporaryPassword });
        }
        // Check if user profile already exists in Firestore
        const existingProfile = await db.collection('users').doc(authUser.uid).get();
        if (existingProfile.exists) {
            throw new https_1.HttpsError('already-exists', 'A user profile with this email already exists.');
        }
    }
    catch (err) {
        const fbErr = err;
        if (fbErr.code === 'auth/user-not-found') {
            // User does not exist in Auth, create one with a secure initial password
            const initialPassword = temporaryPassword && temporaryPassword.length >= 6
                ? temporaryPassword
                : (crypto.randomBytes(24).toString('base64') + '!Aa1');
            authUser = await admin.auth().createUser({
                email: cleanEmail,
                displayName: cleanName,
                password: initialPassword,
                emailVerified: true,
            });
            isNewAuth = true;
        }
        else {
            throw err;
        }
    }
    const targetUid = authUser.uid;
    const finalDepartmentId = role !== 'admin' ? (departmentId || null) : null;
    let demotedHeadProfile = null;
    try {
        // Transactionally record user and increment activeAdminCount if admin
        await db.runTransaction(async (transaction) => {
            const countsRef = db.collection('systemMetadata').doc('counts');
            const countsDoc = await transaction.get(countsRef);
            let existingHeadDocToDemote = null;
            // Enforce: One head per department (reject unless replaceExistingHead is true)
            if (role === 'department_head' && finalDepartmentId) {
                const headsSnap = await transaction.get(db.collection('users')
                    .where('departmentId', '==', finalDepartmentId)
                    .where('role', '==', 'department_head')
                    .where('status', '==', 'active'));
                const existingHeadDoc = headsSnap.docs.find((d) => d.id !== targetUid);
                if (existingHeadDoc) {
                    const existingHead = existingHeadDoc.data();
                    if (!replaceExistingHead) {
                        throw new https_1.HttpsError('already-exists', `Department already has an active Department Head (${existingHead.displayName || existingHead.email}). Set replaceExistingHead=true to demote the current head to creator.`);
                    }
                    demotedHeadProfile = existingHead;
                    existingHeadDocToDemote = existingHeadDoc;
                }
            }
            // Writes begin after all reads
            if (existingHeadDocToDemote) {
                transaction.update(existingHeadDocToDemote.ref, {
                    role: 'creator',
                    updatedAt: firestore_1.FieldValue.serverTimestamp(),
                });
            }
            let activeAdminCount = 0;
            let totalUserCount = 0;
            if (countsDoc.exists) {
                const cData = countsDoc.data();
                activeAdminCount = Number(cData?.activeAdminCount || 0);
                totalUserCount = Number(cData?.totalUserCount || 0);
            }
            if (role === 'admin') {
                activeAdminCount += 1;
            }
            totalUserCount += 1;
            transaction.set(countsRef, {
                activeAdminCount,
                totalUserCount,
                updatedAt: firestore_1.FieldValue.serverTimestamp(),
            }, { merge: true });
            const userRef = db.collection('users').doc(targetUid);
            transaction.set(userRef, {
                uid: targetUid,
                email: cleanEmail,
                displayName: cleanName,
                role,
                departmentId: finalDepartmentId,
                status: 'active',
                createdAt: firestore_1.FieldValue.serverTimestamp(),
                updatedAt: firestore_1.FieldValue.serverTimestamp(),
            });
        });
        // If an existing head was demoted, update their claims, revoke tokens and log audit
        if (demotedHeadProfile) {
            const dh = demotedHeadProfile;
            await admin.auth().setCustomUserClaims(dh.uid, {
                role: 'creator',
                departmentId: dh.departmentId,
                active: true,
            });
            await admin.auth().revokeRefreshTokens(dh.uid);
            await writeAuditLog({
                actorId: caller.uid,
                action: 'user.head_demoted',
                targetId: dh.uid,
                targetType: 'user',
                previousState: { role: 'department_head' },
                newState: { role: 'creator' },
                metadata: { departmentId: finalDepartmentId, replacedByUid: targetUid },
            });
        }
        // Set custom claims for security rules and tokens
        await admin.auth().setCustomUserClaims(targetUid, {
            role,
            departmentId: finalDepartmentId,
            active: true,
        });
        // Auto-enroll user in their department's default General project
        if (finalDepartmentId) {
            await enrollUserInGeneralProject(targetUid, finalDepartmentId, { email: cleanEmail, displayName: cleanName, role }, caller.uid);
        }
        // Generate password setup link
        let setupLink;
        try {
            setupLink = await admin.auth().generatePasswordResetLink(cleanEmail);
        }
        catch (linkErr) {
            console.warn('[Aura DIMS] Could not generate password reset link:', linkErr);
        }
        // Dispatch Welcome Email via Brevo
        try {
            let deptName;
            if (finalDepartmentId) {
                const dSnap = await db.collection('departments').doc(finalDepartmentId).get();
                if (dSnap.exists) {
                    deptName = dSnap.data()?.name;
                }
            }
            await (0, emailService_js_1.sendUserWelcomeEmail)({
                toEmail: cleanEmail,
                displayName: cleanName,
                role,
                departmentName: deptName,
                setupLink,
                temporaryPassword: temporaryPassword || undefined,
            });
        }
        catch (emailErr) {
            console.warn('[Aura DIMS] Could not dispatch welcome email via Brevo:', emailErr);
        }
        // Record Audit Event
        await writeAuditLog({
            actorId: caller.uid,
            action: 'user.provision',
            targetId: targetUid,
            targetType: 'user',
            newState: {
                email: cleanEmail,
                displayName: cleanName,
                role,
                departmentId: finalDepartmentId,
                status: 'active',
            },
        });
        return {
            uid: targetUid,
            email: cleanEmail,
            displayName: cleanName,
            role,
            departmentId: finalDepartmentId,
            status: 'active',
            setupLink,
        };
    }
    catch (firestoreErr) {
        // Partial failure cleanup: if we just created the Auth user and Firestore failed, roll back Auth user
        if (isNewAuth) {
            try {
                await admin.auth().deleteUser(targetUid);
            }
            catch (cleanupErr) {
                console.error('[Aura DIMS] Failed to roll back Auth user after failed Firestore creation:', cleanupErr);
            }
        }
        throw firestoreErr;
    }
});
/**
 * Updates an existing user's profile, role, or department assignment.
 * Implements strict Last-Admin invariant protection.
 */
exports.updateUser = (0, https_1.onCall)({ cors: true, region: REGION }, async (request) => {
    const caller = await assertAdminCaller(request.auth);
    const { uid, displayName, role, departmentId, replaceExistingHead } = request.data;
    if (!uid) {
        throw new https_1.HttpsError('invalid-argument', 'Target user UID is required.');
    }
    const userRef = db.collection('users').doc(uid);
    const countsRef = db.collection('systemMetadata').doc('counts');
    let updatedProfile = null;
    let demotedHeadProfile = null;
    let oldDeptId = null;
    let roleChanged = false;
    await db.runTransaction(async (transaction) => {
        const userDoc = await transaction.get(userRef);
        if (!userDoc.exists) {
            throw new https_1.HttpsError('not-found', 'Target user profile does not exist.');
        }
        const current = userDoc.data();
        oldDeptId = current.departmentId;
        const targetRole = role || current.role;
        const targetName = displayName !== undefined ? displayName.trim() : current.displayName;
        let targetDept = departmentId !== undefined ? departmentId : current.departmentId;
        if (targetRole === 'admin') {
            targetDept = null;
        }
        else if (!targetDept) {
            throw new https_1.HttpsError('invalid-argument', `Role "${targetRole}" must be assigned to an active department.`);
        }
        roleChanged = current.role !== targetRole || current.departmentId !== targetDept;
        // 1. ALL READS: Read countsDoc and head check before executing any writes
        const countsDoc = await transaction.get(countsRef);
        let activeAdminCount = countsDoc.exists ? Number(countsDoc.data()?.activeAdminCount || 0) : 0;
        let existingHeadDocToDemote = null;
        // Enforce: One head per department (reject unless replaceExistingHead is true)
        if (targetRole === 'department_head' && targetDept) {
            const headsSnap = await transaction.get(db.collection('users')
                .where('departmentId', '==', targetDept)
                .where('role', '==', 'department_head')
                .where('status', '==', 'active'));
            const existingHeadDoc = headsSnap.docs.find((d) => d.id !== uid);
            if (existingHeadDoc) {
                const existingHead = existingHeadDoc.data();
                if (!replaceExistingHead) {
                    throw new https_1.HttpsError('already-exists', `Department already has an active Department Head (${existingHead.displayName || existingHead.email}). Set replaceExistingHead=true to demote the current head to creator.`);
                }
                demotedHeadProfile = existingHead;
                existingHeadDocToDemote = existingHeadDoc;
            }
        }
        // 2. ALL WRITES: Execute writes now that all reads are completed
        if (existingHeadDocToDemote) {
            transaction.update(existingHeadDocToDemote.ref, {
                role: 'creator',
                updatedAt: firestore_1.FieldValue.serverTimestamp(),
            });
        }
        // Check last-admin invariant if role is being demoted
        if (current.role === 'admin' && current.status === 'active' && targetRole !== 'admin') {
            if (activeAdminCount <= 1) {
                throw new https_1.HttpsError('failed-precondition', 'Cannot demote the last active Administrator.');
            }
            activeAdminCount -= 1;
        }
        else if (current.role !== 'admin' && targetRole === 'admin' && current.status === 'active') {
            activeAdminCount += 1;
        }
        transaction.set(countsRef, {
            activeAdminCount,
            updatedAt: firestore_1.FieldValue.serverTimestamp(),
        }, { merge: true });
        transaction.update(userRef, {
            displayName: targetName,
            role: targetRole,
            departmentId: targetDept,
            updatedAt: firestore_1.FieldValue.serverTimestamp(),
        });
        updatedProfile = {
            ...current,
            displayName: targetName,
            role: targetRole,
            departmentId: targetDept,
        };
    });
    if (!updatedProfile) {
        throw new https_1.HttpsError('internal', 'User update failed.');
    }
    const finalProfile = updatedProfile;
    // If an existing head was demoted, update their claims, revoke tokens and log audit
    if (demotedHeadProfile) {
        const dh = demotedHeadProfile;
        try {
            await admin.auth().setCustomUserClaims(dh.uid, {
                role: 'creator',
                departmentId: dh.departmentId,
                active: true,
            });
            await admin.auth().revokeRefreshTokens(dh.uid);
        }
        catch (authErr) {
            if (authErr?.code !== 'auth/user-not-found') {
                throw authErr;
            }
        }
        await writeAuditLog({
            actorId: caller.uid,
            action: 'user.head_demoted',
            targetId: dh.uid,
            targetType: 'user',
            previousState: { role: 'department_head' },
            newState: { role: 'creator' },
            metadata: { departmentId: finalProfile.departmentId, replacedByUid: uid },
        });
    }
    // Update Firebase Auth claims and displayName
    try {
        await admin.auth().updateUser(uid, {
            displayName: finalProfile.displayName,
        });
        await admin.auth().setCustomUserClaims(uid, {
            role: finalProfile.role,
            departmentId: finalProfile.departmentId,
            active: finalProfile.status === 'active',
        });
        // After any role change, revoke refresh tokens
        if (roleChanged) {
            await admin.auth().revokeRefreshTokens(uid);
        }
    }
    catch (authErr) {
        if (authErr?.code !== 'auth/user-not-found') {
            throw authErr;
        }
        console.warn(`[updateUser] Auth user ${uid} not found in Firebase Auth; skipping auth record update.`);
    }
    // Department change: cleanup old project memberships and enroll in new General project
    if (oldDeptId && oldDeptId !== finalProfile.departmentId) {
        await removeUserFromDepartmentProjects(uid, oldDeptId);
    }
    if (finalProfile.departmentId) {
        await enrollUserInGeneralProject(uid, finalProfile.departmentId, { email: finalProfile.email, displayName: finalProfile.displayName, role: finalProfile.role }, caller.uid);
    }
    // Record Audit Event
    await writeAuditLog({
        actorId: caller.uid,
        action: 'user.update',
        targetId: uid,
        targetType: 'user',
        newState: {
            displayName: finalProfile.displayName,
            role: finalProfile.role,
            departmentId: finalProfile.departmentId,
        },
    });
    return {
        uid: finalProfile.uid,
        displayName: finalProfile.displayName,
        role: finalProfile.role,
        departmentId: finalProfile.departmentId,
        status: finalProfile.status,
    };
});
/**
 * Activates or deactivates a user's application access.
 * Implements strict Last-Admin invariant protection and immediate token revocation.
 */
exports.setUserActiveStatus = (0, https_1.onCall)({ cors: true, region: REGION }, async (request) => {
    const caller = await assertAdminCaller(request.auth);
    const { uid, status } = request.data;
    if (!uid || (status !== 'active' && status !== 'inactive')) {
        throw new https_1.HttpsError('invalid-argument', 'Valid target UID and status ("active" | "inactive") are required.');
    }
    const userRef = db.collection('users').doc(uid);
    const countsRef = db.collection('systemMetadata').doc('counts');
    await db.runTransaction(async (transaction) => {
        const userDoc = await transaction.get(userRef);
        if (!userDoc.exists) {
            throw new https_1.HttpsError('not-found', 'Target user does not exist.');
        }
        const current = userDoc.data();
        if (current.status === status) {
            return; // No-op if status unchanged
        }
        const countsDoc = await transaction.get(countsRef);
        let activeAdminCount = countsDoc.exists ? Number(countsDoc.data()?.activeAdminCount || 0) : 0;
        // Last-Admin check on deactivation
        if (current.role === 'admin' && status === 'inactive') {
            if (activeAdminCount <= 1) {
                throw new https_1.HttpsError('failed-precondition', 'Cannot deactivate the last active Administrator.');
            }
            activeAdminCount -= 1;
        }
        else if (current.role === 'admin' && status === 'active') {
            activeAdminCount += 1;
        }
        transaction.set(countsRef, {
            activeAdminCount,
            updatedAt: firestore_1.FieldValue.serverTimestamp(),
        }, { merge: true });
        transaction.update(userRef, {
            status,
            updatedAt: firestore_1.FieldValue.serverTimestamp(),
        });
    });
    // Synchronize Auth user state: disable account and immediately revoke tokens if deactivating
    try {
        if (status === 'inactive') {
            await admin.auth().updateUser(uid, { disabled: true });
            await admin.auth().revokeRefreshTokens(uid);
        }
        else {
            await admin.auth().updateUser(uid, { disabled: false });
        }
        // Refresh custom claims
        const userDoc = await db.collection('users').doc(uid).get();
        const current = userDoc.data();
        await admin.auth().setCustomUserClaims(uid, {
            role: current.role,
            departmentId: current.departmentId,
            active: status === 'active',
        });
    }
    catch (authErr) {
        if (authErr?.code !== 'auth/user-not-found') {
            throw authErr;
        }
        console.warn(`[setUserActiveStatus] Auth user ${uid} not found in Firebase Auth; skipping auth record update.`);
    }
    if (status === 'inactive') {
        await removeUserFromDepartmentProjects(uid);
    }
    // Record Audit Event
    await writeAuditLog({
        actorId: caller.uid,
        action: status === 'active' ? 'user.activate' : 'user.deactivate',
        targetId: uid,
        targetType: 'user',
        newState: { status },
    });
    return { uid, status };
});
/**
 * Triggers an account setup or password reset flow for a user.
 */
exports.triggerPasswordReset = (0, https_1.onCall)({ cors: true, region: REGION }, async (request) => {
    const caller = await assertAdminCaller(request.auth);
    const { email } = request.data;
    if (!email || !email.includes('@')) {
        throw new https_1.HttpsError('invalid-argument', 'Valid email address is required.');
    }
    const cleanEmail = email.trim().toLowerCase();
    const link = await admin.auth().generatePasswordResetLink(cleanEmail);
    // Dispatch Password Reset Email via Brevo
    try {
        let targetDisplayName;
        const uSnap = await db.collection('users').where('email', '==', cleanEmail).limit(1).get();
        if (!uSnap.empty) {
            targetDisplayName = uSnap.docs[0].data().displayName;
        }
        await (0, emailService_js_1.sendPasswordResetEmail)({
            toEmail: cleanEmail,
            displayName: targetDisplayName,
            resetLink: link,
        });
    }
    catch (emailErr) {
        console.warn('[Aura DIMS] Could not dispatch password reset email via Brevo:', emailErr);
    }
    await writeAuditLog({
        actorId: caller.uid,
        action: 'user.password_reset_triggered',
        targetId: cleanEmail,
        targetType: 'user',
        metadata: { requestedEmail: cleanEmail },
    });
    return {
        success: true,
        message: 'Password reset link generated successfully.',
        resetLink: link,
    };
});
/**
 * Public self-service password reset request from the login screen ("Forgot password?").
 * Sends an email via Brevo if an account matches the email, preventing user enumeration.
 */
exports.requestPasswordReset = (0, https_1.onCall)({ cors: true, region: REGION }, async (request) => {
    const { email } = request.data || {};
    const genericSuccess = 'If an account matches this email, instructions to reset your password have been sent. Please check your inbox and spam folder.';
    if (!email || typeof email !== 'string' || !email.includes('@')) {
        return { success: true, message: genericSuccess };
    }
    const cleanEmail = email.trim().toLowerCase();
    try {
        const link = await admin.auth().generatePasswordResetLink(cleanEmail);
        let targetDisplayName;
        const uSnap = await db.collection('users').where('email', '==', cleanEmail).limit(1).get();
        if (!uSnap.empty) {
            targetDisplayName = uSnap.docs[0].data().displayName;
        }
        await (0, emailService_js_1.sendPasswordResetEmail)({
            toEmail: cleanEmail,
            displayName: targetDisplayName,
            resetLink: link,
        });
        await writeAuditLog({
            actorId: 'system',
            action: 'user.public_password_reset_requested',
            targetId: cleanEmail,
            targetType: 'user',
            metadata: { requestedEmail: cleanEmail },
        });
    }
    catch (err) {
        // Do not reveal if the account exists or failed internally (prevent user enumeration)
        console.warn('[Aura DIMS] Public password reset notice:', err?.message || err);
    }
    return {
        success: true,
        message: genericSuccess,
    };
});
// ==============================================================================
// Admin Department Management Operations
// ==============================================================================
/**
 * Creates a new department.
 */
exports.createDepartment = (0, https_1.onCall)({ cors: true, region: REGION }, async (request) => {
    const caller = await assertAdminCaller(request.auth);
    const { name, code } = request.data;
    if (!name || !name.trim()) {
        throw new https_1.HttpsError('invalid-argument', 'Department name is required.');
    }
    if (!code || !code.trim()) {
        throw new https_1.HttpsError('invalid-argument', 'Department code is required.');
    }
    const cleanCode = code.trim().toUpperCase();
    const cleanName = name.trim();
    // Check unique code
    const existing = await db.collection('departments').where('code', '==', cleanCode).get();
    if (!existing.empty) {
        throw new https_1.HttpsError('already-exists', `A department with code "${cleanCode}" already exists.`);
    }
    const deptRef = db.collection('departments').doc();
    const newDept = {
        id: deptRef.id,
        name: cleanName,
        code: cleanCode,
        status: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    };
    await deptRef.set({
        ...newDept,
        createdAt: firestore_1.FieldValue.serverTimestamp(),
        updatedAt: firestore_1.FieldValue.serverTimestamp(),
    });
    // Automatically create default General project for the new department
    await (0, projectsAdmin_2.ensureGeneralProject)(deptRef.id, cleanName, caller.uid);
    await writeAuditLog({
        actorId: caller.uid,
        action: 'department.create',
        targetId: deptRef.id,
        targetType: 'department',
        newState: { name: cleanName, code: cleanCode, status: 'active' },
    });
    return { department: newDept };
});
/**
 * Renames or updates a department.
 */
exports.updateDepartment = (0, https_1.onCall)({ cors: true, region: REGION }, async (request) => {
    const caller = await assertAdminCaller(request.auth);
    const { id, name, code } = request.data;
    if (!id) {
        throw new https_1.HttpsError('invalid-argument', 'Department ID is required.');
    }
    const deptRef = db.collection('departments').doc(id);
    const deptDoc = await deptRef.get();
    if (!deptDoc.exists) {
        throw new https_1.HttpsError('not-found', 'Department not found.');
    }
    const current = deptDoc.data();
    const cleanName = name !== undefined ? name.trim() : current.name;
    const cleanCode = code !== undefined ? code.trim().toUpperCase() : current.code;
    if (code !== undefined && cleanCode !== current.code) {
        const existing = await db.collection('departments').where('code', '==', cleanCode).get();
        if (!existing.empty && existing.docs[0]?.id !== id) {
            throw new https_1.HttpsError('already-exists', `Department code "${cleanCode}" is already in use.`);
        }
    }
    await deptRef.update({
        name: cleanName,
        code: cleanCode,
        updatedAt: firestore_1.FieldValue.serverTimestamp(),
    });
    await writeAuditLog({
        actorId: caller.uid,
        action: 'department.update',
        targetId: id,
        targetType: 'department',
        previousState: { name: current.name, code: current.code },
        newState: { name: cleanName, code: cleanCode },
    });
    return {
        department: {
            ...current,
            name: cleanName,
            code: cleanCode,
            updatedAt: new Date().toISOString(),
        },
    };
});
/**
 * Activates or deactivates a department.
 * Reports count of assigned Department Heads affected without silently orphaning them.
 */
exports.setDepartmentStatus = (0, https_1.onCall)({ cors: true, region: REGION }, async (request) => {
    const caller = await assertAdminCaller(request.auth);
    const { id, status } = request.data;
    if (!id || (status !== 'active' && status !== 'inactive')) {
        throw new https_1.HttpsError('invalid-argument', 'Valid department ID and status are required.');
    }
    const deptRef = db.collection('departments').doc(id);
    const deptDoc = await deptRef.get();
    if (!deptDoc.exists) {
        throw new https_1.HttpsError('not-found', 'Department not found.');
    }
    const current = deptDoc.data();
    // Count affected active users assigned to this department
    const affectedUsersQuery = await db.collection('users')
        .where('departmentId', '==', id)
        .where('status', '==', 'active')
        .get();
    const affectedCount = affectedUsersQuery.size;
    await deptRef.update({
        status,
        updatedAt: firestore_1.FieldValue.serverTimestamp(),
    });
    await writeAuditLog({
        actorId: caller.uid,
        action: status === 'active' ? 'department.activate' : 'department.deactivate',
        targetId: id,
        targetType: 'department',
        newState: { status, affectedUserCount: affectedCount },
    });
    return {
        department: {
            ...current,
            status,
            updatedAt: new Date().toISOString(),
        },
        affectedUserCount: affectedCount,
    };
});
// ==============================================================================
// Media Library Operations
// ==============================================================================
var mediaAdmin_1 = require("./mediaAdmin");
Object.defineProperty(exports, "initiateMediaUpload", { enumerable: true, get: function () { return mediaAdmin_1.initiateMediaUpload; } });
Object.defineProperty(exports, "finalizeMediaUpload", { enumerable: true, get: function () { return mediaAdmin_1.finalizeMediaUpload; } });
Object.defineProperty(exports, "getMediaPreviewUrl", { enumerable: true, get: function () { return mediaAdmin_1.getMediaPreviewUrl; } });
Object.defineProperty(exports, "updateMediaMetadata", { enumerable: true, get: function () { return mediaAdmin_1.updateMediaMetadata; } });
Object.defineProperty(exports, "setMediaArchivedStatus", { enumerable: true, get: function () { return mediaAdmin_1.setMediaArchivedStatus; } });
Object.defineProperty(exports, "listMediaAssets", { enumerable: true, get: function () { return mediaAdmin_1.listMediaAssets; } });
Object.defineProperty(exports, "cleanupExpiredUploads", { enumerable: true, get: function () { return mediaAdmin_1.cleanupExpiredUploads; } });
// ==============================================================================
// Visual Content Creator & Reusable Templates Operations
// ==============================================================================
var designAdmin_1 = require("./designAdmin");
Object.defineProperty(exports, "createDesign", { enumerable: true, get: function () { return designAdmin_1.createDesign; } });
Object.defineProperty(exports, "getDesign", { enumerable: true, get: function () { return designAdmin_1.getDesign; } });
Object.defineProperty(exports, "updateDesign", { enumerable: true, get: function () { return designAdmin_1.updateDesign; } });
Object.defineProperty(exports, "duplicateDesign", { enumerable: true, get: function () { return designAdmin_1.duplicateDesign; } });
Object.defineProperty(exports, "setDesignArchivedStatus", { enumerable: true, get: function () { return designAdmin_1.setDesignArchivedStatus; } });
Object.defineProperty(exports, "listDesigns", { enumerable: true, get: function () { return designAdmin_1.listDesigns; } });
Object.defineProperty(exports, "convertDesignOrientation", { enumerable: true, get: function () { return designAdmin_1.convertDesignOrientation; } });
Object.defineProperty(exports, "listTemplates", { enumerable: true, get: function () { return designAdmin_1.listTemplates; } });
Object.defineProperty(exports, "createTemplate", { enumerable: true, get: function () { return designAdmin_1.createTemplate; } });
Object.defineProperty(exports, "instantiateTemplate", { enumerable: true, get: function () { return designAdmin_1.instantiateTemplate; } });
Object.defineProperty(exports, "setTemplateArchivedStatus", { enumerable: true, get: function () { return designAdmin_1.setTemplateArchivedStatus; } });
Object.defineProperty(exports, "seedStarterTemplates", { enumerable: true, get: function () { return designAdmin_1.seedStarterTemplates; } });
// ==============================================================================
// Playlists, Approvals, Schedules & Publication Operations
// ==============================================================================
var publishingAdmin_1 = require("./publishingAdmin");
Object.defineProperty(exports, "createDesignRevision", { enumerable: true, get: function () { return publishingAdmin_1.createDesignRevision; } });
Object.defineProperty(exports, "listDesignRevisions", { enumerable: true, get: function () { return publishingAdmin_1.listDesignRevisions; } });
Object.defineProperty(exports, "getDesignRevision", { enumerable: true, get: function () { return publishingAdmin_1.getDesignRevision; } });
Object.defineProperty(exports, "createPlaylist", { enumerable: true, get: function () { return publishingAdmin_1.createPlaylist; } });
Object.defineProperty(exports, "updatePlaylist", { enumerable: true, get: function () { return publishingAdmin_1.updatePlaylist; } });
Object.defineProperty(exports, "getPlaylist", { enumerable: true, get: function () { return publishingAdmin_1.getPlaylist; } });
Object.defineProperty(exports, "listPlaylists", { enumerable: true, get: function () { return publishingAdmin_1.listPlaylists; } });
Object.defineProperty(exports, "setPlaylistArchivedStatus", { enumerable: true, get: function () { return publishingAdmin_1.setPlaylistArchivedStatus; } });
Object.defineProperty(exports, "createPlaylistRevision", { enumerable: true, get: function () { return publishingAdmin_1.createPlaylistRevision; } });
Object.defineProperty(exports, "getPlaylistRevision", { enumerable: true, get: function () { return publishingAdmin_1.getPlaylistRevision; } });
Object.defineProperty(exports, "createSchedule", { enumerable: true, get: function () { return publishingAdmin_1.createSchedule; } });
Object.defineProperty(exports, "updateSchedule", { enumerable: true, get: function () { return publishingAdmin_1.updateSchedule; } });
Object.defineProperty(exports, "getSchedule", { enumerable: true, get: function () { return publishingAdmin_1.getSchedule; } });
Object.defineProperty(exports, "listSchedules", { enumerable: true, get: function () { return publishingAdmin_1.listSchedules; } });
Object.defineProperty(exports, "setScheduleStatus", { enumerable: true, get: function () { return publishingAdmin_1.setScheduleStatus; } });
Object.defineProperty(exports, "submitForApproval", { enumerable: true, get: function () { return publishingAdmin_1.submitForApproval; } });
Object.defineProperty(exports, "reviewApproval", { enumerable: true, get: function () { return publishingAdmin_1.reviewApproval; } });
Object.defineProperty(exports, "withdrawApproval", { enumerable: true, get: function () { return publishingAdmin_1.withdrawApproval; } });
Object.defineProperty(exports, "listApprovals", { enumerable: true, get: function () { return publishingAdmin_1.listApprovals; } });
Object.defineProperty(exports, "getApproval", { enumerable: true, get: function () { return publishingAdmin_1.getApproval; } });
Object.defineProperty(exports, "preparePublication", { enumerable: true, get: function () { return publishingAdmin_1.preparePublication; } });
Object.defineProperty(exports, "rollbackPublication", { enumerable: true, get: function () { return publishingAdmin_1.rollbackPublication; } });
Object.defineProperty(exports, "setUserDirectPublishPermission", { enumerable: true, get: function () { return publishingAdmin_1.setUserDirectPublishPermission; } });
Object.defineProperty(exports, "evaluateSchedulePreview", { enumerable: true, get: function () { return publishingAdmin_1.evaluateSchedulePreview; } });
// ==============================================================================
// Fleet Management & Digital Display Device Protocol Operations
// ==============================================================================
var fleetAdmin_1 = require("./fleetAdmin");
Object.defineProperty(exports, "createSite", { enumerable: true, get: function () { return fleetAdmin_1.createSite; } });
Object.defineProperty(exports, "updateSite", { enumerable: true, get: function () { return fleetAdmin_1.updateSite; } });
Object.defineProperty(exports, "createDisplayGroup", { enumerable: true, get: function () { return fleetAdmin_1.createDisplayGroup; } });
Object.defineProperty(exports, "updateDisplayGroup", { enumerable: true, get: function () { return fleetAdmin_1.updateDisplayGroup; } });
Object.defineProperty(exports, "setDisplayGroupStatus", { enumerable: true, get: function () { return fleetAdmin_1.setDisplayGroupStatus; } });
Object.defineProperty(exports, "registerDisplay", { enumerable: true, get: function () { return fleetAdmin_1.registerDisplay; } });
Object.defineProperty(exports, "updateDisplay", { enumerable: true, get: function () { return fleetAdmin_1.updateDisplay; } });
Object.defineProperty(exports, "setDisplayLifecycle", { enumerable: true, get: function () { return fleetAdmin_1.setDisplayLifecycle; } });
Object.defineProperty(exports, "resetEnrollment", { enumerable: true, get: function () { return fleetAdmin_1.resetEnrollment; } });
Object.defineProperty(exports, "generateDisplayPairingCode", { enumerable: true, get: function () { return fleetAdmin_1.generateDisplayPairingCode; } });
Object.defineProperty(exports, "assignDisplayUser", { enumerable: true, get: function () { return fleetAdmin_1.assignDisplayUser; } });
Object.defineProperty(exports, "unassignDisplayUser", { enumerable: true, get: function () { return fleetAdmin_1.unassignDisplayUser; } });
Object.defineProperty(exports, "listUserAssignments", { enumerable: true, get: function () { return fleetAdmin_1.listUserAssignments; } });
Object.defineProperty(exports, "redeemPairingCode", { enumerable: true, get: function () { return fleetAdmin_1.redeemPairingCode; } });
Object.defineProperty(exports, "deviceSignIn", { enumerable: true, get: function () { return fleetAdmin_1.deviceSignIn; } });
Object.defineProperty(exports, "getDevicePublication", { enumerable: true, get: function () { return fleetAdmin_1.getDevicePublication; } });
Object.defineProperty(exports, "getDevicePublicationManifest", { enumerable: true, get: function () { return fleetAdmin_1.getDevicePublicationManifest; } });
Object.defineProperty(exports, "reportDeviceDelivery", { enumerable: true, get: function () { return fleetAdmin_1.reportDeviceDelivery; } });
Object.defineProperty(exports, "reportDeviceHeartbeat", { enumerable: true, get: function () { return fleetAdmin_1.reportDeviceHeartbeat; } });
Object.defineProperty(exports, "listDisplays", { enumerable: true, get: function () { return fleetAdmin_1.listDisplays; } });
Object.defineProperty(exports, "getDisplay", { enumerable: true, get: function () { return fleetAdmin_1.getDisplay; } });
// ==============================================================================
// Rollout Inventory, Bulk Registration, Bulk Assignment & Commissioning
// ==============================================================================
var rolloutAdmin_1 = require("./rolloutAdmin");
Object.defineProperty(exports, "preflightBulkDisplayImport", { enumerable: true, get: function () { return rolloutAdmin_1.preflightBulkDisplayImport; } });
Object.defineProperty(exports, "executeBulkDisplayImport", { enumerable: true, get: function () { return rolloutAdmin_1.executeBulkDisplayImport; } });
Object.defineProperty(exports, "preflightBulkAssignDisplays", { enumerable: true, get: function () { return rolloutAdmin_1.preflightBulkAssignDisplays; } });
Object.defineProperty(exports, "executeBulkAssignDisplays", { enumerable: true, get: function () { return rolloutAdmin_1.executeBulkAssignDisplays; } });
Object.defineProperty(exports, "getCommissioningChecklist", { enumerable: true, get: function () { return rolloutAdmin_1.getCommissioningChecklist; } });
Object.defineProperty(exports, "updateCommissioningCheck", { enumerable: true, get: function () { return rolloutAdmin_1.updateCommissioningCheck; } });
Object.defineProperty(exports, "finalizeCommissioning", { enumerable: true, get: function () { return rolloutAdmin_1.finalizeCommissioning; } });
Object.defineProperty(exports, "listPlannedInstallations", { enumerable: true, get: function () { return rolloutAdmin_1.listPlannedInstallations; } });
Object.defineProperty(exports, "createPlannedInstallation", { enumerable: true, get: function () { return rolloutAdmin_1.createPlannedInstallation; } });
Object.defineProperty(exports, "updatePlannedInstallation", { enumerable: true, get: function () { return rolloutAdmin_1.updatePlannedInstallation; } });
Object.defineProperty(exports, "convertPlannedToRegistered", { enumerable: true, get: function () { return rolloutAdmin_1.convertPlannedToRegistered; } });
Object.defineProperty(exports, "getPublicationRolloutProgress", { enumerable: true, get: function () { return rolloutAdmin_1.getPublicationRolloutProgress; } });
Object.defineProperty(exports, "retryPublicationTarget", { enumerable: true, get: function () { return rolloutAdmin_1.retryPublicationTarget; } });
// ==============================================================================
// Hardware Integration, Durable Device Operations & Private Display Previews
// ==============================================================================
var deviceOperations_1 = require("./deviceOperations");
Object.defineProperty(exports, "requestDisplayOperation", { enumerable: true, get: function () { return deviceOperations_1.requestDisplayOperation; } });
Object.defineProperty(exports, "listDisplayOperations", { enumerable: true, get: function () { return deviceOperations_1.listDisplayOperations; } });
Object.defineProperty(exports, "claimDeviceOperation", { enumerable: true, get: function () { return deviceOperations_1.claimDeviceOperation; } });
Object.defineProperty(exports, "renewOperationLease", { enumerable: true, get: function () { return deviceOperations_1.renewOperationLease; } });
Object.defineProperty(exports, "reportDeviceOperation", { enumerable: true, get: function () { return deviceOperations_1.reportDeviceOperation; } });
Object.defineProperty(exports, "cancelDisplayOperation", { enumerable: true, get: function () { return deviceOperations_1.cancelDisplayOperation; } });
Object.defineProperty(exports, "retryDisplayOperation", { enumerable: true, get: function () { return deviceOperations_1.retryDisplayOperation; } });
Object.defineProperty(exports, "expireStaleOperationsScheduled", { enumerable: true, get: function () { return deviceOperations_1.expireStaleOperationsScheduled; } });
Object.defineProperty(exports, "uploadDevicePreview", { enumerable: true, get: function () { return deviceOperations_1.uploadDevicePreview; } });
Object.defineProperty(exports, "getDisplayPreviewUrl", { enumerable: true, get: function () { return deviceOperations_1.getDisplayPreviewUrl; } });
Object.defineProperty(exports, "discardDisplayPreview", { enumerable: true, get: function () { return deviceOperations_1.discardDisplayPreview; } });
Object.defineProperty(exports, "reportDeviceShutdown", { enumerable: true, get: function () { return deviceOperations_1.reportDeviceShutdown; } });
// ==============================================================================
// Project Workspace & Member Administration
// ==============================================================================
var projectsAdmin_3 = require("./projectsAdmin");
Object.defineProperty(exports, "createProject", { enumerable: true, get: function () { return projectsAdmin_3.createProject; } });
Object.defineProperty(exports, "updateProject", { enumerable: true, get: function () { return projectsAdmin_3.updateProject; } });
Object.defineProperty(exports, "archiveProject", { enumerable: true, get: function () { return projectsAdmin_3.archiveProject; } });
Object.defineProperty(exports, "listProjects", { enumerable: true, get: function () { return projectsAdmin_3.listProjects; } });
Object.defineProperty(exports, "addProjectMember", { enumerable: true, get: function () { return projectsAdmin_3.addProjectMember; } });
Object.defineProperty(exports, "removeProjectMember", { enumerable: true, get: function () { return projectsAdmin_3.removeProjectMember; } });
Object.defineProperty(exports, "updateProjectMemberRole", { enumerable: true, get: function () { return projectsAdmin_3.updateProjectMemberRole; } });
Object.defineProperty(exports, "listProjectMembers", { enumerable: true, get: function () { return projectsAdmin_3.listProjectMembers; } });
Object.defineProperty(exports, "moveAssetProject", { enumerable: true, get: function () { return projectsAdmin_3.moveAssetProject; } });
Object.defineProperty(exports, "ALLOWED_PROJECT_CREATOR_ROLES", { enumerable: true, get: function () { return projectsAdmin_3.ALLOWED_PROJECT_CREATOR_ROLES; } });
/**
 * Admin utility to test Brevo transactional email delivery.
 */
exports.sendTestEmail = (0, https_1.onCall)({ cors: true, region: REGION }, async (request) => {
    await assertAdminCaller(request.auth);
    const { toEmail, subject } = request.data;
    if (!toEmail || !toEmail.includes('@')) {
        throw new https_1.HttpsError('invalid-argument', 'Valid recipient email is required.');
    }
    const { sendBrevoEmail } = await import('./emailService.js');
    const result = await sendBrevoEmail({
        to: [{ email: toEmail.trim().toLowerCase() }],
        subject: subject || 'Aura DIMS - Brevo Email Delivery Test',
        htmlContent: '<p>This is a test notification confirming that Brevo email delivery is active on Aura DIMS.</p>',
    });
    return result;
});
//# sourceMappingURL=index.js.map