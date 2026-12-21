import { interactionChange, interactionDefaults, storedInteractions } from './bot-interactions.js'
import { z } from 'zod'

export const themeIds = ['grok', 'classic', 'graphite', 'ocean', 'vercel', 'sand', 'violet'] as const
export const zoomLevels = [80, 90, 100, 110, 125, 150, 175, 200] as const
export const entrySchema = z.enum(['desktop', 'browser', 'dsh'])
export type AppearanceEntry = z.infer<typeof entrySchema>
// A single local family name. Never accept CSS, URLs or a list of fallbacks.
export const fontName = z
  .string()
  .trim()
  .max(100)
  .refine((value) => !/[{};<>"'\\,()@]/u.test(value) && !/\p{C}/u.test(value))
const fields = {
  theme: z.enum(themeIds),
  grokColor: z.enum(['green', 'blue', 'violet', 'orange', 'graphite']),
  grokEffect: z.enum(['soft', 'flat']),
  mode: z.enum(['light', 'dark', 'system']),
  motion: z.enum(['system', 'reduce']),
  avatarStyle: z.enum(['plush', 'flat']),
  ui: fontName,
  code: fontName,
  term: fontName,
}
export const zoomSchema = z.number().refine((value) => zoomLevels.some((n) => n === value))
export const sharedAppearance = z.object({ ...fields, interactions: storedInteractions })
export type Appearance = z.infer<typeof sharedAppearance>
export const defaultAppearance: Appearance = {
  theme: 'grok',
  grokColor: 'green',
  grokEffect: 'soft',
  mode: 'light',
  motion: 'system',
  avatarStyle: 'plush',
  interactions: interactionDefaults,
  ui: '',
  code: '',
  term: '',
}
export const appearanceChange = z.union([
  z.strictObject({ interaction: interactionChange }),
  z.strictObject({
    set: z.object(fields)
      .partial()
      .strict()
      .refine((p) => Object.keys(p).length === 1),
  }),
  z.strictObject({ reset: z.literal(true) }),
])
export const zoomChange = z.strictObject({ zoom: zoomSchema })
export type AppearanceChange = z.infer<typeof appearanceChange> | z.infer<typeof zoomChange>
export const appearanceResponse = z.object({
  shared: sharedAppearance,
  zoom: zoomSchema,
  entry: entrySchema,
  revision: z.number().int().nonnegative(),
  readOnly: z.boolean(),
})
export type AppearanceResponse = z.infer<typeof appearanceResponse>

// Degrade each field independently when loading older or incomplete preferences.
export const storedAppearance = z.object({
  revision: z.number().int().nonnegative().catch(0),
  shared: z
    .object({
      theme: fields.theme.catch(defaultAppearance.theme),
      grokColor: fields.grokColor.catch(defaultAppearance.grokColor),
      grokEffect: fields.grokEffect.catch(defaultAppearance.grokEffect),
      mode: fields.mode.catch('light'),
      motion: fields.motion.catch('system'),
      avatarStyle: fields.avatarStyle.catch(defaultAppearance.avatarStyle),
      // Records saved before Bot interactions were introduced still carry a valid theme.
      interactions: storedInteractions.default(defaultAppearance.interactions),
      ui: fontName.catch(''),
      code: fontName.catch(''),
      term: fontName.catch(''),
    })
    .catch(defaultAppearance),
  desktop: zoomSchema.catch(100),
  browser: zoomSchema.catch(100),
  dsh: zoomSchema.catch(100),
})
