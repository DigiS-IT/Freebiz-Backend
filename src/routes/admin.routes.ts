import { Router } from 'express';
import * as adminController from '../controllers/admin.controller';
import * as serviceController from '../controllers/service.controller';
import * as serviceApprovalController from '../controllers/service-approval.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { superAdminOnly } from '../middlewares/role.middleware';
import { getRecentLogs, LogLevel } from '../utils/logger';

const router: Router = Router();

// Dashboard analytics
router.get('/dashboard', authenticate, superAdminOnly, adminController.getDashboard);
router.get('/demographics', authenticate, superAdminOnly, adminController.getDemographics);

// Providers management
router.get('/service-categories', authenticate, superAdminOnly, adminController.getServiceCategories);
router.post('/service-categories', authenticate, superAdminOnly, adminController.createServiceCategory);
router.delete('/service-categories/:id', authenticate, superAdminOnly, adminController.deleteServiceCategory);
router.get('/providers', authenticate, superAdminOnly, adminController.getProviders);
router.post('/providers', authenticate, superAdminOnly, adminController.createProvider);
router.put('/providers', authenticate, superAdminOnly, adminController.updateProvider);
router.delete('/providers/:id', authenticate, superAdminOnly, adminController.deleteProvider);

// Customers management
router.get('/customers', authenticate, superAdminOnly, adminController.getCustomers);
router.get('/booking-report', authenticate, superAdminOnly, adminController.getBookingReport);

// Revenue & Subscriptions management
router.get('/revenue', authenticate, superAdminOnly, adminController.getRevenue);
router.post('/revenue', authenticate, superAdminOnly, adminController.createSubscription);
router.put('/revenue', authenticate, superAdminOnly, adminController.updateSubscription);

// Subscription Expiry Tracking & Automated Email Reminders
router.get('/expiry', authenticate, superAdminOnly, adminController.getExpiryTracking);
router.post('/expiry/send-reminders', authenticate, superAdminOnly, adminController.sendExpiryReminders);

// Services management
router.get('/service-approval-requests', authenticate, superAdminOnly, serviceApprovalController.listPendingRequests);
router.patch('/service-approval-requests/:id', authenticate, superAdminOnly, serviceApprovalController.reviewRequest);
router.delete('/services/:id', authenticate, superAdminOnly, serviceController.deleteService);

// Backend logs (Super Admin only)
router.get('/logs', authenticate, superAdminOnly, (req, res) => {
  const limit = req.query.limit ? Number(req.query.limit) : 200;
  const level = typeof req.query.level === 'string' ? (req.query.level as LogLevel) : undefined;
  const logs = getRecentLogs({ limit, level });
  res.json({ success: true, count: logs.length, logs });
});

export default router;
