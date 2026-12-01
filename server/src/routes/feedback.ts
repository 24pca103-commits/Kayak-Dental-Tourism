import { Router, Request, Response } from 'express';
import { protect, adminOnly } from '../middleware/auth';
import { cleanStr, isValidEmail, isValidPhone } from '../middleware/security';
import { createStore, compact } from '../store';

const router = Router();

export interface FeedbackItem {
  id: number;
  _id: string;
  name: string;
  phone: string;
  email: string;
  subject: string;
  message: string;
  rating: number;
  status: 'read' | 'unread';
  createdAt: string;
  hasVideo: boolean;
  videoUrl?: string | null;
  videoName?: string | null;
  videoSize?: string | null;
  isPublishedToTestimonials: boolean;
}

const formatFeedback = (f: any): FeedbackItem => ({
  ...f,
  _id: String(f.id),
  rating: Math.min(Math.max(Number(f.rating) || 5, 1), 5),
  status: f.status === 'read' ? 'read' : 'unread',
  hasVideo: !!f.videoUrl,
  isPublishedToTestimonials: !!f.isPublishedToTestimonials,
});

export const feedbackStore = createStore<FeedbackItem>({
  model: 'feedback',
  file: 'feedbacks.json',
  seed: [],
  orderBy: { createdAt: 'desc' },
  sort: (a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')),
  format: formatFeedback,
  toDb: (f) =>
    compact({
      name: f.name,
      phone: f.phone,
      email: f.email,
      subject: f.subject,
      message: f.message,
      rating: f.rating,
      status: f.status,
      hasVideo: f.hasVideo,
      videoUrl: f.videoUrl,
      videoName: f.videoName,
      videoSize: f.videoSize,
      isPublishedToTestimonials: f.isPublishedToTestimonials,
    }),
});

const fail = (res: Response, err: unknown, msg = 'Server error') => {
  console.error('[feedback]', err);
  res.status(500).json({ success: false, message: msg });
};

// Public: only feedback the clinic has explicitly published, without any contact details.
router.get('/published', async (_req: Request, res: Response) => {
  try {
    const data = (await feedbackStore.list({ isPublishedToTestimonials: true })).map(
      ({ _id, name, subject, message, rating, createdAt, hasVideo, videoUrl, isPublishedToTestimonials }) => ({
        _id,
        name,
        subject,
        message,
        rating,
        createdAt,
        hasVideo,
        videoUrl,
        isPublishedToTestimonials,
      })
    );
    res.json({ success: true, count: data.length, data });
  } catch (err) {
    fail(res, err);
  }
});

// Admin: full list including patient contact details.
router.get('/', protect, adminOnly, async (_req: Request, res: Response) => {
  try {
    const data = await feedbackStore.list();
    res.json({ success: true, count: data.length, data });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/', async (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const name = cleanStr(body.name, 100);
    const phone = cleanStr(body.phone, 30);
    const email = cleanStr(body.email, 254).toLowerCase();
    const subject = cleanStr(body.subject, 150) || 'General Inquiry';
    const message = cleanStr(body.message, 3000);
    const rating = Math.round(Number(body.rating));
    const videoUrl = cleanStr(body.videoUrl, 2048);

    const errors: string[] = [];
    if (name.length < 2) errors.push('Please enter your name.');
    if (!isValidEmail(email)) errors.push('Please enter a valid email address.');
    if (phone && !isValidPhone(phone)) errors.push('Please enter a valid phone number.');
    if (message.length < 5) errors.push('Please enter a message of at least 5 characters.');
    // Videos must have been uploaded through our own upload endpoint (DB media, local uploads or Cloudinary).
    if (videoUrl && !/^(\/api\/media\/\d+\/[a-f0-9]+|https?:\/\/\S+)$/i.test(videoUrl)) errors.push('Invalid video link.');
    if (errors.length) {
      res.status(400).json({ success: false, message: errors[0], errors });
      return;
    }

    const item = await feedbackStore.create({
      name,
      phone,
      email,
      subject,
      message,
      rating: rating >= 1 && rating <= 5 ? rating : 5,
      status: 'unread',
      hasVideo: !!videoUrl,
      videoUrl: videoUrl || null,
      videoName: cleanStr(body.videoName, 150) || null,
      videoSize: cleanStr(body.videoSize, 20) || null,
      isPublishedToTestimonials: false,
    });

    console.log(`[Feedback] New feedback received from: ${item.name} (Rating: ${item.rating}★)`);
    res.status(201).json({ success: true, message: 'Feedback received successfully', data: item });
  } catch (err) {
    fail(res, err, 'Server error saving feedback');
  }
});

router.put('/:id', protect, adminOnly, async (req: Request, res: Response) => {
  try {
    // Whitelist: admins may only change read status and publication state.
    const updates: Record<string, unknown> = {};
    if (req.body?.status === 'read' || req.body?.status === 'unread') updates.status = req.body.status;
    if (typeof req.body?.isPublishedToTestimonials === 'boolean') {
      updates.isPublishedToTestimonials = req.body.isPublishedToTestimonials;
    }
    const updated = await feedbackStore.update(req.params.id, updates);
    if (!updated) {
      res.status(404).json({ success: false, message: 'Feedback not found' });
      return;
    }
    res.json({ success: true, message: 'Feedback updated successfully', data: updated });
  } catch (err) {
    fail(res, err);
  }
});

router.delete('/:id', protect, adminOnly, async (req: Request, res: Response) => {
  try {
    const ok = await feedbackStore.remove(req.params.id);
    if (!ok) {
      res.status(404).json({ success: false, message: 'Feedback not found' });
      return;
    }
    res.json({ success: true, message: 'Feedback deleted successfully' });
  } catch (err) {
    fail(res, err);
  }
});

export default router;
