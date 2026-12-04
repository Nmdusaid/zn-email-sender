// Usage: npm run hash-password -- "your strong password"
import { hashPassword } from '../security/crypto.js';

const pw = process.argv[2];
if (!pw || pw.length < 10) {
  console.error('Usage: npm run hash-password -- "a password of at least 10 characters"');
  process.exit(1);
}
const hash = hashPassword(pw);
console.log('\nAdd this line to your .env file (keep the single quotes so $ signs are not expanded):\n');
console.log(`ADMIN_PASSWORD_HASH='${hash}'\n`);
