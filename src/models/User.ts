import mongoose, { Schema } from 'mongoose';

export interface IUser {
  name: string;
  email: string;
  passwordHash: string;
  role: 'user' | 'admin';
  submittedCount: number;
  balance: { pendingCents: number; availableCents: number; withdrawalCents: number; defaultCents: number };
  createdAt: Date;
}

const userSchema = new Schema<IUser>({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true, select: false },
  role: { type: String, enum: ['user', 'admin'], default: 'user', required: true },
  submittedCount: { type: Number, default: 0, required: true },
  balance: { pendingCents: { type: Number, default: 0, min: 0 }, availableCents: { type: Number, default: 0, min: 0 }, withdrawalCents: { type: Number, default: 0, min: 0 }, defaultCents: { type: Number, default: 0, min: 0 } },
}, { timestamps: { createdAt: true, updatedAt: false } });

export const User = mongoose.model<IUser>('User', userSchema);
