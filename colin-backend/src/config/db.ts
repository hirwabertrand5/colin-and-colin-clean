import * as dns from 'dns';
import { configureMongoDns, connectMongoWithRetry, describeMongoConnectionError } from './mongoConnection';

const connectDB = async () => {
  try {
    // Keep the existing public DNS default, while supporting VPN-managed DNS.
    configureMongoDns();
    console.log('Using DNS servers:', dns.getServers());

    await connectMongoWithRetry(process.env.MONGO_URI);
    console.log('MongoDB connected');
  } catch (err) {
    const failure = describeMongoConnectionError(err);
    console.error(`[MongoDB] ${failure.summary}`);
    console.error(`[MongoDB] ${failure.hint}`);
    process.exit(1);
  }
};

export default connectDB;
