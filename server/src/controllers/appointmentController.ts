import { Request, Response } from 'express';
import crypto from 'crypto';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { isDbOnline } from '../config/prisma';
import { sendConfirmationEmail, sendStatusNotificationEmail } from '../services/emailService';
import { uploadToCloudinary, isCloudinaryConfigured } from '../config/cloudinary';
import { saveFileToDb, saveDataUrlToDb } from '../services/media';
import { createStore, compact } from '../store';
import { doctorStore } from './doctorController';
import { cleanStr, isValidEmail, isValidPhone, isSafeAttachmentUrl, todayInIST, DATE_RE } from '../middleware/security';

/* ── Booking types & their status flows ────────────────────────
 * appointment  (clinic visit):        pending → confirmed → completed, with rescheduled / cancelled
 * consultation (online consultation): new → under_review → plan_sent → booked_visit, or closed
 */
export type BookingType = 'appointment' | 'consultation';

export const STATUS_FLOWS: Record<BookingType, Record<string, string[]>> = {
  appointment: {
    pending: ['rescheduled', 'confirmed', 'cancelled'],
    rescheduled: ['confirmed', 'cancelled'],
    confirmed: ['completed', 'cancelled'],
    completed: [],
    cancelled: ['pending'],
  },
  consultation: {
    new: ['under_review', 'closed'],
    under_review: ['plan_sent', 'closed'],
    plan_sent: ['booked_visit', 'closed'],
    booked_visit: [],
    closed: ['new'],
  },
};

/** Friendly names shown to people (same wording as the admin panel). */
const STATUS_LABELS: Record<string, string> = {
  pending: 'Pending Review',
  rescheduled: 'Rescheduled',
  confirmed: 'Confirmed',
  completed: 'Completed Care',
  cancelled: 'Cancelled',
  new: 'New Request',
  under_review: 'Under Review',
  plan_sent: 'Plan Sent',
  booked_visit: 'Visit Booked',
  closed: 'Closed',
};
const statusLabel = (s: string) => STATUS_LABELS[s] || s;

/** @deprecated kept for older imports — clinic appointment flow */
export const ALLOWED_STATUS_TRANSITIONS = STATUS_FLOWS.appointment;

const VALID_STATUSES = [
  'pending', 'confirmed', 'rescheduled', 'completed', 'cancelled',
  'new', 'under_review', 'plan_sent', 'booked_visit', 'closed',
] as const;
type Status = (typeof VALID_STATUSES)[number];

const INITIAL_STATUS: Record<BookingType, Status> = { appointment: 'pending', consultation: 'new' };
const CONSULTATION_TIME = 'Online Consultation';

/** Older rows have no type: online consultations were saved with the time "Online Consultation". */
export const bookingTypeOf = (a: { type?: string | null; appointmentTime?: string | null }): BookingType =>
  a.type === 'consultation' || (!a.type && a.appointmentTime === CONSULTATION_TIME) ? 'consultation' : 'appointment';

/** Map a legacy clinic-style status onto the consultation flow. */
export const legacyConsultationStatus = (s: string): Status =>
  (({ pending: 'new', confirmed: 'under_review', rescheduled: 'under_review', completed: 'plan_sent', cancelled: 'closed' } as Record<string, Status>)[s] ||
    (VALID_STATUSES.includes(s as Status) ? (s as Status) : 'new'));

export const ANY_DOCTOR = 'Any Available Doctor';
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export interface AppointmentItem {
  id: number;
  _id: string;
  type: BookingType;
  linkedAppointmentId?: number | null;
  patientName: string;
  phone: string;
  email: string;
  serviceName?: string | null;
  doctorId?: number | null;
  doctorName?: string | null;
  appointmentDate: string;
  appointmentTime: string;
  message?: string | null;
  status: Status;
  adminNote?: string | null;
  attachments?: string | null;
  createdAt: string;
  updatedAt: string;
}

