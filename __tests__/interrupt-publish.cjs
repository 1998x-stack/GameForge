// Preloaded only into a disposable smoke-test child. Simulate a process loss
// directly after a particular atomic rename, including before cleanup runs.
const fs = require('node:fs');
const path = require('node:path');
const root = process.cwd();
if (!path.basename(root).startsWith('projects-smoke-')) throw Error('Expected a disposable workspace');
const file = path.resolve(process.env.GAMEFORGE_TEST_RENAME);
if (!file.startsWith(path.join(root, 'user_space') + path.sep)) throw Error('Invalid test path');
const rename = fs.renameSync;
fs.renameSync = function (from, to) {
  rename(from, to);
  if (to === file || (path.dirname(to) === file && path.basename(file) === 'builds')) {
    process.kill(process.pid, 'SIGKILL');
  }
};
