# Repository guidance

- Read [CONTRIBUTING.md](CONTRIBUTING.md) for development commands, review ownership and authority boundaries.

## Commit messages

- Use Conventional Commits: `type(optional-scope): imperative description`. Use `!` before the colon and a `BREAKING CHANGE:` footer for incompatible changes.
- Use only these types; do not invent additional types:
  - `feat`: add user-visible functionality.
  - `fix`: correct faulty behavior.
  - `docs`: change documentation or agent guidance without changing runtime behavior.
  - `refactor`: restructure code without changing behavior.
  - `perf`: improve runtime performance without changing intended behavior.
  - `test`: add or correct tests or test fixtures without changing production behavior.
  - `build`: change build tooling, packaging or dependencies.
  - `ci`: change continuous-integration configuration or automation.
  - `style`: change formatting or whitespace without changing behavior.
  - `chore`: repository maintenance that fits none of the types above.
  - `revert`: reverse an earlier commit; identify it in the body.
- Choose the type for the commit's main effect. Keep related implementation, tests and documentation together; do not separate them merely to use different types.
- Split independent changes into logical commits that each leave a coherent tree. When commits are authorized, preserve reviewed milestones instead of accumulating unrelated work. Commit authorization does not authorize pushing.
