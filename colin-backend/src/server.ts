import dotenv from 'dotenv';
import path from 'path';
import { startReminderScheduler } from './jobs/reminderScheduler';
dotenv.config({ path: path.resolve(__dirname, '../.env') });

import app from './app';
import { enrollQualityScoring } from './services/qualityScoringMigration';
import connectDB from './config/db.js';
import { seedAllWorkflowTemplates } from './seed';
import { reconcileTerminalProspects } from './controllers/prospectController';
import { migrateLegacyUploadsToGridFs } from './services/fileStorageService';
import { migrateLegacyRetainerSubscriptions } from './services/retainerService';
import Notification from './models/notificationModel';
import EmailDelivery from './models/emailDeliveryModel';
import EmailWebhook from './models/emailWebhookModel';
import AuditLog from './models/auditLogModel';
import FeedbackRequest from './models/clientExperience/feedbackRequestModel';
import FeedbackResponse from './models/clientExperience/feedbackResponseModel';
import { enforceAuditRetention } from './utils/auditRetention';
import FirmStaffActivity, { FirmReportState } from './models/firmStaffActivityModel';
import { backfillFirmActivity } from './services/firmActivityService';
import { startBandwidthSummary } from './services/bandwidthMetrics';

const PORT = process.env.PORT || 5000;

connectDB().then(async () => {
  await enrollQualityScoring();
  await Promise.all([FirmStaffActivity.init(), FirmReportState.init()]);
  await backfillFirmActivity(AuditLog);
  await enforceAuditRetention(AuditLog, true);
  // Do not start concurrent scanners/delivery workers before their unique guards exist.
  await Promise.all([Notification.init(), EmailDelivery.init(), EmailWebhook.init(), FeedbackRequest.init(), FeedbackResponse.init()]);
  try {
    const legacyUploads = await migrateLegacyUploadsToGridFs();
    if (legacyUploads.migrated > 0) {
      console.log(`[uploads] moved ${legacyUploads.migrated} legacy file(s) into persistent storage`);
    }
  } catch (error) {
    // GridFS is still used for every new upload; a malformed legacy file must
    // not prevent the service from starting.
    console.error('[uploads] legacy-file migration failed', error);
  }
  // ✅ seed workflow templates
  try {
    const retainerMigration = await migrateLegacyRetainerSubscriptions();
    if (retainerMigration.migratedRetainers > 0 || retainerMigration.releasedCaseAllocations > 0) {
      console.log(`[retainers] migrated ${retainerMigration.migratedRetainers} subscription(s) and released ${retainerMigration.releasedCaseAllocations} legacy case allocation(s)`);
    }
  } catch (error) {
    // New retainer links remain safe even if one malformed legacy record
    // cannot be migrated during startup.
    console.error('[retainers] subscription migration failed', error);
  }
  await seedAllWorkflowTemplates();
  const reconciledCount = await reconcileTerminalProspects();
  if (reconciledCount > 0) {
    console.log(`[prospectReconciler] synchronized ${reconciledCount} terminal prospect(s)`);
  }

  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
    startBandwidthSummary();
    startReminderScheduler();
  });
});
