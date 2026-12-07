import type { SnowflakeConfig } from '../types';

const DRAFT_PREFIX = 'snowflake-recovery-draft-v1:';
const TAB_KEY = 'snowflake-recovery-tab-v1';
const IGNORED_KEY = 'snowflake-recovery-ignored-v1';

export interface RecoveryDraft {
  key: string;
  raw: string;
  config: SnowflakeConfig;
  savedAt: number;
}

export interface RecoveryStorage {
  key: string;
  draft: RecoveryDraft | null;
  error: string | null;
}

function hasUsableStructure(config: SnowflakeConfig): boolean {
  const isTextGroup = (group: SnowflakeConfig['layers'][number]['primary']) =>
    group && typeof group.text === 'string' && typeof group.fontFamily === 'string'
    && Array.isArray(group.charOffsets) && group.underline && typeof group.underline.enabled === 'boolean';
  return !!config && typeof config.projectName === 'string'
    && Array.isArray(config.layers) && config.layers.length > 0
    && Number.isInteger(config.activeLayerIndex) && config.activeLayerIndex >= 0
    && config.activeLayerIndex < config.layers.length
    && config.layers.every(layer => layer && typeof layer.id === 'string'
      && layer.rotation3D && isTextGroup(layer.primary) && isTextGroup(layer.secondary)
      && Array.isArray(layer.hubs) && Array.isArray(layer.abstracts) && Array.isArray(layer.images)
      && (layer.textGroups === undefined || (Array.isArray(layer.textGroups) && layer.textGroups.every(isTextGroup)))
      && (layer.crystals === undefined || Array.isArray(layer.crystals)));
}

export function readRecoveryStorage(): RecoveryStorage {
  try {
    let tabId = sessionStorage.getItem(TAB_KEY);
    if (!tabId) {
      const random = new Uint32Array(4);
      crypto.getRandomValues(random);
      tabId = Array.from(random, value => value.toString(16)).join('-');
      sessionStorage.setItem(TAB_KEY, tabId);
    }
    let key = DRAFT_PREFIX + tabId;
    const ignored = sessionStorage.getItem(IGNORED_KEY);
    const drafts: RecoveryDraft[] = [];
    let invalid = false;
    for (let i = 0; i < localStorage.length; i++) {
      const draftKey = localStorage.key(i);
      if (!draftKey?.startsWith(DRAFT_PREFIX)) continue;
      const raw = localStorage.getItem(draftKey);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed.savedAt !== 'number' || !Number.isFinite(parsed.savedAt)
          || !hasUsableStructure(parsed.config)) {
          throw new Error('Invalid recovery draft');
        }
        if (ignored === JSON.stringify([draftKey, parsed.savedAt])) continue;
        drafts.push({ key: draftKey, raw, config: parsed.config, savedAt: parsed.savedAt });
      } catch (error) {
        console.error(`Unable to read recovery draft ${draftKey}:`, error);
        invalid = true;
        if (draftKey === key) {
          const random = new Uint32Array(4);
          crypto.getRandomValues(random);
          tabId = Array.from(random, value => value.toString(16)).join('-');
          sessionStorage.setItem(TAB_KEY, tabId);
          key = DRAFT_PREFIX + tabId;
        }
      }
    }
    drafts.sort((a, b) => b.savedAt - a.savedAt);
    return {
      key,
      draft: drafts.find(draft => draft.key === key) ?? drafts[0] ?? null,
      error: invalid ? 'A recovery copy could not be read. It has not been deleted.' : null,
    };
  } catch (error) {
    console.error('Unable to access recovery storage:', error);
    return { key: '', draft: null, error: 'Recovery storage is unavailable. Save your project to a file to avoid losing changes.' };
  }
}

export function ignoreRecoveryDraft(draft: RecoveryDraft): void {
  sessionStorage.setItem(IGNORED_KEY, JSON.stringify([draft.key, draft.savedAt]));
}
