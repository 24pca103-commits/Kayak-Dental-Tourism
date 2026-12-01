import { Request, Response } from 'express';
import crypto from 'crypto';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import prisma, { isDbOnline } from '../config/prisma';
import { sendConfirmationEmail, sendStatusNotificationEmail } from '../services/emailService';
import { uploadToCloudinary, isCloudinaryConfigured } from '../config/cloudinary';
import {
  cleanStr,
  isValidEmail,
  isValidPhone,
  isSafeAttachmentUrl,
  todayInIST,
  DATE_RE,
} from '../middleware/security';

export const ALLOWED_STATUS_TRANSITIONS: Record<string, string[]> = {
  pending: ['rescheduled', 'confirmed', 'cancelled'],
  rescheduled: ['confirmed', 'cancelled'],
  confirmed: ['completed', 'cancelled'],
  completed: [],
  cancelled: ['pending'],
};

export interface AppointmentItem {
  _id: string;
  id?: number;
  patientName: string;
  phone: string;
  email: string;
  serviceId?: number | null;
  serviceName?: string;
  doctorId?: number | null;
  doctorName?: string;
  appointmentDate: string;
  appointmentTime: string;
  message?: string;
  status: 'pending' | 'confirmed' | 'rescheduled' | 'completed' | 'cancelled';
  adminNote?: string;
  attachments?: string | null;
  createdAt: string;
  updatedAt: string;
}

const APPOINTMENTS_DATA_FILE = path.join(__dirname, '../../data/appointments.json');

const INITIAL_DEMO_APPOINTMENTS: AppointmentItem[] = [
  {
    _id: 'bk_demo_1',
    id: 101,
    patientName: 'Sarah Jenkins',
    phone: '+44 7911 123456',
    email: 'sarah.j@example.co.uk',
    serviceName: 'Dental Implants',
    doctorName: 'Dr. Anitha Rao',
    appointmentDate: new Date(Date.now() + 86400000 * 3).toISOString(),
    appointmentTime: '10:00 AM',
    message: 'Travelling from London for full arch dental implant consultation.',
    status: 'pending',
    adminNote: '',
    attachments: null,
    createdAt: new Date(Date.now() - 3600000 * 5).toISOString(),
    updatedAt: new Date(Date.now() - 3600000 * 5).toISOString(),
  },
  {
    _id: 'bk_demo_2',
    id: 102,
    patientName: 'David Miller',
    phone: '+1 415 555 2671',
    email: 'david.miller@example.com',
    serviceName: 'Smile Designing',
    doctorName: 'Dr. Priya Sharma',
    appointmentDate: new Date(Date.now() + 86400000 * 4).toISOString(),
    appointmentTime: '11:30 AM',
    message: 'Inquiring about veneers and complete smile makeover package.',
    status: 'confirmed',
    adminNote: 'Virtual consultation completed. Airport pickup requested.',
    attachments: null,
    createdAt: new Date(Date.now() - 3600000 * 22).toISOString(),
    updatedAt: new Date(Date.now() - 3600000 * 20).toISOString(),
  },
  {
    _id: 'bk_demo_3',
    id: 103,
    patientName: 'Rajesh Kumar',
    phone: '+91 98765 43210',
    email: 'rajesh.k@example.com',
    serviceName: 'Teeth Alignment',
    doctorName: 'Dr. Ramesh Kumar',
    appointmentDate: new Date(Date.now() + 86400000 * 2).toISOString(),
    appointmentTime: '4:00 PM',
    message: 'Need consultation for clear invisible aligners.',
    status: 'rescheduled',
    adminNote: 'Rescheduled on patient request from morning slot.',
    attachments: null,
    createdAt: new Date(Date.now() - 3600000 * 48).toISOString(),
    updatedAt: new Date(Date.now() - 3600000 * 12).toISOString(),
  }
];

