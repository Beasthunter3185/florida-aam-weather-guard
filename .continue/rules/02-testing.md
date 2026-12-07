---
name: Testing Requirements
description: Commands and validation requirements for code and dependency changes
alwaysApply: true
---

# Testing requirements

This project uses Node's built-in test runner through the `node --test` command.

- Inspect `package.json` before choosing a test command.
- Run focused tests during implementation.
- Run `npm test` for final validation when the change can affect shared behavior.
- Use `npm run test:ci` for the memory-conscious, serial configuration.
- Do not modify expected values merely to make a test pass.
- Explain the root cause of a failure before proposing a fix.
- Report commands run, pass/fail status, and files changed.
- Do not install dependencies unless a dependency is missing or the manifest
  requires installation.
- Do not remove or skip safety-related tests.