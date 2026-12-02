#!/usr/bin/env node
import { main } from './main.ts';

const code = await main(process.argv.slice(2));
// Let stdout drain into a pipe before leaving, then leave even if a socket lingers.
process.stdout.write('', () => process.exit(code));
