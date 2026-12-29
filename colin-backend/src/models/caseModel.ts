import mongoose, { Schema, Document } from 'mongoose';

export type CaseType = 'Transactional Cases' | 'Litigation Cases' | 'Labor Cases';

export interface IClientContact {
  name?: string;
  email?: string;
  phone?: string;
  isPrimary?: boolean;
}

export interface ILegalServicePathItem {
  id: string;
  label: string;
}

export interface IClientReportTemplate {
  clientName?: string;
  clientAddress?: string;
  clientPhone?: string;
  clientEmail?: string;
  salutation?: string;
  introduction?: string;
  caseSummary?: string;
  caseParties?: string;
  caseNumber?: string;
  caseTypeLabel?: string;
  updateReportDate?: string;
  serviceRequested?: string;
  partnerInCharge?: string;
  reportPeriodLabel?: string;
  reportTypeLabel?: string;
  workDone?: string;
  nextAction?: string;
  nextActionDate?: string;
  upcomingMilestone?: string;
  clientInputDecision?: string;
  overallStatus?: string;
  priority?: string;
  recentDevelopment?: string;
  documentsAdded?: string;
  closing?: string;
  signatureName?: string;
}

export interface ICaseReportingSettings {
  weeklyEnabled?: boolean;
  monthlyEnabled?: boolean;
  onUpdateEnabled?: boolean;
  lastGeneratedAt?: Date;
  lastSentAt?: Date;
  reportTemplate?: IClientReportTemplate;
}

export interface ICase extends Document {
  caseNo: string;
  parties: string;
  caseType: CaseType;
  /** Source intake record for a matter that was temporarily closed before conversion. */
  intakeProspectId?: mongoose.Types.ObjectId;
  intakeSubmissionId?: mongoose.Types.ObjectId;

  feedbackClosurePending?: boolean;
  feedbackClosureAt?: Date;
  status: string;
  priority: string;
  assignedTo: string;
  caseAssignments?: {
    initiator?: string;
    reviewer?: string;
    signerApprover?: string;
  };
  /** Immutable role handovers. Current slots own open work; this preserves completed-work attribution. */
  assignmentHandoverHistory?: Array<{
    role: 'Initiator' | 'Reviewer' | 'Signer/Approver';
    previousAssignee?: string;
    nextAssignee?: string;
    changedAt: Date;
    changedBy?: string;
  }>;

  description?: string;
  legalServicePath?: ILegalServicePathItem[];
  workflow?: string;
  estimatedDuration?: string;
  budget?: string;
  matterTiming?: 'new' | 'historical';
  workflowAutomation?: boolean;

  // ✅ SOP workflow linkage
  matterType?: string;
  workflowTemplateId?: mongoose.Types.ObjectId;
  workflowInstanceId?: mongoose.Types.ObjectId;
  workflowStartDate?: Date;

  onboarding?: {
    engagementLetterSignedAt?: Date;
    conflictCheckStatus?: 'Pending' | 'Cleared' | 'Flagged';
    conflictCheckedAt?: Date;
  };

  workflowProgress?: {
    status?: 'Not Started' | 'In Progress' | 'Completed';
    currentStepKey?: string;
    currentStepTitle?: string;
    currentStepStartAt?: Date;
    currentStepDueAt?: Date;
    currentStepExtension?: {
      days?: number;
      reason?: string;
      grantedBy?: string;
      grantedAt?: Date;
      previousDueAt?: Date;
      newDueAt?: Date;
    };
    percent?: number;
    nextDueAt?: Date;
    stagePercent?: Array<{
      stageKey: string;
      title: string;
      percentage: number;
      completedSteps: number;
      totalSteps: number;
    }>;
    plannedValue?: {
      amount?: number;
      currency?: string;
    };
    completedValue?: {
      amount?: number;
      currency?: string;
    };
  };

