import mongoose, { Schema } from 'mongoose';
import { EXTENSION_RISK_STATEMENT } from '../utils/deadlineAmendmentPolicy';

const schema = new Schema({
  caseId: { type: Schema.Types.ObjectId, ref: 'Case', required: true, index: true },
  workflowId: { type: Schema.Types.ObjectId, ref: 'WorkflowInstance', required: true },
  templateId: { type: Schema.Types.ObjectId, required: true },
  stepKey: { type: String, required: true },
  matterName: { type: String, required: true },
  caseNo: { type: String, required: true },
  stepTitle: { type: String, required: true },
  requesterId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  requesterName: { type: String, required: true },
  previousDueAt: { type: Date, required: true },
  amendmentCount: { type: Number, required: true },
  proposedDueAt: { type: Date, required: true },
  reason: { type: String, required: true, maxlength: 4000 },
  riskStatement: { type: String, required: true, default: EXTENSION_RISK_STATEMENT },
  riskConfirmedAt: { type: Date, required: true },
  status: { type: String, enum: ['pending', 'approved', 'rejected', 'applied', 'superseded'], default: 'pending', required: true },
  active: { type: Boolean, default: true, required: true },
  decision: { type: String, enum: ['apply', 'grant', 'reject'] },
  decidedById: { type: Schema.Types.ObjectId, ref: 'User' },
  decidedByName: String,
  decidedAt: Date,
  decisionReason: { type: String, maxlength: 4000 },
  approvalRiskConfirmedAt: Date,
  appliedById: { type: Schema.Types.ObjectId, ref: 'User' },
  appliedByName: String,
  appliedAt: Date,
}, { timestamps: true, optimisticConcurrency: true });

schema.index({ caseId: 1, stepKey: 1, requesterId: 1 }, { unique: true, partialFilterExpression: { active: true } });
schema.index({ caseId: 1, createdAt: -1 });
export default mongoose.model('DeadlineExtensionRequest', schema);
