import mongoose, { Schema, Document } from 'mongoose';
import { assignAuditActor, pruneAuditActor } from '../utils/auditRetention';
import { captureFirmActivity } from '../services/firmActivityService';

export type AuditAction =
  | 'USER_TPA_CHANGED'
  | 'EARNING_SNAPSHOT_REFRESHED'
  | 'CASE_CREATED'
  | 'CASE_UPDATED'
  | 'TASK_CREATED'
  | 'TASK_UPDATED'
  | 'TASK_DELETED'
  | 'CASE_DELETED'
  | 'EVENT_CREATED'
  | 'EVENT_UPDATED'
  | 'EVENT_DELETED'
  | 'DOCUMENT_UPLOADED'
  | 'DOCUMENT_DELETED'
  | 'INVOICE_CREATED'
  | 'INVOICE_PAID'
  | 'INVOICE_UPDATED'
  | 'INVOICE_DELETED'
  // ✅ Workflow
  | 'WORKFLOW_TEMPLATE_CREATED'
  | 'WORKFLOW_TEMPLATE_UPDATED'
  | 'WORKFLOW_TEMPLATE_DELETED'
  | 'WORKFLOW_INSTANCE_CREATED'
  | 'WORKFLOW_OUTPUT_UPLOADED'
  | 'WORKFLOW_STEP_COMPLETED'
  | 'WORKFLOW_STEP_REOPENED'
  | 'WORKFLOW_STEP_ACTION_TOGGLED'
  | 'WORKFLOW_STEP_FEE_SET'
  | 'WORKFLOW_STEP_DEADLINE_EXTENDED'
  | 'WORKFLOW_STEP_DEADLINE_REVOKED'
  | 'DEADLINE_EXTENSION_REQUESTED'
  | 'DEADLINE_EXTENSION_DECIDED'
  | 'DEADLINE_EXTENSION_APPLIED'
  // Additional workflow edit actions
  | 'WORKFLOW_STEP_ADDED'
  | 'WORKFLOW_STEP_UPDATED'
  | 'WORKFLOW_STEP_DELETED'
  | 'WORKFLOW_STEP_ACTION_ADDED'
  | 'WORKFLOW_STEP_ACTION_UPDATED'
  | 'WORKFLOW_STEP_ACTION_DELETED'
  | 'WORKFLOW_TEMPLATE_ALIGNED'
  | 'CASE_TAKE_REQUESTED'
  | 'CASE_TAKE_REQUEST_APPROVED'
  | 'CASE_TAKE_REQUEST_DENIED'
  | 'CLIENT_EXPERIENCE_TEMPLATE_CREATED'
  | 'CLIENT_EXPERIENCE_REQUEST_CREATED'
  | 'CLIENT_EXPERIENCE_LINK_DELETED'
  | 'CLIENT_EXPERIENCE_RESPONSE_DELETED'
  | 'CLIENT_EXPERIENCE_ASSESSMENT_SUBMITTED'
  | 'CLIENT_EXPERIENCE_RED_FLAG_CREATED'
  | 'CLIENT_EXPERIENCE_COMPLAINT_LOGGED'
  | 'INDEPENDENT_TASK_CREATED'
  | 'INDEPENDENT_TASK_UPDATED'
  | 'INDEPENDENT_TASK_DELETED'
  | 'INDEPENDENT_TASK_STATUS_CHANGED'
  | 'INDEPENDENT_TASK_ASSIGNED'
  | 'INDEPENDENT_TASK_COMMENTED'
  | 'INDEPENDENT_TASK_ATTACHMENT_UPLOADED'
  | 'INDEPENDENT_TASK_ATTACHMENT_DELETED'
  | 'INDEPENDENT_TASK_CASE_LIFECYCLE_UPDATED'
  // ✅ Case Management (three assigned members + workflow Key Actions)
  | 'CASE_MANAGEMENT_REQUESTED_REVIEW'
  | 'CASE_MANAGEMENT_REQUESTED_APPROVAL'
  | 'CASE_MANAGEMENT_APPROVED'
  | 'CASE_MANAGEMENT_QUALITY_SCORED'
  | 'CASE_MANAGEMENT_RETURNED_FOR_CORRECTIONS';

export interface IAuditLog extends Document {
  intakeLinkId?: mongoose.Types.ObjectId;
  intakeSubmissionId?: mongoose.Types.ObjectId;
  caseId: mongoose.Types.ObjectId;
  /** Links independent-task activity without overloading the sentinel case id. */
  independentTaskId?: mongoose.Types.ObjectId;
  actorUserId?: mongoose.Types.ObjectId;
  actorName: string;
  actorKey?: string;
  action: AuditAction;
  message: string;
  detail?: string;
  createdAt: Date;
}

const AuditLogSchema = new Schema<IAuditLog>(
  {
    intakeLinkId: { type: Schema.Types.ObjectId, ref: 'ClientIntakeLink', index: true },
    intakeSubmissionId: { type: Schema.Types.ObjectId, ref: 'ClientIntakeSubmission', index: true },
    caseId: { type: Schema.Types.ObjectId, ref: 'Case', required: true, index: true },
    independentTaskId: { type: Schema.Types.ObjectId, ref: 'IndependentTask', index: true },
    actorUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    actorName: { type: String, required: true },
    actorKey: { type: String },
    action: { type: String, required: true, index: true },
    message: { type: String, required: true },
    detail: { type: String },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

AuditLogSchema.index({ caseId: 1, createdAt: -1 });
AuditLogSchema.index({ independentTaskId: 1, createdAt: -1 });
// The "My Activity Trail" query filters by actorUserId (with a createdAt range
// for the reporting period) and sorts newest-first, so a compound index serves
// both the filter and the sort without an in-memory sort.
AuditLogSchema.index({ actorUserId: 1, createdAt: -1 });
AuditLogSchema.index({ actorName: 1, createdAt: -1 });
AuditLogSchema.index({ actorKey: 1, createdAt: -1, _id: -1 });

AuditLogSchema.pre('validate', async function () {
  await assignAuditActor(this, this.$session());
});
AuditLogSchema.post('save', async function (doc) {
  await captureFirmActivity([doc], doc.$session());
  await pruneAuditActor(doc.constructor as mongoose.Model<any>, doc.actorKey!, doc.$session());
});
AuditLogSchema.pre('insertMany', async function (docs: any[], options: any) {
  for (const doc of docs) await assignAuditActor(doc, options?.session || null);
});
AuditLogSchema.post('insertMany', async function (docs: any) {
  // insertMany shares a session across the batch; preserve the source transaction.
  if (docs.length) await captureFirmActivity(docs, docs[0].$session?.() || null);
  const actors = new Map<string, mongoose.ClientSession | null>();
  for (const doc of docs) actors.set(doc.actorKey!, doc.$session?.() || null);
  for (const [key, session] of actors) await pruneAuditActor(this as mongoose.Model<any>, key, session);
});

export default mongoose.model<IAuditLog>('AuditLog', AuditLogSchema);
