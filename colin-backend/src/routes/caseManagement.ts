import express from 'express';
import { authenticate } from '../middleware/authMiddleware';
import { withCaseWorkflowLock as locked } from '../middleware/caseWorkflowLock';
import {
  getCaseManagement,
  requestReview,
  requestApproval,
  approveStep,
  setQualityScore,
  returnForCorrections,
} from '../controllers/caseManagementController';

const router = express.Router();

// Case Management — driven by the case's three assigned members
// (Case Initiator, Reviewer, Signer/Approver) and the workflow template's
// Key Actions. Reviewed work completes once quality is scored; final approval
// remains available as a separate sign-off.
router.get('/cases/:caseId', authenticate, locked(getCaseManagement));
router.post('/cases/:caseId/request-review', authenticate, locked(requestReview));
router.post('/cases/:caseId/request-approval', authenticate, locked(requestApproval));
router.post('/cases/:caseId/approve', authenticate, locked(approveStep));
router.post('/cases/:caseId/return-for-corrections', authenticate, locked(returnForCorrections));
router.put('/cases/:caseId/quality-score', authenticate, locked(setQualityScore));

export default router;