  takeRequestState?: {
    status?: 'idle' | 'pending' | 'claimed';
    requestId?: mongoose.Types.ObjectId;
    requestedByUserId?: mongoose.Types.ObjectId;
    requestedByName?: string;
    requestedByRole?: string;
    requestedAt?: Date;
    lockExpiresAt?: Date;
    claimedAt?: Date;
    decisionByUserId?: mongoose.Types.ObjectId;
    decisionByName?: string;
    decisionReason?: string;
    lastUpdatedAt?: Date;
  };

  billingSettings?: {
    paymentMode?: 'prepaid' | 'postpaid';
    currency?: string;
    prepaidTotal?: number;
    prepaidRemaining?: number;
    accruedUnbilled?: number;
  };

  /** A normal matter can optionally be covered by a client-level retainer. */
  billingArrangement?: 'standard' | 'retainer';
  retainerId?: mongoose.Types.ObjectId;
  /** @deprecated Retainers are shared subscriptions; no amount is reserved per case. */
  retainerAllocation?: number;
  retainerSnapshot?: {
    retainerNo: string;
    name: string;
    clientName: string;
    billingModel: 'prepaid' | 'monthly' | 'hybrid';
  };

  caseManagement?: {
    qualityScoringMode?: 'legacy' | 'per-action';
    legacyQualityReview?: any;
    keyActionQualityScores?: Array<{ stepKey: string; score: number; scoredBy: string; scoredByUserId?: mongoose.Types.ObjectId; scoredAt: Date; history?: any[] }>;
    qualityScore?: number;
    qualityScoredBy?: string;
    qualityScoredAt?: Date;
  };

  clientContacts: IClientContact[];
  reporting?: ICaseReportingSettings;

  createdAt: Date;
  updatedAt: Date;
}

const ClientContactSchema = new Schema<IClientContact>(
  {
    name: { type: String, trim: true },
    email: { type: String, trim: true, lowercase: true },
    phone: { type: String, trim: true },
    isPrimary: { type: Boolean, default: false },
  },
  { _id: false }
);

const LegalServicePathItemSchema = new Schema<ILegalServicePathItem>(
  {
    id: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
  },
  { _id: false }
);

const ClientReportTemplateSchema = new Schema<IClientReportTemplate>(
  {
    clientName: { type: String, trim: true },
    clientAddress: { type: String, trim: true },
    clientPhone: { type: String, trim: true },
    clientEmail: { type: String, trim: true },
    salutation: { type: String, trim: true },
    introduction: { type: String },
    caseSummary: { type: String },
    caseParties: { type: String },
    caseNumber: { type: String, trim: true },
    caseTypeLabel: { type: String, trim: true },
    updateReportDate: { type: String, trim: true },
    serviceRequested: { type: String },
    partnerInCharge: { type: String, trim: true },
    reportPeriodLabel: { type: String, trim: true },
    reportTypeLabel: { type: String, trim: true },
    workDone: { type: String },
    nextAction: { type: String },
    nextActionDate: { type: String, trim: true },
    upcomingMilestone: { type: String },
    clientInputDecision: { type: String },
    overallStatus: { type: String, trim: true },
    priority: { type: String, trim: true },
    recentDevelopment: { type: String },
    documentsAdded: { type: String },
    closing: { type: String },
    signatureName: { type: String, trim: true },
  },
  { _id: false }
);

