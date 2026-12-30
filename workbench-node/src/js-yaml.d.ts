declare module 'js-yaml' {
  export class Type {
    constructor(
      tag: string,
      options: {
        kind: 'scalar' | 'sequence' | 'mapping'
        resolve?: (data: string) => boolean
        construct?: (data: unknown) => unknown
        predicate?: (data: unknown) => boolean
      },
    )
  }

  export class Schema {
    extend(types: Type[] | Type | { implicit: Type[] }): Schema
  }

  export const DEFAULT_SCHEMA: Schema
  export const JSON_SCHEMA: Schema
  export const types: Record<'int' | 'float', { resolve(data: string): boolean }>

  export function load(input: string, options?: { schema?: Schema, json?: boolean }): unknown
}
