import express from 'express';
import { authenticate, authorize } from '../middleware/authMiddleware';
import { getFirmReports, getMyProductivityEarningsReport } from '../controllers/firmReportsController';
import { getProfitabilityReport } from '../controllers/profitabilityController';
import { getStaffEarningsReport } from '../controllers/staffEarningsController';
import { getFirmStaffActivity } from '../controllers/firmStaffActivityController';
import { getStaffPerformance } from '../controllers/staffPerformanceController';

const router = express.Router();

const STAFF_REPORT_ROLES = [
  'managing_director',
  'managing_partner',
  'executive_managing_partner',
  'senior_partner',
  'partner',
  'executive_partner',
  'associate_partner',
  'executive_associate_partner',
  'senior_associate',
  'senior_executive_assistant',
  'associate',
  'trainee_associate',
  'executive_assistant',
  'originating_attorney',
  'intern',
];

const MANAGEMENT_REPORT_ROLES = [
  'managing_director',
  'managing_partner',
  'executive_managing_partner',
  'executive_assistant',
];

router.get(
  '/reports/my-productivity',
  authenticate,
  authorize(STAFF_REPORT_ROLES),
  getMyProductivityEarningsReport
);

router.get(
  '/reports/firm',
  authenticate,
  authorize(MANAGEMENT_REPORT_ROLES),
  getFirmReports
);

// Dedicated, projection-only endpoint for Billing & Finance > Profitability.
// It avoids loading every unrelated Firm Reports data set before the
// profitability screen can render.
router.get(
  '/reports/profitability',
  authenticate,
  authorize(MANAGEMENT_REPORT_ROLES),
  getProfitabilityReport
);

/**
 * Period-based Staff Earnings, attributed to the period in which each Key
 * Action was completed. Management-only, matching the existing reporting
 * permissions (no new role set invented).
 */
router.get(
  '/reports/staff-earnings',
  authenticate,
  authorize(MANAGEMENT_REPORT_ROLES),
  getStaffEarningsReport
);

router.get('/reports/staff-activity', authenticate, authorize(MANAGEMENT_REPORT_ROLES), getFirmStaffActivity);
router.get('/reports/staff-performance', authenticate, authorize(MANAGEMENT_REPORT_ROLES), getStaffPerformance);

export default router;