function loadAppointmentsFromDisk(): AppointmentItem[] {
  try {
    if (fs.existsSync(APPOINTMENTS_DATA_FILE)) {
      const raw = fs.readFileSync(APPOINTMENTS_DATA_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
    fs.mkdirSync(path.dirname(APPOINTMENTS_DATA_FILE), { recursive: true });
    fs.writeFileSync(APPOINTMENTS_DATA_FILE, JSON.stringify(INITIAL_DEMO_APPOINTMENTS, null, 2), 'utf-8');
    return INITIAL_DEMO_APPOINTMENTS;
  } catch (err) {
    console.error('Error reading appointments.json:', err);
    return INITIAL_DEMO_APPOINTMENTS;
  }
}

function saveAppointmentsToDisk(list: AppointmentItem[]) {
  try {
    fs.mkdirSync(path.dirname(APPOINTMENTS_DATA_FILE), { recursive: true });
    fs.writeFileSync(APPOINTMENTS_DATA_FILE, JSON.stringify(list, null, 2), 'utf-8');
  } catch (err) {
    console.error('Error writing appointments.json:', err);
  }
}

const uploadsDir = path.join(__dirname, '../../uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// Patient uploads: photos, X-rays/PDF reports and review videos only.
const ALLOWED_UPLOAD_EXT = /^\.(jpe?g|png|gif|webp|heic|heif|pdf|mp4|webm|mov|m4v|mkv|avi|3gp|ogv|flv|wmv|ts)$/i;
const ALLOWED_UPLOAD_MIME = /^(image\/(jpeg|png|gif|webp|heic|heif)|application\/pdf|video\/[a-z0-9.+-]+)$/i;

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, uploadsDir);
  },
  filename: (_req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + crypto.randomBytes(6).toString('hex');
    const ext = path.extname(file.originalname).toLowerCase();
    const baseName = path.basename(file.originalname, path.extname(file.originalname))
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 60);
    cb(null, `${baseName}-${uniqueSuffix}${ext}`);
  },
});

export const upload = multer({
  storage,
  limits: { fileSize: 100 * 1024 * 1024, files: 5 }, // 100MB per file (review videos)
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname);
    const genericVideo =
      /^\.(mp4|webm|mov|m4v|mkv|avi|3gp|ogv|flv|wmv|ts)$/i.test(ext) &&
      (!file.mimetype || file.mimetype === 'application/octet-stream');
    if (ALLOWED_UPLOAD_EXT.test(ext) && (ALLOWED_UPLOAD_MIME.test(file.mimetype) || genericVideo)) {
      cb(null, true);
    } else {
      cb(new Error('Only images, PDF reports and video files can be uploaded.'));
    }
  },
});

const VALID_STATUSES = ['pending', 'confirmed', 'rescheduled', 'completed', 'cancelled'] as const;

/** Normalise a slot label for conflict comparison ("10:00 am" === "10:00 AM"). */
const slotKey = (t: string) => t.replace(/\s+/g, ' ').trim().toUpperCase();
/** Bookings without a concrete clock time (e.g. online consultation requests) never conflict. */
const isClockSlot = (t: string) => /^\d{1,2}:\d{2}\s?(AM|PM)?$/i.test(t.trim());

export const uploadAppointmentFiles = async (req: Request, res: Response): Promise<void> => {
  try {
    const files = req.files as Express.Multer.File[];
    if (!files || files.length === 0) {
      res.status(400).json({ success: false, message: 'No files uploaded' });
      return;
    }

    const host = req.get('host') || 'kayal-dental-tourism-treatment.onrender.com';
    const protocol = req.protocol === 'https' || req.get('x-forwarded-proto') === 'https' ? 'https' : 'http';
    const baseUrl = `${protocol}://${host}`;

    const uploaded = await Promise.all(
      files.map(async (f) => {
        let finalUrl = `${baseUrl}/uploads/${f.filename}`;

        if (isCloudinaryConfigured()) {
          try {
            const cldPromise = uploadToCloudinary(f.path, 'kayal_dental/patient_media');
            const timeoutPromise = new Promise<null>((_, reject) =>
              setTimeout(() => reject(new Error('Cloudinary response timeout (fallback to local server disk)')), 12000)
            );
            const cldRes = await Promise.race([cldPromise, timeoutPromise]);
            if (cldRes?.url) {
              finalUrl = cldRes.url;
              console.log(`[Cloudinary] Successfully uploaded ${f.originalname} to: ${finalUrl}`);
            }
          } catch (cldErr: any) {
            console.warn(`[Cloudinary] Upload notice for ${f.originalname}:`, cldErr.message, '(Using local disk fallback)');
          }
        }

        return {
          name: f.originalname,
          filename: f.filename,
          url: finalUrl,
          size: f.size,
          type: f.mimetype,
        };
      })
    );

    res.json({ success: true, files: uploaded });
  } catch (error) {
    console.error('uploadAppointmentFiles error:', error);
    res.status(500).json({ success: false, message: 'File upload failed' });
  }
};

