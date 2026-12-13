// Experimental fixture-only correction: all pipes stay in this AppContainer's LOCAL namespace.
// No host broker, listen port, patched runtime binary or network capability is introduced.
const net = require('node:net');
const crypto = require('node:crypto');

async function localPair() {
  const name = '\\\\.\\pipe\\LOCAL\\agent-harness-playwright-' + crypto.randomUUID();
  const server = net.createServer();
  let parent;
  const accepted = new Promise((resolve, reject) => {
    server.once('connection', socket => { parent = socket; resolve(socket); });
    server.once('error', reject);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(name, resolve);
  });
  const child = net.createConnection(name);
  try {
    await Promise.all([accepted, new Promise((resolve, reject) => {
      child.once('connect', resolve);
      child.once('error', reject);
    })]);
    server.close();
    return { parent, child };
  } catch (error) {
    child.destroy();
    if (parent) parent.destroy();
    server.close();
    throw error;
  }
}

async function installBrowserLocalStdio(executable, progress) {
  const childProcess = require('node:child_process');
  const originalSpawn = childProcess.spawn;
  const originalSpawnSync = childProcess.spawnSync;
  const pairs = [];
  for (let index = 0; index < 4; index++) pairs.push(await localPair());
  let used = false;
  childProcess.spawn = function(command, args, options) {
    if (used || command !== executable || options.shell || options.detached
      || JSON.stringify(options.stdio) !== JSON.stringify(['ignore', 'pipe', 'pipe', 'pipe', 'pipe'])
      || args.includes('--no-sandbox') || !args.includes('--remote-debugging-pipe')) {
      throw new Error('Fixture local-stdio correction refuses unexpected launch shape');
    }
    used = true;
    progress('fixture local-stdio launch entered');
    const child = originalSpawn(command, args, { ...options, stdio: ['ignore', ...pairs.map(pair => pair.child)] });
    for (let index = 0; index < pairs.length; index++) {
      child.stdio[index + 1] = pairs[index].parent;
      pairs[index].child.destroy();
    }
    child.stdout = pairs[0].parent;
    child.stderr = pairs[1].parent;
    progress('fixture local-stdio launch returned: pid=' + child.pid);
    return child;
  };
  // The trusted native probe already owns and reaps this exact job. Diagnostic
  // runs refuse Playwright's PID-based shell cleanup, which would hit the same
  // libuv pipe loop and conceal the original browser exception.
  childProcess.spawnSync = function() {
    progress('fixture refused synchronous shell cleanup; native JobObject owns stop');
    throw new Error('probe_native_supervisor_owns_cleanup');
  };
  return () => {
    childProcess.spawn = originalSpawn;
    childProcess.spawnSync = originalSpawnSync;
    for (const pair of pairs) { pair.child.destroy(); pair.parent.destroy(); }
  };
}

module.exports = { localPair, installBrowserLocalStdio };
