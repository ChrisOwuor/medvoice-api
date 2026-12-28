import mongoose, { Schema } from 'mongoose';

export interface ISpecialty { name: string; examples: string[]; createdAt: Date; }

const specialtySchema = new Schema<ISpecialty>({
  name: { type: String, required: true, trim: true, maxlength: 120, unique: true },
  examples: [{ type: String, trim: true, maxlength: 120 }],
}, { timestamps: { createdAt: true, updatedAt: false } });

export const Specialty = mongoose.model<ISpecialty>('Specialty', specialtySchema);
