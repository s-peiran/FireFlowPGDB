import express from 'express';
import {
  registerUser,
  loginUser,
  oidcLoginUser,
  logoutUser,
  getSession,
} from '../controllers/loginController';

const router = express.Router();

router.post('/register', registerUser);
router.post('/', loginUser);
router.post('/oidc', oidcLoginUser);
router.get('/session', getSession);
router.post('/logout', logoutUser);

export default router;
