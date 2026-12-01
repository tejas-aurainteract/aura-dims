/**
 * Aura DIMS - Digital Display Wi-Fi & Hotspot Network Manager
 * Company: Aurainteract Private Limited
 * Product: Aura Digital Information Management System (Aura DIMS)
 *
 * Implements:
 * - On-demand Wi-Fi scanning with deduplication and signal quality sorting
 * - Priority-ordered connection with NetworkManager (highest autoconnect-priority for newest network)
 * - 30-second internet verification with automatic rollback if new network fails
 * - Automatic Access Point (AP) mode fallback when disconnected (SSID: "Aura-<Last4MAC>", Pass: "aura12345678")
 * - Cross-platform adapter with simulated networks for local development and testing
 *
 * Terminology rule: Always use "digital display" in user-facing naming and logs.
 */

import * as child_process from 'node:child_process';
import * as os from 'node:os';
import * as http from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Logger } from './logger.js';
import type { WifiScannedNetwork, WifiStatus } from '@aura-dims/display-schema';

export interface SavedNmWifiProfile {
  name: string;
  uuid: string;
  ssid: string;
  priority: number;
}

export interface PersistedWifiProfile {
  ssid: string;
  password?: string;
  priority: number;
  updatedAt: string;
}

interface PersistedWifiProfilesFile {
  schemaVersion: 1;
  profiles: PersistedWifiProfile[];
}

export interface WifiManagerConfig {
  wifiInterface?: string;
  apSsid?: string;
  apPassword?: string;
  internetCheckTimeoutMs?: number;
  gracePeriodBeforeApMs?: number;
  /** Persistent directory (e.g. /data/app/aura-dims/credentials) for storing Wi-Fi profiles across overlayroot reboots. */
  credentialsDir?: string;
  /** Internal test overrides. */
  isLinuxOverride?: boolean;
  execOverride?: (cmd: string) => Promise<string>;
  execFileOverride?: (file: string, args: string[]) => Promise<string>;
  internetCheckOverride?: () => Promise<boolean>;
}

export class WifiManager {
  private readonly logger: Logger;
  private readonly wifiInterface: string;
  private readonly apSsid: string;
  private readonly apPassword: string;
  private readonly internetCheckTimeoutMs: number;
  private readonly persistedProfilesPath: string | null;
  private readonly execOverride?: (cmd: string) => Promise<string>;
  private readonly execFileOverride?: (file: string, args: string[]) => Promise<string>;
  private readonly internetCheckOverride?: () => Promise<boolean>;
  private apActive = false;
  private isLinux: boolean;
  private currentConnectedSsid: string | null = null;
  private mockNetworks: WifiScannedNetwork[] = [
    { ssid: 'Aura-Office-5G', signal: 95, security: 'wpa2', channel: 36, isSaved: true },
    { ssid: 'Aura-Guest-WiFi', signal: 82, security: 'open', channel: 6 },
    { ssid: 'Tech-Hub-Corporate', signal: 74, security: 'wpa3', channel: 1 },
    { ssid: 'Surat-Complex-Fast', signal: 65, security: 'wpa2', channel: 11 },
    { ssid: 'Warehouse-IoT', signal: 45, security: 'wpa2', channel: 44 },
  ];

  constructor(logger: Logger, config?: WifiManagerConfig) {
    this.logger = logger;
    this.isLinux = config?.isLinuxOverride ?? os.platform() === 'linux';
    this.wifiInterface = config?.wifiInterface || 'wlan0';
    this.apSsid = this.computeApSsid(config?.apSsid);
    this.apPassword = config?.apPassword || 'aura12345678';
    this.internetCheckTimeoutMs = config?.internetCheckTimeoutMs || 30_000;
    this.persistedProfilesPath = config?.credentialsDir
      ? path.join(config.credentialsDir, 'wifi-profiles.json')
      : null;
    this.execOverride = config?.execOverride;
    this.execFileOverride = config?.execFileOverride;
    this.internetCheckOverride = config?.internetCheckOverride;
  }

  /**
   * Computes dynamic AP SSID incorporating the last 4 characters of the digital display's MAC address.
   * Format: Aura-<Last4MAC> (e.g. Aura-3456 or Aura-6EF2)
   */
  private computeApSsid(customSsid?: string): string {
    if (customSsid) return customSsid;
    try {
      let mac = '';
      if (this.isLinux) {
        const sysPath = `/sys/class/net/${this.wifiInterface}/address`;
        if (fs.existsSync(sysPath)) {
          mac = fs.readFileSync(sysPath, 'utf8').trim();
        }
      } else {
        mac = 'B8:27:EB:12:34:56';
      }
      const cleanMac = mac.replace(/[:-]/g, '').toUpperCase();
      if (cleanMac.length >= 4) {
        return `Aura-${cleanMac.slice(-4)}`;
      }
    } catch {
      // Fallback
    }
    return 'Aura-WIFI';
  }

  public getApSsid(): string {
    return this.apSsid;
  }

  public getApPassword(): string {
    return this.apPassword;
  }

  public isApModeActive(): boolean {
    return this.apActive;
  }

