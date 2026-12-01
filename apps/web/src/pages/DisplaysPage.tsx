/**
 * Aura DIMS - Digital Displays Fleet Management & Delivery Telemetry
 * Company: Aurainteract Private Limited
 * Product: Aura Digital Information Management System (Aura DIMS)
 *
 * Terminology rule: Strictly use "digital display" in all user-facing text, badges, and tooltips.
 * Real-time monitoring of device delivery stages, storage, health, and playback presentation.
 */

import React, { useState, useEffect, useMemo } from 'react';
import {
  Tv,
  Calendar,
  Film,
  Plus,
  Search,
  RefreshCw,
  Key,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Play,
  X,
  Copy,
  Shield,
  MapPin,
  Building,
  Activity,
  Download,
  Layers,
  UserCheck,
  ClipboardCheck,
  HardDrive,
  CheckSquare,
  Square,
  AlertCircle,
  Wrench,
  Wifi,
  Unlink,
} from 'lucide-react';
import { collection, doc, onSnapshot, getDocs, query, where, type Query } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/contexts/AuthContext';
import { api } from '@/lib/api';
import type {
  DigitalDisplay,
  DisplayView,
  DisplayOrientation,
  ScheduleRecord,
  ScheduleRule,
} from '@aura-dims/display-schema';
import { BulkImportModal } from '@/components/Rollout/BulkImportModal';
import { BulkAssignmentModal } from '@/components/Rollout/BulkAssignmentModal';
import { CommissioningDrawer } from '@/components/Rollout/CommissioningDrawer';
import { RolloutInventoryView } from '@/components/Rollout/RolloutInventoryView';
import { ConfirmationModal, type ConfirmationVariant } from '@/components/Common/ConfirmationModal';
import { downloadDisplaysCsv } from '@/components/Rollout/displayExport';
import { DisplayDetailsDrawer, type DrawerTab } from '@/components/Displays/DisplayDetailsDrawer';
import { DeviceMaintenanceModal } from '@/components/Displays/DeviceMaintenanceModal';
import { DeviceWifiModal } from '@/components/Displays/DeviceWifiModal';
import { deriveConnectivity, useNowTick } from '@/lib/connectivity';


// Helper to evaluate schedule broadcast window in Asia/Kolkata
function isScheduleActiveNow(rule?: ScheduleRule | null): boolean {
  if (!rule) return false;
  try {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const parts = formatter.formatToParts(now);
    const getPart = (type: string) => parts.find((p) => p.type === type)?.value || '';
    const todayStr = `${getPart('year')}-${getPart('month')}-${getPart('day')}`;
    const currentTimeStr = `${getPart('hour')}:${getPart('minute')}`;

    if (rule.startDate && todayStr < rule.startDate) return false;
    if (rule.endDate && todayStr > rule.endDate) return false;

    if (rule.scheduleType === 'recurring' && Array.isArray(rule.daysOfWeek) && rule.daysOfWeek.length > 0) {
      const dayFormatter = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Kolkata',
        weekday: 'short',
      });
      const dayName = dayFormatter.format(now);
      const dayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
      const currentDay = dayMap[dayName] ?? now.getDay();
      if (!rule.daysOfWeek.includes(currentDay)) return false;
    }

    const { startTime, endTime, isOvernight } = rule;
    if (!startTime || !endTime) return true;

    if (isOvernight) {
      return currentTimeStr >= startTime || currentTimeStr <= endTime;
    } else {
      return currentTimeStr >= startTime && currentTimeStr <= endTime;
    }
  } catch {
    return true;
  }
}

