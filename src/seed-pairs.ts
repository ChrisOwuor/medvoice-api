import mongoose from 'mongoose';
import { config } from './config';
import { Pair } from './models/Pair';

async function seedPairs() {
  await mongoose.connect(config.MONGODB_URI);
  const pairIds = Array.from({ length: 20 }, (_, index) => `PAIR-${String(index + 1).padStart(2, '0')}`);
  const result = await Pair.bulkWrite(pairIds.map(pairId => ({
    updateOne: {
      filter: { pairId },
      update: { $setOnInsert: { pairId, members: [], lastRecordingNumber: 0 } },
      upsert: true,
    },
  })));
  console.log(`Pair catalogue ready: ${pairIds.length} pairs; inserted ${result.upsertedCount}, already present ${result.matchedCount}.`);
  await mongoose.disconnect();
}

seedPairs().catch(async error => {
  console.error(error);
  await mongoose.disconnect();
  process.exitCode = 1;
});