export const getAppointments = async (req: Request, res: Response): Promise<void> => {
  const { status, date, doctorName, serviceName, page = 1, limit = 100 } = req.query;
  const take = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const skip = (Math.max(Number(page) || 1, 1) - 1) * take;

  const returnFromDisk = () => {
    let list = loadAppointmentsFromDisk();
    if (status && typeof status === 'string' && status !== 'all') {
      list = list.filter((a) => a.status === status);
    }
    if (doctorName && typeof doctorName === 'string') {
      list = list.filter((a) => a.doctorName?.toLowerCase().includes((doctorName as string).toLowerCase()));
    }
    if (serviceName && typeof serviceName === 'string') {
      list = list.filter((a) => a.serviceName?.toLowerCase().includes((serviceName as string).toLowerCase()));
    }
    if (date && typeof date === 'string') {
      const targetDateStr = date.includes('T') ? date.split('T')[0] : date;
      list = list.filter((a) => a.appointmentDate && a.appointmentDate.startsWith(targetDateStr));
    }
    const paged = list.slice(skip, skip + take);
    res.json({ success: true, data: paged, total: list.length, page: Number(page), limit: take });
  };

  if (!isDbOnline()) {
    return returnFromDisk();
  }

  try {
    const where: any = {};

    if (status && typeof status === 'string' && status !== 'all') {
      where.status = status;
    }
    if (doctorName && typeof doctorName === 'string') {
      where.doctorName = { contains: doctorName };
    }
    if (serviceName && typeof serviceName === 'string') {
      where.serviceName = { contains: serviceName };
    }
    if (date && typeof date === 'string') {
      const dateStr = date.includes('T') ? date.split('T')[0] : date;
      const startDate = new Date(`${dateStr}T00:00:00.000Z`);
      const endDate = new Date(`${dateStr}T23:59:59.999Z`);
      where.appointmentDate = { gte: startDate, lte: endDate };
    }

    const [dbAppointments, total] = await Promise.all([
      prisma.appointment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      prisma.appointment.count({ where }),
    ]);

    const formattedData = dbAppointments.map((a) => ({
      ...a,
      _id: String(a.id),
      appointmentDate: a.appointmentDate instanceof Date ? a.appointmentDate.toISOString() : String(a.appointmentDate),
      createdAt: a.createdAt instanceof Date ? a.createdAt.toISOString() : String(a.createdAt),
      updatedAt: a.updatedAt instanceof Date ? a.updatedAt.toISOString() : String(a.updatedAt),
    }));

    // Merge with any disk appointments
    const diskAppointments = loadAppointmentsFromDisk();
    const dbIds = new Set(formattedData.map((a) => a._id));
    const merged = [
      ...formattedData,
      ...diskAppointments.filter((d) => !dbIds.has(d._id) && !dbIds.has(String(d.id))),
    ];

    res.json({ success: true, data: merged, total: merged.length, page: Number(page), limit: take });
  } catch (error: any) {
    returnFromDisk();
  }
};

export const getAppointmentStats = async (_req: Request, res: Response): Promise<void> => {
  const returnStatsFromDisk = () => {
    const list = loadAppointmentsFromDisk();
    const total = list.length;
    const pending = list.filter((a) => a.status === 'pending').length;
    const confirmed = list.filter((a) => a.status === 'confirmed').length;
    const completed = list.filter((a) => a.status === 'completed').length;
    const cancelled = list.filter((a) => a.status === 'cancelled').length;
    res.json({ success: true, data: { total, pending, confirmed, completed, cancelled } });
  };

  if (!isDbOnline()) {
    return returnStatsFromDisk();
  }

  try {
    const [total, pending, confirmed, completed, cancelled] = await Promise.all([
      prisma.appointment.count(),
      prisma.appointment.count({ where: { status: 'pending' } }),
      prisma.appointment.count({ where: { status: 'confirmed' } }),
      prisma.appointment.count({ where: { status: 'completed' } }),
      prisma.appointment.count({ where: { status: 'cancelled' } }),
    ]);
    res.json({ success: true, data: { total, pending, confirmed, completed, cancelled } });
  } catch (error: any) {
    returnStatsFromDisk();
  }
};