export const DisplaysPage: React.FC = () => {
  const { userProfile } = useAuth();
  const isAdmin = userProfile?.role === 'admin';
  const isHead = userProfile?.role === 'department_head';
  const canManageHardware = isAdmin || isHead;

  const [rawDisplays, setDisplays] = useState<DisplayView[]>([]);
  const [maintenanceModalDisplay, setMaintenanceModalDisplay] = useState<DisplayView | null>(null);
  const [wifiModalDisplay, setWifiModalDisplay] = useState<DisplayView | null>(null);

  // Re-derive connectivity on a ticking clock so a powered-off digital display
  // flips to offline even though it no longer produces Firestore updates.
  const nowTick = useNowTick();
  const displays = useMemo<DisplayView[]>(
    () =>
      rawDisplays.map((d) => {
        const connectivity = deriveConnectivity(d.lastHeartbeatAt, nowTick);
        return connectivity === d.connectivity ? d : { ...d, connectivity };
      }),
    [rawDisplays, nowTick]
  );
  const [schedules, setSchedules] = useState<ScheduleRecord[]>([]);
  const [sites, setSites] = useState<Record<string, string>>({});
  const [departments, setDepartments] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Tabs: Operational Fleet vs Rollout Inventory (Admin-only)
  const [activeTab, setActiveTab] = useState<'fleet' | 'rollout'>('fleet');

  // Filters & Search
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [orientationFilter, setOrientationFilter] = useState<'all' | 'landscape' | 'portrait'>('all');
  const [fleetFilter, setFleetFilter] = useState<
    'all' | 'online' | 'offline' | 'never_connected' | 'suspended' | 'lag' | 'sync_failed' | 'renderer_error' | 'low_storage' | 'uncommissioned'
  >('all');

  // Bulk Selection & Operations
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkImportOpen, setBulkImportOpen] = useState<boolean>(false);
  const [bulkAssignOpen, setBulkAssignOpen] = useState<boolean>(false);

  // Commissioning Drawer
  const [commissioningDisplay, setCommissioningDisplay] = useState<DisplayView | null>(null);

  // Modals state
  const [registerModalOpen, setRegisterModalOpen] = useState<boolean>(false);
  const [pairingModalDisplay, setPairingModalDisplay] = useState<DigitalDisplay | null>(null);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [pairingExpiresAt, setPairingExpiresAt] = useState<string | null>(null);
  const [pairingLoading, setPairingLoading] = useState<boolean>(false);
  const [copiedCode, setCopiedCode] = useState<boolean>(false);
  const [detailsModalDisplay, setDetailsModalDisplay] = useState<DisplayView | null>(null);
  const [detailsInitialTab, setDetailsInitialTab] = useState<DrawerTab>('health');
  const openDetails = (display: DisplayView, tab: DrawerTab) => {
    setDetailsInitialTab(tab);
    setDetailsModalDisplay(display);
  };

  // Form State for Register Modal
  const [formName, setFormName] = useState<string>('');
  const [formSiteId, setFormSiteId] = useState<string>('');
  const [formDeptId, setFormDeptId] = useState<string>(userProfile?.departmentId || '');
  const [formLocation, setFormLocation] = useState<string>('');
  const [formOrientation, setFormOrientation] = useState<DisplayOrientation>('landscape');
  const [formSubmitting, setFormSubmitting] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [quickCreatingSite, setQuickCreatingSite] = useState<boolean>(false);
  const [quickCreatingDept, setQuickCreatingDept] = useState<boolean>(false);

  // Reusable Confirmation / Alert Modal State
  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    title: string;
    message: React.ReactNode;
    confirmLabel?: string;
    cancelLabel?: string;
    variant?: ConfirmationVariant;
    isAlertOnly?: boolean;
    isLoading?: boolean;
    onConfirm: () => void | Promise<void>;
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => {},
  });

  const handleQuickCreateSite = async () => {
    const siteName = prompt('Enter Enterprise Site name (e.g. Surat Main Campus):', 'Surat Tech Complex');
    if (!siteName || !siteName.trim()) return;
    const siteLoc = prompt('Enter Site location (e.g. Surat, Gujarat):', 'Surat, Gujarat');
    try {
      setQuickCreatingSite(true);
      const res = await api.createSite({
        name: siteName.trim(),
        location: (siteLoc || siteName).trim(),
      });
      setSites((prev) => ({ ...prev, [res.site.id]: res.site.name }));
      setFormSiteId(res.site.id);
    } catch (err: any) {
      setConfirmModal({
        isOpen: true,
        title: 'Site Creation Failed',
        isAlertOnly: true,
        variant: 'danger',
        confirmLabel: 'Understood',
        message: `Could not create enterprise site: ${err?.message || err}`,
        onConfirm: () => setConfirmModal((prev) => ({ ...prev, isOpen: false })),
      });
    } finally {
      setQuickCreatingSite(false);
    }
  };

  const handleQuickCreateDept = async () => {
    const deptName = prompt('Enter Department name (e.g. Operations):', 'Operations');
    if (!deptName || !deptName.trim()) return;
    const deptCode = prompt('Enter 2-5 letter Department Code (e.g. OPS):', 'OPS');
    try {
      setQuickCreatingDept(true);
      const res = await api.createDepartment({
        name: deptName.trim(),
        code: (deptCode || 'OPS').trim().toUpperCase(),
      });
      setDepartments((prev) => ({ ...prev, [res.department.id]: res.department.name }));
      setFormDeptId(res.department.id);
    } catch (err: any) {
      setConfirmModal({
        isOpen: true,
        title: 'Department Creation Failed',
        isAlertOnly: true,
        variant: 'danger',
        confirmLabel: 'Understood',
        message: `Could not create department: ${err?.message || err}`,
        onConfirm: () => setConfirmModal((prev) => ({ ...prev, isOpen: false })),
      });
    } finally {
      setQuickCreatingDept(false);
    }
  };


  // Stream authoritative schedules for fleet card assignment visibility
  useEffect(() => {
    let sQuery: Query;
    if (isAdmin) {
      sQuery = collection(db, 'schedules');
    } else if (userProfile?.departmentId) {
      sQuery = query(collection(db, 'schedules'), where('departmentId', '==', userProfile.departmentId));
    } else {
      return;
    }

    const unsub = onSnapshot(
      sQuery,
      (snapshot) => {
        const list: ScheduleRecord[] = [];
        snapshot.forEach((doc) => {
          list.push({ id: doc.id, ...(doc.data() as any) });
        });
        setSchedules(list);
      },
      (err) => {
        console.warn('[DisplaysPage] Schedule subscription warning:', err);
      }
    );

    return () => unsub();
  }, [isAdmin, userProfile?.departmentId]);

  // Load reference metadata: Sites & Departments
  useEffect(() => {
    async function loadMetadata() {
      try {
        const sitesSnap = await getDocs(collection(db, 'sites')).catch((err) => {
          console.warn('[Aura DIMS] Could not read /sites collection:', err);
          return null;
        });
        if (sitesSnap && !sitesSnap.empty) {
          const siteMap: Record<string, string> = {};
          sitesSnap.forEach((doc) => {
            siteMap[doc.id] = (doc.data().name as string) || doc.id;
          });
          setSites(siteMap);
        }

        const deptsSnap = await getDocs(collection(db, 'departments')).catch((err) => {
          console.warn('[Aura DIMS] Could not read /departments collection:', err);
          return null;
        });
        if (deptsSnap && !deptsSnap.empty) {
          const deptMap: Record<string, string> = {};
          deptsSnap.forEach((doc) => {
            deptMap[doc.id] = (doc.data().name as string) || doc.id;
          });
          setDepartments(deptMap);
        }
      } catch (err) {
        console.warn('Metadata loading warning:', err);
      }
    }
    loadMetadata();
  }, []);

  // Real-time Firestore subscription to /displays with server fallback
  useEffect(() => {
    setLoading(true);

    const mapDisplayRecord = (id: string, d: any): DisplayView => {
      const nowMs = Date.now();
      let lastHeartbeatMs: number | null = null;
      if (d.lastHeartbeatAt) {
        lastHeartbeatMs = typeof d.lastHeartbeatAt.toMillis === 'function'
          ? d.lastHeartbeatAt.toMillis()
          : new Date(d.lastHeartbeatAt).getTime();
      }

      let connectivity: 'never_connected' | 'online' | 'offline' = 'never_connected';
      if (lastHeartbeatMs !== null && !isNaN(lastHeartbeatMs)) {
        connectivity = deriveConnectivity(lastHeartbeatMs, nowMs);
      }

      // Resolve broadcast schedule & playlist info
      let activeScheduleTitle = d.publishedScheduleTitle || null;
      let activePlaylistTitle = d.publishedPlaylistTitle || null;
      let activeScheduleWindow = d.publishedScheduleWindow || null;
      let isScheduleInWindow = false;

      const matchingSchedule = schedules.find(
        (s) =>
          (d.publishedScheduleId && s.id === d.publishedScheduleId) ||
          (d.desiredPublicationId && s.publishedPublicationId === d.desiredPublicationId) ||
          (s.targetDisplayIds && s.targetDisplayIds.includes(id) && s.status === 'active')
      );

      if (matchingSchedule) {
        if (!activeScheduleTitle) activeScheduleTitle = matchingSchedule.title;
        if (!activePlaylistTitle) activePlaylistTitle = matchingSchedule.playlistTitle;
        if (!activeScheduleWindow && matchingSchedule.scheduleRule) {
          activeScheduleWindow = `${matchingSchedule.scheduleRule.startTime} - ${matchingSchedule.scheduleRule.endTime}`;
        }
        isScheduleInWindow = isScheduleActiveNow(matchingSchedule.scheduleRule);
      } else if (activeScheduleWindow) {
        const parts = activeScheduleWindow.split('-').map((s: string) => s.trim());
        if (parts.length === 2) {
          isScheduleInWindow = isScheduleActiveNow({
            scheduleType: 'recurring',
            startDate: '',
            endDate: '',
            daysOfWeek: [],
            startTime: parts[0],
            endTime: parts[1],
            isOvernight: parts[0] > parts[1],
            timezone: 'Asia/Kolkata',
            priority: 5,
            overrideExpiresAt: null,
          });
        }
      }

      return {
        id,
        name: d.name || 'Unnamed Digital Display',
        siteId: d.siteId || '',
        siteName: sites[d.siteId] || d.siteId || 'Site Unassigned',
        locationDescription: d.locationDescription || '',
        departmentId: d.departmentId || '',
        departmentName: departments[d.departmentId] || d.departmentId || 'Department Unassigned',
        groupIds: d.groupIds || [],
        groupNames: [],
        orientation: d.orientation || 'landscape',
        configuredResolution: d.configuredResolution || { width: 1920, height: 1080 },
        lifecycle: d.lifecycle || 'active',
        desiredPublicationId: d.desiredPublicationId || null,
        readyPublicationId: d.readyPublicationId || d.reported?.readyPublicationId || null,
        activePublicationId: d.activePublicationId || null,
        presentedPublicationId: d.presentedPublicationId || d.reported?.presentedPublicationId || null,
        firstPresentedAt: d.firstPresentedAt ? (typeof d.firstPresentedAt.toDate === 'function' ? d.firstPresentedAt.toDate().toISOString() : String(d.firstPresentedAt)) : (d.reported?.firstPresentedAt || null),
        deliveryStage: d.deliveryStage || d.reported?.deliveryStage || 'idle',
        lastSyncAt: d.lastSyncAt ? (typeof d.lastSyncAt.toDate === 'function' ? d.lastSyncAt.toDate().toISOString() : String(d.lastSyncAt)) : null,
        lastDeliveryError: d.lastDeliveryError || null,
        lastPreview: d.lastPreview || null,
        lastHeartbeatAt: d.lastHeartbeatAt ? (typeof d.lastHeartbeatAt.toDate === 'function' ? d.lastHeartbeatAt.toDate().toISOString() : String(d.lastHeartbeatAt)) : null,
        reported: d.reported || null,
        connectivity,
        enrolledAt: d.enrolledAt ? (typeof d.enrolledAt.toDate === 'function' ? d.enrolledAt.toDate().toISOString() : String(d.enrolledAt)) : null,
        createdBy: d.createdBy || '',
        createdAt: d.createdAt ? (typeof d.createdAt.toDate === 'function' ? d.createdAt.toDate().toISOString() : String(d.createdAt)) : '',
        updatedAt: d.updatedAt ? (typeof d.updatedAt.toDate === 'function' ? d.updatedAt.toDate().toISOString() : String(d.updatedAt)) : '',
        commissioningStatus: d.commissioningStatus || 'planned',
        commissionedAt: d.commissionedAt ? (typeof d.commissionedAt.toDate === 'function' ? d.commissionedAt.toDate().toISOString() : String(d.commissionedAt)) : null,
        commissionedBy: d.commissionedBy || null,
        installationRef: d.installationRef || null,
        installationOwner: d.installationOwner || null,
        assignedUserIds: d.assignedUserIds || [],
        publishedScheduleId: d.publishedScheduleId || matchingSchedule?.id || null,
        publishedScheduleTitle: activeScheduleTitle,
        publishedPlaylistTitle: activePlaylistTitle,
        publishedScheduleWindow: activeScheduleWindow,
        activeScheduleTitle,
        activePlaylistTitle,
        activeScheduleWindow,
        isScheduleInWindow,
      };
    };

    const fetchViaApi = async () => {
      try {
        const res = await api.listDisplays({
          departmentId: isAdmin ? undefined : (userProfile?.departmentId || undefined),
        });
        const items = (res.displays || []).map((d) => mapDisplayRecord(d.id, d));
        items.sort((a, b) => a.name.localeCompare(b.name));
        setDisplays(items);
        setError(null);
      } catch (apiErr: any) {
        console.error('[Aura DIMS] Failed to fetch digital displays via API:', apiErr);
        setError(apiErr?.message || 'Failed to stream digital display fleet telemetry.');
      } finally {
        setLoading(false);
      }
    };

    let q: Query;
    if (isAdmin) {
      q = collection(db, 'displays');
    } else if (userProfile?.departmentId) {
      q = query(collection(db, 'displays'), where('departmentId', '==', userProfile.departmentId));
    } else {
      // Caller has neither admin role nor department - fetch via API to get authoritative server response
      fetchViaApi();
      return;
    }

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const items: DisplayView[] = [];
        snapshot.forEach((doc) => {
          items.push(mapDisplayRecord(doc.id, doc.data()));
        });
        items.sort((a, b) => a.name.localeCompare(b.name));
        setDisplays(items);
        setLoading(false);
        setError(null);
      },
      (err) => {
        console.warn('[Aura DIMS] Real-time digital displays subscription warning (falling back to backend API):', err?.message || err);
        // Resilient fallback: Query via Admin SDK callable function
        fetchViaApi();
      }
    );

    return () => unsubscribe();
  }, [isAdmin, userProfile?.departmentId, sites, departments, schedules]);

  // Filtered displays with actionable fleet operations filters
  const filteredDisplays = useMemo(() => {
    return displays.filter((d) => {
      // Search
      if (searchTerm) {
        const term = searchTerm.toLowerCase();
        const matchesName = d.name.toLowerCase().includes(term);
        const matchesLoc = d.locationDescription.toLowerCase().includes(term);
        const matchesSite = (d.siteName || '').toLowerCase().includes(term);
        const matchesRef = (d.installationRef || '').toLowerCase().includes(term);
        if (!matchesName && !matchesLoc && !matchesSite && !matchesRef) return false;
      }

      // Orientation
      if (orientationFilter !== 'all' && d.orientation !== orientationFilter) return false;

      // Actionable Fleet Filter
      if (fleetFilter === 'online' && d.connectivity !== 'online') return false;
      if (fleetFilter === 'offline' && d.connectivity !== 'offline') return false;
      if (fleetFilter === 'never_connected' && d.connectivity !== 'never_connected') return false;
      if (fleetFilter === 'suspended' && d.lifecycle !== 'suspended') return false;
      if (fleetFilter === 'lag') {
        if (!d.desiredPublicationId || d.desiredPublicationId === d.activePublicationId) return false;
      }
      if (fleetFilter === 'sync_failed' && d.deliveryStage !== 'failed') return false;
      if (fleetFilter === 'renderer_error') {
        const hasError = !!d.lastDeliveryError || d.deliveryStage === 'failed';
        if (!hasError) return false;
      }
      if (fleetFilter === 'low_storage') {
        const freeBytes = d.reported?.storage?.freeBytes ?? Infinity;
        if (freeBytes >= 1024 * 1024 * 1024) return false; // Less than 1GB free
      }
      if (fleetFilter === 'uncommissioned') {
        if (d.commissioningStatus === 'commissioned') return false;
      }

      return true;
    });
  }, [displays, searchTerm, orientationFilter, fleetFilter]);

  // Selected displays for bulk assignment
  const selectedDisplays = useMemo(() => {
    return displays.filter((d) => selectedIds.has(d.id));
  }, [displays, selectedIds]);

  const handleToggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAll = () => {
    if (selectedIds.size === filteredDisplays.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredDisplays.map((d) => d.id)));
    }
  };

  // Fleet KPI Aggregates
  const kpis = useMemo(() => {
    const total = displays.length;
    const online = displays.filter((d) => d.connectivity === 'online').length;
    const offline = displays.filter((d) => d.connectivity === 'offline').length;
    const activePlayback = displays.filter((d) => d.deliveryStage === 'active').length;
    const versionLag = displays.filter(
      (d) => d.desiredPublicationId && d.desiredPublicationId !== d.activePublicationId
    ).length;

    return { total, online, offline, activePlayback, versionLag };
  }, [displays]);

  // Two-phase confirmed online unpair: sends UNPAIR instruction, waits for device ACK,
  // and cloud finalizes unpair only after the digital display confirms receipt.
  const executeConfirmedOnlineUnpair = async (display: DisplayView): Promise<void> => {
    const res = await api.requestDisplayOperation({
      displayId: display.id,
      type: 'UNPAIR',
      confirmed: true,
      reason: 'Admin requested confirmed online unpair from Aura DIMS dashboard.',
    });
    const opId = res.operation.id;

    if (res.operation.state === 'succeeded') {
      return;
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const opRef = doc(db, 'displays', display.id, 'operations', opId);

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        unsubscribe();
        if (err) reject(err);
        else resolve();
      };

      const timer = setTimeout(() => {
        api.cancelDisplayOperation({ displayId: display.id, operationId: opId }).catch(() => {});
        finish(
          new Error(
            'Digital display did not confirm the unpair instruction within 25 seconds. Cloud unpair was not executed — please verify the digital display is online and try again.'
          )
        );
      }, 25_000);

      const unsubscribe = onSnapshot(
        opRef,
        (snap) => {
          const data = snap.data();
          if (!data) return;
          if (data.state === 'succeeded') {
            finish();
          } else if (data.state === 'failed' || data.state === 'expired' || data.state === 'cancelled') {
            finish(
              new Error(
                String(
                  data.errorMessage ||
                    `Digital display unpair did not complete (status: ${data.state}).`
                )
              )
            );
          }
        },
        (err) => {
          finish(new Error(err?.message || 'Lost connection while waiting for digital display confirmation.'));
        }
      );
    });
  };

  // Generate pairing code helper
  const executeGeneratePairingCode = async (display: DisplayView) => {
    setPairingModalDisplay(display);
    setPairingLoading(true);
    setPairingCode(null);
    setCopiedCode(false);

    try {
      if (display.lifecycle !== 'pending_enrollment') {
        await executeConfirmedOnlineUnpair(display);
      }
      const res = await api.generateDisplayPairingCode({ displayId: display.id });
      setPairingCode(res.pairingCode);
      setPairingExpiresAt(res.expiresAt);
    } catch (err: any) {
      setPairingModalDisplay(null);
      setConfirmModal({
        isOpen: true,
        title: 'Pairing Code Error',
        isAlertOnly: true,
        variant: 'danger',
        confirmLabel: 'Understood',
        message: `Could not generate pairing code: ${err?.message || err}`,
        onConfirm: () => setConfirmModal((prev) => ({ ...prev, isOpen: false })),
      });
    } finally {
      setPairingLoading(false);
    }
  };

  // Generate pairing code handler with confirmation popup
  const handleGeneratePairingCode = (display: DisplayView) => {
    if (display.lifecycle === 'active') {
      if (display.connectivity !== 'online') {
        setConfirmModal({
          isOpen: true,
          title: 'Digital Display Must Be Online',
          isAlertOnly: true,
          variant: 'warning',
          confirmLabel: 'Understood',
          message: (
            <div className="space-y-2">
              <p>
                Digital display <strong className="font-semibold text-slate-900">{display.name}</strong> is currently offline.
              </p>
              <p className="text-xs text-slate-600">
                To unpair and generate a new pairing code, the digital display must be powered on and online so it can confirm the unpair instruction and reset cleanly into AP setup mode.
              </p>
            </div>
          ),
          onConfirm: () => setConfirmModal((prev) => ({ ...prev, isOpen: false })),
        });
        return;
      }

      setConfirmModal({
        isOpen: true,
        title: 'Confirm Online Unpair & Re-Pair?',
        variant: 'warning',
        confirmLabel: 'Unpair & Generate Code',
        message: (
          <div className="space-y-2">
            <p>
              Digital display <strong className="font-semibold text-slate-900">{display.name}</strong> is currently registered and online.
            </p>
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-800 space-y-1">
              <p className="font-semibold">Confirmed Unpair Process:</p>
              <p>• Aura DIMS will first send an unpair instruction to the digital display and wait for confirmation.</p>
              <p>• Once confirmed, cloud credentials are revoked and a fresh pairing code is generated.</p>
              <p>• The digital display will stop playback, clear local credentials, and open AP setup mode.</p>
            </div>
          </div>
        ),
        onConfirm: async () => {
          setConfirmModal((prev) => ({ ...prev, isOpen: false }));
          await executeGeneratePairingCode(display);
        },
      });
      return;
    }

    executeGeneratePairingCode(display);
  };

  // Unpair digital display handler with confirmed online handshake
  const handleUnpairDisplay = (display: DisplayView) => {
    if (display.connectivity !== 'online') {
      setConfirmModal({
        isOpen: true,
        title: 'Digital Display Must Be Online',
        isAlertOnly: true,
        variant: 'warning',
        confirmLabel: 'Understood',
        message: (
          <div className="space-y-2">
            <p>
              Digital display <strong className="font-semibold text-slate-900">{display.name}</strong> is currently offline and cannot be unpaired right now.
            </p>
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-800 space-y-1">
              <p className="font-semibold">Why Online Status Is Required:</p>
              <p>• The digital display must receive and confirm the unpair instruction before Aura DIMS revokes it in the cloud.</p>
              <p>• Please power on the digital display and connect it to the internet, then retry unpairing.</p>
            </div>
          </div>
        ),
        onConfirm: () => setConfirmModal((prev) => ({ ...prev, isOpen: false })),
      });
      return;
    }

    setConfirmModal({
      isOpen: true,
      title: 'Unpair Digital Display',
      variant: 'danger',
      confirmLabel: 'Send Unpair & Wait for Confirmation',
      message: (
        <div className="space-y-2">
          <p>
            Are you sure you want to unpair <strong className="font-semibold text-slate-900">{display.name}</strong> from Aura DIMS?
          </p>
          <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-[11px] text-rose-700 space-y-1">
            <p className="font-semibold">Confirmed Unpair Sequence:</p>
            <p>• Aura DIMS sends the unpair instruction to the online digital display first.</p>
            <p>• Cloud unpair runs only after the digital display confirms receipt.</p>
            <p>• The digital display stops playback, clears credentials, and switches to AP onboarding mode (QR code).</p>
          </div>
        </div>
      ),
      onConfirm: async () => {
        try {
          setConfirmModal((prev) => ({ ...prev, isLoading: true }));
          await executeConfirmedOnlineUnpair(display);
          setConfirmModal((prev) => ({ ...prev, isOpen: false, isLoading: false }));
        } catch (err: any) {
          setConfirmModal({
            isOpen: true,
            title: 'Unpair Failed',
            isAlertOnly: true,
            variant: 'danger',
            confirmLabel: 'Understood',
            message: `Could not unpair digital display: ${err?.message || err}`,
            onConfirm: () => setConfirmModal((prev) => ({ ...prev, isOpen: false })),
          });
        }
      },
    });
  };

  // Register display handler
  const handleRegisterDisplay = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim() || !formSiteId || !formDeptId) {
      setFormError('Please fill all required digital display configuration fields.');
      return;
    }

    setFormSubmitting(true);
    setFormError(null);

    try {
      const res = await api.registerDisplay({
        name: formName.trim(),
        siteId: formSiteId,
        departmentId: formDeptId,
        locationDescription: formLocation.trim(),
        orientation: formOrientation,
        configuredResolution: formOrientation === 'landscape'
          ? { width: 1920, height: 1080 }
          : { width: 1080, height: 1920 },
      });

      setRegisterModalOpen(false);
      setFormName('');
      setFormLocation('');
      // Open pairing modal immediately for the new display
      handleGeneratePairingCode(res.display);
    } catch (err: any) {
      setFormError(err?.message || 'Failed to register digital display.');
    } finally {
      setFormSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-5">
        <div>
          <div className="flex items-center gap-2">
            <Tv className="w-7 h-7 text-teal-400" />
            <h1 className="text-2xl font-bold tracking-tight">Digital Displays Fleet Management</h1>
          </div>
          <p className="text-sm text-slate-400 mt-1">
            Operational governance, publication verification, and live playback presentation monitoring across Aurainteract customer sites.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={() => downloadDisplaysCsv(displays)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium border border-slate-700 transition-colors text-xs"
            title="Download sanitized CSV export of all digital displays"
          >
            <Download className="w-3.5 h-3.5 text-teal-400" />
            Export CSV
          </button>

          {isAdmin && (
            <>
              <button
                onClick={() => setBulkImportOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium border border-slate-700 transition-colors text-xs"
              >
                <Plus className="w-3.5 h-3.5 text-teal-400" />
                Bulk CSV Import
              </button>

              <button
                onClick={() => {
                  setRegisterModalOpen(true);
                  setFormError(null);
                }}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-500 text-white font-medium shadow-sm transition-colors text-xs"
              >
                <Plus className="w-4 h-4" />
                Register Digital Display
              </button>
            </>
          )}
        </div>
      </div>

      {/* Admin Sub-navigation Tabs */}
      {isAdmin && (
        <div className="flex items-center gap-2 border-b border-slate-800">
          <button
            onClick={() => setActiveTab('fleet')}
            className={`flex items-center gap-2 px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors ${activeTab === 'fleet'
              ? 'border-teal-500 text-teal-300'
              : 'border-transparent text-slate-400 hover:text-slate-200 hover:border-slate-700'
              }`}
          >
            <Tv className="w-4 h-4" />
            <span>Operational Fleet</span>
            <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-slate-800 text-slate-300">
              {displays.length}
            </span>
          </button>

          <button
            onClick={() => setActiveTab('rollout')}
            className={`flex items-center gap-2 px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors ${activeTab === 'rollout'
              ? 'border-teal-500 text-teal-300'
              : 'border-transparent text-slate-400 hover:text-slate-200 hover:border-slate-700'
              }`}
          >
            <Layers className="w-4 h-4" />
            <span>Rollout Inventory (~20 Displays)</span>
            <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-teal-500/20 text-teal-300">
              Wave 0–4
            </span>
          </button>
        </div>
      )}

      {/* Tab: Rollout Inventory */}
      {activeTab === 'rollout' && isAdmin ? (
        <RolloutInventoryView
          sites={sites}
          departments={departments}
          onOpenBulkImport={() => setBulkImportOpen(true)}
        />
      ) : (
        /* Tab: Operational Fleet */
        <>
          {/* KPI Stat Cards */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
            <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4">
              <span className="text-xs font-medium text-slate-400 uppercase tracking-wider">Registered Fleet</span>
              <div className="flex items-baseline justify-between mt-2">
                <span className="text-2xl font-bold text-white">{kpis.total}</span>
                <Tv className="w-5 h-5 text-slate-500" />
              </div>
              <span className="text-xs text-slate-500 mt-1 block">Operational digital displays</span>
            </div>

            <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4">
              <span className="text-xs font-medium text-emerald-400 uppercase tracking-wider">Online Displays</span>
              <div className="flex items-baseline justify-between mt-2">
                <span className="text-2xl font-bold text-emerald-400">{kpis.online}</span>
                <span className="relative flex h-3 w-3">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-3 w-3 bg-emerald-500"></span>
                </span>
              </div>
              <span className="text-xs text-slate-500 mt-1 block">Heartbeat &lt; 3 mins</span>
            </div>

            <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4">
              <span className="text-xs font-medium text-amber-400 uppercase tracking-wider">Offline Displays</span>
              <div className="flex items-baseline justify-between mt-2">
                <span className="text-2xl font-bold text-amber-400">{kpis.offline}</span>
                <Clock className="w-5 h-5 text-amber-500/70" />
              </div>
              <span className="text-xs text-slate-500 mt-1 block">Autonomous offline playback</span>
            </div>

            <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4">
              <span className="text-xs font-medium text-teal-400 uppercase tracking-wider">Active Presentation</span>
              <div className="flex items-baseline justify-between mt-2">
                <span className="text-2xl font-bold text-teal-400">{kpis.activePlayback}</span>
                <Play className="w-5 h-5 text-teal-500" />
              </div>
              <span className="text-xs text-slate-500 mt-1 block">Targeted package verified</span>
            </div>

            <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4">
              <span className="text-xs font-medium text-rose-400 uppercase tracking-wider">Version Sync Lag</span>
              <div className="flex items-baseline justify-between mt-2">
                <span className="text-2xl font-bold text-rose-400">{kpis.versionLag}</span>
                <RefreshCw className="w-5 h-5 text-rose-500" />
              </div>
              <span className="text-xs text-slate-500 mt-1 block">Desired ≠ Active package</span>
            </div>
          </div>

          {/* Filter and Search Bar */}
          <div className="flex flex-col sm:flex-row gap-3 bg-slate-900/40 p-3 rounded-xl border border-slate-800/80">
            <div className="relative flex-1">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search digital display name, ref, location, or site..."
                className="w-full bg-slate-950/80 border border-slate-800 rounded-lg pl-9 pr-3 py-2 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-teal-500"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Orientation Filter */}
              <select
                value={orientationFilter}
                onChange={(e) => setOrientationFilter(e.target.value as any)}
                className="bg-slate-950/80 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-300 focus:outline-none focus:border-teal-500"
              >
                <option value="all">All Orientations</option>
                <option value="landscape">Landscape (1920×1080)</option>
                <option value="portrait">Portrait (1080×1920)</option>
              </select>

              {/* Actionable Fleet Filter */}
              <select
                value={fleetFilter}
                onChange={(e) => setFleetFilter(e.target.value as any)}
                className="bg-slate-950/80 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-300 focus:outline-none focus:border-teal-500"
              >
                <option value="all">All Fleet Statuses</option>
                <option value="online">Online (Heartbeat &lt; 3m)</option>
                <option value="offline">Offline (Autonomous Playback)</option>
                <option value="never_connected">Never Connected</option>
                <option value="suspended">Suspended</option>
                <option value="lag">Behind Desired Version (Lag)</option>
                <option value="sync_failed">Verification / Download Failed</option>
                <option value="renderer_error">Renderer / Playback Error</option>
                <option value="low_storage">Low Storage (&lt;1GB Free)</option>
                <option value="uncommissioned">Awaiting Commissioning (&lt;12 Checks)</option>
              </select>

              {isAdmin && (
                <button
                  type="button"
                  onClick={handleSelectAll}
                  className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium transition-colors"
                >
                  {selectedIds.size === filteredDisplays.length && filteredDisplays.length > 0
                    ? 'Deselect All'
                    : 'Select All'}
                </button>
              )}
            </div>
          </div>

          {/* Digital Displays Grid / List */}
          {loading ? (
            <div className="text-center py-16">
              <div className="inline-block animate-spin w-8 h-8 border-4 border-teal-500 border-t-transparent rounded-full mb-3"></div>
              <p className="text-slate-400 text-sm">Streaming digital display fleet telemetry...</p>
            </div>
          ) : error ? (
            <div className="p-6 bg-rose-950/20 border border-rose-800/50 rounded-xl text-rose-300 text-sm text-center">
              {error}
            </div>
          ) : filteredDisplays.length === 0 ? (
            <div className="text-center py-16 border border-dashed border-slate-800 rounded-2xl bg-slate-900/20">
              <Tv className="w-12 h-12 text-slate-600 mx-auto mb-3" />
              <h3 className="text-base font-semibold text-slate-300">No digital displays matched your criteria</h3>
              <p className="text-sm text-slate-500 max-w-sm mx-auto mt-1">
                Try adjusting your search terms or filter selections.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {filteredDisplays.map((display) => {
                const isSelected = selectedIds.has(display.id);
                const nowMs = Date.now();
                const lastHbMs = display.lastHeartbeatAt ? new Date(display.lastHeartbeatAt).getTime() : 0;
                const isStale = lastHbMs > 0 && nowMs - lastHbMs > 15 * 60 * 1000;
                const freeBytes = display.reported?.storage?.freeBytes;
                const isLowStorage = freeBytes !== undefined && freeBytes < 1024 * 1024 * 1024;
                const isCommissioned = display.commissioningStatus === 'commissioned';

                return (
                  <div
                    key={display.id}
                    className={`bg-slate-900/70 border transition-all rounded-xl p-5 flex flex-col justify-between shadow-sm relative group overflow-hidden ${isSelected
                      ? 'border-teal-500/80 ring-1 ring-teal-500/50 bg-slate-900/90'
                      : 'border-slate-800 hover:border-slate-700/80'
                      }`}
                  >
                    {/* Header Badges */}
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-3">
                        <div className="flex items-center gap-2">
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => handleToggleSelect(display.id)}
                              className="text-slate-400 hover:text-white"
                            >
                              {isSelected ? (
                                <CheckSquare className="w-4 h-4 text-teal-400" />
                              ) : (
                                <Square className="w-4 h-4 text-slate-600" />
                              )}
                            </button>
                          )}

                          {/* Connectivity badge */}
                          {display.connectivity === 'online' ? (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-950/80 text-emerald-400 border border-emerald-800/60">
                              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                              Online
                            </span>
                          ) : display.connectivity === 'offline' ? (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-950/80 text-amber-400 border border-amber-800/60">
                              <span className="w-2 h-2 rounded-full bg-amber-400"></span>
                              Offline
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-400 border border-slate-700">
                              <span className="w-2 h-2 rounded-full bg-slate-500"></span>
                              Unpaired
                            </span>
                          )}

                          {/* Orientation badge */}
                          <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-slate-800/80 text-slate-300 border border-slate-700/60">
                            {display.orientation === 'landscape' ? 'Landscape 16:9' : 'Portrait 9:16'}
                          </span>
                        </div>

                        {/* Commissioning status badge */}
                        <div>
                          {isCommissioned ? (
                            canManageHardware ? (
                              <button
                                type="button"
                                onClick={() => setCommissioningDisplay(display)}
                                title="View commissioning checklist"
                                className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-950/80 text-emerald-400 border border-emerald-800/60 inline-flex items-center gap-1 hover:bg-emerald-900/60 transition-colors cursor-pointer"
                              >
                                <CheckCircle2 className="w-3 h-3" />
                                Commissioned
                              </button>
                            ) : (
                              <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-950/80 text-emerald-400 border border-emerald-800/60 inline-flex items-center gap-1">
                                <CheckCircle2 className="w-3 h-3" />
                                Commissioned
                              </span>
                            )
                          ) : (
                            canManageHardware ? (
                              <button
                                type="button"
                                onClick={() => setCommissioningDisplay(display)}
                                title="Complete commissioning checklist"
                                className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-amber-950/80 text-amber-400 hover:bg-amber-900/80 border border-amber-800/60 inline-flex items-center gap-1 transition-colors cursor-pointer"
                              >
                                <ClipboardCheck className="w-3 h-3" />
                                Commissioning
                              </button>
                            ) : (
                              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-amber-950/80 text-amber-400 border border-amber-800/60 inline-flex items-center gap-1">
                                <ClipboardCheck className="w-3 h-3" />
                                Commissioning
                              </span>
                            )
                          )}
                        </div>
                      </div>

                      {/* Display Title & Installation Ref */}
                      <div
                        className="cursor-pointer group/title"
                        onClick={() => openDetails(display, 'health')}
                        title="Click to view digital display telemetry & details"
                      >
                        {display.installationRef && (
                          <span className="font-mono text-[10px] text-teal-400 bg-teal-500/10 px-1.5 py-0.5 rounded border border-teal-500/20 mr-1.5">
                            {display.installationRef}
                          </span>
                        )}
                        <h3 className="text-base font-bold text-white group-hover/title:text-teal-400 transition-colors inline">
                          {display.name}
                        </h3>
                      </div>

                      <div className="flex items-center gap-1.5 text-xs text-slate-400 mt-1">
                        <MapPin className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span className="truncate">{display.locationDescription || 'Location not specified'}</span>
                      </div>
                      <div className="flex items-center gap-1.5 text-xs text-slate-500 mt-0.5">
                        <Building className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{display.siteName} • {display.departmentName}</span>
                      </div>

                      {/* Diagnostic Warning Pills */}
                      {(isStale || isLowStorage || display.lastDeliveryError) && (
                        <div className="flex flex-wrap gap-1.5 mt-2.5">
                          {isStale && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] bg-amber-500/10 text-amber-400 border border-amber-500/20 font-medium">
                              <Clock className="w-3 h-3" />
                              Stale Telemetry (&gt;15m)
                            </span>
                          )}
                          {isLowStorage && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] bg-rose-500/10 text-rose-400 border border-rose-500/20 font-medium">
                              <HardDrive className="w-3 h-3" />
                              Low Storage (&lt;1GB)
                            </span>
                          )}
                          {display.lastDeliveryError && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] bg-rose-500/10 text-rose-400 border border-rose-500/20 font-medium" title={display.lastDeliveryError}>
                              <AlertCircle className="w-3 h-3" />
                              Delivery / Sync Error
                            </span>
                          )}
                        </div>
                      )}

                      {/* Published Broadcast & Schedule Block */}
                      <div className="mt-3 p-3 rounded-lg bg-slate-950/70 border border-slate-800/80 space-y-2">
                        {/* Schedule Title */}
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-slate-400 flex items-center gap-1.5">
                            <Calendar className="w-3.5 h-3.5 text-teal-400" />
                            Schedule:
                          </span>
                          <span
                            className="font-medium text-slate-200 truncate max-w-[180px]"
                            title={display.activeScheduleTitle || 'No Schedule Published'}
                          >
                            {display.activeScheduleTitle || (
                              <span className="text-slate-500 italic">None Assigned</span>
                            )}
                          </span>
                        </div>

                        {/* Playlist Title */}
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-slate-400 flex items-center gap-1.5">
                            <Film className="w-3.5 h-3.5 text-indigo-400" />
                            Playlist:
                          </span>
                          <span
                            className="font-medium text-indigo-300 truncate max-w-[180px]"
                            title={display.activePlaylistTitle || 'None Assigned'}
                          >
                            {display.activePlaylistTitle || (
                              <span className="text-slate-500 italic">None Assigned</span>
                            )}
                          </span>
                        </div>

                        {/* Broadcast Window & Active Status */}
                        <div className="flex items-center justify-between text-xs pt-1 border-t border-slate-800/60">
                          <span className="text-slate-400 flex items-center gap-1.5">
                            <Clock className="w-3.5 h-3.5 text-amber-400" />
                            Window:
                          </span>
                          <div className="flex items-center gap-1.5">
                            <span className="text-slate-300 font-mono text-[11px]">
                              {display.activeScheduleWindow ? `${display.activeScheduleWindow} IST` : 'All Day'}
                            </span>
                            {display.activeScheduleTitle && (
                              display.isScheduleInWindow ? (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                                  Active
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-400 border border-amber-500/30">
                                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                                  Off-Hours
                                </span>
                              )
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Delivery Status & Heartbeat Summary Strip */}
                      <div className="mt-3.5 pt-3 border-t border-slate-800/80 flex items-center justify-between text-xs">
                        <div className="flex items-center gap-1.5">
                          <span className="text-slate-400">Delivery:</span>
                          {display.deliveryStage === 'active' ? (
                            <span className="inline-flex items-center gap-1 text-teal-400 font-medium">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Active Presentation
                            </span>
                          ) : display.deliveryStage === 'downloading' ? (
                            <span className="inline-flex items-center gap-1 text-blue-400 font-medium">
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                              Downloading
                            </span>
                          ) : display.deliveryStage === 'verifying' ? (
                            <span className="inline-flex items-center gap-1 text-yellow-400 font-medium">
                              <Shield className="w-3.5 h-3.5 animate-pulse" />
                              Verifying
                            </span>
                          ) : display.deliveryStage === 'failed' ? (
                            <span className="inline-flex items-center gap-1 text-rose-400 font-medium" title={display.lastDeliveryError || 'Verification failed'}>
                              <AlertTriangle className="w-3.5 h-3.5" />
                              Sync Failed
                            </span>
                          ) : (
                            <span className="text-slate-500 font-medium">Idle / Standby</span>
                          )}
                        </div>

                        <div className="flex items-center gap-1 text-[11px] text-slate-500" title="Last Heartbeat timestamp">
                          <Clock className="w-3 h-3 text-slate-500" />
                          <span>
                            {display.lastHeartbeatAt
                              ? new Date(display.lastHeartbeatAt).toLocaleTimeString('en-IN', {
                                timeZone: 'Asia/Kolkata',
                                hour: '2-digit',
                                minute: '2-digit',
                              }) + ' IST'
                              : 'Never connected'}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Card Footer Actions */}
                    <div className="mt-4 pt-3 border-t border-slate-800/80 space-y-2">
                      {/* Primary Quick Actions */}
                      <div className={`grid ${canManageHardware ? 'grid-cols-3' : 'grid-cols-1'} gap-1.5`}>
                        <button
                          type="button"
                          onClick={() => openDetails(display, 'health')}
                          className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg bg-slate-800/60 hover:bg-slate-800 text-slate-300 hover:text-white text-xs font-medium border border-slate-700/60 transition-colors shadow-sm"
                          title="View telemetry, diagnostics, and playback health"
                        >
                          <Activity className="w-3.5 h-3.5 text-slate-400" />
                          <span>Telemetry</span>
                        </button>

                        {canManageHardware && (
                          <>
                            <button
                              type="button"
                              onClick={() => setMaintenanceModalDisplay(display)}
                              className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg bg-teal-500/10 hover:bg-teal-500/20 text-teal-300 hover:text-teal-200 text-xs font-medium border border-teal-500/30 transition-colors shadow-sm"
                              title="Restart, refresh, sync, clear cache, or capture a preview of this digital display"
                              data-testid={`maintenance-btn-${display.id}`}
                            >
                              <Wrench className="w-3.5 h-3.5 text-teal-400" />
                              <span>Maintenance</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => setWifiModalDisplay(display)}
                              className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-300 hover:text-cyan-200 text-xs font-medium border border-cyan-500/30 transition-colors shadow-sm"
                              title="Scan and configure Wi-Fi network for this digital display"
                              data-testid={`wifi-btn-${display.id}`}
                            >
                              <Wifi className="w-3.5 h-3.5 text-cyan-400" />
                              <span>Wi-Fi</span>
                            </button>
                          </>
                        )}
                      </div>

                      {/* Admin Fleet Actions */}
                      {isAdmin && (
                        display.lifecycle === 'pending_enrollment' ? (
                          <button
                            type="button"
                            onClick={() => handleGeneratePairingCode(display)}
                            className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 text-xs font-medium border border-emerald-500/30 transition-colors shadow-sm"
                            title="Generate one-time pairing code for initial device commissioning"
                          >
                            <Key className="w-3 h-3 text-emerald-400" />
                            <span>Pairing Code</span>
                          </button>
                        ) : (
                          <div className="grid grid-cols-2 gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleUnpairDisplay(display)}
                              className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 hover:text-rose-200 text-xs font-medium border border-rose-500/30 transition-colors shadow-sm"
                              title="Unpair and disconnect this digital display from Aura DIMS"
                            >
                              <Unlink className="w-3 h-3 text-rose-400" />
                              <span>Unpair</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleGeneratePairingCode(display)}
                              className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 hover:text-amber-200 text-xs font-medium border border-amber-500/30 transition-colors shadow-sm"
                              title="Unpair and generate a fresh pairing code to re-pair this digital display"
                            >
                              <Key className="w-3 h-3 text-amber-400" />
                              <span>New Code</span>
                            </button>
                          </div>
                        )
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Floating Action Bar for Selected Digital Displays */}
          {selectedIds.size > 0 && isAdmin && (
            <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 bg-slate-900 border border-teal-500/60 rounded-2xl px-6 py-3 shadow-2xl flex items-center gap-4 text-xs">
              <span className="text-white font-semibold flex items-center gap-1.5">
                <CheckSquare className="w-4 h-4 text-teal-400" />
                {selectedIds.size} digital displays selected
              </span>

              <button
                type="button"
                onClick={() => setBulkAssignOpen(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-teal-600 hover:bg-teal-500 text-white font-medium rounded-xl shadow transition-colors"
              >
                <UserCheck className="w-3.5 h-3.5" />
                Assign to Department Head
              </button>

              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="text-slate-400 hover:text-white underline ml-2"
              >
                Clear Selection
              </button>
            </div>
          )}
        </>
      )}

      {/* Bulk CSV Import Modal */}
      {bulkImportOpen && (
        <BulkImportModal
          isOpen={bulkImportOpen}
          onClose={() => setBulkImportOpen(false)}
        />
      )}

      {/* Bulk Assignment Modal */}
      {bulkAssignOpen && (
        <BulkAssignmentModal
          isOpen={bulkAssignOpen}
          onClose={() => setBulkAssignOpen(false)}
          selectedDisplays={selectedDisplays}
          onAssignmentComplete={() => setSelectedIds(new Set())}
        />
      )}

      {/* Commissioning Checklist Drawer */}
      {commissioningDisplay && (
        <CommissioningDrawer
          isOpen={!!commissioningDisplay}
          onClose={() => setCommissioningDisplay(null)}
          display={commissioningDisplay}
        />
      )}

      {/* Modal: Pairing Code Generated */}
      {isAdmin && pairingModalDisplay && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-6 shadow-2xl relative">
            <button
              onClick={() => setPairingModalDisplay(null)}
              className="absolute top-4 right-4 text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-2 text-teal-400 mb-2">
              <Key className="w-5 h-5" />
              <h3 className="text-lg font-bold text-white">Digital Display Enrollment Code</h3>
            </div>
            <p className="text-xs text-slate-400 mb-4">
              Single-use cryptographic enrollment code for digital display: <strong className="text-slate-200">{pairingModalDisplay.name}</strong>.
            </p>

            {pairingLoading ? (
              <div className="py-8 text-center">
                <div className="inline-block animate-spin w-6 h-6 border-2 border-teal-500 border-t-transparent rounded-full mb-2"></div>
                <p className="text-xs text-slate-400">Generating secure CSPRNG pairing token...</p>
              </div>
            ) : pairingCode ? (
              <div className="space-y-4">
                <div className="p-4 bg-slate-950 border-2 border-dashed border-teal-500/50 rounded-xl text-center">
                  <span className="font-mono text-3xl font-extrabold tracking-widest text-teal-300 select-all">
                    {pairingCode}
                  </span>
                  <div className="flex items-center justify-center gap-1 text-[11px] text-slate-500 mt-2">
                    <Clock className="w-3 h-3" />
                    <span>Valid until {pairingExpiresAt ? new Date(pairingExpiresAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }) + ' IST' : '15 minutes'}</span>
                  </div>
                </div>

                <div className="flex gap-2">
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(pairingCode);
                      setCopiedCode(true);
                      setTimeout(() => setCopiedCode(false), 2000);
                    }}
                    className="flex-1 py-2 px-3 rounded-lg bg-teal-600 hover:bg-teal-500 text-white font-medium text-xs flex items-center justify-center gap-1.5 transition-colors"
                  >
                    {copiedCode ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedCode ? 'Copied to Clipboard' : 'Copy Code'}
                  </button>
                  <button
                    onClick={() => setPairingModalDisplay(null)}
                    className="py-2 px-4 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium"
                  >
                    Done
                  </button>
                </div>

                <div className="p-3 bg-slate-950/80 rounded-lg border border-slate-800 text-[11px] text-slate-400 space-y-1">
                  <span className="font-semibold text-slate-300">How to enroll:</span>
                  <p>1. Power on the digital display player kiosk.</p>
                  <p>2. Enter this 6-character code on the first-run enrollment screen.</p>
                  <p>3. Or in terminal: <code className="text-teal-400 font-mono">pnpm run player:agent --pair {pairingCode}</code></p>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* Modal: Register Digital Display */}
      {registerModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-lg w-full p-6 shadow-2xl relative">
            <button
              onClick={() => setRegisterModalOpen(false)}
              className="absolute top-4 right-4 text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-2 text-teal-400 mb-1">
              <Tv className="w-5 h-5" />
              <h3 className="text-lg font-bold text-white">Register Digital Display</h3>
            </div>
            <p className="text-xs text-slate-400 mb-4">
              Add a new physical digital display asset to the Aura DIMS enterprise fleet.
            </p>

            <form onSubmit={handleRegisterDisplay} className="space-y-4">
              {formError && (
                <div className="p-3 bg-rose-950/40 border border-rose-800 text-rose-300 text-xs rounded-lg">
                  {formError}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Digital Display Name <span className="text-teal-400">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="e.g. Boardroom Totem Display"
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-teal-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-medium text-slate-300">
                      Enterprise Site <span className="text-teal-400">*</span>
                    </label>
                    <button
                      type="button"
                      onClick={handleQuickCreateSite}
                      disabled={quickCreatingSite}
                      className="text-[11px] text-teal-400 hover:text-teal-300 transition-colors font-medium flex items-center gap-0.5"
                    >
                      <Plus className="w-3 h-3" /> Add Site
                    </button>
                  </div>
                  <select
                    required
                    value={formSiteId}
                    onChange={(e) => setFormSiteId(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-teal-500"
                  >
                    <option value="">Select site...</option>
                    {Object.entries(sites).map(([id, name]) => (
                      <option key={id} value={id}>{name}</option>
                    ))}
                  </select>
                  {Object.keys(sites).length === 0 && (
                    <p className="text-[11px] text-amber-400 mt-1">
                      No sites found. Click <span className="font-semibold text-teal-300">+ Add Site</span> above to create one.
                    </p>
                  )}
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-medium text-slate-300">
                      Department <span className="text-teal-400">*</span>
                    </label>
                    <button
                      type="button"
                      onClick={handleQuickCreateDept}
                      disabled={quickCreatingDept}
                      className="text-[11px] text-teal-400 hover:text-teal-300 transition-colors font-medium flex items-center gap-0.5"
                    >
                      <Plus className="w-3 h-3" /> Add Dept
                    </button>
                  </div>
                  <select
                    required
                    value={formDeptId}
                    onChange={(e) => setFormDeptId(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-teal-500"
                  >
                    <option value="">Select department...</option>
                    {Object.entries(departments).map(([id, name]) => (
                      <option key={id} value={id}>{name}</option>
                    ))}
                  </select>
                  {Object.keys(departments).length === 0 && (
                    <p className="text-[11px] text-amber-400 mt-1">
                      No departments found. Click <span className="font-semibold text-teal-300">+ Add Dept</span> above to create one.
                    </p>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Location Description
                </label>
                <input
                  type="text"
                  value={formLocation}
                  onChange={(e) => setFormLocation(e.target.value)}
                  placeholder="e.g. Ground Floor Reception Area"
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-teal-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Display Orientation <span className="text-teal-400">*</span>
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setFormOrientation('landscape')}
                    className={`py-2 px-3 rounded-lg border text-xs font-medium flex items-center justify-center gap-2 transition-all ${formOrientation === 'landscape'
                      ? 'border-teal-500 bg-teal-950/30 text-teal-300'
                      : 'border-slate-800 bg-slate-950 text-slate-400 hover:border-slate-700'
                      }`}
                  >
                    <span className="w-4 h-2.5 border border-current rounded-sm"></span>
                    Landscape (1920×1080)
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormOrientation('portrait')}
                    className={`py-2 px-3 rounded-lg border text-xs font-medium flex items-center justify-center gap-2 transition-all ${formOrientation === 'portrait'
                      ? 'border-teal-500 bg-teal-950/30 text-teal-300'
                      : 'border-slate-800 bg-slate-950 text-slate-400 hover:border-slate-700'
                      }`}
                  >
                    <span className="w-2.5 h-4 border border-current rounded-sm"></span>
                    Portrait (1080×1920)
                  </button>
                </div>
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRegisterModalOpen(false)}
                  className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={formSubmitting}
                  className="px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-xs font-medium flex items-center gap-1.5"
                >
                  {formSubmitting && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  Register &amp; Generate Code
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Digital Display Remote Wi-Fi Network Setup */}
      {canManageHardware && wifiModalDisplay && (
        <DeviceWifiModal
          display={wifiModalDisplay}
          onClose={() => setWifiModalDisplay(null)}
          onDisplayUpdated={() => { }}
        />
      )}

      {/* Modal: Digital Display Maintenance, Remote Diagnostics & Service Controls */}
      {canManageHardware && maintenanceModalDisplay && (
        <DeviceMaintenanceModal
          display={maintenanceModalDisplay}
          isAdmin={isAdmin}
          onClose={() => setMaintenanceModalDisplay(null)}
          onDisplayUpdated={() => { }}
        />
      )}

      {/* Drawer: Hardware Health, Delivery, Verified Cache Files & Durable Device Operations */}
      {detailsModalDisplay && (
        <DisplayDetailsDrawer
          key={`${detailsModalDisplay.id}-${detailsInitialTab}`}
          display={detailsModalDisplay}
          initialTab={detailsInitialTab}
          isAdmin={isAdmin}
          canManageHardware={canManageHardware}
          onClose={() => setDetailsModalDisplay(null)}
          onDisplayUpdated={() => { }}
        />
      )}
      {/* Reusable Confirmation and Alert Modal */}
      <ConfirmationModal
        isOpen={confirmModal.isOpen}
        title={confirmModal.title}
        message={confirmModal.message}
        confirmLabel={confirmModal.confirmLabel}
        cancelLabel={confirmModal.cancelLabel}
        variant={confirmModal.variant}
        isAlertOnly={confirmModal.isAlertOnly}
        isLoading={confirmModal.isLoading}
        onConfirm={confirmModal.onConfirm}
        onClose={() => setConfirmModal((prev) => ({ ...prev, isOpen: false }))}
      />
    </div>
  );
};
