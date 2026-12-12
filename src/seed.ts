import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { config } from './config';
import { User } from './models/User';

async function seed() {
  await mongoose.connect(config.MONGODB_URI);
  const email = config.ADMIN_EMAIL.toLowerCase();
  const existing = await User.findOne({ email });
  if (existing) {
    if (existing.role !== 'admin') { existing.role = 'admin'; await existing.save(); }
    console.log(`Admin user already exists: ${email}`);
  } else {
    await User.create({ name: 'Admin', email, passwordHash: await bcrypt.hash(config.ADMIN_PASSWORD, 10), role: 'admin' });
    console.log(`Created admin user: ${email}`);
  }
  await mongoose.disconnect();
}

seed().catch(async error => { console.error(error); await mongoose.disconnect(); process.exitCode = 1; });
