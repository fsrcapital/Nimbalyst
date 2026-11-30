import PrivateSettingsStore from '../utils/privateSettingsStore';
import { BotAccess, type BotAccessState } from './BotAccess';

let access: BotAccess | undefined;
export function getBotAccess(): BotAccess {
  if (!access) {
    // Lazy construction: Electron paths are unavailable during module imports.
    const store = new PrivateSettingsStore<{ botAccess?: BotAccessState }>({ name: 'bot-access' });
    access = new BotAccess({ read: () => store.get('botAccess'), write: (state) => store.set('botAccess', state) });
  }
  return access;
}
