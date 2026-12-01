/**
 * Aura DIMS - Digital Display Wi-Fi Network & Captive Portal Test Suite
 * Company: Aurainteract Private Limited
 * Product: Aura Digital Information Management System (Aura DIMS)
 *
 * Terminology rule: Always use "digital display" in user-facing naming and logs.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as http from 'node:http';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { Logger } from '../../player/src/agent/logger.js';
import { WifiManager } from '../../player/src/agent/wifiManager.js';
import { CaptivePortalServer } from '../../player/src/agent/captivePortal.js';
import { HardwareAdapter } from '../../player/src/agent/hardwareAdapter.js';
import { loadConfig } from '../../player/src/agent/config.js';
import { parseNmcliWifiList } from '@aura-dims/display-schema';

const TMP_LOGS = path.resolve(__dirname, '../../test-tmp/wifi-tests');

describe('Digital Display Wi-Fi Management & AP Onboarding', () => {
  let logger: Logger;

  beforeEach(() => {
    fs.mkdirSync(TMP_LOGS, { recursive: true });
    logger = new Logger(TMP_LOGS);
  });

  afterEach(() => {
    try {
      fs.rmSync(TMP_LOGS, { recursive: true, force: true });
    } catch {}
  });

  it('HardwareAdapter advertises manageWifi capability and wifi operation types', () => {
    const config = loadConfig({ dataDir: TMP_LOGS });
    const adapter = new HardwareAdapter(config, logger);
    const caps = adapter.getCapabilities();

    expect(caps.manageWifi).toBe(true);
    expect(caps.supportedOperationTypes).toContain('SCAN_WIFI');
    expect(caps.supportedOperationTypes).toContain('CONNECT_WIFI');
  });

  it('WifiManager initializes with default SSID incorporating MAC address "Aura-3456" and password "aura12345678"', () => {
    const wifi = new WifiManager(logger);
    expect(wifi.getApSsid()).toBe('Aura-3456');
    expect(wifi.getApPassword()).toBe('aura12345678');
    expect(wifi.isApModeActive()).toBe(false);

    // Explicit custom SSID override
    const customWifi = new WifiManager(logger, { apSsid: 'Custom-Aura' });
    expect(customWifi.getApSsid()).toBe('Custom-Aura');
  });

  it('WifiManager retrieves saved profiles and handles profile deletion', async () => {
    const wifi = new WifiManager(logger);
    const profiles = await wifi.getSavedWifiProfiles();
    expect(profiles).toContain('Aura-Office-5G');

    const deleted = await wifi.deleteSavedWifiProfiles();
    expect(deleted).toBeGreaterThanOrEqual(1);
  });

  it('WifiManager evaluates startup connectivity and detects saved in-range profile', async () => {
    const wifi = new WifiManager(logger);
    const evalResult = await wifi.evaluateStartupConnectivity();
    expect(['online', 'connected_to_profile', 'ap_mode_started']).toContain(evalResult.action);
  });

  it('WifiManager scans networks and returns sorted results', async () => {
    const wifi = new WifiManager(logger);
    const networks = await wifi.scanNetworks();

    expect(networks.length).toBeGreaterThan(0);
    // Verifies descending signal order
    for (let i = 0; i < networks.length - 1; i++) {
      expect(networks[i]!.signal).toBeGreaterThanOrEqual(networks[i + 1]!.signal);
    }
  });

  it('WifiManager connects to network and returns success', async () => {
    const wifi = new WifiManager(logger);
    const result = await wifi.connectNetwork('Aura-Office-5G', 'secretpass123');

    expect(result.success).toBe(true);
    expect(result.ssid).toBe('Aura-Office-5G');
    expect(result.resultSummary).toContain('Aura-Office-5G');
  });

  it('WifiManager rejects connection with empty SSID', async () => {
    const wifi = new WifiManager(logger);
    await expect(wifi.connectNetwork('')).rejects.toThrow('SSID cannot be empty.');
  });

  it('CaptivePortalServer traps OS captive portal detection probes with HTTP 302', async () => {
    const wifi = new WifiManager(logger);
    const portal = new CaptivePortalServer(logger, wifi);
    const port = await portal.start(8765);

    try {
      // Test Apple probe
      const appleRes = await makeRequest(`http://127.0.0.1:${port}/hotspot-detect.html`);
      expect(appleRes.statusCode).toBe(302);
      expect(appleRes.headers.location).toContain('/setup');

      // Test Android probe
      const androidRes = await makeRequest(`http://127.0.0.1:${port}/generate_204`);
      expect(androidRes.statusCode).toBe(302);
      expect(androidRes.headers.location).toContain('/setup');

      // Test Windows probe
      const winRes = await makeRequest(`http://127.0.0.1:${port}/ncsi.txt`);
      expect(winRes.statusCode).toBe(302);
      expect(winRes.headers.location).toContain('/setup');

      // Test /setup serves HTML
      const setupRes = await makeRequest(`http://127.0.0.1:${port}/setup`);
      expect(setupRes.statusCode).toBe(200);
      expect(setupRes.body).toContain('Digital Display Wi-Fi Setup');
      expect(setupRes.body).toContain('Aura DIMS');
    } finally {
      await portal.stop();
    }
  });

  it('CaptivePortalServer serves Wi-Fi scan and status endpoints', async () => {
    const wifi = new WifiManager(logger);
    const portal = new CaptivePortalServer(logger, wifi);
    const port = await portal.start(8766);

    try {
      // Scan API
      const scanRes = await makeRequest(`http://127.0.0.1:${port}/api/wifi/scan`);
      expect(scanRes.statusCode).toBe(200);
      const scanJson = JSON.parse(scanRes.body);
      expect(scanJson.success).toBe(true);
      expect(Array.isArray(scanJson.networks)).toBe(true);

      // Status API
      const statusRes = await makeRequest(`http://127.0.0.1:${port}/api/wifi/status`);
      expect(statusRes.statusCode).toBe(200);
      const statusJson = JSON.parse(statusRes.body);
      expect(statusJson.success).toBe(true);
      expect(statusJson.status.apModeActive).toBe(false);
    } finally {
      await portal.stop();
    }
  });

  it('CaptivePortalServer provides digital display maintenance UI with registration modal and reboot button', async () => {
    const wifi = new WifiManager(logger);
    const portal = new CaptivePortalServer(logger, wifi);
    const port = await portal.start(8767);

    try {
      const setupRes = await makeRequest(`http://127.0.0.1:${port}/setup`);
      expect(setupRes.statusCode).toBe(200);
      // Maintenance section and registration button verification
      expect(setupRes.body).toContain('Digital Display Maintenance');
      expect(setupRes.body).toContain('Register Digital Display');
      expect(setupRes.body).toContain('Unpair Display');
      expect(setupRes.body).toContain('Reboot Display');
      // Registration modal & pairing key code input verification
      expect(setupRes.body).toContain('id="pair-modal"');
      expect(setupRes.body).toContain('id="pairing-code-input"');
      expect(setupRes.body).toContain('Pair & Activate');
    } finally {
      await portal.stop();
    }
  });

  it('CaptivePortalServer handles /api/device/info, /api/pair validation, and /api/reboot', async () => {
    const wifi = new WifiManager(logger);
    let credsCleared = false;
    const mockIdentity: any = {
      isEnrolled: () => false,
      getCredentials: () => null,
      clearCredentials: () => {
        credsCleared = true;
      },
      pairWithCode: async (code: string) => {
        if (code === 'VALID99') {
          return { success: true, displayId: 'disp_test_12345' };
        }
        return { success: false, error: 'Invalid pairing code' };
      },
    };

    let rendererRefreshed = false;
    const portal = new CaptivePortalServer(
      logger,
      wifi,
      mockIdentity,
      undefined,
      () => { rendererRefreshed = true; }
    );
    const port = await portal.start(8768);

    try {
      // 1. Device Info
      const infoRes = await fetch(`http://127.0.0.1:${port}/api/device/info`);
      expect(infoRes.status).toBe(200);
      const infoJson = await infoRes.json();
      expect(infoJson.success).toBe(true);
      expect(infoJson.enrolled).toBe(false);
      expect(infoJson.displayId).toBeNull();

      // 2. Pair: Missing Code
      const emptyPairRes = await fetch(`http://127.0.0.1:${port}/api/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingCode: '' }),
      });
      expect(emptyPairRes.status).toBe(400);
      const emptyPairJson = await emptyPairRes.json();
      expect(emptyPairJson.success).toBe(false);

      // 3. Pair: Invalid Code
      const badPairRes = await fetch(`http://127.0.0.1:${port}/api/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingCode: 'WRONG1' }),
      });
      expect(badPairRes.status).toBe(400);
      const badPairJson = await badPairRes.json();
      expect(badPairJson.success).toBe(false);
      expect(badPairJson.error).toContain('Invalid pairing code');

      // 4. Pair: Valid Code Success
      const goodPairRes = await fetch(`http://127.0.0.1:${port}/api/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingCode: 'valid99' }), // lower-case should be normalized
      });
      expect(goodPairRes.status).toBe(200);
      const goodPairJson = await goodPairRes.json();
      expect(goodPairJson.success).toBe(true);
      expect(goodPairJson.displayId).toBe('disp_test_12345');
      expect(rendererRefreshed).toBe(true);

      // 5. Unpair endpoint
      rendererRefreshed = false;
      const unpairRes = await fetch(`http://127.0.0.1:${port}/api/unpair`, { method: 'POST' });
      expect(unpairRes.status).toBe(200);
      const unpairJson = await unpairRes.json();
      expect(unpairJson.success).toBe(true);
      expect(credsCleared).toBe(true);
      expect(rendererRefreshed).toBe(true);

      // 6. Reboot endpoint
      const rebootRes = await fetch(`http://127.0.0.1:${port}/api/reboot`, { method: 'POST' });
      expect(rebootRes.status).toBe(200);
      const rebootJson = await rebootRes.json();
      expect(rebootJson.success).toBe(true);
    } finally {
      await portal.stop();
    }
  });

  it('parseNmcliWifiList parses terse nmcli stdout correctly into WifiScannedNetwork items', () => {
    const mockOutput = [
      '*:Office-Primary:85:WPA2',
      ' :Guest-Open:45:',
      ' :Warehouse\\:Meeting:60:WPA2 WPA3',
      ' :Office-Primary:70:WPA2', // duplicate SSID with lower signal
      ' :--:30:WPA2', // hidden network (should be ignored)
      ' ::20:WPA2', // empty SSID
      '',
    ].join('\n');

    const result = parseNmcliWifiList(mockOutput);

    expect(result).toHaveLength(3);

    // 1. In-use network should be sorted first
    expect(result[0]!.ssid).toBe('Office-Primary');
    expect(result[0]!.inUse).toBe(true);
    expect(result[0]!.signal).toBe(85);
    expect(result[0]!.security).toBe('wpa2');

    // 2. Warehouse:Meeting with escaped colon
    expect(result[1]!.ssid).toBe('Warehouse:Meeting');
    expect(result[1]!.signal).toBe(60);
    expect(result[1]!.security).toBe('wpa3');
    expect(result[1]!.inUse).toBe(false);

    // 3. Guest-Open
    expect(result[2]!.ssid).toBe('Guest-Open');
    expect(result[2]!.signal).toBe(45);
    expect(result[2]!.security).toBe('open');
    expect(result[2]!.inUse).toBe(false);
  });

  it('WifiManager resolves Netplan profile names (netplan-wlan0-AuraInteract200_4G) by real 802-11-wireless.ssid and connects instead of entering AP mode', async () => {
    const credsDir = path.join(TMP_LOGS, 'creds-netplan');
    const nmcliCalls: string[][] = [];
    let internetOnline = false;

    const wifi = new WifiManager(logger, {
      credentialsDir: credsDir,
      isLinuxOverride: true,
      internetCheckTimeoutMs: 2000,
      internetCheckOverride: async () => internetOnline,
      execOverride: async (cmd: string) => {
        if (cmd.includes('ip -br addr')) return '';
        return '';
      },
      execFileOverride: async (_file: string, args: string[]) => {
        nmcliCalls.push(args);
        const joined = args.join(' ');
        if (joined === '-t -f UUID,NAME,TYPE,AUTOCONNECT-PRIORITY connection show') {
          return [
            'uuid-ap-1:Aura-AP:802-11-wireless:0',
            'uuid-eth-1:netplan-eth0:802-3-ethernet:0',
            'uuid-np-1:netplan-wlan0-AuraInteract200_4G:802-11-wireless:0',
          ].join('\n');
        }
        if (joined === '-g 802-11-wireless.ssid,802-11-wireless.mode connection show uuid-np-1') {
          return 'AuraInteract200_4G\ninfrastructure';
        }
        if (joined === '-t -f IN-USE,SSID,BSSID,SIGNAL,SECURITY,CHAN dev wifi list --rescan yes') {
          return ' :AuraInteract200_4G:20\\:0C\\:86\\:8A\\:BB\\:B1:72:WPA2:1';
        }
        if (joined === '-t -f active,ssid dev wifi') {
          return internetOnline ? 'yes:AuraInteract200_4G' : '';
        }
        if (joined === 'connection up uuid uuid-np-1') {
          internetOnline = true;
          return 'Connection successfully activated';
        }
        if (joined === '-s -g 802-11-wireless-security.psk connection show uuid uuid-np-1') {
          return 'aura-secret-psk';
        }
        return '';
      },
    });

    // 1. Saved profiles should resolve to the real SSID, NOT "netplan-wlan0-AuraInteract200_4G"
    const saved = await wifi.getSavedWifiProfiles();
    expect(saved).toEqual(['AuraInteract200_4G']);

    // 2. Scan should mark AuraInteract200_4G as isSaved: true
    const scanned = await wifi.scanNetworks();
    expect(scanned[0]!.ssid).toBe('AuraInteract200_4G');
    expect(scanned[0]!.isSaved).toBe(true);

    // 3. Startup evaluation should match & connect by UUID instead of activating AP mode
    const evalRes = await wifi.evaluateStartupConnectivity();
    expect(evalRes.action).toBe('connected_to_profile');
    expect(evalRes.ssid).toBe('AuraInteract200_4G');
    expect(wifi.isApModeActive()).toBe(false);
    expect(nmcliCalls.some((a) => a.join(' ') === 'connection up uuid uuid-np-1')).toBe(true);

    // 4. Connected profile should be backed up to permanent /data storage
    const persisted = wifi.loadPersistedProfiles();
    expect(persisted).toHaveLength(1);
    expect(persisted[0]!.ssid).toBe('AuraInteract200_4G');
    expect(persisted[0]!.password).toBe('aura-secret-psk');
  });

  it('WifiManager restores persisted Wi-Fi profiles from /data into NetworkManager after an overlayroot reboot', async () => {
    const credsDir = path.join(TMP_LOGS, 'creds-overlay');
    const addedConnections: string[][] = [];
    const nmConnections: Array<{ uuid: string; name: string; ssid: string; priority: number }> = [];

    // Simulate a profile persisted before reboot into /data/app/aura-dims/credentials/wifi-profiles.json
    const preRebootWifi = new WifiManager(logger, {
      credentialsDir: credsDir,
      isLinuxOverride: false,
    });
    preRebootWifi.savePersistedProfile('Office-5G', 'SuperSecret99', 100);

    // After reboot under overlayroot, NetworkManager has 0 saved Wi-Fi profiles
    const postRebootWifi = new WifiManager(logger, {
      credentialsDir: credsDir,
      isLinuxOverride: true,
      execFileOverride: async (_file: string, args: string[]) => {
        const joined = args.join(' ');
        if (joined === '-t -f UUID,NAME,TYPE,AUTOCONNECT-PRIORITY connection show') {
          return nmConnections
            .map((c) => `${c.uuid}:${c.name}:802-11-wireless:${c.priority}`)
            .join('\n');
        }
        if (args[0] === '-g' && args[2] === 'connection' && args[3] === 'show') {
          const found = nmConnections.find((c) => c.uuid === args[4]);
          return found ? `${found.ssid}\ninfrastructure` : '';
        }
        if (args[0] === 'connection' && args[1] === 'add') {
          addedConnections.push(args);
          const ssidIdx = args.indexOf('ssid');
          const ssid = ssidIdx >= 0 ? args[ssidIdx + 1]! : 'unknown';
          nmConnections.push({
            uuid: `restored-uuid-${nmConnections.length + 1}`,
            name: ssid,
            ssid,
            priority: 100,
          });
          return 'Connection successfully added';
        }
        return '';
      },
    });

    const restoredCount = await postRebootWifi.restorePersistedProfiles();
    expect(restoredCount).toBe(1);
    expect(addedConnections).toHaveLength(1);
    expect(addedConnections[0]).toContain('Office-5G');
    expect(addedConnections[0]).toContain('SuperSecret99');
    expect(await postRebootWifi.getSavedWifiProfiles()).toEqual(['Office-5G']);

    // Second call should be idempotent (already restored)
    const secondRestore = await postRebootWifi.restorePersistedProfiles();
    expect(secondRestore).toBe(0);
  });
});

function makeRequest(
  url: string,
  options?: http.RequestOptions
): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, options || {}, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode || 0,
          headers: res.headers,
          body,
        });
      });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => {
      req.destroy(new Error('Request timed out'));
    });
  });
}