export const createAppointment = async (req: Request, res: Response): Promise<void> => {
  try {
    // NOTE: `status` and `adminNote` are intentionally NOT read from the public request —
    // a patient must never be able to self-confirm a booking or write admin notes.
    const body = req.body || {};
    const patientName = cleanStr(body.patientName, 100);
    const phone = cleanStr(body.phone, 30);
    const email = cleanStr(body.email, 254).toLowerCase();
    const serviceName = cleanStr(body.serviceName, 120) || 'General Dental Consultation';
    const doctorName = cleanStr(body.doctorName, 120) || 'Any Available Doctor';
    const appointmentTime = cleanStr(body.appointmentTime, 40) || '10:00 AM';
    const message = cleanStr(body.message, 2000);

    const errors: string[] = [];
    if (patientName.length < 2 || !/^[\p{L}\p{M}][\p{L}\p{M}\s.'-]*$/u.test(patientName)) {
      errors.push('Please enter a valid full name (letters only).');
    }
    if (!isValidPhone(phone)) errors.push('Please enter a valid phone number.');
    if (!isValidEmail(email)) errors.push('Please enter a valid email address.');

    // Date: YYYY-MM-DD, not in the past, at most one year ahead
    const rawDate = cleanStr(body.appointmentDate, 40);
    const dateStr = rawDate ? rawDate.split('T')[0] : todayInIST();
    const today = todayInIST();
    if (!DATE_RE.test(dateStr) || isNaN(new Date(`${dateStr}T00:00:00.000Z`).getTime())) {
      errors.push('Please choose a valid appointment date.');
    } else {
      const maxDate = new Date(`${today}T00:00:00.000Z`);
      maxDate.setUTCFullYear(maxDate.getUTCFullYear() + 1);
      // Allow "yesterday" in UTC terms to tolerate timezone differences of the visitor's browser.
      const minDate = new Date(`${today}T00:00:00.000Z`);
      minDate.setUTCDate(minDate.getUTCDate() - 1);
      const d = new Date(`${dateStr}T00:00:00.000Z`);
      if (d < minDate) errors.push('Appointment date cannot be in the past.');
      if (d > maxDate) errors.push('Appointments can be booked up to one year in advance.');
    }

    // Attachments: at most 5, each a safe URL / data URL
    let attachmentsStr: string | null = null;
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
        const cleaned = list
          .filter((a: any) => a && isSafeAttachmentUrl(a.url))
          .map((a: any) => ({
            name: cleanStr(a.name, 150) || 'attachment',
            url: String(a.url),
            size: Number(a.size) || undefined,
            type: cleanStr(a.type, 80) || undefined,
          }));
        if (cleaned.length !== list.length) errors.push('Only images, PDF reports and videos can be attached.');
        attachmentsStr = cleaned.length ? JSON.stringify(cleaned) : null;
      }
    }

    if (errors.length) {
      res.status(400).json({ success: false, message: errors[0], errors });
      return;
    }

    const appointmentDateObj = new Date(`${dateStr}T00:00:00.000Z`);

    // Prevent double-booking of a concrete clock slot on the same day.
    if (isClockSlot(appointmentTime)) {
      const key = slotKey(appointmentTime);
      let taken = loadAppointmentsFromDisk().some(
        (a) => a.status !== 'cancelled' && a.appointmentDate?.startsWith(dateStr) && slotKey(a.appointmentTime || '') === key
      );
      if (!taken && isDbOnline()) {
        try {
          const existing = await prisma.appointment.findMany({
            where: {
              appointmentDate: appointmentDateObj,
              status: { not: 'cancelled' },
            },
            select: { appointmentTime: true },
          });
          taken = existing.some((a) => slotKey(a.appointmentTime) === key);
        } catch {
          // DB check is best-effort; disk check above already ran.
        }
      }
      if (taken) {
        res.status(409).json({
          success: false,
          message: 'This time slot has just been booked. Please choose another time.',
        });
        return;
      }
    }

    const uniqueNumericId = Date.now();
    const newAppointment: AppointmentItem = {
      _id: 'bk_' + uniqueNumericId + crypto.randomBytes(2).toString('hex'),
      id: uniqueNumericId,
      patientName,
      phone,
      email,
      serviceName,
      doctorName,
      appointmentDate: appointmentDateObj.toISOString(),
      appointmentTime,
      message,
      status: 'pending',
      adminNote: '',
      attachments: attachmentsStr,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    // 1. Immediately persist to disk storage
    const currentList = loadAppointmentsFromDisk();
    saveAppointmentsToDisk([newAppointment, ...currentList]);
    console.log(`[Appointment] Successfully saved booking for ${newAppointment.patientName} (${newAppointment.serviceName}) to disk storage`);

    // 2. Also try Prisma database in background if available
    if (isDbOnline()) {
      try {
        const dbAppointment = await prisma.appointment.create({
          data: {
            patientName: newAppointment.patientName,
            phone: newAppointment.phone,
            email: newAppointment.email,
            serviceName: newAppointment.serviceName,
            doctorName: newAppointment.doctorName,
            appointmentDate: appointmentDateObj,
            appointmentTime: newAppointment.appointmentTime,
            message: newAppointment.message,
            status: (newAppointment.status as any) || 'pending',
            adminNote: newAppointment.adminNote,
            attachments: attachmentsStr,
          },
        });
        newAppointment.id = dbAppointment.id;
      } catch (dbErr: any) {
        console.warn('[Appointment] MySQL unavailable, saved safely to disk storage:', dbErr?.message || dbErr);
      }
    }

    // 3. Send confirmation email asynchronously if configured
    if (email) {
      sendConfirmationEmail({
        patientName,
        email,
        phone,
        serviceName,
        message,
      }).catch((err) => console.error('Error sending confirmation email:', err));
    }

    res.status(201).json({
      success: true,
      data: newAppointment,
      message: 'Appointment booked successfully',
    });
  } catch (error) {
    console.error('createAppointment error:', error);
    res.status(500).json({ success: false, message: 'Failed to book appointment. Please try again.' });
  }
};