const CaseSchema = new Schema<ICase>(
  {
    caseNo: { type: String, required: true, trim: true },
    parties: { type: String, required: true, trim: true },
    intakeProspectId: { type: Schema.Types.ObjectId, ref: 'Prospect', index: true },
    intakeSubmissionId: { type: Schema.Types.ObjectId, ref: 'ClientIntakeSubmission', index: true },

    caseType: {
      type: String,
      enum: ['Transactional Cases', 'Litigation Cases', 'Labor Cases'],
      required: true,
      trim: true,
    },

    feedbackClosureAt: Date,
    feedbackClosurePending: { type: Boolean, index: true },
    status: { type: String, default: 'On Boarding', trim: true },
    priority: { type: String, default: 'Medium', trim: true },

    assignedTo: { type: String, required: true, trim: true },
    caseAssignments: {
      type: {
        initiator: { type: String, trim: true },
        reviewer: { type: String, trim: true },
        signerApprover: { type: String, trim: true },
      },
      default: {},
    },
    assignmentHandoverHistory: {
      type: [
        {
          role: { type: String, enum: ['Initiator', 'Reviewer', 'Signer/Approver'], required: true },
          previousAssignee: { type: String, trim: true },
          nextAssignee: { type: String, trim: true },
          changedAt: { type: Date, required: true, default: Date.now },
          changedBy: { type: String, trim: true },
        },
      ],
      default: [],
    },

    description: { type: String },
    legalServicePath: { type: [LegalServicePathItemSchema], default: [] },
    workflow: { type: String },
    estimatedDuration: { type: String },
    budget: { type: String },
    matterTiming: {
      type: String,
      enum: ['new', 'historical'],
      default: 'new',
      index: true,
    },
    workflowAutomation: { type: Boolean, default: true, index: true },

    // ✅ SOP linkage
    matterType: { type: String, trim: true },
    workflowTemplateId: { type: Schema.Types.ObjectId, ref: 'WorkflowTemplate' },
    workflowInstanceId: { type: Schema.Types.ObjectId, ref: 'WorkflowInstance' },
    workflowStartDate: { type: Date },

    onboarding: {
      type: {
        engagementLetterSignedAt: { type: Date },
        conflictCheckStatus: {
          type: String,
          enum: ['Pending', 'Cleared', 'Flagged'],
          default: 'Pending',
        },
        conflictCheckedAt: { type: Date },
      },
      default: {},
    },

    workflowProgress: {
      type: {
        status: {
          type: String,
          enum: ['Not Started', 'In Progress', 'Completed'],
          default: 'Not Started',
        },
        currentStepKey: { type: String },
        currentStepTitle: { type: String, trim: true },
        currentStepStartAt: { type: Date },
        currentStepDueAt: { type: Date },
        currentStepExtension: {
          type: {
            days: { type: Number },
            reason: { type: String, trim: true },
            grantedBy: { type: String, trim: true },
            grantedAt: { type: Date },
            previousDueAt: { type: Date },
            newDueAt: { type: Date },
          },
          default: undefined,
        },
        percent: { type: Number, min: 0, max: 100, default: 0 },
        nextDueAt: { type: Date },
        stagePercent: {
          type: [
            new Schema(
              {
                stageKey: { type: String, required: true },
                title: { type: String },
                percentage: { type: Number, min: 0, max: 100, default: 0 },
                completedSteps: { type: Number, min: 0, default: 0 },
                totalSteps: { type: Number, min: 0, default: 0 },
              },
              { _id: false }
            ),
          ],
          default: [],
        },
        plannedValue: {
          type: {
            amount: { type: Number, min: 0 },
            currency: { type: String, enum: ['RWF'], default: 'RWF', trim: true },
          },
          default: {},
        },
        completedValue: {
          type: {
            amount: { type: Number, min: 0 },
            currency: { type: String, enum: ['RWF'], default: 'RWF', trim: true },
          },
          default: {},
        },
      },
      default: {},
    },

    takeRequestState: {
      type: {
        status: {
          type: String,
          enum: ['idle', 'pending', 'claimed'],
          default: 'idle',
        },
        requestId: { type: Schema.Types.ObjectId, ref: 'CaseTakeRequest' },
        requestedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
        requestedByName: { type: String, trim: true },
        requestedByRole: { type: String, trim: true },
        requestedAt: { type: Date },
        lockExpiresAt: { type: Date },
        claimedAt: { type: Date },
        decisionByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
        decisionByName: { type: String, trim: true },
        decisionReason: { type: String, trim: true },
        lastUpdatedAt: { type: Date },
      },
      default: { status: 'idle' },
      index: true,
    },

    billingSettings: {
      type: {
        paymentMode: { type: String, enum: ['prepaid', 'postpaid'], default: 'postpaid' },
        currency: { type: String, enum: ['RWF'], default: 'RWF', trim: true },
        prepaidTotal: { type: Number, min: 0, default: 0 },
        prepaidRemaining: { type: Number, min: 0, default: 0 },
        accruedUnbilled: { type: Number, min: 0, default: 0 },
      },
      default: {},
    },

    billingArrangement: { type: String, enum: ['standard', 'retainer'], default: 'standard', index: true },
    retainerId: { type: Schema.Types.ObjectId, ref: 'Retainer', index: true },
    // Legacy records retain this field at zero; new retainer links never use it.
    retainerAllocation: { type: Number, min: 0, default: 0 },
    retainerSnapshot: {
      type: {
        retainerNo: { type: String, trim: true },
        name: { type: String, trim: true },
        clientName: { type: String, trim: true },
        billingModel: { type: String, enum: ['prepaid', 'monthly', 'hybrid'] },
      },
      default: undefined,
    },

    /********************************
     * Case Management
     * Quality Score is entered through the Case Management tab by the Reviewer
     * or Signer/Approver. It is matter-level (whole-matter performance), stored
     * as actual case data and never hard-coded.
     ********************************/
    caseManagement: {
      type: {
        qualityScore: { type: Number, min: 0, max: 100 },
        qualityScoringMode: { type: String, enum: ['legacy', 'per-action'] },
        legacyQualityReview: Schema.Types.Mixed,
        keyActionQualityScores: { type: [{ _id: false, stepKey: { type: String, required: true }, score: { type: Number, min: 0, max: 100, required: true }, scoredBy: String, scoredByUserId: Schema.Types.ObjectId, scoredAt: Date, history: [Schema.Types.Mixed] }], default: [] },
        qualityScoredBy: { type: String, trim: true },
        qualityScoredAt: { type: Date },
      },
      default: {},
    },

    clientContacts: { type: [ClientContactSchema], default: [] },

    reporting: {
      type: {
        weeklyEnabled: { type: Boolean, default: false },
        monthlyEnabled: { type: Boolean, default: true },
        onUpdateEnabled: { type: Boolean, default: true },
        lastGeneratedAt: { type: Date },
        lastSentAt: { type: Date },
        reportTemplate: { type: ClientReportTemplateSchema, default: {} },
      },
      default: {},
    },
  },
  { timestamps: true }
);

