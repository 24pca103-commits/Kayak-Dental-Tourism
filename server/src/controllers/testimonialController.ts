import { Request, Response } from 'express';
import { createStore, compact, toArray } from '../store';
import { persistUpload } from '../services/uploads';
import { cleanStr } from '../middleware/security';


const INITIAL_TESTIMONIALS = [
  {
    id: 1,
    _id: '1',
    patientName: 'Kavitha Sundaram',
    review: 'Dr. Priya and the entire KAYAL Dental team made my smile designing experience truly wonderful. The results exceeded all my expectations. Highly recommended!',
    rating: 5,
    image: '',
    status: 'active',
    createdAt: new Date().toISOString(),
  },
  {
    id: 2,
    _id: '2',
    patientName: 'Rajesh Venkat',
    review: 'Got my dental implants done here. Absolutely pain-free procedure with state-of-the-art facilities. The doctors explain every step clearly. Very happy with the outcome.',
    rating: 5,
    image: '',
    status: 'active',
    createdAt: new Date().toISOString(),
  },
  {
    id: 3,
    _id: '3',
    patientName: 'Meenakshi Krishnan',
    review: 'My son was terrified of dentists until we visited KAYAL. Dr. Karthik is amazing with kids! Now my son actually looks forward to dental check-ups.',
    rating: 5,
    image: '',
    status: 'active',
    createdAt: new Date().toISOString(),
  },
  {
    id: 4,
    _id: '4',
    patientName: 'Suresh Babu',
    review: 'Excellent orthodontic treatment with clear aligners. My teeth are perfectly aligned now in just 14 months. Transparent pricing and no hidden costs.',
    rating: 5,
    image: '',
    status: 'active',
    createdAt: new Date().toISOString(),
  }
];


const formatTestimonial = (t: any) => ({
  ...t,
  _id: String(t.id),
  rating: Math.min(Math.max(Number(t.rating) || 5, 1), 5),
  status: t.status === 'inactive' ? 'inactive' : 'active',
});

export const testimonialStore = createStore({
  model: 'testimonial',
  file: 'testimonials.json',
  seed: INITIAL_TESTIMONIALS,
  orderBy: { createdAt: 'desc' },
  sort: (a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')),
  format: formatTestimonial,
  toDb: (t) => compact({ patientName: t.patientName, review: t.review, rating: t.rating, image: t.image, status: t.status }),
});

const readBody = (body: any, partial: boolean) => {
  const data: Record<string, any> = {};
  const errors: string[] = [];
  const has = (k: string) => body[k] !== undefined;
  if (!partial || has('patientName')) {
    data.patientName = cleanStr(body.patientName, 100);
    if (data.patientName.length < 2) errors.push('Patient name is required.');
  }
  if (!partial || has('review')) {
    data.review = cleanStr(body.review, 3000);
    if (data.review.length < 5) errors.push('Review text is required.');
  }
  if (!partial || has('rating')) {
    const r = parseInt(body.rating ?? '5', 10);
    data.rating = r >= 1 && r <= 5 ? r : 5;
  }
  if (!partial || has('status')) data.status = body.status === 'inactive' ? 'inactive' : 'active';
  if (has('image') && typeof body.image === 'string') data.image = cleanStr(body.image, 2048);
  return { data, errors };
};

const fail = (res: Response, err: unknown, msg = 'Server error') => {
  console.error('[testimonials]', err);
  res.status(500).json({ success: false, message: msg });
};

export const getTestimonials = async (_req: Request, res: Response): Promise<void> => {
  try {
    res.json({ success: true, data: await testimonialStore.list({ status: 'active' }) });
  } catch (err) {
    fail(res, err);
  }
};

export const getAllTestimonials = async (_req: Request, res: Response): Promise<void> => {
  try {
    res.json({ success: true, data: await testimonialStore.list() });
  } catch (err) {
    fail(res, err);
  }
};

export const createTestimonial = async (req: Request, res: Response): Promise<void> => {
  try {
    const { data, errors } = readBody(req.body || {}, false);
    if (errors.length) {
      res.status(400).json({ success: false, message: errors[0], errors });
      return;
    }
    if (req.file) data.image = await persistUpload(req.file);
    data.image = data.image || '';
    res.status(201).json({ success: true, data: await testimonialStore.create(data) });
  } catch (err) {
    fail(res, err, 'Failed to create testimonial');
  }
};

export const updateTestimonial = async (req: Request, res: Response): Promise<void> => {
  try {
    const { data, errors } = readBody(req.body || {}, true);
    if (errors.length) {
      res.status(400).json({ success: false, message: errors[0], errors });
      return;
    }
    if (req.file) data.image = await persistUpload(req.file);
    const updated = await testimonialStore.update(req.params.id, data);
    if (!updated) {
      res.status(404).json({ success: false, message: 'Testimonial not found' });
      return;
    }
    res.json({ success: true, data: updated });
  } catch (err) {
    fail(res, err, 'Failed to update testimonial');
  }
};

export const deleteTestimonial = async (req: Request, res: Response): Promise<void> => {
  try {
    const ok = await testimonialStore.remove(req.params.id);
    if (!ok) {
      res.status(404).json({ success: false, message: 'Testimonial not found' });
      return;
    }
    res.json({ success: true, message: 'Testimonial deleted' });
  } catch (err) {
    fail(res, err);
  }
};
