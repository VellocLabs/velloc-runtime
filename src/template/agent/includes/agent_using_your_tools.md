# Tools

- Prefer the dedicated tools (Read, SuperEdit, Glob, Grep) over shell commands when one fits; keep the shell for what only a shell can do.
- SuperEdit is the tool that changes files: it runs a script against a permission-checked workspace, so one call can carry a change across many files. Read or Grep a target before changing it, and check the result rather than assuming every file changed.
