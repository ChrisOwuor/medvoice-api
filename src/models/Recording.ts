import mongoose, { Schema, Types } from 'mongoose';

export type RecordingStatus = 'pending_review' | 'approved' | 'rejected';

export interface IRecording {
  roomId: Types.ObjectId;
  pairId: string;
  recordingId: string;
  specialty: string;
  topic: string;
  participants: Types.ObjectId[];
  storageKey: string;
  storageProvider?: 'local' | 's3';
  url: string;
  mimeType: string;
  sizeBytes: number;
  fileMetadata: { originalName: string; format: 'webm' | 'mp3'; contentType: string; sizeBytes: number };
  durationSec: number;
  sha256: string;
  formUploadStatus: 'pending' | 'uploaded';
  formUploadedAt?: Date;
  formUploadedBy?: Types.ObjectId;
  defaultCreditedTo: Types.ObjectId[];
  reviewStatus: RecordingStatus;
  earningCents: number;
  reviewedBy?: Types.ObjectId;
  reviewedAt?: Date;
  rejectReason?: string;
  startedAt: Date;
  endedAt: Date;
  createdAt: Date;
}

const recordingSchema = new Schema<IRecording>({
  roomId: { type: Schema.Types.ObjectId, ref: 'Room', required: true, unique: true },
  pairId: { type: String, required: true, index: true },
  recordingId: { type: String, required: true, index: true },
  specialty: { type: String, required: true, trim: true, maxlength: 120 },
  topic: { type: String, required: true, trim: true, maxlength: 120 },
  participants: [{ type: Schema.Types.ObjectId, ref: 'User', required: true }],
  storageKey: { type: String, required: true },
  storageProvider: { type: String, enum: ['local', 's3'], default: 'local' },
  url: { type: String, required: true },
  mimeType: { type: String, required: true },
  sizeBytes: { type: Number, required: true },
  fileMetadata: {
    originalName: { type: String, required: true },
    format: { type: String, enum: ['webm', 'mp3'], required: true },
    contentType: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
  },
  durationSec: { type: Number, required: true },
  sha256: { type: String },
  formUploadStatus: { type: String, enum: ['pending', 'uploaded'], default: 'pending', required: true },
  formUploadedAt: Date,
  formUploadedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  defaultCreditedTo: [{ type: Schema.Types.ObjectId, ref: 'User' }],
  earningCents: { type: Number, required: true, min: 0 },
  reviewStatus: { type: String, enum: ['pending_review', 'approved', 'rejected'], default: 'pending_review', required: true },
  reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  reviewedAt: Date,
  rejectReason: { type: String, trim: true, maxlength: 1000 },
  startedAt: { type: Date, required: true },
  endedAt: { type: Date, required: true },
}, { timestamps: true });

export const Recording = mongoose.model<IRecording>('Recording', recordingSchema);