const formatAppointment = (a: any): AppointmentItem => {
  const type = bookingTypeOf(a);
  let status: Status = VALID_STATUSES.includes(a.status) ? a.status : INITIAL_STATUS[type];
  // A consultation must always carry a consultation-flow status (legacy rows used clinic statuses).
  if (type === 'consultation' && !(status in STATUS_FLOWS.consultation)) status = legacyConsultationStatus(status);
  return {
    ...a,
    _id: String(a.id),
    type,
    appointmentDate: a.appointmentDate ? new Date(a.appointmentDate).toISOString() : '',
    status,
  };
};

export const appointmentStore = createStore<AppointmentItem>({
  model: 'appointment',
  file: 'appointments.json',
  seed: [],
  orderBy: { createdAt: 'desc' },
  sort: (a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')),
  format: formatAppointment,
  toDb: (a) =>
    compact({
      type: a.type,
      linkedAppointmentId: a.linkedAppointmentId,
      patientName: a.patientName,
      phone: a.phone,
      email: a.email,
      serviceName: a.serviceName,
      // Doctor relation ids only exist in the database; keep the readable name everywhere.
      doctorId: isDbOnline() ? a.doctorId : undefined,
      doctorName: a.doctorName,
      appointmentDate: a.appointmentDate !== undefined ? new Date(a.appointmentDate) : undefined,
      appointmentTime: a.appointmentTime,
      message: a.message,
      status: a.status,
      adminNote: a.adminNote,
      attachments: a.attachments,
    }),
});

/* ── Uploads ───────────────────────────────────────────────── */
const uploadsDir = path.join(__dirname, '../../uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

// Patient uploads: photos, X-rays/PDF reports and review videos only.
const ALLOWED_UPLOAD_EXT = /^\.(jpe?g|png|gif|webp|heic|heif|pdf|mp4|webm|mov|m4v|mkv|avi|3gp|ogv|flv|wmv|ts)$/i;
const ALLOWED_UPLOAD_MIME = /^(image\/(jpeg|png|gif|webp|heic|heif)|application\/pdf|video\/[a-z0-9.+-]+)$/i;

export const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadsDir),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      const base = path
        .basename(file.originalname, path.extname(file.originalname))
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 60);
      cb(null, `${base}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
    },
  }),
  limits: { fileSize: 100 * 1024 * 1024, files: 5 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname);
    const genericVideo =
      /^\.(mp4|webm|mov|m4v|mkv|avi|3gp|ogv|flv|wmv|ts)$/i.test(ext) &&
      (!file.mimetype || file.mimetype === 'application/octet-stream');
    if (ALLOWED_UPLOAD_EXT.test(ext) && (ALLOWED_UPLOAD_MIME.test(file.mimetype) || genericVideo)) cb(null, true);
    else cb(new Error('Only images, PDF reports and video files can be uploaded.'));
  },
});

/**
 * POST /appointments/upload
 * Storage order: MariaDB (videos compressed) → Cloudinary → local disk.
 */
export const uploadAppointmentFiles = async (req: Request, res: Response): Promise<void> => {
  const files = (req.files as Express.Multer.File[]) || [];
  if (!files.length) {
    res.status(400).json({ success: false, message: 'Please choose a file to upload.' });
    return;
  }
  try {
    const host = req.get('host') || 'localhost';
    const protocol = req.secure || req.get('x-forwarded-proto') === 'https' ? 'https' : 'http';

    const uploaded = await Promise.all(
      files.map(async (f) => {
        let url = `${protocol}://${host}/uploads/${f.filename}`;
        let size = f.size;
        let stored = false;

        try {
          const media = await saveFileToDb(f.path, { filename: f.originalname, mimeType: f.mimetype, kind: 'patient-upload' });
          if (media) {
            url = media.url;
            size = media.size;
            stored = true;
            fs.unlink(f.path, () => undefined);
          }
        } catch (err) {
          console.warn(`[upload] DB storage failed for ${f.originalname}:`, (err as Error).message);
        }

        if (!stored && isCloudinaryConfigured()) {
          try {
            const result = await Promise.race([
              uploadToCloudinary(f.path, 'kayal_dental/patient_media'),
              new Promise<null>((_, reject) => setTimeout(() => reject(new Error('Cloudinary timeout')), 60_000)),
            ]);
            if (result?.url) {
              url = result.url;
              fs.unlink(f.path, () => undefined);
            }
          } catch (err) {
            console.warn(`[upload] Cloudinary failed for ${f.originalname}:`, (err as Error).message);
          }
        }

        return { name: f.originalname, url, size, type: f.mimetype };
      })
    );

    res.json({ success: true, files: uploaded });
  } catch (error) {
    console.error('uploadAppointmentFiles error:', error);
    res.status(500).json({ success: false, message: 'The file could not be uploaded. Please try again.' });
  }
};

