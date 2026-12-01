import { Router } from 'express';
import { streamMedia } from '../services/media';

const router = Router();

// Each file is reachable only with its random token (/api/media/:id/:token), so
// patient attachments can't be discovered by guessing sequential ids.
router.get('/:id/:token', (req, res, next) => {
  streamMedia(req, res).catch(next);
});

export default router;
