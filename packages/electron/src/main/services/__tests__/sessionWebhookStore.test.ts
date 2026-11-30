// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

const fakes = vi.hoisted(() => ({ subscribe: vi.fn(), unsubscribe: vi.fn(), save: vi.fn(), encrypt: vi.fn((v: string) => Buffer.from(`sealed:${v}`)), available: true, recover: vi.fn() }));
vi.mock('electron', () => ({ safeStorage: {
  isEncryptionAvailable: () => fakes.available, getSelectedStorageBackend: () => 'gnome_libsecret', encryptString: fakes.encrypt,
  decryptString: (v: Buffer) => v.toString().slice(7),
} }));
vi.mock('../../utils/privateSettingsStore', () => ({ default: class {
  state: unknown;
  get() { return this.state; }
  set(_key: string, state: unknown) { this.state = structuredClone(state); fakes.save(state); }
} }));
vi.mock('@nimbalyst/runtime/ai/server/SessionStateManager', () => ({ getSessionStateManager: () => ({ subscribe: fakes.subscribe }) }));
vi.mock('../botAccessStore', () => ({ getBotAccess: () => ({ ownsSession: () => true }) }));
vi.mock('../startupMaintenanceGate', () => ({ runWhenFirstUsable: fakes.recover }));
import { startSessionWebhooks, stopSessionWebhooks } from '../sessionWebhookStore';
import { signalSessionWebhook } from '../sessionWebhookSignals';

afterEach(() => { stopSessionWebhooks(); vi.clearAllMocks(); fakes.available = true; });
describe('webhook lifecycle wiring', () => {
  it('encrypts configuration, ignores generic idle/stream events and captures explicit queue completion', () => {
    fakes.subscribe.mockReturnValue(fakes.unsubscribe);
    const hooks = startSessionWebhooks(vi.fn());
    hooks.register('bot', '/project', 'session', 'request', { url: 'https://receiver.example', authentication: { header: 'Authorization', value: 'Bearer secret' } });
    expect(fakes.encrypt).toHaveBeenCalledOnce();
    const event = fakes.subscribe.mock.calls[0][0];
    event({ type: 'session:completed', sessionId: 'session' });
    event({ type: 'session:streaming', sessionId: 'session' });
    expect(hooks.status('session').capturePending).toBe(false);
    event({ type: 'session:waiting', sessionId: 'session' });
    expect(hooks.status('session').capturePending).toBe(true);
    signalSessionWebhook('session', 'completed');
    expect(fakes.save.mock.calls.at(-1)?.[0].registrations[0].capture.type).toBe('completed');
    stopSessionWebhooks();
    expect(fakes.unsubscribe).toHaveBeenCalledOnce();
  });

  it('refuses registration instead of saving plaintext when OS secure storage is unavailable', () => {
    fakes.available = false;
    const hooks = startSessionWebhooks(vi.fn());
    expect(() => hooks.register('bot', '/project', 'session', 'request', { url: 'https://receiver.example', authentication: { header: 'X-Sender-Key', value: 'secret' } })).toThrow('Secure credential storage');
    expect(fakes.save).not.toHaveBeenCalled();
  });
});