export const updateAppointment = async (req: Request, res: Response): Promise<void> => {
  try {
    const rawId = req.params.id;
    const numId = parseInt(rawId);

    const list = loadAppointmentsFromDisk();
    const index = list.findIndex(
      (a) => a._id === rawId || String(a.id) === rawId || (!isNaN(numId) && a.id === numId)
    );

    const existing = index !== -1 ? list[index] : null;

    const { status, attachments, appointmentDate } = req.body || {};
    const adminNote = req.body?.adminNote !== undefined ? cleanStr(req.body.adminNote, 2000) : undefined;
    const appointmentTime = req.body?.appointmentTime !== undefined ? cleanStr(req.body.appointmentTime, 40) : undefined;
    const updateData: any = {};

    if (status !== undefined && !VALID_STATUSES.includes(status)) {
      res.status(400).json({ success: false, message: 'Invalid appointment status' });
      return;
    }
    if (appointmentDate !== undefined && isNaN(new Date(appointmentDate).getTime())) {
      res.status(400).json({ success: false, message: 'Invalid appointment date' });
      return;
    }

    if (existing) {
      // Enforce sequential status order
      if (status && status !== existing.status) {
        const allowed = ALLOWED_STATUS_TRANSITIONS[existing.status] || [];
        if (!allowed.includes(status)) {
          res.status(400).json({
            success: false,
            message: `Invalid status order. Cannot jump from "${existing.status}" directly to "${status}". Allowed next steps: ${allowed.join(', ')}`,
          });
          return;
        }
        updateData.status = status;
      }
      if (appointmentDate !== undefined) updateData.appointmentDate = new Date(appointmentDate).toISOString();
      if (appointmentTime !== undefined) updateData.appointmentTime = appointmentTime;
      if (adminNote !== undefined) updateData.adminNote = adminNote;
      if (attachments !== undefined) {
        updateData.attachments = typeof attachments === 'object' ? JSON.stringify(attachments) : String(attachments);
      }
      updateData.updatedAt = new Date().toISOString();

      const updated = { ...existing, ...updateData };
      list[index] = updated;
      saveAppointmentsToDisk(list);

      // Try Prisma if DB is available
      if (!isNaN(numId)) {
        try {
          await prisma.appointment.update({
            where: { id: numId },
            data: {
              ...(updateData.status ? { status: updateData.status } : {}),
              ...(updateData.appointmentDate ? { appointmentDate: new Date(updateData.appointmentDate) } : {}),
              ...(updateData.appointmentTime ? { appointmentTime: updateData.appointmentTime } : {}),
              ...(updateData.adminNote !== undefined ? { adminNote: updateData.adminNote } : {}),
              ...(updateData.attachments !== undefined ? { attachments: updateData.attachments } : {}),
            },
          });
        } catch {
          // ignore DB offline
        }
      }

      // Send status notification email to user if status changed or date rescheduled
      if (((status && status !== existing.status) || appointmentDate || appointmentTime) && existing.email) {
        sendStatusNotificationEmail({
          patientName: existing.patientName,
          email: existing.email,
          phone: existing.phone,
          serviceName: existing.serviceName || undefined,
          doctorName: existing.doctorName || undefined,
          appointmentDate: updateData.appointmentDate ? new Date(updateData.appointmentDate) : new Date(existing.appointmentDate),
          appointmentTime: updateData.appointmentTime || existing.appointmentTime,
          status: status || existing.status,
          previousStatus: existing.status,
          adminNote: adminNote || existing.adminNote || undefined,
        }).catch((err) => console.error('Error sending status notification email:', err));
      }

      res.json({
        success: true,
        data: updated,
        message: `Status successfully updated to "${status || updated.status}" and notification sent.`,
      });
      return;
    }

    res.status(404).json({ success: false, message: 'Appointment not found' });
  } catch (error) {
    console.error('updateAppointment error:', error);
    res.status(400).json({ success: false, message: 'Failed to update appointment' });
  }
};

