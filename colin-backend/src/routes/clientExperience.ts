import express from 'express';
import { authenticate, authorize } from '../middleware/authMiddleware';
import feedbackPortal from './feedbackPortal';
import {
  createRequest,
  createTemplate,
  getAssessment,
  getRequest,
  listComplaints,
  listRedFlags,
  listRequests,
  listResponses,
  listTemplates,
  resendRequest,
  sendRequest,
  updateRequest,
} from '../modules/clientExperience/controllers/clientExperienceController';

const router = express.Router();
router.use(feedbackPortal);
const clientExperienceRoles = ['managing_director', 'managing_partner', 'executive_managing_partner', 'partner', 'associate_partner', 'executive_assistant', 'associate', 'senior_associate', 'trainee_associate'];

router.get('/templates', authenticate, authorize(clientExperienceRoles), listTemplates);
router.post('/templates', authenticate, authorize(clientExperienceRoles), createTemplate);

router.get('/requests', authenticate, authorize(clientExperienceRoles), listRequests);
router.get('/request/:id', authenticate, authorize(clientExperienceRoles), getRequest);
router.post('/request', authenticate, authorize(clientExperienceRoles), createRequest);
router.post('/request/send', authenticate, authorize(clientExperienceRoles), sendRequest);
router.post('/request/:id/resend', authenticate, authorize(clientExperienceRoles), resendRequest);
router.put('/request/:id', authenticate, authorize(clientExperienceRoles), updateRequest);

router.get('/responses', authenticate, authorize(clientExperienceRoles), listResponses);
router.get('/assessment/:id', authenticate, authorize(['managing_director', 'managing_partner', 'executive_managing_partner', 'executive_assistant', 'senior_executive_assistant']), getAssessment);
router.post('/assessment', authenticate, (_req, res) => res.status(410).json({ message: 'Submit the assessment from Internal Assessments in Client Experience.' }));

router.get('/redflags', authenticate, authorize(['managing_director', 'managing_partner', 'executive_managing_partner', 'executive_assistant', 'senior_executive_assistant']), listRedFlags);
router.get('/complaints', authenticate, authorize(['managing_director', 'managing_partner', 'executive_managing_partner', 'executive_assistant', 'senior_executive_assistant']), listComplaints);

export default router;