/* ── Slot logic ────────────────────────────────────────────── */
const slotKey = (t: string) => t.replace(/\s+/g, ' ').trim().toUpperCase();
/** Bookings without a concrete clock time (e.g. online consultation requests) never conflict. */
const isClockSlot = (t: string) => /^\d{1,2}:\d{2}\s?(AM|PM)?$/i.test(t.trim());
const dayKey = (iso: string) => (iso || '').slice(0, 10);
const weekdayOf = (dateStr: string) => WEEKDAYS[new Date(`${dateStr}T00:00:00.000Z`).getUTCDay()];

/**
 * Which clock slots are full for `doctorName` on `dateStr`?
 *  - A specific doctor: taken if that doctor already has the slot, or if every
 *    active doctor is busy then (bookings for "any doctor" also need someone).
 *  - "Any available doctor": taken only when all active doctors are busy.
 */
const computeBookedTimes = async (dateStr: string, doctorName: string) => {
  const [all, doctors] = await Promise.all([appointmentStore.list(), doctorStore.list({ status: 'active' })]);
  const capacity = Math.max(doctors.length, 1);
  const sameDay = all.filter(
    (a) => a.status !== 'cancelled' && dayKey(a.appointmentDate) === dateStr && isClockSlot(a.appointmentTime || '')
  );

  const perSlot = new Map<string, { total: number; doctors: Set<string> }>();
  for (const a of sameDay) {
    const key = slotKey(a.appointmentTime);
    const entry = perSlot.get(key) || { total: 0, doctors: new Set<string>() };
    entry.total += 1;
    if (a.doctorName && a.doctorName !== ANY_DOCTOR) entry.doctors.add(a.doctorName.toLowerCase());
    perSlot.set(key, entry);
  }

  const specific = doctorName && doctorName !== ANY_DOCTOR ? doctorName.toLowerCase() : '';
  const booked: string[] = [];
  for (const [key, entry] of perSlot) {
    const full = entry.total >= capacity;
    if (full || (specific && entry.doctors.has(specific))) booked.push(key);
  }
  return { booked, doctors };
};

/* ── Handlers ──────────────────────────────────────────────── */
export const getAppointments = async (req: Request, res: Response): Promise<void> => {
  try {
    const { status, date, doctorName, serviceName } = req.query;
    const take = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
    const page = Math.max(Number(req.query.page) || 1, 1);

    let list = await appointmentStore.list();
    const type = req.query.type;
    if (type === 'appointment' || type === 'consultation') list = list.filter((a) => a.type === type);
    if (typeof status === 'string' && status && status !== 'all') list = list.filter((a) => a.status === status);
    if (typeof doctorName === 'string' && doctorName) {
      const q = doctorName.toLowerCase();
      list = list.filter((a) => (a.doctorName || '').toLowerCase().includes(q));
    }
    if (typeof serviceName === 'string' && serviceName) {
      const q = serviceName.toLowerCase();
      list = list.filter((a) => (a.serviceName || '').toLowerCase().includes(q));
    }
    if (typeof date === 'string' && date) list = list.filter((a) => dayKey(a.appointmentDate) === date.slice(0, 10));

    res.json({
      success: true,
      data: list.slice((page - 1) * take, page * take),
      total: list.length,
      page,
      limit: take,
    });
  } catch (err) {
    console.error('getAppointments error:', err);
    res.status(500).json({ success: false, message: 'Failed to load appointments' });
  }
};

