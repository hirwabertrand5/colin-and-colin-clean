/** Read-only startup check: no app, models, migrations, schedulers or mail. */
import dotenv from 'dotenv';
import path from 'node:path';
import mongoose from 'mongoose';
import { configureMongoDns, connectMongoWithRetry, describeMongoConnectionError } from '../config/mongoConnection';

dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true });
async function main() {
  try {
    configureMongoDns();
    await connectMongoWithRetry(process.env.MONGO_URI);
    await mongoose.connection.db!.command({ ping: 1 });
    console.log('[MongoDB] Authenticated connection and ping succeeded. No application data was read or changed.');
  } catch (error) {
    const failure = describeMongoConnectionError(error);
    console.error(`[MongoDB] ${failure.summary}\n[MongoDB] ${failure.hint}`);
    process.exitCode = 1;
  } finally { await mongoose.disconnect(); }
}
void main();
