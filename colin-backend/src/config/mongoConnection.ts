import mongoose, { ConnectOptions } from 'mongoose';
import * as dns from 'node:dns';
import { setTimeout as delay } from 'node:timers/promises';

/** Extract nested driver failures without putting a URI or credentials in logs. */
export function describeMongoConnectionError(error: unknown) {
  const pending: any[] = [error], visited = new Set<any>();
  const codes = new Set<string>(), messages: string[] = [];
  let selectionFailure = false, configurationFailure = false;
  while (pending.length && visited.size < 40) {
    const current = pending.shift();
    if (!current || typeof current !== 'object' || visited.has(current)) continue;
    visited.add(current);
    if (current.message) messages.push(String(current.message));
    if (current.syscall) messages.push(String(current.syscall));
    const code = String(current.code || '');
    if (/^[A-Z0-9_]{1,60}$/.test(code)) codes.add(code);
    selectionFailure ||= /ServerSelectionError|NetworkError|NetworkTimeoutError/.test(String(current.name));
    configurationFailure ||= /MongoParseError|MongoInvalidArgumentError|MongoConfigurationError/.test(String(current.name));
    pending.push(current.cause, current.reason);
    if (current.servers instanceof Map) for (const server of current.servers.values()) pending.push(server.error);
  }
  const text = messages.join(' ');
  const detail = codes.size ? ` (${[...codes].join(', ')})` : '';
  if (codes.has('18') || /bad auth|authentication failed|AuthenticationFailed/i.test(text)) return {
    retryable: false, summary: `Database authentication failed${detail}.`,
    hint: 'Check the Atlas database user, password and authSource in MONGO_URI. Special characters in URI credentials must be percent-encoded.',
  };
  if (configurationFailure) return {
    retryable: false, summary: `Invalid MongoDB connection configuration${detail}.`,
    hint: 'Check MONGO_URI and the MongoDB startup settings. Keep credentials in the backend .env file.',
  };
  if (/certificate|self.signed|unable.to.verify|CERT_|ERR_TLS_CERT/i.test(text + ' ' + [...codes].join(' '))) return {
    retryable: false, summary: `MongoDB TLS certificate verification failed${detail}.`,
    hint: 'Check the system clock and VPN/security-software certificate settings. Keep TLS certificate verification enabled.',
  };
  if (/querySrv|queryTxt|ENOTFOUND|EAI_AGAIN|ESERVFAIL|ECONNREFUSED.*_mongodb/i.test(text + ' ' + [...codes].join(' '))) return {
    retryable: true, summary: `MongoDB DNS lookup failed${detail}.`,
    hint: 'Check VPN/DNS connectivity. MONGO_DNS_SERVERS can select reachable DNS servers, or "system" to use the VPN/system resolver.',
  };
  if (selectionFailure || [...codes].some(code => /^(ECONN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH)/.test(code))) return {
    retryable: true, summary: `MongoDB could not establish a connection to the cluster${detail}.`,
    hint: 'Check that the VPN connection is stable, its current outgoing IP is allowed in the Atlas project IP access list, and outbound TCP port 27017 is reachable.',
  };
  return { retryable: false, summary: `MongoDB connection failed${detail}.`, hint: 'Check the Atlas cluster status and backend connection configuration.' };
}

export function configureMongoDns(value = process.env.MONGO_DNS_SERVERS) {
  const servers = value === undefined ? ['8.8.8.8', '1.1.1.1'] : value.trim().toLowerCase() === 'system' || !value.trim()
    ? null : value.split(',').map(server => server.trim()).filter(Boolean);
  if (servers) {
    try { dns.setServers(servers); }
    catch { throw new mongoose.mongo.MongoParseError('MONGO_DNS_SERVERS must contain valid DNS server addresses, or "system".'); }
  }
}

type ConnectionDependencies = {
  connect?: (uri: string, options: ConnectOptions) => Promise<unknown>;
  wait?: (milliseconds: number) => Promise<unknown>;
  log?: Pick<Console, 'log' | 'warn'>;
};

/** Retry only transient startup failures; never start the app before connecting. */
export async function connectMongoWithRetry(uri: string | undefined, env: NodeJS.ProcessEnv = process.env, dependencies: ConnectionDependencies = {}) {
  const connectionUri = uri?.trim();
  if (!connectionUri || !/^mongodb(?:\+srv)?:\/\//.test(connectionUri)) {
    throw new mongoose.mongo.MongoParseError('MONGO_URI must contain a mongodb:// or mongodb+srv:// connection string.');
  }
  const attempts = Number(env.MONGO_CONNECT_ATTEMPTS || 3);
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 5) throw new mongoose.mongo.MongoParseError('MONGO_CONNECT_ATTEMPTS must be between 1 and 5.');
  const log = dependencies.log || console;
  const connect = dependencies.connect || ((value, options) => mongoose.connect(value, options));
  const wait = dependencies.wait || delay;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    log.log(`[MongoDB] Connecting (attempt ${attempt}/${attempts})…`);
    try {
      await connect(connectionUri, { compressors: ['zlib'], zlibCompressionLevel: 3, serverSelectionTimeoutMS: 15000, connectTimeoutMS: 10000 });
      return;
    } catch (error) {
      const failure = describeMongoConnectionError(error);
      if (!failure.retryable || attempt === attempts) throw error;
      log.warn(`[MongoDB] ${failure.summary} Retrying in ${attempt * 2} seconds…`);
      await wait(attempt * 2000);
    }
  }
}
