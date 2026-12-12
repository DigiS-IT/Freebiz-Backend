import { Router } from 'express';
import * as spController from '../controllers/sp-portal.controller';
import * as serviceController from '../controllers/service.controller';
import * as serviceApprovalController from '../controllers/service-approval.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { spOnly, spSuperAdminOnly, spSuperAdminOrSuperAdmin, spOrSuperAdmin } from '../middlewares/role.middleware';

const router: Router = Router();

// Statistics & Bookings (Staff has read-only access; only SP Admin can cancel)
router.get('/dashboard', authenticate, spOnly, spController.getSpDashboard);
router.get('/stats', authenticate, spOnly, spController.getSpStats);
router.get('/bookings', authenticate, spOnly, spController.getSpBookings);
router.post('/bookings/:id/cancel', authenticate, spSuperAdminOnly, spController.cancelSpBooking);

// Profile setup and management (Read allowed for dashboard header; updates/staff strictly SP Admin only)
router.post('/profile', authenticate, spSuperAdminOnly, spController.createSpProfile);
router.get('/profile', authenticate, spOrSuperAdmin, spController.getSpProfile);
router.put('/profile', authenticate, spSuperAdminOnly, spController.updateSpProfile);
router.patch('/profile', authenticate, spSuperAdminOnly, spController.updateSpProfile);
router.post('/staff', authenticate, spSuperAdminOnly, spController.createSpUser);
router.get('/staff', authenticate, spSuperAdminOnly, spController.getSpUsers);
router.put('/staff/:userId', authenticate, spSuperAdminOnly, spController.updateSpUser);
router.delete('/staff/:userId', authenticate, spSuperAdminOnly, spController.deleteSpUser);
router.put('/staff/:userId/password', authenticate, spSuperAdminOnly, spController.updateSpUserPassword);

// Slot management (Read allowed for Home dashboard summary; mutations strictly SP Admin / Super Admin only)
router.get('/slots', authenticate, spOrSuperAdmin, spController.getSpSlots);
router.post('/slots', authenticate, spSuperAdminOrSuperAdmin, spController.createSpSlot);
router.put('/slots', authenticate, spSuperAdminOrSuperAdmin, spController.updateSpSlot);
router.delete('/slots/:id', authenticate, spSuperAdminOrSuperAdmin, spController.deleteSpSlot);

// Services management (Requests & Service mutations strictly SP Admin / Super Admin only)
router.get('/service-approval-requests', authenticate, spSuperAdminOnly, serviceApprovalController.listMyRequests);
router.delete('/service-approval-requests/:id', authenticate, spSuperAdminOnly, serviceApprovalController.cancelMyRequest);
router.get('/services', authenticate, spOrSuperAdmin, spController.getSpSlots);
router.post('/services', authenticate, spSuperAdminOrSuperAdmin, serviceController.createService);
router.put('/services/:id', authenticate, spSuperAdminOrSuperAdmin, serviceController.updateService);
router.delete('/services/:id', authenticate, spSuperAdminOrSuperAdmin, serviceController.deleteService);

export default router;