  /**
   * Loads persisted Wi-Fi profiles from permanent storage (e.g. /data/app/aura-dims/credentials/wifi-profiles.json)
   * so client Wi-Fi credentials survive overlayroot (read-only root filesystem) reboots.
   */
  public loadPersistedProfiles(): PersistedWifiProfile[] {
    if (!this.persistedProfilesPath || !fs.existsSync(this.persistedProfilesPath)) {
      return [];
    }
    try {
      const raw = fs.readFileSync(this.persistedProfilesPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedWifiProfilesFile>;
      if (!parsed || !Array.isArray(parsed.profiles)) {
        return [];
      }
      return parsed.profiles
        .filter((p): p is PersistedWifiProfile => !!p && typeof p.ssid === 'string' && p.ssid.trim().length > 0)
        .map((p) => ({
          ssid: p.ssid.trim(),
          ...(typeof p.password === 'string' && p.password.length > 0 ? { password: p.password } : {}),
          priority: typeof p.priority === 'number' && Number.isFinite(p.priority) ? p.priority : 100,
          updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : new Date().toISOString(),
        }))
        .sort((a, b) => b.priority - a.priority || b.updatedAt.localeCompare(a.updatedAt));
    } catch (err: any) {
      this.logger.warn('[WifiManager] Failed to read persisted Wi-Fi profiles:', err?.message || err);
      return [];
    }
  }

  /**
   * Atomically writes and fsyncs a Wi-Fi profile into permanent /data storage.
   */
  public savePersistedProfile(ssid: string, password: string | undefined, priority = 100): void {
    if (!this.persistedProfilesPath) return;
    const cleanSsid = ssid.trim();
    if (!cleanSsid || cleanSsid === 'Aura-AP' || cleanSsid === this.apSsid) return;

    try {
      const dir = path.dirname(this.persistedProfilesPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      }

      const existing = this.loadPersistedProfiles();
      const prev = existing.find((p) => p.ssid === cleanSsid);
      const effectivePassword =
        typeof password === 'string' && password.length > 0 ? password : prev?.password;

      const updated: PersistedWifiProfile[] = [
        {
          ssid: cleanSsid,
          ...(effectivePassword ? { password: effectivePassword } : {}),
          priority,
          updatedAt: new Date().toISOString(),
        },
        ...existing.filter((p) => p.ssid !== cleanSsid),
      ].slice(0, 20);

      const payload: PersistedWifiProfilesFile = {
        schemaVersion: 1,
        profiles: updated,
      };
      const tmpPath = `${this.persistedProfilesPath}.tmp`;
      const fd = fs.openSync(tmpPath, 'w', 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify(payload, null, 2), 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmpPath, this.persistedProfilesPath);
      if (this.isLinux && !this.execOverride && !this.execFileOverride) {
        try {
          child_process.execFileSync('sync', [], { timeout: 2000 });
        } catch {
          // Best-effort kernel flush
        }
      }
      this.logger.info(
        `[WifiManager] Persisted Wi-Fi profile "${cleanSsid}" (priority ${priority}) to permanent storage.`
      );
    } catch (err: any) {
      this.logger.warn(
        `[WifiManager] Could not persist Wi-Fi profile "${cleanSsid}" to permanent storage:`,
        err?.message || err
      );
    }
  }

  public clearPersistedProfiles(): void {
    if (!this.persistedProfilesPath) return;
    try {
      if (fs.existsSync(this.persistedProfilesPath)) {
        fs.unlinkSync(this.persistedProfilesPath);
        this.logger.info('[WifiManager] Cleared persisted Wi-Fi profiles from permanent storage.');
      }
    } catch (err: any) {
      this.logger.warn('[WifiManager] Could not clear persisted Wi-Fi profiles:', err?.message || err);
    }
  }

  /**
   * Restores any persisted Wi-Fi profiles from permanent /data storage into NetworkManager
   * if they were wiped by overlayroot (read-only root filesystem) on reboot.
   */
  public async restorePersistedProfiles(): Promise<number> {
    if (!this.isLinux) return 0;
    const persisted = this.loadPersistedProfiles();
    if (persisted.length === 0) return 0;

    const existingEntries = await this.getSavedWifiProfileEntries();
    const existingSsids = new Set(existingEntries.map((e) => e.ssid));

    let restored = 0;
    for (const prof of persisted) {
      if (existingSsids.has(prof.ssid)) {
        continue;
      }
      try {
        const addArgs = [
          'connection',
          'add',
          'type',
          'wifi',
          'ifname',
          this.wifiInterface,
          'con-name',
          prof.ssid,
          'ssid',
          prof.ssid,
          'connection.autoconnect',
          'yes',
          'connection.autoconnect-priority',
          String(prof.priority),
        ];
        if (prof.password) {
          addArgs.push('wifi-sec.key-mgmt', 'wpa-psk', 'wifi-sec.psk', prof.password);
        }
        await this.execNmcli(addArgs);
        existingSsids.add(prof.ssid);
        restored += 1;
        this.logger.info(
          `[WifiManager] Restored persisted Wi-Fi profile "${prof.ssid}" (priority ${prof.priority}) into NetworkManager.`
        );
      } catch (err: any) {
        this.logger.warn(
          `[WifiManager] Could not restore persisted Wi-Fi profile "${prof.ssid}":`,
          err?.message || err
        );
      }
    }

    return restored;
  }

  /**
   * Queries NetworkManager for all saved client Wi-Fi connection profiles and resolves
   * each profile's actual broadcast SSID (`802-11-wireless.ssid`), handling Netplan
   * profile names such as `netplan-wlan0-<SSID>` cleanly.
   */
  public async getSavedWifiProfileEntries(): Promise<SavedNmWifiProfile[]> {
    if (!this.isLinux) {
      return [
        {
          name: 'Aura-Office-5G',
          uuid: 'mock-uuid-aura-office-5g',
          ssid: 'Aura-Office-5G',
          priority: 100,
        },
      ];
    }

    try {
      const stdout = await this.execNmcli([
        '-t',
        '-f',
        'UUID,NAME,TYPE,AUTOCONNECT-PRIORITY',
        'connection',
        'show',
      ]);
      const lines = stdout.split('\n');
      const entries: SavedNmWifiProfile[] = [];

      for (const line of lines) {
        if (!line.trim()) continue;
        const parts = this.parseNmcliLine(line);
        const uuid = parts[0]?.trim() || '';
        const name = parts[1]?.trim() || '';
        const type = parts[2]?.trim() || '';
        const priorityRaw = parseInt(parts[3]?.trim() || '0', 10);
        const priority = Number.isFinite(priorityRaw) ? priorityRaw : 0;

        if (
          !(type.includes('wireless') || type.includes('wifi')) ||
          !uuid ||
          !name ||
          name === 'Aura-AP' ||
          name === 'Aura-Setup-AP' ||
          name === this.apSsid
        ) {
          continue;
        }

        // Resolve the real Wi-Fi SSID & mode (critical for Netplan profiles like "netplan-wlan0-MyWifi")
        let ssid = '';
        let mode = '';
        try {
          const detailOut = await this.execNmcli([
            '-g',
            '802-11-wireless.ssid,802-11-wireless.mode',
            'connection',
            'show',
            uuid,
          ]);
          const detailLines = detailOut.split('\n');
          ssid = (detailLines[0] || '').trim();
          mode = (detailLines[1] || '').trim().toLowerCase();
        } catch {
          // Fallback to connection name if detailed inspection fails
          ssid = name;
        }

        if (mode === 'ap') {
          continue;
        }
        const resolvedSsid = ssid || name;
        if (!resolvedSsid || resolvedSsid === this.apSsid || resolvedSsid === 'Aura-AP') {
          continue;
        }

        entries.push({
          name,
          uuid,
          ssid: resolvedSsid,
          priority,
        });
      }

      entries.sort((a, b) => b.priority - a.priority);
      return entries;
    } catch (err: any) {
      this.logger.warn('[WifiManager] Could not query saved connection profiles:', err?.message || err);
      return [];
    }
  }

  /**
   * Returns a deduplicated list of all saved Wi-Fi SSIDs (resolved from actual 802-11-wireless.ssid
   * plus any profiles persisted in permanent /data storage), ordered by priority descending.
   */
  public async getSavedWifiProfiles(): Promise<string[]> {
    if (!this.isLinux) {
      const persisted = this.loadPersistedProfiles().map((p) => p.ssid);
      return Array.from(new Set(['Aura-Office-5G', ...persisted]));
    }
    const entries = await this.getSavedWifiProfileEntries();
    const persisted = this.loadPersistedProfiles();
    const orderedSsids: string[] = [];
    for (const entry of entries) {
      if (!orderedSsids.includes(entry.ssid)) {
        orderedSsids.push(entry.ssid);
      }
    }
    for (const prof of persisted) {
      if (!orderedSsids.includes(prof.ssid)) {
        orderedSsids.push(prof.ssid);
      }
    }
    return orderedSsids;
  }

  /**
   * Deletes all saved client Wi-Fi profiles from NetworkManager and permanent /data storage.
   */
  public async deleteSavedWifiProfiles(): Promise<number> {
    this.logger.info('[WifiManager] Deleting all saved Wi-Fi connection profiles...');
    this.clearPersistedProfiles();
    if (!this.isLinux) {
      this.logger.info('[WifiManager] Dev/Mock: Simulated deletion of saved profiles.');
      return 1;
    }
    try {
      const entries = await this.getSavedWifiProfileEntries();
      let deleted = 0;
      for (const entry of entries) {
        await this.execNmcli(['connection', 'delete', 'uuid', entry.uuid]).catch(() => {});
        deleted++;
      }
      this.logger.info(`[WifiManager] Successfully deleted ${deleted} saved Wi-Fi profiles.`);
      return deleted;
    } catch (err: any) {
      this.logger.error('[WifiManager] Failed to clear Wi-Fi profiles:', err?.message || err);
      throw err;
    }
  }

  /**
   * Checks whether wired Ethernet is plugged in and has active internet access.
   */
  public async isEthernetOnline(): Promise<boolean> {
    if (!this.isLinux) return false;
    try {
      const stdout = await this.execCommand(`ip -br addr show | grep -E '^(eth|en)'`);
      if (stdout.includes('UP')) {
        return await this.checkInternetAccess();
      }
      return false;
    } catch {
      return false;
    }
  }

  /**
   * Scans for nearby Wi-Fi networks.
   * On Linux: uses nmcli dev wifi list --rescan yes.
   * Annotates networks with isSaved: true if a profile already exists on this digital display.
   */
  public async scanNetworks(): Promise<WifiScannedNetwork[]> {
    const savedProfiles = new Set(await this.getSavedWifiProfiles());

    if (!this.isLinux) {
      this.logger.info('[WifiManager] Non-Linux platform detected; returning mock Wi-Fi networks.');
      return this.mockNetworks.map((net) => ({
        ...net,
        inUse: net.ssid === this.currentConnectedSsid,
        isSaved: savedProfiles.has(net.ssid) || !!net.isSaved,
      }));
    }

    try {
      this.logger.info('[WifiManager] Initiating nmcli Wi-Fi scan on digital display...');
      // Execute rescan and output fields: IN-USE,SSID,BSSID,SIGNAL,SECURITY,CHAN
      const stdout = await this.execNmcli([
        '-t',
        '-f',
        'IN-USE,SSID,BSSID,SIGNAL,SECURITY,CHAN',
        'dev',
        'wifi',
        'list',
        '--rescan',
        'yes',
      ]);

      const lines = stdout.split('\n');
      const networkMap = new Map<string, WifiScannedNetwork>();

      for (const line of lines) {
        if (!line.trim()) continue;

        // nmcli -t escapes colons with backslashes
        const parts = this.parseNmcliLine(line);
        if (parts.length < 5) continue;

        const inUseRaw = parts[0]?.trim() || '';
        const ssid = parts[1]?.trim() || '';
        const bssid = parts[2]?.trim() || '';
        const signalRaw = parseInt(parts[3] || '0', 10);
        const securityRaw = (parts[4] || '').trim();
        const chanRaw = parseInt(parts[5] || '0', 10);

        // Filter out hidden/empty SSIDs and our own AP SSID
        if (!ssid || ssid === '--' || ssid === this.apSsid || ssid === 'Aura-AP') continue;

        const signal = Number.isFinite(signalRaw) ? Math.min(100, Math.max(0, signalRaw)) : 0;
        const inUse = inUseRaw.includes('*');
        const isSaved = savedProfiles.has(ssid);

        let security: WifiScannedNetwork['security'] = 'open';
        const secUpper = securityRaw.toUpperCase();
        if (secUpper.includes('WPA3')) security = 'wpa3';
        else if (secUpper.includes('WPA2')) security = 'wpa2';
        else if (secUpper.includes('WPA')) security = 'wpa';
        else if (secUpper.includes('WEP')) security = 'wep';

        const existing = networkMap.get(ssid);
        if (!existing || signal > existing.signal) {
          networkMap.set(ssid, {
            ssid,
            bssid: bssid || undefined,
            signal,
            security,
            channel: Number.isFinite(chanRaw) && chanRaw > 0 ? chanRaw : undefined,
            inUse,
            isSaved,
          });
        }
      }

      const results = Array.from(networkMap.values()).sort((a, b) => {
        if (a.inUse && !b.inUse) return -1;
        if (!a.inUse && b.inUse) return 1;
        if (a.isSaved && !b.isSaved) return -1;
        if (!a.isSaved && b.isSaved) return 1;
        return b.signal - a.signal;
      });
      this.logger.info(`[WifiManager] Discovered ${results.length} Wi-Fi networks in range.`);
      return results;
    } catch (err: any) {
      this.logger.warn('[WifiManager] nmcli scan failed:', err?.message || err);
      return this.mockNetworks;
    }
  }

  /**
   * Connects to a Wi-Fi network with priority and 30-second verification rollback.
   * If priority is omitted, automatically assigns highest priority (100) so the newest network takes precedence.
   * If overridePassword is false and a stored profile exists, connects using stored credentials.
   */
  public async connectNetwork(
    ssid: string,
    password?: string,
    priority = 100,
    overridePassword = false
  ): Promise<{ success: boolean; ssid: string; resultSummary: string }> {
    const targetSsid = ssid.trim();
    if (!targetSsid) {
      throw new Error('SSID cannot be empty.');
    }

    this.logger.info(`[WifiManager] Attempting connection to Wi-Fi: "${targetSsid}"...`);

    // Record previous connection for rollback
    const previousSsid = await this.getActiveSsid();

    if (!this.isLinux) {
      this.logger.info(`[WifiManager] Dev/Mock: Simulated connection to Wi-Fi "${targetSsid}".`);
      this.currentConnectedSsid = targetSsid;
      this.savePersistedProfile(targetSsid, password, Math.max(priority, 100));
      if (this.apActive) {
        await this.stopApMode();
      }
      return {
        success: true,
        ssid: targetSsid,
        resultSummary: `Simulated connection to Wi-Fi "${targetSsid}" succeeded with highest priority.`,
      };
    }

    try {
      const targetPriority = Math.max(priority, 100);
      const persistedMatch = this.loadPersistedProfiles().find((p) => p.ssid === targetSsid);
      const effectivePassword =
        typeof password === 'string' && password.length > 0
          ? password
          : !overridePassword
            ? persistedMatch?.password
            : undefined;

      // 1. Check if a NetworkManager profile for targetSsid already exists (matches actual 802-11-wireless.ssid)
      const existingEntry = await this.findConnectionEntry(targetSsid);

      if (existingEntry) {
        this.logger.info(
          `[WifiManager] Stored profile "${existingEntry.name}" exists for SSID "${targetSsid}". Configuring priority ${targetPriority}...`
        );
        if (overridePassword && password) {
          this.logger.info(`[WifiManager] Overriding stored password for "${targetSsid}"...`);
          await this.execNmcli([
            'connection',
            'modify',
            'uuid',
            existingEntry.uuid,
            '802-11-wireless-security.psk',
            password,
          ]);
        } else if (!overridePassword && password) {
          // If password was provided without explicit override flag, update non-empty password
          await this.execNmcli([
            'connection',
            'modify',
            'uuid',
            existingEntry.uuid,
            '802-11-wireless-security.psk',
            password,
          ]).catch(() => {});
        }

        // Set highest autoconnect priority (best-effort in case a Netplan profile restricts modify)
        await this.execNmcli([
          'connection',
          'modify',
          'uuid',
          existingEntry.uuid,
          'connection.autoconnect',
          'yes',
          'connection.autoconnect-priority',
          String(targetPriority),
        ]).catch((modErr: any) => {
          this.logger.warn(
            `[WifiManager] Could not update priority on profile "${existingEntry.name}":`,
            modErr?.message || modErr
          );
        });

        // Bring connection up by UUID (handles Netplan profile names like netplan-wlan0-<SSID>)
        await this.execNmcli(['connection', 'up', 'uuid', existingEntry.uuid]);
      } else {
        this.logger.info(
          `[WifiManager] Creating new connection profile for "${targetSsid}" with priority ${targetPriority}...`
        );
        const connectArgs = ['dev', 'wifi', 'connect', targetSsid];
        if (effectivePassword) {
          connectArgs.push('password', effectivePassword);
        }
        connectArgs.push('ifname', this.wifiInterface);
        await this.execNmcli(connectArgs);

        // Set autoconnect priority to highest on the newly created profile
        const createdEntry = await this.findConnectionEntry(targetSsid);
        if (createdEntry) {
          await this.execNmcli([
            'connection',
            'modify',
            'uuid',
            createdEntry.uuid,
            'connection.autoconnect',
            'yes',
            'connection.autoconnect-priority',
            String(targetPriority),
          ]).catch(() => {});
        }
      }

      // 2. 30-Second Connectivity Verification
      this.logger.info(
        `[WifiManager] Verifying internet access on "${targetSsid}" (up to ${this.internetCheckTimeoutMs / 1000}s)...`
      );
      const isOnline = await this.waitForInternet(this.internetCheckTimeoutMs);

      if (!isOnline) {
        this.logger.warn(
          `[WifiManager] Internet verification failed on "${targetSsid}". Initiating rollback to previous profile...`
        );
        await this.rollbackToPrevious(previousSsid);
        throw new Error(
          `Connected to "${targetSsid}" but internet access could not be verified within ${this.internetCheckTimeoutMs / 1000}s. Reverted to previous network profile.`
        );
      }

      this.currentConnectedSsid = targetSsid;

      // Persist verified Wi-Fi profile to permanent /data storage so it survives overlayroot reboots
      let pskToPersist = effectivePassword;
      if (!pskToPersist) {
        const activeEntry = await this.findConnectionEntry(targetSsid);
        if (activeEntry) {
          pskToPersist = (await this.readProfilePsk(activeEntry.uuid)) || undefined;
        }
      }
      this.savePersistedProfile(targetSsid, pskToPersist, targetPriority);

      this.logger.info(
        `[WifiManager] Successfully connected to "${targetSsid}" with verified internet connectivity.`
      );

      // If AP mode was active, tear it down
      if (this.apActive) {
        await this.stopApMode();
      }

      return {
        success: true,
        ssid: targetSsid,
        resultSummary: `Connected to Wi-Fi "${targetSsid}" with highest priority (${targetPriority}) and verified internet access.`,
      };
    } catch (err: any) {
      this.logger.warn(`[WifiManager] Failed to connect to "${targetSsid}":`, err?.message || err);
      // Ensure rollback on exception if previous was active
      if (previousSsid && previousSsid !== targetSsid) {
        await this.rollbackToPrevious(previousSsid).catch(() => {});
      }
      throw err;
    }
  }

  /**
   * Fast boot-time evaluation of digital display connectivity.
   * Logic:
   * 0. Restore any persisted Wi-Fi profiles from /data into NetworkManager (overlayroot resilience).
   * 1. If wired Ethernet is active and online -> keep client mode, suppress AP.
   * 2. If already online via Wi-Fi -> keep client mode (and ensure active profile is backed up in /data).
   * 3. If zero saved Wi-Fi profiles exist -> immediately activate AP mode.
   * 4. If saved profiles exist:
   *    - Perform fast scan of airwaves.
   *    - Match by real Wi-Fi SSID (handles Netplan names like netplan-wlan0-<SSID>).
   *    - If NONE of the saved profiles exist in the airwaves -> instantly activate AP mode.
   *    - If saved profiles ARE found in the airwaves -> try connecting in order of priority.
   *      If all fail -> activate AP mode.
   */
  public async evaluateStartupConnectivity(): Promise<{
    action: 'online' | 'ap_mode_started' | 'connected_to_profile';
    ssid?: string;
    reason: string;
  }> {
    this.logger.info('[WifiManager] Evaluating boot-time network connectivity...');

    // 0. Restore any persisted Wi-Fi profiles from /data into NetworkManager (survives overlayroot reboots)
    await this.restorePersistedProfiles().catch((err: any) => {
      this.logger.warn('[WifiManager] Error restoring persisted Wi-Fi profiles:', err?.message || err);
    });

    // 1. Check Ethernet
    const ethOnline = await this.isEthernetOnline();
    if (ethOnline) {
      this.logger.info('[WifiManager] Wired Ethernet is connected with active internet. Suppressing AP mode.');
      return { action: 'online', reason: 'Wired Ethernet online' };
    }

    // 2. Check if already online via Wi-Fi
    const wifiOnline = await this.checkInternetAccess();
    if (wifiOnline) {
      const activeSsid = await this.getActiveSsid();
      if (activeSsid) {
        // Ensure active boot Wi-Fi profile is backed up into permanent /data storage
        const activeEntry = await this.findConnectionEntry(activeSsid);
        const psk = activeEntry ? (await this.readProfilePsk(activeEntry.uuid)) || undefined : undefined;
        this.savePersistedProfile(activeSsid, psk, Math.max(activeEntry?.priority || 100, 100));
      }
      this.logger.info(`[WifiManager] Digital display already online via Wi-Fi (SSID: "${activeSsid || 'connected'}").`);
      return { action: 'online', ssid: activeSsid || undefined, reason: 'Already online' };
    }

    // 3. Check saved Wi-Fi profiles
    const savedProfiles = await this.getSavedWifiProfiles();
    if (savedProfiles.length === 0) {
      this.logger.warn('[WifiManager] No saved Wi-Fi profiles found. Instantly activating AP mode...');
      await this.startApMode();
      return { action: 'ap_mode_started', reason: 'No saved Wi-Fi profiles' };
    }

    // 4. Stored profiles exist; scan airwaves to see if any are present
    this.logger.info(
      `[WifiManager] Found ${savedProfiles.length} saved Wi-Fi profile(s) (${savedProfiles.join(', ')}). Scanning airwaves...`
    );
    const scanned = await this.scanNetworks();
    const scannedSsids = new Set(scanned.map((s) => s.ssid));
    const matchingProfiles = savedProfiles.filter((p) => scannedSsids.has(p));

    if (matchingProfiles.length === 0) {
      this.logger.warn(
        '[WifiManager] None of the saved Wi-Fi profiles were detected in the airwaves. Instantly activating AP mode...'
      );
      await this.startApMode();
      return { action: 'ap_mode_started', reason: 'No saved profiles in range' };
    }

    // 5. Attempt connecting to matching profiles
    this.logger.info(
      `[WifiManager] Detected ${matchingProfiles.length} in-range saved profile(s): ${matchingProfiles.join(', ')}. Attempting connection...`
    );
    for (const targetSsid of matchingProfiles) {
      try {
        this.logger.info(`[WifiManager] Attempting connection to saved profile "${targetSsid}"...`);
        const res = await this.connectNetwork(targetSsid);
        if (res.success) {
          return { action: 'connected_to_profile', ssid: targetSsid, reason: res.resultSummary };
        }
      } catch (err: any) {
        this.logger.warn(`[WifiManager] Connection to saved profile "${targetSsid}" failed:`, err?.message || err);
      }
    }

    // 6. All in-range saved profiles failed
    this.logger.warn(
      '[WifiManager] All in-range saved profiles failed to connect. Activating AP mode...'
    );
    await this.startApMode();
    return { action: 'ap_mode_started', reason: 'All in-range saved profiles failed to connect' };
  }

  /**
   * Checks whether the digital display has active internet connectivity.
   * Probes connectivitycheck.gstatic.com first and falls back to 1.1.1.1 so a single-endpoint
   * DNS or upstream blip does not falsely trigger AP mode.
   */
  public async checkInternetAccess(): Promise<boolean> {
    if (this.internetCheckOverride) {
      return this.internetCheckOverride();
    }
    const endpoints = ['http://connectivitycheck.gstatic.com/generate_204', 'http://1.1.1.1'];
    for (const target of endpoints) {
      const ok = await this.probeHttpEndpoint(target, 4000);
      if (ok) return true;
    }
    return false;
  }

  private probeHttpEndpoint(url: string, timeoutMs: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (value: boolean) => {
        if (!settled) {
          settled = true;
          resolve(value);
        }
      };

      const req = http.get(url, { timeout: timeoutMs }, (res) => {
        res.resume();
        done(res.statusCode === 204 || (res.statusCode !== undefined && res.statusCode < 400));
      });

      req.on('error', () => done(false));
      req.on('timeout', () => {
        req.destroy();
        done(false);
      });
    });
  }

  /**
   * Starts Access Point (AP) mode on the digital display.
   * SSID: "Aura-<Last4MAC>", Password: "aura12345678"
   */
  public async startApMode(): Promise<void> {
    if (this.apActive) {
      this.logger.info(`[WifiManager] AP mode already active (SSID: "${this.apSsid}").`);
      return;
    }
    // Immediately lock AP mode so background timers never interfere
    this.apActive = true;

    this.logger.info(
      `[WifiManager] Switching digital display to AP Mode (SSID: "${this.apSsid}", Pass: "${this.apPassword}")...`
    );

    if (!this.isLinux) {
      this.logger.info('[WifiManager] Dev/Mock: AP mode activated.');
      return;
    }

    try {
      // 1. Check if Aura-AP is ALREADY actively running on wlan0 — if so, do not touch it
      const activeConns = await this.execCommand(
        `sudo nmcli -t -f NAME,DEVICE connection show --active 2>/dev/null`
      ).catch(() => '');
      if (activeConns.includes('Aura-AP:wlan0')) {
        this.logger.info('[WifiManager] Aura-AP is already broadcasting on wlan0.');
        return;
      }

      // 2. Unblock Wi-Fi and disable power-save (never call `nmcli dev wifi` here as it triggers a hardware scan!)
      await this.execCommand(`sudo rfkill unblock wifi 2>/dev/null`).catch(() => {});
      await this.execCommand(
        `sudo iw dev "${this.wifiInterface}" set power_save off 2>/dev/null`
      ).catch(() => {});

      // 3. Ensure dnsmasq provides wildcard DNS + Default Gateway (Option 3) + DNS (Option 6) + RFC 8910 Captive Portal API URI (Option 114)
      await this.execCommand(
        `printf 'address=/#/10.42.0.1\\ndhcp-option=3,10.42.0.1\\ndhcp-option=6,10.42.0.1\\ndhcp-option=114,http://10.42.0.1/captive-portal-api\\n' | sudo tee /etc/NetworkManager/dnsmasq-shared.d/captive.conf >/dev/null 2>&1 || true`
      ).catch(() => {});

      // 4. Clean up any conflicting legacy profile names
      await this.execCommand(
        `sudo nmcli connection delete "Aura-Setup-AP" "Hotspot" 2>/dev/null`
      ).catch(() => {});

      // 5. Check if profile "Aura-AP" exists in connection list
      const allConns = await this.execCommand(
        `sudo nmcli -t -f NAME connection show 2>/dev/null`
      ).catch(() => '');
      const connExists = allConns.split('\n').map((l) => l.trim()).includes('Aura-AP');

      if (!connExists) {
        // Create 2.4 GHz WPA2-AES (RSN+CCMP) AP connection profile with PMF disabled
        await this.execCommand(
          `sudo nmcli connection add type wifi ifname "${this.wifiInterface}" con-name "Aura-AP" autoconnect no ssid "${this.apSsid}" 802-11-wireless.mode ap 802-11-wireless.band bg 802-11-wireless.channel 6 802-11-wireless-security.key-mgmt wpa-psk 802-11-wireless-security.psk "${this.apPassword}" 802-11-wireless-security.proto rsn 802-11-wireless-security.pairwise ccmp 802-11-wireless-security.group ccmp 802-11-wireless-security.pmf 1 ipv4.method shared ipv4.addresses 10.42.0.1/24 ipv6.method disabled`
        );
      }

      // 6. Activate the AP connection once
      await this.execCommand(`sudo nmcli connection up "Aura-AP"`);

      this.logger.info(
        `[WifiManager] AP Mode active on interface "${this.wifiInterface}". Digital display is broadcasting SSID "${this.apSsid}" (2.4 GHz, Pass: "${this.apPassword}").`
      );
    } catch (err: any) {
      this.logger.warn(
        `[WifiManager] Primary AP creation encountered notice, attempting fallback: ${err?.message || err}`
      );
      try {
        await this.execCommand(
          `sudo nmcli dev wifi hotspot ifname "${this.wifiInterface}" ssid "${this.apSsid}" password "${this.apPassword}" con-name "Aura-AP"`
        );
        await this.execCommand(
          `sudo nmcli connection modify "Aura-AP" 802-11-wireless.band bg 802-11-wireless.channel 6 802-11-wireless-security.pmf 1 2>/dev/null || true`
        ).catch(() => {});
        this.apActive = true;
      } catch (fallbackErr: any) {
        this.logger.error('[WifiManager] Failed to launch AP mode via nmcli:', fallbackErr?.message || fallbackErr);
        this.apActive = false;
        throw fallbackErr;
      }
    }
  }

  /**
   * Stops Access Point (AP) mode and restores client Wi-Fi autoconnect.
   */
  public async stopApMode(): Promise<void> {
    if (!this.apActive) return;

    this.logger.info('[WifiManager] Stopping AP Mode on digital display...');

    if (this.isLinux) {
      try {
        await this.execCommand(`sudo nmcli connection down "Aura-AP"`).catch(() => {});
        await this.execCommand(`sudo nmcli connection delete "Aura-AP"`).catch(() => {});
        await this.execCommand(
          `sudo nmcli device set "${this.wifiInterface}" autoconnect yes`
        ).catch(() => {});
      } catch (err: any) {
        this.logger.warn('[WifiManager] Notice while stopping AP connection:', err?.message || err);
      }
    }

    this.apActive = false;
    this.logger.info('[WifiManager] AP mode stopped. Digital display restored to client Wi-Fi mode.');
  }

  /**
   * Returns current digital display Wi-Fi and network status.
   */
  public async getStatus(): Promise<WifiStatus> {
    const isOnline = await this.checkInternetAccess();
    const ssid = await this.getActiveSsid();

    let ipAddress: string | null = null;
    let macAddress: string | null = null;
    let signal: number | null = null;

    if (this.isLinux) {
      try {
        const ipOut = await this.execCommand(`ip -br addr show ${this.wifiInterface}`);
        const ipMatch = ipOut.match(/UP\s+(\d+\.\d+\.\d+\.\d+)/);
        if (ipMatch) ipAddress = ipMatch[1] || null;

        const macOut = await this.execCommand(`cat /sys/class/net/${this.wifiInterface}/address`);
        macAddress = macOut.trim() || null;

        if (ssid) {
          const sigOut = await this.execCommand(
            `sudo nmcli -t -f IN-USE,SIGNAL dev wifi list | grep '^\\*'`
          );
          const sigParts = sigOut.split(':');
          if (sigParts[1]) {
            signal = parseInt(sigParts[1], 10) || null;
          }
        }
      } catch {
        // Fallback for fields
      }
    } else {
      ipAddress = '192.168.1.105';
      macAddress = 'B8:27:EB:12:34:56';
      signal = 88;
    }

    return {
      connected: isOnline && !!ssid,
      ssid: ssid || this.currentConnectedSsid,
      ipAddress,
      macAddress,
      signal,
      apModeActive: this.apActive,
      apSsid: this.apActive ? this.apSsid : null,
    };
  }

  private async waitForInternet(timeoutMs: number): Promise<boolean> {
    const startTime = Date.now();
    while (Date.now() - startTime < timeoutMs) {
      const ok = await this.checkInternetAccess();
      if (ok) return true;
      await new Promise((r) => setTimeout(r, 2000));
    }
    return false;
  }

  private async getActiveSsid(): Promise<string | null> {
    if (!this.isLinux) return this.currentConnectedSsid;
    try {
      const stdout = await this.execNmcli(['-t', '-f', 'active,ssid', 'dev', 'wifi']);
      const activeLine = stdout.split('\n').find((line) => line.startsWith('yes:'));
      if (!activeLine) return null;
      const parts = this.parseNmcliLine(activeLine);
      return parts[1]?.trim() || null;
    } catch {
      return null;
    }
  }

  private async getHighestAutoconnectPriority(): Promise<number> {
    if (!this.isLinux) return 100;
    try {
      const stdout = await this.execNmcli(['-t', '-f', 'AUTOCONNECT-PRIORITY', 'connection', 'show']);
      const priorities = stdout
        .split('\n')
        .map((p) => parseInt(p.trim(), 10))
        .filter((n) => Number.isFinite(n));
      return priorities.length > 0 ? Math.max(...priorities) : 10;
    } catch {
      return 10;
    }
  }

  private async findConnectionEntry(ssid: string): Promise<SavedNmWifiProfile | null> {
    if (!this.isLinux) return null;
    try {
      const entries = await this.getSavedWifiProfileEntries();
      // Prefer exact SSID match; entries are already sorted by priority descending
      const exactMatches = entries.filter((e) => e.ssid === ssid);
      if (exactMatches.length === 0) return null;
      const nonNetplan = exactMatches.find((e) => !e.name.startsWith('netplan-'));
      return nonNetplan || exactMatches[0] || null;
    } catch {
      return null;
    }
  }

  private async findConnectionProfile(ssid: string): Promise<string | null> {
    const entry = await this.findConnectionEntry(ssid);
    return entry ? entry.name : null;
  }

  private async readProfilePsk(uuid: string): Promise<string | null> {
    if (!this.isLinux) return null;
    try {
      const psk = await this.execNmcli([
        '-s',
        '-g',
        '802-11-wireless-security.psk',
        'connection',
        'show',
        'uuid',
        uuid,
      ]);
      const cleaned = psk.trim();
      return cleaned && cleaned !== '--' ? cleaned : null;
    } catch {
      return null;
    }
  }

  private async rollbackToPrevious(previousSsid: string | null): Promise<void> {
    if (!previousSsid || !this.isLinux) return;
    this.logger.info(`[WifiManager] Re-activating previous connection profile "${previousSsid}"...`);
    try {
      const entry = await this.findConnectionEntry(previousSsid);
      if (entry) {
        await this.execNmcli(['connection', 'up', 'uuid', entry.uuid]);
      } else {
        await this.execNmcli(['connection', 'up', previousSsid]);
      }
      this.logger.info(`[WifiManager] Successfully rolled back to "${previousSsid}".`);
    } catch (err: any) {
      this.logger.warn(`[WifiManager] Rollback to "${previousSsid}" failed:`, err?.message || err);
    }
  }

  private parseNmcliLine(line: string): string[] {
    const parts: string[] = [];
    let current = '';
    let escaped = false;

    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (escaped) {
        current += char;
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === ':') {
        parts.push(current);
        current = '';
      } else {
        current += char;
      }
    }
    parts.push(current);
    return parts;
  }

  private execNmcli(args: string[]): Promise<string> {
    if (this.execFileOverride) {
      return this.execFileOverride('nmcli', args);
    }
    return new Promise((resolve, reject) => {
      child_process.execFile('sudo', ['nmcli', ...args], { timeout: 15_000 }, (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr.trim() || error.message));
        } else {
          resolve(stdout.trim());
        }
      });
    });
  }

  private execCommand(cmd: string): Promise<string> {
    if (this.execOverride) {
      return this.execOverride(cmd);
    }
    return new Promise((resolve, reject) => {
      child_process.exec(cmd, { timeout: 15_000 }, (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr.trim() || error.message));
        } else {
          resolve(stdout.trim());
        }
      });
    });
  }
}
