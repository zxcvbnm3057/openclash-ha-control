import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';

export function bridgeToken(privateKey, scope, options = {}) {
  if (!['read', 'control'].includes(scope)) throw new Error('Invalid JWT scope');
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: 'openclash-ha-control', aud: 'openclash-ha-bridge', iat: now, nbf: now, exp: now + 60, jti: randomUUID(), scope, ...options };
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const message = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(claims)}`;
  return `${message}.${sign('RSA-SHA256', Buffer.from(message), privateKey).toString('base64url')}`;
}

export function temporaryIdentity() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    token: (scope, options) => bridgeToken(privateKey, scope, options),
  };
}
