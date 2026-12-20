'use strict';
const path = require('path');

const APP_NAME = 'Agent Monitor';

// Electron keys the single-instance lock on the userData folder, which comes from the app name. That name is
// "Agent Monitor" only when Electron finds our package.json: `electron src/main.js`, or any launcher that starts
// main.js without the project folder, calls itself "Electron" and gets a different folder and so its own lock.
// Move such a launch to the same folder so there is one lock per user. A userData path that something already set
// (tests that want an isolated copy) is not the default for the current name and is left alone.
function claimUserData(app) {
  const appData = app.getPath('appData');
  const isDefault = path.resolve(app.getPath('userData')) === path.resolve(appData, app.getName());
  app.setName(APP_NAME);
  if (isDefault) app.setPath('userData', path.join(appData, APP_NAME));
}

// Returns false when another copy holds the lock; the caller quits. The other copy hears about us through
// 'second-instance'.
function acquire(app) {
  claimUserData(app);
  return app.requestSingleInstanceLock();
}

// The second copy was started by the system at login: do not pop windows up for it.
const wantsWindow = (argv) => !(argv || []).includes('--startup');

module.exports = { APP_NAME, claimUserData, acquire, wantsWindow };
