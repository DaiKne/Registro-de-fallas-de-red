import { generateVapidKeyPair } from '../worker/webPush.js';

const { publicKey, privateKey } = await generateVapidKeyPair();

console.log('# Claves VAPID generadas para Web Push (ECDSA P-256)\n');
console.log('# 1) Para desarrollo local (.dev.vars):');
console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey}`);
console.log('VAPID_SUBJECT=https://registro-noc.workers.dev\n');
console.log('# 2) Para producción en Cloudflare Workers:');
console.log('npx wrangler secret put VAPID_PUBLIC_KEY --name registro-noc');
console.log('npx wrangler secret put VAPID_PRIVATE_KEY --name registro-noc');
