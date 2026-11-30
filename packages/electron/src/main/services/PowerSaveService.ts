/**
 * PowerSaveService - Prevents system sleep using Electron's powerSaveBlocker.
 *
 * Uses 'prevent-app-suspension' mode which prevents the system from sleeping
 * but allows the display to dim/sleep normally. Similar to `caffeinate -i` on macOS.
 *
 * Supports three modes:
 * - 'off': No sleep prevention
 * - 'always': Always prevent sleep while sync is connected
 * - 'pluggedIn': Only prevent sleep when on AC power
 */

import { powerSaveBlocker, powerMonitor } from 'electron';
import { logger } from '../utils/logger';

export type PreventSleepMode = 'off' | 'always' | 'pluggedIn';

let blockerId: number | null = null;
let syncMode: PreventSleepMode = 'off';
let syncConnected = false;
let webAppMode: PreventSleepMode = 'off';
let webAppEnabled = false;
let batteryListenersRegistered = false;
let disconnectGraceTimer: NodeJS.Timeout | null = null;

/** How long a sync disconnect may last before the blocker is released. */
const DISCONNECT_GRACE_MS = 5 * 60_000;

/**
 * Set the sleep prevention mode and update blocker state accordingly.
 * Call this when the user changes the setting or when sync connects/disconnects.
 */
export function setSleepPreventionMode(mode: PreventSleepMode): void {
  syncMode = mode;
  registerBatteryListeners();
  reconcile();
}

/**
 * Notify PowerSaveService that sync connection state changed.
 */
export function setSyncConnected(connected: boolean): void {
  syncConnected = connected;
  reconcile();
}

/** Configure sleep prevention for the direct Web App gateway. */
export function setWebAppSleepPrevention(enabled: boolean, mode: PreventSleepMode): void {
  webAppEnabled = enabled;
  webAppMode = mode;
  registerBatteryListeners();
  reconcile();
}

/**
 * Returns whether sleep prevention is currently active.
 */
export function isPreventingSleep(): boolean {
  return blockerId !== null && powerSaveBlocker.isStarted(blockerId);
}

/**
 * Returns the current sleep prevention mode.
 */
export function getSleepPreventionMode(): PreventSleepMode {
  return syncMode;
}

/**
 * Shutdown: stop all blockers and remove listeners.
 */
export function shutdownSleepPrevention(): void {
  cancelDisconnectGrace();
  stopBlocker();
  syncMode = 'off';
  syncConnected = false;
  webAppMode = 'off';
  webAppEnabled = false;
}

// -- Legacy API for backward compat during migration --

/** @deprecated Use setSleepPreventionMode('always') / setSyncConnected() instead */
export function startPreventingSleep(): void {
  setSleepPreventionMode('always');
}

/** @deprecated Use setSleepPreventionMode('off') instead */
export function stopPreventingSleep(): void {
  setSleepPreventionMode('off');
}

// -- Internal --

function shouldBeBlocking(connected = syncConnected): boolean {
  return shouldPreventSleep({
    syncConnected: connected,
    syncMode,
    webAppEnabled,
    webAppMode,
    onBattery: powerMonitor.isOnBatteryPower(),
  });
}

export function shouldPreventSleep(state: {
  syncConnected: boolean;
  syncMode: PreventSleepMode;
  webAppEnabled: boolean;
  webAppMode: PreventSleepMode;
  onBattery: boolean;
}): boolean {
  const sourceBlocks = (active: boolean, mode: PreventSleepMode) => active && (
    mode === 'always' || (mode === 'pluggedIn' && !state.onBattery)
  );
  return sourceBlocks(state.syncConnected, state.syncMode)
    || sourceBlocks(state.webAppEnabled, state.webAppMode);
}

function cancelDisconnectGrace(): void {
  if (!disconnectGraceTimer) return;
  clearTimeout(disconnectGraceTimer);
  disconnectGraceTimer = null;
}

function reconcile(): void {
  if (shouldBeBlocking()) {
    cancelDisconnectGrace();
    if (!isPreventingSleep()) startBlocker();
    return;
  }

  if (!shouldBeBlocking(true)) {
    cancelDisconnectGrace();
    stopBlocker();
    return;
  }

  // Sync is down but the mode still wants the hold. Release only if it stays
  // down: with the display off and the idle timer expired, macOS sleeps the
  // moment the assertion is gone, and a blocker restarted seconds later on
  // reconnect cannot wake it. The 1006 socket drops seen in main.log reconnect
  // within a few seconds.
  if (isPreventingSleep() && !disconnectGraceTimer) {
    disconnectGraceTimer = setTimeout(() => {
      disconnectGraceTimer = null;
      if (!shouldBeBlocking()) stopBlocker();
    }, DISCONNECT_GRACE_MS);
    disconnectGraceTimer.unref?.();
  }
}

function startBlocker(): void {
  if (blockerId !== null && powerSaveBlocker.isStarted(blockerId)) {
    return;
  }
  blockerId = powerSaveBlocker.start('prevent-app-suspension');
  logger.main.info(`(POWER) Started sleep prevention (blocker id: ${blockerId})`);
}

function stopBlocker(): void {
  if (blockerId === null) return;
  if (powerSaveBlocker.isStarted(blockerId)) {
    powerSaveBlocker.stop(blockerId);
    logger.main.info(`(POWER) Stopped sleep prevention (blocker id: ${blockerId})`);
  }
  blockerId = null;
}

function registerBatteryListeners(): void {
  if (batteryListenersRegistered) return;
  batteryListenersRegistered = true;

  powerMonitor.on('on-ac', () => {
    // logger.main.info('(POWER) Switched to AC power');
    reconcile();
  });
  powerMonitor.on('on-battery', () => {
    // logger.main.info('(POWER) Switched to battery power');
    reconcile();
  });
}
