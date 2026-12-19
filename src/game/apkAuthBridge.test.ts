import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APK_AUTH_BRIDGE_URL,
  buildApkAuthDeepLink,
  buildApkAuthIntentLink,
  encodeApkAuthSyncCode,
  parseApkAuthTokensFromInput,
} from './apkAuthBridge';

test('APK auth bridge deep link encodes and parses id_token and access_token safely in URL hash', () => {
  assert.equal(APK_AUTH_BRIDGE_URL, 'https://brain-faster.ai.studio/?apkAuth=1');

  const link = buildApkAuthDeepLink({
    idToken: 'eyJhbGciOiJSUzI1NiJ9.payload.signature',
    accessToken: 'ya29.a0AfH6SM_test_token',
  });

  assert.ok(link.startsWith('brainfaster://auth#'));
  assert.ok(!link.includes('?id_token='));

  const parsed = parseApkAuthTokensFromInput(link);
  assert.deepEqual(parsed, {
    idToken: 'eyJhbGciOiJSUzI1NiJ9.payload.signature',
    accessToken: 'ya29.a0AfH6SM_test_token',
  });

  const intentLink = buildApkAuthIntentLink({
    idToken: 'eyJhbGciOiJSUzI1NiJ9.payload.signature',
    accessToken: 'ya29.a0AfH6SM_test_token',
  });
  assert.ok(intentLink.startsWith('intent://auth?'));
  assert.ok(intentLink.includes('#Intent;scheme=brainfaster;package=com.habibgaming.brainfaster;end'));

  const parsedFromQuery = parseApkAuthTokensFromInput(
    'brainfaster://auth?id_token=header.body.sig&access_token=acc123'
  );
  assert.deepEqual(parsedFromQuery, {
    idToken: 'header.body.sig',
    accessToken: 'acc123',
  });
});

test('APK auth parser accepts pasted sync code and rejects invalid inputs cleanly', () => {
  const code = encodeApkAuthSyncCode({ idToken: 'header.body.sig' });
  assert.deepEqual(parseApkAuthTokensFromInput(`  ${code}  `), {
    idToken: 'header.body.sig',
    accessToken: '',
  });

  assert.deepEqual(parseApkAuthTokensFromInput('#id_token=abc.def.ghi&access_token=tok123'), {
    idToken: 'abc.def.ghi',
    accessToken: 'tok123',
  });

  assert.equal(parseApkAuthTokensFromInput(''), null);
  assert.equal(parseApkAuthTokensFromInput('random text'), null);
  assert.equal(parseApkAuthTokensFromInput('brainfaster://auth'), null);
  assert.equal(parseApkAuthTokensFromInput('https://example.com/?foo=bar'), null);
});