export const deleteAppointment = async (req: Request, res: Response): Promise<void> => {
  try {
    const rawId = req.params.id;
    const numId = parseInt(rawId);

    const list = loadAppointmentsFromDisk();
    const updated = list.filter(
      (a) => a._id !== rawId && String(a.id) !== rawId && (!isNaN(numId) ? a.id !== numId : true)
    );
    saveAppointmentsToDisk(updated);

    if (!isNaN(numId)) {
      try {
        await prisma.appointment.delete({ where: { id: numId } });
      } catch {
        // ignore DB offline
      }
    }

    res.json({ success: true, message: 'Appointment deleted successfully' });
  } catch (error) {
    console.error('deleteAppointment error:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

export const getBookedSlots = async (req: Request, res: Response): Promise<void> => {
  try {
    const { date } = req.query;
    if (!date || typeof date !== 'string') {
      res.status(400).json({ success: false, message: 'Date is required' });
      return;
    }

    const dateStr = date.includes('T') ? date.split('T')[0] : date;

    if (isDbOnline()) {
      try {
        const startDate = new Date(`${dateStr}T00:00:00.000Z`);
        const endDate = new Date(`${dateStr}T23:59:59.999Z`);

        const bookedAppointments = await prisma.appointment.findMany({
          where: {
            appointmentDate: { gte: startDate, lte: endDate },
            status: { not: 'cancelled' },
          },
          select: { appointmentTime: true },
        });

        const bookedTimes = bookedAppointments.map((a) => a.appointmentTime).filter(Boolean);
        res.json({ success: true, bookedTimes });
        return;
      } catch {
        // Fallback to disk storage
      }
    }

    const list = loadAppointmentsFromDisk();
    const bookedTimes = list
      .filter((a) => a.appointmentDate && a.appointmentDate.startsWith(dateStr) && a.status !== 'cancelled')
      .map((a) => a.appointmentTime)
      .filter(Boolean);

    res.json({ success: true, bookedTimes });
  } catch (error) {
    console.error('getBookedSlots error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch booked slots' });
  }
};
