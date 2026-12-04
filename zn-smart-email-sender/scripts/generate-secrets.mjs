// Prints fresh random values for SESSION_SECRET and TOKEN_ENCRYPTION_KEY.
import { randomBytes } from 'node:crypto';

console.log(`SESSION_SECRET=${randomBytes(48).toString('base64url')}`);
console.log(`TOKEN_ENCRYPTION_KEY=${randomBytes(32).toString('base64')}`);
