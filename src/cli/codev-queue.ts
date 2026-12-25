#!/usr/bin/env node
/**
 * `codev queue` as a process of its own: the app ships this file beside
 * codev-session.js. It loads little, because every heavy command waits for it.
 */
import { runQueueMain } from './queue-cli';

process.exitCode = runQueueMain(process.argv.slice(2));