export const getAppointmentStats = async (_req: Request, res: Response): Promise<void> => {
  try {
    const list = await appointmentStore.list();
    const appts = list.filter((a) => a.type === 'appointment');
    const consults = list.filter((a) => a.type === 'consultation');
    const countIn = (rows: AppointmentItem[], statuses: string[]) =>
      Object.fromEntries(statuses.map((s) => [s, rows.filter((a) => a.status === s).length]));
    res.json({
      success: true,
      data: {
        // Clinic appointment counts (top level kept for older dashboards)
        total: appts.length,
        ...countIn(appts, Object.keys(STATUS_FLOWS.appointment)),
        appointments: { total: appts.length, ...countIn(appts, Object.keys(STATUS_FLOWS.appointment)) },
        consultations: { total: consults.length, ...countIn(consults, Object.keys(STATUS_FLOWS.consultation)) },
      },
    });
  } catch (err) {
    console.error('getAppointmentStats error:', err);
    res.status(500).json({ success: false, message: 'Failed to load statistics' });
  }
};

export const createAppointment = async (req: Request, res: Response): Promise<void> => {
  try {
    // `status` and `adminNote` are intentionally NOT read from the public request.
    const body = req.body || {};
    const patientName = cleanStr(body.patientName, 100);
    const phone = cleanStr(body.phone, 30);
    const email = cleanStr(body.email, 254).toLowerCase();
    const serviceName = cleanStr(body.serviceName, 120) || 'General Dental Consultation';
    const requestedDoctor = cleanStr(body.doctorName, 120);
    const type: BookingType =
      body.type === 'consultation' || cleanStr(body.appointmentTime, 40) === CONSULTATION_TIME ? 'consultation' : 'appointment';
    // Consultations have no clinic slot; appointments need a concrete time.
    const appointmentTime = type === 'consultation' ? CONSULTATION_TIME : cleanStr(body.appointmentTime, 40) || '10:00 AM';
    const message = cleanStr(body.message, 2000);

    const errors: string[] = [];
    if (patientName.length < 2 || !/^[\p{L}\p{M}][\p{L}\p{M}\s.'-]*$/u.test(patientName)) {
      errors.push('Please enter a valid full name (letters only).');
    }
    if (!isValidPhone(phone)) errors.push('Please enter a valid phone number.');
    if (!isValidEmail(email)) errors.push('Please enter a valid email address.');

    const rawDate = cleanStr(body.appointmentDate, 40);
    // A consultation is a request received today; only clinic visits carry a chosen date.
    const dateStr = type === 'consultation' || !rawDate ? todayInIST() : rawDate.split('T')[0];
    const today = todayInIST();
    if (!DATE_RE.test(dateStr) || isNaN(new Date(`${dateStr}T00:00:00.000Z`).getTime())) {
      errors.push('Please choose a valid appointment date.');
    } else {
      const d = new Date(`${dateStr}T00:00:00.000Z`);
      const minDate = new Date(`${today}T00:00:00.000Z`);
      minDate.setUTCDate(minDate.getUTCDate() - 1); // tolerate visitor timezone differences
      const maxDate = new Date(`${today}T00:00:00.000Z`);
      maxDate.setUTCFullYear(maxDate.getUTCFullYear() + 1);
      if (d < minDate) errors.push('Appointment date cannot be in the past.');
      if (d > maxDate) errors.push('Appointments can be booked up to one year in advance.');
    }

    // Doctor: must be an active doctor, or "Any Available Doctor".
    let doctorName = ANY_DOCTOR;
    let doctorId: number | null = null;
    if (type === 'appointment' && requestedDoctor && requestedDoctor.toLowerCase() !== ANY_DOCTOR.toLowerCase()) {
      const doctors = await doctorStore.list({ status: 'active' });
      const doc = doctors.find((d: any) => d.name.toLowerCase() === requestedDoctor.toLowerCase());
      if (!doc) {
        errors.push('The selected doctor is not available. Please choose another doctor.');
      } else {
        doctorName = doc.name;
        doctorId = Number(doc.id) || null;
        const days: string[] = doc.availability || [];
        if (DATE_RE.test(dateStr) && isClockSlot(appointmentTime) && days.length && !days.includes(weekdayOf(dateStr))) {
          errors.push(`${doc.name} is available on ${days.join(', ')}. Please choose another date.`);
        }
      }
    }

    // Attachments: at most 5 safe URLs / data URLs.
    let attachmentList: Array<{ name: string; url: string; size?: number; type?: string }> = [];
    if (body.attachments) {
      let list: unknown = body.attachments;
      if (typeof list === 'string') {
        try {
          list = JSON.parse(list);
        } catch {
          list = null;
        }
      }
      if (!Array.isArray(list) || list.length > 5) {
        errors.push('Invalid attachments (maximum 5 files).');
      } else {
        attachmentList = list
          .filter((a: any) => a && isSafeAttachmentUrl(a.url))
          .map((a: any) => ({
            name: cleanStr(a.name, 150) || 'attachment',
            url: String(a.url),
            size: Number(a.size) || undefined,
            type: cleanStr(a.type, 80) || undefined,
          }));
        if (attachmentList.length !== list.length) errors.push('Only images, PDF reports and videos can be attached.');
      }
    }

    if (errors.length) {
      res.status(400).json({ success: false, message: errors[0], errors });
      return;
    }

    // Per-doctor double-booking protection.
    if (isClockSlot(appointmentTime)) {
      const { booked } = await computeBookedTimes(dateStr, doctorName);
      if (booked.includes(slotKey(appointmentTime))) {
        res.status(409).json({
          success: false,
          message:
            doctorName === ANY_DOCTOR
              ? 'This time slot is fully booked. Please choose another time.'
              : `${doctorName} is already booked at ${appointmentTime}. Please choose another time.`,
        });
        return;
      }
    }

    // Move embedded files (data URLs) into the database media store.
    for (const att of attachmentList) {
      if (att.url.startsWith('data:')) {
        try {
          const media = await saveDataUrlToDb(att.url, att.name, 'attachment');
          if (media) {
            att.url = media.url;
            att.size = media.size;
          }
        } catch (err) {
          console.warn('[appointments] Could not move attachment to DB, keeping inline:', (err as Error).message);
        }
      }
    }

    const created = await appointmentStore.create({
      patientName,
      phone,
      email,
      serviceName,
      doctorId,
      doctorName,
      appointmentDate: `${dateStr}T00:00:00.000Z`,
      appointmentTime,
      message,
      type,
      status: INITIAL_STATUS[type],
      adminNote: '',
      attachments: attachmentList.length ? JSON.stringify(attachmentList) : null,
    });
    console.log(
      type === 'consultation'
        ? `[Consultation] Request #${created.id} from ${patientName}`
        : `[Appointment] Booking #${created.id} for ${patientName} on ${dateStr} ${appointmentTime}`
    );

    sendConfirmationEmail({ patientName, email, phone, serviceName, message }).catch((err) =>
      console.error('Error sending confirmation email:', err)
    );

    res.status(201).json({
      success: true,
      data: created,
      message: type === 'consultation' ? 'Consultation request received' : 'Appointment booked successfully',
    });
  } catch (error) {
    console.error('createAppointment error:', error);
    res.status(500).json({ success: false, message: 'Failed to book appointment. Please try again.' });
  }
};

export const updateAppointment = async (req: Request, res: Response): Promise<void> => {
  try {
    const existing = await appointmentStore.get(req.params.id);
    if (!existing) {
      res.status(404).json({ success: false, message: 'Appointment not found' });
      return;
    }

    const body = req.body || {};
    const update: Record<string, any> = {};

    if (body.status !== undefined && body.status !== existing.status) {
      if (!VALID_STATUSES.includes(body.status)) {
        res.status(400).json({ success: false, message: 'Please choose a valid status.' });
        return;
      }
      const flow = STATUS_FLOWS[existing.type];
      if (!(body.status in flow)) {
        res.status(400).json({
          success: false,
          message: `"${statusLabel(body.status)}" is not available for ${existing.type === 'consultation' ? 'an online consultation' : 'a clinic appointment'}.`,
        });
        return;
      }
      if (body.status === 'booked_visit') {
        res.status(400).json({ success: false, message: 'Use "Book Visit" to schedule the clinic appointment for this consultation.' });
        return;
      }
      const allowed = flow[existing.status] || [];
      if (!allowed.includes(body.status)) {
        res.status(400).json({
          success: false,
          message: `This booking can't move from "${statusLabel(existing.status)}" straight to "${statusLabel(body.status)}". Next step: ${allowed.map(statusLabel).join(' or ') || 'none'}`,
        });
        return;
      }
      update.status = body.status;
    }
    if (body.appointmentDate !== undefined) {
      const d = new Date(body.appointmentDate);
      if (isNaN(d.getTime())) {
        res.status(400).json({ success: false, message: 'Please choose a valid date.' });
        return;
      }
      update.appointmentDate = `${d.toISOString().slice(0, 10)}T00:00:00.000Z`;
    }
    if (body.appointmentTime !== undefined) update.appointmentTime = cleanStr(body.appointmentTime, 40);
    if (body.adminNote !== undefined) update.adminNote = cleanStr(body.adminNote, 2000);
    if (body.attachments !== undefined) {
      update.attachments = typeof body.attachments === 'string' ? body.attachments : JSON.stringify(body.attachments);
    }

    const updated = await appointmentStore.update(existing.id, update);
    if (!updated) {
      res.status(404).json({ success: false, message: 'Appointment not found' });
      return;
    }

    const changedStatus = update.status && update.status !== existing.status;
    if ((changedStatus || update.appointmentDate || update.appointmentTime) && existing.email) {
      sendStatusNotificationEmail({
        patientName: existing.patientName,
        email: existing.email,
        phone: existing.phone,
        serviceName: existing.serviceName || undefined,
        doctorName: existing.doctorName || undefined,
        appointmentDate: new Date(updated.appointmentDate),
        appointmentTime: updated.appointmentTime,
        status: updated.status,
        previousStatus: existing.status,
        adminNote: updated.adminNote || undefined,
      }).catch((err) => console.error('Error sending status notification email:', err));
    }

    res.json({ success: true, data: updated, message: `Appointment updated: ${statusLabel(updated.status)}.` });
  } catch (error) {
    console.error('updateAppointment error:', error);
    res.status(500).json({ success: false, message: 'Failed to update appointment' });
  }
};

/**
 * POST /appointments/:id/book-visit  (admin)
 * Turns an online consultation (status "plan_sent") into a confirmed clinic appointment,
 * links the two records, and moves the consultation to "booked_visit".
 */
export const bookVisitFromConsultation = async (req: Request, res: Response): Promise<void> => {
  try {
    const consultation = await appointmentStore.get(req.params.id);
    if (!consultation || consultation.type !== 'consultation') {
      res.status(404).json({ success: false, message: 'Online consultation not found' });
      return;
    }
    if (!(STATUS_FLOWS.consultation[consultation.status] || []).includes('booked_visit')) {
      res.status(400).json({ success: false, message: 'Send the treatment plan first, then book the clinic visit.' });
      return;
    }

    const body = req.body || {};
    const dateStr = cleanStr(body.appointmentDate, 40).slice(0, 10);
    const appointmentTime = cleanStr(body.appointmentTime, 40);
    const serviceName = cleanStr(body.serviceName, 120) || consultation.serviceName || 'Dental Treatment';
    const adminNote = cleanStr(body.adminNote, 2000);

    if (!DATE_RE.test(dateStr) || dateStr < todayInIST()) {
      res.status(400).json({ success: false, message: 'Please choose a visit date from today onwards.' });
      return;
    }
    if (!isClockSlot(appointmentTime)) {
      res.status(400).json({ success: false, message: 'Please choose a visit time.' });
      return;
    }
    const { booked } = await computeBookedTimes(dateStr, ANY_DOCTOR);
    if (booked.includes(slotKey(appointmentTime))) {
      res.status(409).json({ success: false, message: `${appointmentTime} on ${dateStr} is fully booked. Please choose another time.` });
      return;
    }

    const visit = await appointmentStore.create({
      type: 'appointment',
      patientName: consultation.patientName,
      phone: consultation.phone,
      email: consultation.email,
      serviceName,
      doctorName: ANY_DOCTOR,
      appointmentDate: `${dateStr}T00:00:00.000Z`,
      appointmentTime,
      message: consultation.message ? `From online consultation #${consultation.id}: ${consultation.message}` : `From online consultation #${consultation.id}`,
      status: 'confirmed',
      adminNote,
      attachments: consultation.attachments ?? null,
    });
    const updated = await appointmentStore.update(consultation.id, { status: 'booked_visit', linkedAppointmentId: visit.id });

    if (consultation.email) {
      sendStatusNotificationEmail({
        patientName: consultation.patientName,
        email: consultation.email,
        phone: consultation.phone,
        serviceName,
        appointmentDate: new Date(visit.appointmentDate),
        appointmentTime,
        status: 'confirmed',
        previousStatus: consultation.status,
        adminNote: adminNote || undefined,
      }).catch((err) => console.error('Error sending visit confirmation email:', err));
    }

    res.status(201).json({ success: true, data: { consultation: updated, appointment: visit }, message: 'Clinic visit booked and confirmed.' });
  } catch (error) {
    console.error('bookVisitFromConsultation error:', error);
    res.status(500).json({ success: false, message: 'Failed to book the clinic visit' });
  }
};

export const deleteAppointment = async (req: Request, res: Response): Promise<void> => {
  try {
    const ok = await appointmentStore.remove(req.params.id);
    if (!ok) {
      res.status(404).json({ success: false, message: 'Appointment not found' });
      return;
    }
    res.json({ success: true, message: 'Appointment deleted successfully' });
  } catch (error) {
    console.error('deleteAppointment error:', error);
    res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
  }
};

/**
 * GET /appointments/booked-slots?date=YYYY-MM-DD&doctorName=...
 * Returns slots that can't be booked for that doctor, plus the doctor's working days.
 */
export const getBookedSlots = async (req: Request, res: Response): Promise<void> => {
  try {
    const date = typeof req.query.date === 'string' ? req.query.date.slice(0, 10) : '';
    if (!DATE_RE.test(date)) {
      res.status(400).json({ success: false, message: 'Please choose a date.' });
      return;
    }
    const doctorName = typeof req.query.doctorName === 'string' ? cleanStr(req.query.doctorName, 120) : '';
    const { booked, doctors } = await computeBookedTimes(date, doctorName || ANY_DOCTOR);

    const doc = doctors.find((d: any) => d.name.toLowerCase() === doctorName.toLowerCase());
    const availableDays: string[] = doc?.availability?.length ? doc.availability : WEEKDAYS.slice(1);
    const worksThatDay = !doc || availableDays.includes(weekdayOf(date));

    res.json({ success: true, bookedTimes: booked, availableDays, worksThatDay });
  } catch (error) {
    console.error('getBookedSlots error:', error);
    res.status(500).json({ success: false, message: 'Could not load the available times. Please try again.' });
  }
};
