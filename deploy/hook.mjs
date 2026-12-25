// POST /deploy runs deploy.sh and answers once it has finished.
import http from 'node:http';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./deploy.sh', import.meta.url));
let running = null;

function deploy() {
    // Calls that arrive during a deploy share its result.
    running ??= new Promise((resolve) => {
        execFile(script, (err, stdout, stderr) => {
            console.log(stdout + stderr);
            running = null;
            resolve(!err);
        });
    });
    return running;
}

http.createServer(async (req, res) => {
    req.resume();
    if (req.method !== 'POST') return res.writeHead(405).end('Use POST.\n');
    const ok = await deploy();
    res.writeHead(ok ? 200 : 500).end(ok ? 'Up to date with main.\n' : 'Deploy failed.\n');
}).listen(Number(process.env.PORT || 8788), '127.0.0.1');
