import cors from 'cors';
import express from 'express';
import cookieParser from 'cookie-parser';
import firmReportsRoutes from './routes/firmReports';
import authRoutes from './routes/auth';
import userRoutes from './routes/user.js';
import caseRoutes from './routes/case.js';
import taskRoutes from './routes/task.js';
import eventRoutes from './routes/event.js';
import documentRoutes from './routes/document.js';
import invoiceRoutes from './routes/invoice.js';
import auditRoutes from './routes/audit';
import calendarRoutes from './routes/calendar';
import billingRoutes from './routes/billing';
import auditFeedRoutes from './routes/auditFeed';
import pettyCashRoutes from './routes/pettyCash';
import notificationRoutes from './routes/notifications';
import taskAttachmentsRoutes from './routes/taskAttachments';
import performanceRoutes from './routes/performance';
import clientReportRoutes from './routes/clientReports';
import dashboardRoutes from './routes/dashboard';
import adminEmailRoutes from './routes/adminEmail';
import helpRoutes from './routes/help';
import workflowRoutes from './routes/workflows';
import caseManagementRoutes from './routes/caseManagement';
import prospectRoutes from './routes/prospect';
import clientExperienceRoutes from './routes/clientExperience';
import independentTaskRoutes from './routes/independentTasks';
import retainerRoutes from './routes/retainer';
import digitalIntakeRoutes from './routes/digitalIntake';
import { getLegacyUploadsDirectory, serveStoredUpload } from './services/fileStorageService';
import { receiveEmailWebhook } from './controllers/emailDeliveryController';
import { invalidateFinanceReadsOnWrite } from './services/financeReadCache';
import { measureResponses } from './services/bandwidthMetrics';
const app = express();
app.use(measureResponses);
app.use(invalidateFinanceReadsOnWrite);
// Render terminates HTTPS at its proxy; keep the hop count explicit and configurable.
app.set('trust proxy', process.env.NODE_ENV === 'production' ? Number(process.env.TRUST_PROXY_HOPS || 1) : false);

// ✅ Allow multiple dev origins + configurable CLIENT_URL
const allowedOrigins = new Set(
  [
    process.env.CLIENT_URL,
    process.env.PUBLIC_CLIENT_URL,
    'http://localhost:3000',
    'http://localhost:5173',
    'https://app.colinandcolin.com', // Legacy address retained for compatibility
    'https://colin-and-colin.vercel.app', // User-confirmed production frontend
    'https://colin-and-colin-t62y.vercel.app', // Existing production project alias
  ].filter(Boolean) as string[]
);

// 1) CORS FIRST
app.use(
  cors({
    origin: (origin, callback) => {
      // allow non-browser clients like Postman/curl (no Origin header)
      if (!origin) return callback(null, true);

      if (allowedOrigins.has(origin)) return callback(null, true);

      return callback(new Error(`CORS blocked for origin: ${origin}`), false);
    },
    credentials: true,
    maxAge: 600, // Cache browser preflight permission only. API calls still authenticate every time.
  })
);

// 2) Body parsers
app.post('/api/webhooks/resend', express.raw({ type: 'application/json', limit: '256kb' }), receiveEmailWebhook);
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

// 3) Cookies
app.use(cookieParser());

// 4) Routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/cases', caseRoutes);
app.use('/api/prospects', prospectRoutes);
app.use('/api/digital-intake', digitalIntakeRoutes);

app.use('/api', taskRoutes);
app.use('/api', eventRoutes);
app.use('/api', documentRoutes);
app.use('/api', invoiceRoutes);

app.use('/api', auditRoutes);
app.use('/api', auditFeedRoutes);

app.use('/api', calendarRoutes);
app.use('/api', billingRoutes);
app.use('/api', performanceRoutes);
app.use('/api', firmReportsRoutes);
app.use('/api/petty-cash', pettyCashRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api', taskAttachmentsRoutes);
app.use('/api', clientReportRoutes);
app.use('/api', dashboardRoutes);
app.use('/api', adminEmailRoutes);
app.use('/api', helpRoutes);
app.use('/api/workflows', workflowRoutes);
app.use('/api/case-management', caseManagementRoutes);
app.use('/api/client-experience', clientExperienceRoutes);
app.use('/api', independentTaskRoutes);
app.use('/api/retainers', retainerRoutes);

// Keep the legacy directory first for old URLs, then serve all new uploads
// from MongoDB GridFS so deploys and restarts cannot erase them.
app.use('/uploads', express.static(getLegacyUploadsDirectory()));
app.get('/uploads/:fileKey', serveStoredUpload);

// health
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

export default app;
