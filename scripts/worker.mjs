import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn, spawnSync} from 'node:child_process';

const workerDir = fileURLToPath(new URL('../apps/worker/', import.meta.url));
const repositoryDir = fileURLToPath(new URL('../', import.meta.url));
const [command, ...args] = process.argv.slice(2);
if (!['dev', 'deploy'].includes(command)) {
    console.error('Usage: node scripts/worker.mjs <dev|deploy> [Wrangler options]');
    process.exit(1);
}
const hasConfig = args.some(arg => arg === '--config' || arg === '-c' || arg.startsWith('--config='));
let workingDir = workerDir;
if (!hasConfig) {
    const instanceExists = existsSync(join(workerDir, 'wrangler.toml'));
    if (command === 'deploy' && !instanceExists) {
        // The deploy button updates this file in the user's repository.
        // Existing CLI installations retain priority over the public template.
        args.unshift('--config', join(repositoryDir, 'wrangler.jsonc'));
        workingDir = repositoryDir;
    } else {
        args.unshift('--config', instanceExists ? 'wrangler.toml' : 'wrangler-dev.toml');
    }
}
if (command === 'dev') {
    if (args.some(arg => ['-r', '--remote', '--tunnel', '--tunnel-name', '--local=false'].includes(arg)
        || ['--remote=', '--tunnel=', '--tunnel-name='].some(prefix => arg.startsWith(prefix)))) {
        console.error('Workspace development runs locally; remote bindings and public tunnels are not supported.');
        process.exit(1);
    }
    args.push('--local');
}
if (command === 'deploy') {
    const isCi = Boolean(process.env.CI || process.env.WORKERS_CI);
    const hasDist = existsSync(join(workerDir, 'dist', 'index.html'));
    if (!isCi || !hasDist) {
        const build = spawnSync('pnpm', ['run', 'build'], {
            cwd: repositoryDir,
            stdio: 'inherit',
            shell: process.platform === 'win32',
        });
        if (build.error) {
            console.error(build.error.message);
            process.exit(1);
        }
        if ((build.status ?? 1) !== 0) {
            process.exit(build.status ?? 1);
        }
    }
}
const require = createRequire(new URL('../apps/worker/package.json', import.meta.url));
const wrangler = join(dirname(require.resolve('wrangler/package.json')), 'bin', 'wrangler.js');
const child = spawn(process.execPath, [wrangler, command, ...args], {cwd: workingDir, stdio: 'inherit'});
child.on('error', error => {
    console.error(error.message);
    process.exitCode = 1;
});
for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
        if (!child.killed) child.kill(signal);
    });
}
child.on('exit', (code, signal) => {
    process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1);
});
