// Stops the app build if the server URL for the app hasn't been set (web/.env.app or VITE_API_BASE).
import { readFileSync } from 'node:fs';

const fromFile = (() => {
  try {
    return readFileSync('web/.env.app', 'utf8').match(/^VITE_API_BASE=(.*)$/m)?.[1]?.trim() ?? '';
  } catch {
    return '';
  }
})();
const url = process.env.VITE_API_BASE || fromFile;
if (!/^https:\/\/[^/]+$/.test(url.replace(/\/+$/, '')) || url.includes('REPLACE-WITH')) {
  console.error('\nSet VITE_API_BASE in web/.env.app to the Dealwise server URL (https://…, no trailing slash) before building the app.\n');
  process.exit(1);
}
console.log(`App will use the server at ${url}`);