// The staff dashboard, Case Workspace and Case Management all look up the
// matters a member is assigned to via an $or over assignedTo and the three
// assignment slots. Single-field indexes let each branch of that $or use an
// index instead of a full collection scan.
CaseSchema.index({ assignedTo: 1 });
CaseSchema.index({ 'caseAssignments.initiator': 1 });
CaseSchema.index({ 'caseAssignments.reviewer': 1 });
CaseSchema.index({ 'caseAssignments.signerApprover': 1 });
// "Matters Opened" (entry date) and period scoping filter/sort on createdAt.
CaseSchema.index({ createdAt: -1 });
CaseSchema.index({ retainerId: 1, status: 1 });
CaseSchema.index({ intakeProspectId: 1, status: 1 });

CaseSchema.pre('validate', function () {
  if (this.isNew && !this.caseManagement?.qualityScoringMode) {
    const status = String(this.status || '').toLowerCase();
    this.set('caseManagement.qualityScoringMode', ['closed', 'completed'].includes(status) ? 'legacy' : 'per-action');
  }
});
CaseSchema.post('save', async function (matter) {
  await (await import('../services/earningSnapshotService')).snapshotCaseEarnings(matter._id, matter.$session());
});
CaseSchema.post('findOneAndUpdate', async function (matter) {
  if (matter) await (await import('../services/earningSnapshotService')).snapshotCaseEarnings(matter._id, this.getOptions().session || null);
});

export default mongoose.model<ICase>('Case', CaseSchema);
