import mongoose from 'mongoose';
import AuditLog, { AuditAction } from '../models/auditLogModel';
import { withAuditActorCache } from '../utils/auditRetention';

export type AuditWrite = {
  caseId: string;
  independentTaskId?: string;
  actorUserId?: string;
  actorName: string;
  action: AuditAction;
  message: string;
  detail?: string;
};

const auditDocument = (params: AuditWrite) => {
  const doc: any = {
    caseId: new mongoose.Types.ObjectId(params.caseId),
    actorName: params.actorName,
    action: params.action,
    message: params.message,
  };

  if (params.detail) doc.detail = params.detail;

  if (params.independentTaskId) {
    doc.independentTaskId = new mongoose.Types.ObjectId(params.independentTaskId);
  }

  if (params.actorUserId) {
    doc.actorUserId = new mongoose.Types.ObjectId(params.actorUserId);
  }

  return doc;
};

export const writeAudit = async (params: AuditWrite, session?: mongoose.ClientSession) => {
  await new AuditLog(auditDocument(params)).save(session ? { session } : {});
};

/** Persist related action records together and retain the normal actor/retention hooks. */
export const writeAudits = async (entries: AuditWrite[]) => {
  if (entries.length) await withAuditActorCache(() => AuditLog.insertMany(entries.map(auditDocument), { ordered: true }));
};
