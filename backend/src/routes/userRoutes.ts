import express from 'express'
const router = express.Router()
import { registerUser, loginUser, viewUsers, logoutUser } from '../controllers/loginControllers'
import verifyJWT from '../middleware/verifyJWT'
import { validateRequest } from '../middleware/validateRequest'
import { loginSchema, registerSchema } from '../schemas'

router.post('/register', validateRequest({ body: registerSchema }), registerUser)
router.post('/login', validateRequest({ body: loginSchema }), loginUser)
router.get('/logout', logoutUser)
router.get('/users', verifyJWT, viewUsers)

export default router