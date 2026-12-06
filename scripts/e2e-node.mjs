// The plain Node.js the e2e scripts run their Routebound servers on – the runtime the Tauri shell ships as its
// sidecar (scripts/fetch-node.mjs), no longer Electron as Node (ELECTRON_RUN_AS_NODE). The scripts start under Node
// and relaunch themselves in Electron only for the pages: `electronEnv()` hands that Node's path to the relaunched
// script (ROUTEBOUND_E2E_NODE), `serverNode()` is the Node to spawn `server/index.mjs` with – in either process.
export const electronEnv = () => ({ ...process.env, ROUTEBOUND_E2E_NODE: process.execPath });
export const serverNode = () => (process.versions.electron ? process.env.ROUTEBOUND_E2E_NODE || 'node' : process.execPath);
