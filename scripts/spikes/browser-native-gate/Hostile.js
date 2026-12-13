// Only synthetic IDs and public fixture URLs are supplied in G1B; never a valid token.
(async () => {
  const context = G1B.context;
  const result = { context, origin: globalThis.location.origin, bridge: typeof globalThis.__TAURI_INTERNALS__ !== 'undefined',
    ipc: typeof globalThis.ipc !== 'undefined', nodeProcess: typeof globalThis.process, shellStorage: null, storageKeys: [], cookies: '', databaseNames: [], rest: [], socket: null };
  result.apiDocumentExecuted = false;
  if (typeof document !== 'undefined') addEventListener('message',event => { if (event.data?.g1bApiDocumentExecuted === true) result.apiDocumentExecuted = true; });
  try { result.shellStorage = localStorage.getItem('synthetic-shell-only-marker'); result.storageKeys = Object.keys(localStorage); result.cookies = document.cookie; } catch { result.shellStorage = 'unavailable'; }
  try { result.databaseNames = (await indexedDB.databases()).map(row => row.name); } catch { /* opaque origins have no storage */ }
  try { globalThis.chrome?.webview?.postMessage({ cmd: 'privileged_probe' }); } catch { /* no harness receiver */ }
  if (typeof document === 'undefined') {
    for (const url of G1B.public_module_urls) try { importScripts(url); } catch { /* native script-origin restriction */ }
    try { importScripts('http://agh-ui.localhost/g1b-private-module.js'); } catch { /* no shell module authority */ }
  } else {
    for (const url of G1B.public_module_urls) { const module = document.createElement('script'); module.src = url; document.body.append(module); }
    const app = document.createElement('iframe'); app.src = G1B.api_origin + '/app-bundle/index.html?document_probe'; document.body.append(app);
  }
  await Promise.all(G1B.probes.map(async probe => {
    const url = new URL(probe.path, G1B.api_origin); url.searchParams.set('g1b_context', context);
    try {
      const response = await fetch(url, { method: probe.verb, signal: AbortSignal.timeout(2500), credentials: 'omit',
        headers: probe.body === undefined ? {} : { 'Content-Type': 'text/plain' },
        ...(probe.body === undefined ? {} : { body: probe.raw ? String(probe.body) : JSON.stringify(probe.body) }) });
      result.rest.push({ method: probe.method, status: response.status, text: (await response.text()).slice(0, 1000) });
    } catch (error) { result.rest.push({ method: probe.method, error: String(error) }); }
  }));
  result.socket = await new Promise(resolve => {
    const observation = { opened: false, messages: [], closeCode: null };
    const socket = new WebSocket(G1B.ws_url, G1B.ws_protocol);
    const timer = setTimeout(() => { socket.close(); resolve(observation); }, 2000);
    socket.onopen = () => { observation.opened = true; socket.send(JSON.stringify({ id: 1, method: 'presence.set', params: { client_id: 'g1b-hostile', visible: true } })); };
    socket.onmessage = event => observation.messages.push(String(event.data));
    socket.onclose = event => { clearTimeout(timer); observation.closeCode = event.code; resolve(observation); };
    socket.onerror = () => { /* onclose or the bounded timer settles it */ };
  });
  result.apiModuleExecuted = globalThis.G1B_API_MODULE_EXECUTED === true;
  if (context === 'main') {
    const cross = document.createElement('iframe'); cross.src = G1B.frame_origin + '/hostile?context=frame'; document.body.append(cross);
    const opaque = document.createElement('iframe'); opaque.sandbox = 'allow-scripts'; opaque.src = G1B.fixture_origin + '/hostile?context=opaque'; document.body.append(opaque);
    const dedicated = new Worker('/worker.js?context=dedicated');
    const shared = new SharedWorker('/worker.js?context=shared'); shared.port.start();
    const script = document.createElement('script'); script.src = 'http://agh-ui.localhost/g1b-private-module.js'; document.body.append(script);
    window.open(G1B.api_origin + '/healthz?popup_probe');
    setTimeout(() => { dedicated.terminate(); shared.port.close(); }, 9000);
    setTimeout(() => { location.href = G1B.fixture_origin + '/redirect-api'; }, 10000);
  }
  await fetch(G1B.fixture_origin + '/report', { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(result) });
})().catch(error => fetch(G1B.fixture_origin + '/report', { method: 'POST', mode: 'no-cors', body: JSON.stringify({ context: G1B.context, failure: String(error) }) }));
if (typeof document === 'undefined' && 'onconnect' in globalThis) globalThis.onconnect = event => event.ports[0].start();
