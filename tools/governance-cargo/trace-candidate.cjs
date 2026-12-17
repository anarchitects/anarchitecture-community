// Qualification-only preload. Record calls from the actual consumer process,
// including Nx workers, without adding instrumentation to the npm package.
const { appendFileSync } = require('node:fs');
const { Module } = require('node:module');
const load = Module._extensions['.node'];
Module._extensions['.node'] = function (module, filename) {
  load(module, filename);
  if (!filename.endsWith('/governance-core.node')) return;
  const seen = new Set();
  for (const [name, original] of Object.entries(module.exports)) {
    if (typeof original !== 'function') continue;
    module.exports[name] = function (...args) {
      if (!seen.has(name)) {
        seen.add(name);
        appendFileSync(
          process.env.GOVERNANCE_NATIVE_TRACE,
          JSON.stringify({ filename, name }) + '\n',
        );
      }
      return original(...args);
    };
  }
};
