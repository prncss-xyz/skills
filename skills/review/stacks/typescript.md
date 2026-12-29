# TypeScript

Don't write an explicit return type to functions if inferred type is obvious.

Prefer named imports over namespace imports (`import { useState } from "react"` over `import * as react from 'react'`).

When defining types, use `readonly` modifier and `Readonly` type helper as much as possible.

The preferred form for algebraic data types is an object of the shape `{ type: 'name', payload: something }`. Prefer `type` for the discriminer, unless codebase states another preference.

Prefer and explicit condition (`x !== undefined`) to casting a variable to boolean (`!!x`, `Boolean(x)`).

Never use `@ts-ignore` or `@ts-expect-error`, except `@ts-expect-error` in tests asserting that a type rejects some arguments.

Never test codepaths that the type system already excludes, or use casts or `any` to reach them.
