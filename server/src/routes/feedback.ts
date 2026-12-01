import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { protect, adminOnly } from '../middleware/auth';
import { cleanStr, isValidEmail, isValidPhone } from '../middleware/security';

const router = Router();
const DATA_FILE = path.join(__dirname, '../../data/feedbacks.json');

export interface FeedbackItem {
  _id: string;
  name: string;
  phone: string;
  email: string;
  subject: string;
  message: string;
  rating?: number;
  status?: string;
  createdAt: string;
  hasVideo?: boolean;
  videoKey?: string;
  videoUrl?: string;
  videoName?: string;
  videoSize?: string;
  isPublishedToTestimonials?: boolean;
}

const INITIAL_DEMOS: FeedbackItem[] = [
  {
    _id: 'fb_demo_1',
    name: 'Michael Hansen',
    phone: '+45 20 12 34 56',
    email: 'michael.hansen@example.com',
    subject: 'Dental Tourism Consultation Inquiry',
    message: 'Hello Kayal Dental team, I am planning a trip to Coimbatore from Denmark for dental implant treatment. Could you please share the procedure details and estimated duration?',
    rating: 5,
    status: 'unread',
    createdAt: new Date(Date.now() - 3600000 * 4).toISOString(),
    hasVideo: false,
    isPublishedToTestimonials: false,
  },
  {
    _id: 'fb_demo_2',
    name: 'Marcus Tan',
    phone: '+65 9123 4567',
    email: 'marcus.tan@example.com',
    subject: 'Full Mouth Rehab & Smile Makeover',
    message: 'Hi! I would like to inquire about full mouth rehabilitation options. I will be visiting Coimbatore next month.',
    rating: 5,
    status: 'read',
    createdAt: new Date(Date.now() - 3600000 * 24).toISOString(),
    hasVideo: false,
    isPublishedToTestimonials: false,
  },
];

let memoryFeedbacks: FeedbackItem[] = [];

function loadFromDisk(): FeedbackItem[] {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = fs.readFileSync(DATA_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(INITIAL_DEMOS, null, 2), 'utf-8');
    return INITIAL_DEMOS;
  } catch (err) {
    console.error('Error reading feedbacks.json:', err);
    return INITIAL_DEMOS;
  }
}

function saveToDisk(list: FeedbackItem[]) {
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(list, null, 2), 'utf-8');
  } catch (err) {
    console.error('Error writing feedbacks.json:', err);
  }
}

memoryFeedbacks = loadFromDisk();

// Public: only feedback the clinic has explicitly published, without any contact details.
router.get('/published', (_req: Request, res: Response) => {
  const data = memoryFeedbacks
    .filter((f) => f.isPublishedToTestimonials)
    .map(({ _id, name, subject, message, rating, createdAt, hasVideo, videoKey, videoUrl, isPublishedToTestimonials }) => ({
      _id,
      name,
      subject,
      message,
      rating,
      createdAt,
      hasVideo,
      videoKey,
      videoUrl,
      isPublishedToTestimonials,
    }));
  res.json({ success: true, count: data.length, data });
});

// Admin: full list including patient contact details.
router.get('/', protect, adminOnly, (_req: Request, res: Response) => {
  res.json({
    success: true,
    count: memoryFeedbacks.length,
    data: memoryFeedbacks,
  });
});

router.post('/', (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const name = cleanStr(body.name, 100);
    const phone = cleanStr(body.phone, 30);
    const email = cleanStr(body.email, 254).toLowerCase();
    const subject = cleanStr(body.subject, 150) || 'General Inquiry';
    const message = cleanStr(body.message, 3000);
    const rating = Math.round(Number(body.rating));
    const videoUrl = cleanStr(body.videoUrl, 2048);
    const videoKey = cleanStr(body.videoKey, 120);

    const errors: string[] = [];
    if (name.length < 2) errors.push('Please enter your name.');
    if (!isValidEmail(email)) errors.push('Please enter a valid email address.');
    if (phone && !isValidPhone(phone)) errors.push('Please enter a valid phone number.');
    if (message.length < 5) errors.push('Please enter a message of at least 5 characters.');
    if (videoUrl && !/^https?:\/\//i.test(videoUrl)) errors.push('Invalid video link.');
    if (errors.length) {
      res.status(400).json({ success: false, message: errors[0], errors });
      return;
    }

    const newItem: FeedbackItem = {
      _id: 'fb_' + Date.now() + crypto.randomBytes(2).toString('hex'),
      name,
      phone,
      email,
      subject,
      message,
      rating: rating >= 1 && rating <= 5 ? rating : 5,
      status: 'unread',
      createdAt: new Date().toISOString(),
      hasVideo: !!videoUrl || !!videoKey,
      videoKey: videoKey || undefined,
      videoUrl: videoUrl || undefined,
      videoName: cleanStr(body.videoName, 150) || undefined,
      videoSize: cleanStr(body.videoSize, 20) || undefined,
      isPublishedToTestimonials: false,
    };

    memoryFeedbacks = [newItem, ...memoryFeedbacks];
    saveToDisk(memoryFeedbacks);

    console.log(`[Feedback] New feedback received from: ${newItem.name} (Rating: ${newItem.rating}★)`);

    res.status(201).json({
      success: true,
      message: 'Feedback received successfully',
      data: newItem,
    });
  } catch (err) {
    console.error('Failed to create feedback:', err);
    res.status(500).json({ success: false, message: 'Server error saving feedback' });
  }
});

router.put('/:id', protect, adminOnly, (req: Request, res: Response) => {
  const { id } = req.params;
  // Whitelist: admins may only change read status and publication state.
  const updates: Partial<FeedbackItem> = {};
  if (req.body?.status === 'read' || req.body?.status === 'unread') updates.status = req.body.status;
  if (typeof req.body?.isPublishedToTestimonials === 'boolean') {
    updates.isPublishedToTestimonials = req.body.isPublishedToTestimonials;
  }

  let found = false;
  memoryFeedbacks = memoryFeedbacks.map((f) => {
    if (f._id === id) {
      found = true;
      return { ...f, ...updates };
    }
    return f;
  });

  if (!found) {
    return res.status(404).json({ success: false, message: 'Feedback not found' });
  }

  saveToDisk(memoryFeedbacks);
  res.json({ success: true, message: 'Feedback updated successfully' });
});

router.delete('/:id', protect, adminOnly, (req: Request, res: Response) => {
  const { id } = req.params;
  memoryFeedbacks = memoryFeedbacks.filter((f) => f._id !== id);
  saveToDisk(memoryFeedbacks);
  res.json({ success: true, message: 'Feedback deleted successfully' });
});

export default router;
