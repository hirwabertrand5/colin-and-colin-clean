import express from 'express';
import { authenticate, authorize } from '../middleware/authMiddleware';
import { withCaseWorkflowLock as locked } from '../middleware/caseWorkflowLock';
import { listDeadlineExtensionRequests, createDeadlineExtensionRequest, decideDeadlineExtensionRequest, applyApprovedDeadlineExtension } from '../controllers/deadlineExtensionRequestController';
import {
  listActiveTemplates,
  listAllTemplates,
  getTemplateById,
  createTemplate,
  updateTemplate,
  deleteTemplate,
  getWorkflowForCase,
  getCaseEarnedFees,
  initWorkflowForCase,
  auditCaseWorkflowMismatches,
  fixCaseWorkflowMismatches,
  attachOutputDocument,
  completeStep,
  reopenStep,
  extendStepDeadline,
  revokeStepDeadlineAmendment,
  addStep,
  addStepAction,
  updateStep,
  deleteStep,
  updateStepAction,
  deleteStepAction,
  toggleStepAction,
} from '../controllers/workflowController';

const router = express.Router();
const ADMIN_ROLES = [
  'managing_director',
  'managing_partner',
  'executive_managing_partner',
  'senior_partner',
  'partner',
  'executive_partner',
  'associate_partner',
  'executive_associate_partner',
  'senior_executive_assistant',
  'originating_attorney',
  'executive_assistant',
];

// Templates
router.get('/templates/active', authenticate, listActiveTemplates);
router.get('/templates', authenticate, authorize(ADMIN_ROLES), listAllTemplates);
router.get('/templates/:templateId', authenticate, getTemplateById);
router.post('/templates', authenticate, authorize(ADMIN_ROLES), createTemplate);
router.put('/templates/:templateId', authenticate, authorize(ADMIN_ROLES), updateTemplate);
router.delete('/templates/:templateId', authenticate, authorize(ADMIN_ROLES), deleteTemplate);

// Instances
router.get('/cases/:caseId', authenticate, locked(getWorkflowForCase));
router.get('/cases/:caseId/earned-fees', authenticate, locked(getCaseEarnedFees));
router.post('/cases/:caseId/init', authenticate, authorize(ADMIN_ROLES), locked(initWorkflowForCase));
router.get('/cases/:caseId/deadline-requests', authenticate, locked(listDeadlineExtensionRequests));
router.post('/cases/:caseId/steps/:stepKey/deadline-requests', authenticate, locked(createDeadlineExtensionRequest));
router.post('/cases/:caseId/steps/:stepKey/deadline-requests/:requestId/decision', authenticate, locked(decideDeadlineExtensionRequest));
router.post('/cases/:caseId/steps/:stepKey/deadline-requests/:requestId/apply', authenticate, locked(applyApprovedDeadlineExtension));

// Add a case-specific Key Action to a workflow instance. Opened up to the
// matter's assigned members (Initiator/Reviewer/Signer) as well as admins — the
// controller enforces `canManageWorkflowStepsOfCase` per case, matching the
// complete/reopen endpoints below. Deadline requests have separate authority.
router.post('/cases/:caseId/steps', authenticate, locked(addStep));

// Add a key action to a specific step (admin only)
router.post('/cases/:caseId/steps/:stepKey/actions', authenticate, authorize(ADMIN_ROLES), locked(addStepAction));

// Update / delete a case-specific Key Action (per-case permission, see addStep)
router.put('/cases/:caseId/steps/:stepKey', authenticate, locked(updateStep));
router.delete('/cases/:caseId/steps/:stepKey', authenticate, locked(deleteStep));

// Update / delete a key action
router.put('/cases/:caseId/steps/:stepKey/actions/:index', authenticate, authorize(ADMIN_ROLES), locked(updateStepAction));
router.delete('/cases/:caseId/steps/:stepKey/actions/:index', authenticate, authorize(ADMIN_ROLES), locked(deleteStepAction));

// Audit and fix mismatches between workflow instances and case records (admin only)
router.get('/audit/mismatches', authenticate, authorize(ADMIN_ROLES), auditCaseWorkflowMismatches);
router.post('/audit/fix', authenticate, authorize(ADMIN_ROLES), fixCaseWorkflowMismatches);

// Outputs
router.post(
  '/cases/:caseId/steps/:stepKey/outputs/:outputKey/attach',
  authenticate,
  locked(attachOutputDocument)
);

// Key Action completion / reopening.
// These are opened up to the members assigned to the matter (Initiator,
// Reviewer, Signer/Approver) so they can record the work they did; the
// controllers enforce that permission per case.
router.post(
  '/cases/:caseId/steps/:stepKey/complete',
  authenticate,
  locked(completeStep)
);

// Reopen a completed Key Action
router.post(
  '/cases/:caseId/steps/:stepKey/reopen',
  authenticate,
  locked(reopenStep)
);

// Deadline amendment
router.post(
  '/cases/:caseId/steps/:stepKey/extend-deadline',
  authenticate,
  locked(extendStepDeadline)
);

// Revoke one deadline amendment record (history-aware, never destructive)
router.post(
  '/cases/:caseId/steps/:stepKey/amendments/:index/revoke',
  authenticate,
  locked(revokeStepDeadlineAmendment)
);

// Key actions (admin only)
router.patch(
  '/cases/:caseId/steps/:stepKey/actions/:index/toggle',
  authenticate,
  locked(toggleStepAction)
);

export default router;
