/** No .env, network, application models, records or mail. */
import assert from 'node:assert/strict';
import * as dns from 'node:dns';
import { connectMongoWithRetry, configureMongoDns, describeMongoConnectionError } from '../config/mongoConnection';

async function main() {
  const uri = 'mongodb://fixture-user:synthetic-private-password@127.0.0.1:27017/isolated';
  const messages: string[] = [], waits: number[] = [], options: any[] = [];
  const log = { log: (message?: unknown) => { messages.push(String(message)); }, warn: (message?: unknown) => { messages.push(String(message)); } };
  const wait = async (milliseconds: number) => { waits.push(milliseconds); };
  const network = Object.assign(new Error(`Connection closed for ${uri}`), { name: 'MongoNetworkError', code: 'ECONNRESET' });
  const selection = Object.assign(new Error('Could not reach Atlas; one common reason is IP access restrictions.'), {
    name: 'MongooseServerSelectionError', reason: { servers: new Map([['node', { error: network }]]) },
  });
  const connect = async (_uri: string, settings: any) => {
    options.push(settings);
    if (options.length < 3) throw selection;
  };
  await connectMongoWithRetry(uri, {}, { connect, wait, log });
  assert.equal(options.length, 3);
  assert.deepEqual(waits, [2000, 4000]);
  assert(options.every(value => value.compressors[0] === 'zlib' && value.zlibCompressionLevel === 3));
  assert(options.every(value => !value.tlsInsecure && !value.tlsAllowInvalidCertificates && !value.tlsAllowInvalidHostnames));
  assert(describeMongoConnectionError(selection).summary.includes('ECONNRESET'), 'The nested failure remains visible behind the generic whitelist hint');

  let calls = 0; waits.length = 0;
  await assert.rejects(connectMongoWithRetry(uri, { MONGO_CONNECT_ATTEMPTS: '2' }, {
    connect: async () => { calls++; throw network; }, wait, log,
  }), error => error === network);
  assert.equal(calls, 2); assert.deepEqual(waits, [2000], 'Retries are bounded');

  const fatalErrors = [
    Object.assign(new Error(`bad auth : authentication failed for ${uri}`), { name: 'MongoServerError', code: 8000 }),
    Object.assign(new Error('certificate verification failed'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }),
    Object.assign(new Error(`Invalid URI ${uri}`), { name: 'MongoParseError' }),
  ];
  for (const error of fatalErrors) {
    calls = 0; waits.length = 0;
    assert.equal(describeMongoConnectionError(error).retryable, false);
    await assert.rejects(connectMongoWithRetry(uri, {}, { connect: async () => { calls++; throw error; }, wait, log }), reason => reason === error);
    assert.equal(calls, 1); assert.deepEqual(waits, [], 'Authentication, invalid configuration and certificate failures do not retry');
    assert(!JSON.stringify(describeMongoConnectionError(error)).includes('synthetic-private-password'));
  }
  const dnsError = Object.assign(new Error('querySrv ECONNREFUSED'), { code: 'ECONNREFUSED', syscall: 'querySrv' });
  assert.match(describeMongoConnectionError(dnsError).summary, /DNS lookup failed/);
  assert.equal(describeMongoConnectionError(dnsError).retryable, true);

  calls = 0;
  const forbidden = async () => { calls++; throw new Error('Must not attempt a connection'); };
  for (const value of [undefined, '', 'https://invalid']) await assert.rejects(connectMongoWithRetry(value, {}, { connect: forbidden, log }));
  for (const attempts of ['0', '6', '1.5', 'invalid']) await assert.rejects(connectMongoWithRetry(uri, { MONGO_CONNECT_ATTEMPTS: attempts }, { connect: forbidden, log }));
  assert.equal(calls, 0, 'Bad configuration is rejected before network activity');

  const originalDns = dns.getServers();
  try {
    configureMongoDns('system'); assert.deepEqual(dns.getServers(), originalDns);
    configureMongoDns('8.8.8.8, 1.1.1.1'); assert.deepEqual(dns.getServers(), ['8.8.8.8', '1.1.1.1']);
    assert.throws(() => configureMongoDns('invalid address'), /MONGO_DNS_SERVERS/);
  } finally { dns.setServers(originalDns); }
  assert(!messages.join('\n').includes('synthetic-private-password'), 'Retry logs never contain the URI or password');
  console.log('PASS: temporary startup retries, bounded failure, nested diagnostics, credential-safe output, fatal auth/TLS/config failures, DNS selection and retained compression/TLS verification.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
