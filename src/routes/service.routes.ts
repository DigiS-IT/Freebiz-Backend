import { Router } from "express";
import * as serviceController from "../controllers/service.controller";
import { validateRequest } from "../middlewares/validate.middleware";
import { authenticate } from "../middlewares/auth.middleware";
import { spOnly, spOrSuperAdmin } from "../middlewares/role.middleware";
import {
  getServicesSchema,
  createServiceSchema,
  updateServiceSchema,
} from "../validators/service.validator";

const router: Router = Router();

router.get(
  "/nearby",
  authenticate,
  spOnly,
  validateRequest(getServicesSchema),
  serviceController.getNearbyServicesForProvider,
);
router.get(
  "/",
  validateRequest(getServicesSchema),
  serviceController.getServices,
);
router.get(
  "/categories",
  serviceController.getServiceCategories,
);
router.get(
  "/home/categories",
  validateRequest(getServicesSchema),
  serviceController.getHomeCategories,
);
router.get("/:id", serviceController.getServiceById);

router.post(
  "/",
  authenticate,
  spOrSuperAdmin,
  validateRequest(createServiceSchema),
  serviceController.createService,
);

router.put(
  "/:id",
  authenticate,
  spOrSuperAdmin,
  validateRequest(updateServiceSchema),
  serviceController.updateService,
);

router.delete(
  "/:id",
  authenticate,
  spOrSuperAdmin,
  serviceController.deleteService,
);

export default router;
