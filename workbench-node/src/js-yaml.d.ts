declare module 'js-yaml' {
  export class Type {
    constructor(
      tag: string,
      options: {
        kind: 'scalar' | 'sequence' | 'mapping'
        construct?: (data: unknown) => unknown
        predicate?: (data: unknown) => boolean
      },
    )
  }

  export class Schema {
    extend(types: Type[] | Type): Schema
  }

  export const DEFAULT_SCHEMA: Schema

  export function load(input: string, options?: { schema?: Schema, json?: boolean }): unknown
}
