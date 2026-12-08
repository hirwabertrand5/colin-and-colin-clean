import express from 'express';
import { authenticate } from '../middleware/authMiddleware';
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
router.get('/cases/:caseId', authenticate, getCaseManagement);
router.post('/cases/:caseId/request-review', authenticate, requestReview);
router.post('/cases/:caseId/request-approval', authenticate, requestApproval);
router.post('/cases/:caseId/approve', authenticate, approveStep);
router.post('/cases/:caseId/return-for-corrections', authenticate, returnForCorrections);
router.put('/cases/:caseId/quality-score', authenticate, setQualityScore);

export default router;
