import test from 'node:test';
import assert from 'node:assert/strict';
import { verify } from 'node:crypto';
import { temporaryIdentity } from '../scripts/test-jwt.mjs';
test('temporary test identity exposes only public PEM and signs fresh scoped RS256 tokens', () => {
  const identity = temporaryIdentity();
  assert.deepEqual(Object.keys(identity).sort(), ['publicPem', 'token']);
  assert.match(identity.publicPem, /^-----BEGIN PUBLIC KEY-----/);
  const token = identity.token('read');
  const [header, payload, signature] = token.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), { alg: 'RS256', typ: 'JWT' });
  const claims = JSON.parse(Buffer.from(payload, 'base64url'));
  assert.equal(claims.scope, 'read'); assert.equal(claims.exp - claims.iat, 60);
  assert.equal(verify('RSA-SHA256', Buffer.from(`${header}.${payload}`), identity.publicPem, Buffer.from(signature,'base64url')), true);
  assert.notEqual(identity.token('read'), token);
  assert.equal(JSON.parse(Buffer.from(identity.token('control').split('.')[1], 'base64url')).scope, 'control');
  assert.throws(() => identity.token('admin'));
});
