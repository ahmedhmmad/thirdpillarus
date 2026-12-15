// Creates the Ed25519 key pair the API signs field app packages with.
//   npx tsx scripts/field-signing-key.ts <private-key-file>
// The private key (base64 seed) is written ONLY to the file you name (mode 0600, never overwritten) and is never printed.
// Printed: the public key (base64, goes into the app build), its key id, and the command that stores the private key in SSM.
import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { publicKeyIdFromSeed } from '../apps/api/src/config';

const out = process.argv[2];
if (!out) {
  console.error('usage: tsx scripts/field-signing-key.ts <private-key-file>   (the private key is written there, never printed)');
  process.exit(2);
}
const { privateKey } = generateKeyPairSync('ed25519');
const seed = (privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).subarray(-32).toString('base64');
const publicKey = (createPublicKey(privateKey).export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64');
try {
  writeFileSync(out, seed, { flag: 'wx', mode: 0o600 }); // wx: refuse to overwrite an existing key file
} catch (e) {
  console.error(`cannot write ${out}: ${(e as Error).message}`);
  process.exit(1);
}
console.log(`Public key (base64): ${publicKey}`);
console.log(`Public key id:       ${publicKeyIdFromSeed(seed)}`);
console.log(`Private key written to ${out}. Store it, then delete the file:`);
console.log(`  aws ssm put-parameter --name /bms/field-signing-key --type SecureString --value file://${out}`);
