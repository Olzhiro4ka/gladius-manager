# Gladius Manager

- Electron main, preload, and renderer live in `app/`. Use two spaces in JavaScript.
- Use Node.js 22.12+ and `npm ci`. Start the app with `npm start`.
- Run `npm test` from the repository root and syntax-check scripts with `node --check`.
- After normal checks, run `coderabbit review --agent --uncommitted` before committing. Verify findings against the diff.
- Keep account secrets, private keys, and local history out of Git.
