import mongoose, { Schema } from 'mongoose';

const schema = new Schema({
  sourceId: { type: Schema.Types.ObjectId, required: true, unique: true },
  actorUserId: { type: Schema.Types.ObjectId, ref: 'User' },
  actorKey: String,
  actorName: { type: String, required: true },
  // Report staff identity may be the affected employee on an automatic update.
  // Original actor fields remain unchanged for audit integrity and dashboard retention.
  staffUserId: { type: Schema.Types.ObjectId, ref: 'User' },
  staffName: String,
  staffRole: String,
  automated: Boolean,
  staffIdentityVersion: Number,
  action: { type: String, required: true },
  category: { type: String, required: true },
  message: { type: String, required: true },
  detail: String,
  caseId: { type: Schema.Types.ObjectId, ref: 'Case' },
  independentTaskId: { type: Schema.Types.ObjectId, ref: 'IndependentTask' },
  createdAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true },
}, { collection: 'firm_staff_activity', versionKey: false });
schema.index({ createdAt: -1, _id: -1 });
schema.index({ actorUserId: 1, createdAt: -1, _id: -1 });
schema.index({ staffUserId: 1, createdAt: -1, _id: -1 });
schema.index({ staffName: 1, createdAt: -1 });
schema.index({ staffIdentityVersion: 1, createdAt: -1 });
schema.index({ category: 1, createdAt: -1 });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export default mongoose.model('FirmStaffActivity', schema);
export const FirmReportState = mongoose.model('FirmReportState', new Schema({
  key: { type: String, unique: true }, trackingStartedAt: Date, backfilledAt: Date,
}, { versionKey: false }));
