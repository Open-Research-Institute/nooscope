#!/usr/bin/env node
// The nooscope command.
//
//   nooscope                     run the server (what systemd starts)
//   nooscope serve               the same, spelled out
//   nooscope invite <email>      print a one-use invite link (24 hours by default)
//        --expires <hours>       how long the link stays usable
//        --base <url>            the address printed in the link (default: NOOSCOPE_PUBLIC_URL,
//                                then http://localhost:<PORT>)
//   nooscope writers             who may write to this server
//   nooscope revoke <email>      take someone off the list (their browser session stops working)
//
//   nooscope collect substack <publication> [--max-posts N]
//   nooscope collect ca --account <name>
//   nooscope collect ca --last 24            (or 168, in hours)
//
// DATA_DIR (default ./datasets) is where the server keeps its data; the command reads the same
// folder, so run it with the same DATA_DIR the service uses.

import path from 'node:path';
import { createInvite, listWriters, revoke } from '../node/writers.mjs';

const DATA_DIR = path.resolve(process.env.DATA_DIR || './datasets');
const PORT = Number(process.env.PORT) || 8787;

function usage() {
    console.log(`nooscope — the nooscope server and its writer list

  nooscope                       run the server
  nooscope invite <email>        print a one-use invite link
       [--expires <hours>]       how long the link stays usable (default 24)
       [--base <url>]            address to print in the link
  nooscope writers               who may write
  nooscope revoke <email>        take someone off the list

  nooscope collect substack <publication> [--max-posts N]
  nooscope collect ca --account <name>
  nooscope collect ca --last <hours>

DATA_DIR=${DATA_DIR}`);
}

// Pull "--flag value" pairs out of an argument list, leaving the plain words.
function parseFlags(args) {
    const flags = {};
    const rest = [];
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg.startsWith('--')) {
            const [name, inline] = arg.slice(2).split('=');
            if (inline !== undefined) flags[name] = inline;
            else if (args[i + 1] !== undefined && !args[i + 1].startsWith('--')) flags[name] = args[++i];
            else flags[name] = true;
        } else {
            rest.push(arg);
        }
    }
    return { flags, rest };
}

function fail(message) {
    console.error(message);
    process.exit(1);
}

const [command, ...args] = process.argv.slice(2);

switch (command) {
    case undefined:
    case 'serve': {
        const { startServer } = await import('../node/server.mjs');
        await startServer();
        break;
    }

    case 'invite': {
        const { flags, rest } = parseFlags(args);
        const email = rest[0];
        if (!email) fail('Which email? nooscope invite <email> [--expires <hours>]');

        const invite = createInvite(DATA_DIR, email, { hours: flags.expires ?? 24 });
        const base = String(flags.base || process.env.NOOSCOPE_PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
        const when = new Date(invite.expiresAt).toISOString();

        console.log(`Invite for ${invite.email}, good for ${invite.hours} hour${invite.hours === 1 ? '' : 's'} (until ${when}):`);
        console.log(`  ${base}/invite/${invite.token}`);
        console.log('');
        console.log('Send that link to them. Opening it once puts them on the writer list and keeps them signed in.');
        break;
    }

    case 'writers': {
        const writers = listWriters(DATA_DIR);
        if (!writers.length) {
            console.log('Nobody can write yet. Add someone with: nooscope invite <email>');
            break;
        }
        for (const email of writers) console.log(email);
        break;
    }

    case 'revoke': {
        const email = args[0];
        if (!email) fail('Which email? nooscope revoke <email>');
        const had = revoke(DATA_DIR, email);
        console.log(had ? `${email} can no longer write.` : `${email} was not on the list.`);
        break;
    }

    case 'collect': {
        const { flags, rest } = parseFlags(args);
        const [kind, target] = rest;

        let spec;
        if (kind === 'substack' && target) spec = { kind: 'substack', publication: target };
        else if (kind === 'ca' && flags.account) spec = { kind: 'communityarchive', account: flags.account };
        else if (kind === 'ca' && flags.last) {
            const window = { 24: 'last-24h', 168: 'last-7d' }[Number(flags.last)];
            if (!window) fail('--last takes 24 or 168 (hours); other ranges are a one-off file, not a cached address.');
            spec = { kind: 'communityarchive', window };
        } else fail('Usage: nooscope collect substack <publication> | nooscope collect ca --account <name> | nooscope collect ca --last <hours>');

        const { startRelay } = await import('../relay/relay.mjs');
        const { createCollector, sourceSpec } = await import('../node/collect.mjs');
        const relay = await startRelay({ port: 0, host: '127.0.0.1', quiet: true });
        try {
            const collector = createCollector({
                dataDir: DATA_DIR,
                relayBase: `http://127.0.0.1:${relay.port}`,
                caKey: process.env.CA_API_KEY || '',
                maxPosts: Number(flags['max-posts']) || 0,
                log: console.log,
            });
            const { name, meta } = await collector.collectAndSave(sourceSpec(spec), console.log);
            console.log(`saved ${name}: ${meta.messageCount} posts, ${meta.title}`);
        } finally {
            await relay.close();
        }
        break;
    }

    case 'help':
    case '--help':
    case '-h':
        usage();
        break;

    default:
        fail(`Unknown command "${command}". Try: nooscope help`);
}
