import { Router } from 'express';
import { sendContactMessage } from '../controllers/contact.controller';

const router: Router = Router();

router.post('/', sendContactMessage);

export default router;
