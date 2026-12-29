import mongoose, { Schema, Document } from 'mongoose';
import type { FeedbackResponseSource } from './feedbackRequestModel';

export interface IFeedbackResponse extends Document {
  severity?: 'High' | 'Critical';
  taskId?: mongoose.Types.ObjectId;
  nativeVersion?: string;
  deletedAt?: Date;
  deletedBy?: mongoose.Types.ObjectId;
  primaryReasonCategory?: string;
  primaryReasonDetail?: string;
  reviewStatus?: string;
  reviewNotes?: string;
  reviewedAt?: Date;
  reviewedBy?: mongoose.Types.ObjectId;
  revision?: number;
  complaintId?: mongoose.Types.ObjectId;
  followUp?: { required: boolean; status: string; assignedTo?: mongoose.Types.ObjectId; dueDate?: Date; resolution?: string; resolvedAt?: Date };
  feedbackRequestId: mongoose.Types.ObjectId;
  submittedAt?: Date;
  overallRating?: number;
  wouldRecommend?: boolean | 'Maybe';
  wouldInstructAgain?: boolean | 'Maybe';
  comments?: string;
  rawResponse?: string;
  responseSource?: FeedbackResponseSource;
  createdAt: Date;
  updatedAt: Date;
}

const FeedbackResponseSchema = new Schema<IFeedbackResponse>(
  {
    nativeVersion: String,
    deletedAt: Date,
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    severity: { type: String, enum: ['High', 'Critical'] },
    taskId: { type: Schema.Types.ObjectId, ref: 'IndependentTask' },
    primaryReasonCategory: String,
    primaryReasonDetail: String,
    reviewStatus: { type: String, enum: ['New', 'Reviewed', 'Follow-up', 'Resolved'], default: 'New' },
    reviewNotes: { type: String, default: '' },
    reviewedAt: Date,
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    revision: { type: Number, default: 0 },
    complaintId: { type: Schema.Types.ObjectId, ref: 'Complaint' },
    followUp: {
      required: { type: Boolean, default: false },
      status: { type: String, enum: ['Open', 'In progress', 'Resolved'], default: 'Open' },
      assignedTo: { type: Schema.Types.ObjectId, ref: 'User' },
      dueDate: Date,
      resolution: { type: String, default: '' },
      resolvedAt: Date,
    },
    feedbackRequestId: { type: Schema.Types.ObjectId, ref: 'FeedbackRequest', required: true, unique: true, index: true },
    submittedAt: { type: Date },
    overallRating: { type: Number, min: 1, max: 5 },
    wouldRecommend: { type: Schema.Types.Mixed, validate: (v: unknown) => typeof v === 'boolean' || v === 'Maybe' },
    wouldInstructAgain: { type: Schema.Types.Mixed, validate: (v: unknown) => typeof v === 'boolean' || v === 'Maybe' },
    comments: { type: String, trim: true },
    rawResponse: { type: String },
    responseSource: { type: String, enum: ['Google Forms', 'Future Native Survey', 'Native Survey', 'API'], default: 'API', trim: true },
  },
  { timestamps: true }
);

FeedbackResponseSchema.index({ 'followUp.required': 1, 'followUp.status': 1, 'followUp.dueDate': 1 });
export default mongoose.model<IFeedbackResponse>('FeedbackResponse', FeedbackResponseSchema);
