import express from 'express';
import {
  registerUser,
  loginUser,
  logoutUser,
  getSession,
} from '../controllers/loginController';

const router = express.Router();

router.post('/register', registerUser);
router.post('/', loginUser);
router.get('/session', getSession);
router.post('/logout', logoutUser);

export default router;
