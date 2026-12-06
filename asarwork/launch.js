// Launcher: strips ELECTRON_RUN_AS_NODE (inherited from some Electron-based terminals)
// so the app always starts as a real Electron app, then spawns electron.exe.
const { spawn } = require('child_process');
delete process.env.ELECTRON_RUN_AS_NODE;
const electron = require('electron'); // resolves to the binary path
const child = spawn(electron, ['.', ...process.argv.slice(2)], {
  cwd: __dirname,
  env: process.env,
  stdio: 'inherit',
});
child.on('close', (code) => process.exit(code ?? 0));
