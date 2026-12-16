// Host and model identify a single recipient. A model cannot move between hosts.
export const inheritedGuiFields = [
  'level', 'allowedNativeApps', 'allowProjectPrototypePreview', 'browserProfileMode', 'browserProfileName',
] as const
export const runFields = ['project', 'runtime', 'thinkingLevel', 'permission', 'sandboxMode', ...inheritedGuiFields] as const
export type RunField = typeof runFields[number]
export type RunChoices = Partial<Record<RunField, 'follow' | 'keep'>>
