# Development Workflows

## Frontend
- the frontend uses TypeScript, React, Ant Design (antd), Redux, Redux-Saga and Three.js
- we use yarn for managing dependencies and running commands

Code Verification:
- TypeScript type-checking: `yarn typecheck`
- Unit tests (vitest): `yarn test`
- Formatting (biome): `yarn fix-frontend` 
- Linting (biome): `yarn check-frontend`

Beware of this pitfall in redux-saga: If a saga uses a try with a finally block, that finally block should ideally not yield effects. Otherwise, the following error can happen: If the calling saga is cancelled, the inner finally-block is executed. The yielded effect will then resume the calling saga which is most likely not desired. There are two options to avoid this: a) Don't yield effects in finally blocks in sagas OR b) Ensure that the saga that contains the finally-block is called with `yield* call(saga)`  (instead of `yield* saga()`). Additional context can be found here: https://github.com/scalableminds/webknossos/pull/10267.

## Backend 
- the backend uses Scala, sbt and the Play framework

Code Verification: 
- Scala type-checking: `sbt --client compile`. This will also compile the subprojects it depends on.
- Unit tests: `yarn test-backend`
- Formatting: `yarn fix-backend`


## Code Comments
These rules apply to frontend (TypeScript) and backend (Scala) code.
## Code Comments
These rules apply to frontend (TypeScript) and backend (Scala) code.

- Comment what the code cannot say: why it is written this way, invariants, sentinel values and non-obvious constraints. Leave out comments that only repeat the code or the name of the function.
- Favor readability over conciseness. A longer comment that is easy to follow is better than a short one that has to be read twice.
- Write full sentences: every comment sentence that ends with a dot needs a predicate (a verb). A noun phrase on its own forces the reader to get to the end of it before they know whether it describes the code or is the subject of a verb that is still to come.
- Start with the verb where possible. Leave out the subject if it is obviously the commented code ("Returns ..." instead of "This function returns ..."). This also applies to comments on variables, constants, fields and types: start them with e.g. "Contains ...", "Maps ..." or "Is true if ...".
  - Bad: `/** The buckets that an undo or redo of the given edits can't be applied to locally. */`
  - Good: `/** Returns the buckets that an undo or redo of the given edits can't be applied to locally. */`
  - Bad: `// The ids of all segments that are currently visible.`
  - Good: `// Contains the ids of all segments that are currently visible.`
- Add a short example to comments on very complex scenarios if it makes them easier to understand, e.g. concrete values or a sequence of events.
- A comment that describes a whole definition (function, method, class, component, type, field, constant) is a `/** … */` doc comment directly above it, even when it is only one line. Editors then show it on hover wherever the definition is used. Write plain prose. Add `@param`/`@returns` only when they add information.
- Comments inside a function body, and comments about a single statement or value, use `//` and go above the code they describe. A short note at the end of a line is fine when it explains only that line, such as a unit or the meaning of a value (`// in layer space`). Such a note does not need to be a full sentence.
- Comments describe the code as it is now. Leave out earlier versions, discussions and what a design replaced ("instead of …"). Exception: a comment that stops a fixed bug from coming back ("Don't remove this check: X broke when Y").
- A comment that describes a whole definition (function, method, class, component, type, field, constant) is a `/** … */` doc comment directly above it, even when it is only one line. Editors then show it on hover wherever the definition is used. Write plain prose. Add `@param`/`@returns` only when they add information.
- Comments inside a function body, and comments about a single statement or value, use `//` and go above the code they describe. A short note at the end of a line is fine when it explains only that line, such as a unit or the meaning of a value (`// in layer space`). Such a note does not need to be a full sentence.
- Comments describe the code as it is now. Leave out earlier versions, discussions and what a design replaced ("instead of …"). Exception: a comment that stops a fixed bug from coming back ("Don't remove this check: X broke when Y").


## Pull Requests
- run all the appropriate checks above
- changelog and migration guide entries go into `unreleased_changes/<PR>.md`, named after the PR: `mono-<number>.md` for a monorepo PR, `<number>.md` for a webknossos PR. Create it after opening the PR, in the monorepo with `uv run tools/changelog.py new webknossos`, in the webknossos repository with `./tools/create-changelog-entry.py`. Don't add the PR link to the entries, the release appends it.
- the file uses the sections `Added`, `Changed`, `Fixed`, `Removed`, `Breaking Changes` (changelog) and `Migration`, `Postgres Evolutions` (migration guide), each with one `- ` entry per change. Delete the sections you don't need.
- use the PR template at `.github/PULL_REQUEST_TEMPLATE.md`
- keep your summaries short and to the point


# Scripting & Command Permissions
- Never ever use `rm` commands on OSX platforms. Instead use the safer `trash` command. This prevents accidental permanent deletion.
